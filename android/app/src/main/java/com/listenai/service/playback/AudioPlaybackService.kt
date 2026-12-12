package com.listenai.service.playback

import android.content.Context
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import com.listenai.R
import com.listenai.data.models.Article
import com.listenai.service.review.ReviewAsk
import com.listenai.service.settings.SettingsManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.File

/**
 * Playback status enum for AudioPlaybackService
 */
enum class AudioPlaybackStatus {
    IDLE,
    LOADING,
    PLAYING,
    PAUSED,
    COMPLETED,
    ERROR
}

/**
 * Player mode indicating whether playing preview or full audio.
 * Used for job-based TTS where partial_ready provides a preview URL
 * before the full audio is ready (like iOS URLPlayerMode).
 */
enum class PlayerMode {
    /** Not playing any audio */
    NONE,

    /** Playing preview audio (partial_ready state) - seeking may be restricted */
    PREVIEW,

    /** Playing full audio (ready state) - full seeking enabled */
    FULL;

    /** Whether the player is actively playing in a mode (preview or full) */
    val isActive: Boolean
        get() = this != NONE
}

/**
 * Internal playback state data class for AudioPlaybackService
 */
data class AudioPlaybackState(
    val status: AudioPlaybackStatus = AudioPlaybackStatus.IDLE,
    val articleId: String? = null,
    val currentTime: Double = 0.0,
    val duration: Double = 0.0,
    val progress: Float = 0f,
    val speed: Float = 1.0f,
    val sleepTimerRemaining: Int? = null,
    /** Sleep timer set to stop when the current article (EPUB chapter) ends instead of auto-advancing */
    val stopAtEndOfArticle: Boolean = false,
    val errorMessage: String? = null,
    /** Current player mode (preview/full/none) */
    val playerMode: PlayerMode = PlayerMode.NONE,
    /** Preview audio duration in seconds (used for seek restrictions) */
    val previewDuration: Double? = null,
    /** Whether we're waiting for full audio after preview ended */
    val isAwaitingFullAudio: Boolean = false
)

/** Volume ramp used over the last seconds of the sleep timer. */
internal object SleepFade {
    const val FADE_MS = 10_000L
    const val STEPS = 20

    /** Volume after [step] of [steps]: falls linearly from 1.0 to 0.0. */
    fun volumeAt(step: Int, steps: Int): Float =
        if (steps <= 0) 0f else (1f - step.toFloat() / steps).coerceIn(0f, 1f)
}

/** Playback speed limits shared by the player and the Settings default. */
internal object PlaybackSpeedRange {
    const val MIN = 0.5f
    const val MAX = 3.0f

    fun clamp(speed: Float): Float = speed.coerceIn(MIN, MAX)

    /** Initial state for a new session, starting at the Settings default speed. */
    fun initialState(defaultSpeed: Float): AudioPlaybackState =
        AudioPlaybackState(speed = clamp(defaultSpeed))

    /**
     * Speed to use when playback starts. A Settings default changed mid-listen ([pendingDefault])
     * only takes over when a different article starts; otherwise the session speed is kept.
     */
    fun speedOnPlay(current: Float, pendingDefault: Float?, isNewArticle: Boolean): Float =
        if (isNewArticle && pendingDefault != null) clamp(pendingDefault) else current
}

/**
 * Audio playback service using ExoPlayer (Media3).
 * Handles audio playback, progress tracking, and playback controls.
 */
@OptIn(UnstableApi::class)
class AudioPlaybackService(private val context: Context) {

    // Default speed chosen in Settings (SharedPreferences are already loaded, no blocking I/O)
    private val settingsManager = SettingsManager.getInstance(context)

    // Playback state
    private val _playbackState = MutableStateFlow(
        PlaybackSpeedRange.initialState(settingsManager.playbackSpeed.value)
    )
    val playbackState: StateFlow<AudioPlaybackState> = _playbackState.asStateFlow()

    // Current article
    private val _currentArticle = MutableStateFlow<Article?>(null)
    val currentArticle: StateFlow<Article?> = _currentArticle.asStateFlow()

    // Player instance
    private var player: ExoPlayer? = null

    // Coroutine scope for progress updates
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var progressJob: kotlinx.coroutines.Job? = null

    // Playback speed: starts at the Settings default; in-player changes are session-only
    private var currentSpeed: Float = _playbackState.value.speed

    // Settings default changed while an article was loaded; applied when the next article starts
    private var pendingDefaultSpeed: Float? = null

    // Sleep timer
    private var sleepTimerJob: kotlinx.coroutines.Job? = null
    private var sleepTimerEndTime: Long? = null

    // Player listener - must be defined before initializePlayer() is called
    private val playerListener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            updatePlaybackState(playbackState)
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            // ExoPlayer fires `onIsPlayingChanged(false)` immediately after
            // STATE_ENDED, which would otherwise overwrite the terminal
            // COMPLETED status (set by `updatePlaybackState`) with PAUSED.
            // Auto-advance in PlayerScreen observes `status == COMPLETED`,
            // so we must preserve it.
            val current = _playbackState.value.status
            val terminalStatuses = setOf(
                AudioPlaybackStatus.COMPLETED,
                AudioPlaybackStatus.ERROR
            )
            if (current !in terminalStatuses) {
                _playbackState.value = _playbackState.value.copy(
                    status = if (isPlaying) AudioPlaybackStatus.PLAYING else AudioPlaybackStatus.PAUSED
                )
            } else if (isPlaying && current == AudioPlaybackStatus.COMPLETED) {
                // Audio is genuinely playing again (replay of a finished article): leave the
                // terminal state so progress saving and the UI see it as playing.
                _playbackState.value = _playbackState.value.copy(status = AudioPlaybackStatus.PLAYING)
            }

            if (isPlaying) {
                startProgressUpdates()
            } else {
                stopProgressUpdates()
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            // Owner signal: the Media3 error code NAME only (e.g. ERROR_CODE_IO_NETWORK_CONNECTION_FAILED), never the
            // message (it can carry the audio URL). Network errors are the user's connection, not an app failure.
            if (error.errorCode != PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED &&
                error.errorCode != PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT) {
                com.listenai.FailureReporter.failure(flow = "Playback", message = "Playback error ${error.errorCodeName}")
            }
            _playbackState.value = _playbackState.value.copy(
                status = AudioPlaybackStatus.ERROR,
                errorMessage = error.message
            )
        }
    }

    init {
        initializePlayer()
        // Listens that finish or run long are remembered for the next review-worthy screen.
        ReviewAsk.watch(playbackState, scope)
        com.listenai.service.lifecycle.FeedbackPrompts.watchPlayback(playbackState, scope)
        // A new default picked in Settings (skip the current value already applied) never changes
        // audio that is already loaded: it applies now if idle, otherwise when the next article starts.
        scope.launch {
            settingsManager.playbackSpeed.drop(1).collect { speed ->
                if (_currentArticle.value == null) {
                    pendingDefaultSpeed = null
                    setSpeed(speed)
                } else {
                    pendingDefaultSpeed = speed
                }
            }
        }
    }

    private fun initializePlayer() {
        player = ExoPlayer.Builder(context)
            // Speech: takes audio focus (pauses for calls/other media, resumes after a short interruption, pauses
            // instead of ducking), and pauses when headphones are unplugged.
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
                    .build(),
                /* handleAudioFocus = */ true
            )
            .setHandleAudioBecomingNoisy(true)
            // Keeps the CPU awake while playing with the screen off. Switched to the network mode per item.
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .setSeekBackIncrementMs(BackgroundPlayback.SKIP_MS)
            .setSeekForwardIncrementMs(BackgroundPlayback.SKIP_MS)
            .build()
            .apply {
                addListener(playerListener)
                setPlaybackSpeed(currentSpeed)
            }
    }

    /** Before a play() call: switch to a pending Settings default if a different article is starting. */
    private fun applySpeedForNewPlay(article: Article) {
        val isNewArticle = _playbackState.value.articleId != article.id
        currentSpeed = PlaybackSpeedRange.speedOnPlay(currentSpeed, pendingDefaultSpeed, isNewArticle)
        if (isNewArticle) pendingDefaultSpeed = null
        _playbackState.value = _playbackState.value.copy(speed = currentSpeed)
    }

    /**
     * The one player, for [PlaybackMediaService] to wrap in a media session. The service must not release it.
     */
    internal fun sessionPlayer(): ExoPlayer? = player

    /** [positionMs] limited to the preview length while only a preview is available. */
    internal fun clampSeekMs(positionMs: Long): Long =
        BackgroundPlayback.clampSeek(positionMs, if (isSeekRestricted()) (getMaxSeekPosition() * 1000).toLong() else null)

    /**
     * Starts the media service (foreground service + media session + notification) around the player. Called whenever
     * audio is about to play. Starting a service from the background can be refused by Android; the player still
     * plays then, just without the notification.
     */
    private fun startMediaService() {
        try {
            context.startService(Intent(context, PlaybackMediaService::class.java))
        } catch (e: Exception) {
            android.util.Log.w("AudioPlaybackService", "Could not start the media service: ${e.javaClass.simpleName}")
        }
    }

    private fun stopMediaService() {
        try {
            context.stopService(Intent(context, PlaybackMediaService::class.java))
        } catch (e: Exception) {
            android.util.Log.w("AudioPlaybackService", "Could not stop the media service: ${e.javaClass.simpleName}")
        }
    }

    private fun mediaItemFor(article: Article?, uri: String): MediaItem {
        val metadata = MediaMetadata.Builder()
            .setTitle(article?.title?.takeIf { it.isNotBlank() } ?: context.getString(R.string.player_article_fallback))
            .setArtist(article?.author?.takeIf { it.isNotBlank() } ?: context.getString(R.string.app_name))
            .setAlbumTitle(context.getString(R.string.app_name))
            .build()
        return MediaItem.Builder().setUri(uri).setMediaMetadata(metadata).build()
    }

    /** Loads [uri] and starts playing it, with the media service running for background playback. */
    private fun load(article: Article?, uri: String, seekToMs: Long? = null, play: Boolean = true) {
        player?.apply {
            setWakeMode(BackgroundPlayback.wakeModeFor(uri))
            setMediaItem(mediaItemFor(article, uri))
            prepare()
            if (seekToMs != null) seekTo(seekToMs)
            if (play) playWhenReady = true
            setPlaybackSpeed(currentSpeed)
        }
        startMediaService()
    }

    private fun updatePlaybackState(state: Int) {
        val status = when (state) {
            Player.STATE_IDLE -> AudioPlaybackStatus.IDLE
            Player.STATE_BUFFERING -> AudioPlaybackStatus.LOADING
            Player.STATE_READY -> if (player?.isPlaying == true) AudioPlaybackStatus.PLAYING else AudioPlaybackStatus.PAUSED
            Player.STATE_ENDED -> AudioPlaybackStatus.COMPLETED
            else -> AudioPlaybackStatus.IDLE
        }

        // The end of a preview is not the end of the article: the rest is still being made. Wait for the longer audio
        // (see extendPreview) instead of reporting a finished listen, which would mark the article completed.
        if (state == Player.STATE_ENDED && _playbackState.value.playerMode == PlayerMode.PREVIEW) {
            _playbackState.value = _playbackState.value.copy(status = AudioPlaybackStatus.PAUSED, isAwaitingFullAudio = true)
            return
        }

        _playbackState.value = _playbackState.value.copy(status = status)

        if (state == Player.STATE_READY) {
            val duration = player?.duration ?: 0L
            _playbackState.value = _playbackState.value.copy(
                duration = duration / 1000.0
            )
        }
    }

    private fun startProgressUpdates() {
        progressJob?.cancel()
        progressJob = scope.launch {
            while (isActive && player?.isPlaying == true) {
                val position = player?.currentPosition ?: 0L
                val duration = player?.duration ?: 0L

                _playbackState.value = _playbackState.value.copy(
                    currentTime = position / 1000.0,
                    duration = duration / 1000.0,
                    progress = if (duration > 0) position.toFloat() / duration else 0f
                )

                delay(100) // Update every 100ms
            }
        }
    }

    private fun stopProgressUpdates() {
        progressJob?.cancel()
        progressJob = null
    }

    // MARK: - Playback Controls

    /**
     * Play an article's audio file
     */
    fun play(article: Article, audioFile: File) {
        applySpeedForNewPlay(article)
        _currentArticle.value = article
        _playbackState.value = _playbackState.value.copy(
            status = AudioPlaybackStatus.LOADING,
            articleId = article.id,
            playerMode = PlayerMode.FULL,
            previewDuration = null,
            isAwaitingFullAudio = false,
            stopAtEndOfArticle = keepEndOfArticleTimer(article)
        )

        load(article, audioFile.toURI().toString())
    }

    /**
     * Play from a URL
     */
    fun play(article: Article, audioUrl: String) {
        play(article, audioUrl, PlayerMode.FULL, null)
    }

    /**
     * Play from a URL with specific player mode (preview or full)
     * @param article The article being played
     * @param audioUrl The URL to play
     * @param mode Whether this is preview or full audio
     * @param previewDuration Duration of preview audio (for seek restrictions)
     */
    fun play(article: Article, audioUrl: String, mode: PlayerMode, previewDuration: Double?) {
        applySpeedForNewPlay(article)
        _currentArticle.value = article
        _playbackState.value = _playbackState.value.copy(
            status = AudioPlaybackStatus.LOADING,
            articleId = article.id,
            playerMode = mode,
            previewDuration = previewDuration,
            isAwaitingFullAudio = false,
            stopAtEndOfArticle = keepEndOfArticleTimer(article)
        )

        android.util.Log.d("AudioPlaybackService", "Playing ${mode.name} audio: $audioUrl, previewDuration=$previewDuration")

        load(article, audioUrl)
    }

    /** An end-of-chapter timer only applies to the article it was set on. */
    private fun keepEndOfArticleTimer(article: Article): Boolean =
        _playbackState.value.stopAtEndOfArticle && _playbackState.value.articleId == article.id

    /**
     * Resume playback
     */
    fun resume() {
        player?.volume = 1f
        player?.play()
        // The service may have been stopped (finished article, paused for a long time); a resume brings the controls back.
        if (player?.mediaItemCount ?: 0 > 0) startMediaService()
    }

    /**
     * Pause playback
     */
    fun pause() {
        player?.pause()
    }

    /**
     * Toggle play/pause
     */
    fun togglePlayPause() {
        if (player?.isPlaying == true) {
            pause()
        } else {
            resume()
        }
    }

    /**
     * Stop playback
     */
    fun stop() {
        player?.stop()
        player?.clearMediaItems()
        _currentArticle.value = null
        _playbackState.value = AudioPlaybackState()
        // Nothing is loaded now, so a pending Settings default can apply; otherwise keep the speed
        setSpeed(pendingDefaultSpeed ?: currentSpeed)
        pendingDefaultSpeed = null
        cancelSleepTimer()
        stopMediaService()
    }

    /**
     * Seek to a specific position (in seconds).
     * In preview mode, seeking is restricted to preview duration.
     */
    fun seekTo(positionSeconds: Double) {
        val maxPosition = getMaxSeekPosition()
        val clampedPosition = positionSeconds.coerceIn(0.0, maxPosition)
        player?.seekTo((clampedPosition * 1000).toLong())
    }

    /**
     * Seek forward by a number of seconds.
     * In preview mode, seeking is restricted to preview duration.
     */
    fun seekForward(seconds: Double = 15.0) {
        val currentPosition = player?.currentPosition ?: 0L
        val maxPositionMs = (getMaxSeekPosition() * 1000).toLong()
        val newPosition = currentPosition + (seconds * 1000).toLong()
        val clampedPosition = newPosition.coerceAtMost(maxPositionMs)
        android.util.Log.d("AudioPlaybackService", "seekForward: current=${currentPosition}ms, target=${newPosition}ms, max=${maxPositionMs}ms, clamped=${clampedPosition}ms")
        player?.seekTo(clampedPosition)
    }

    /**
     * Seek backward by a number of seconds
     */
    fun seekBackward(seconds: Double = 15.0) {
        val currentPosition = player?.currentPosition ?: 0L
        val newPosition = currentPosition - (seconds * 1000).toLong()
        val clampedPosition = newPosition.coerceAtLeast(0)
        android.util.Log.d("AudioPlaybackService", "seekBackward: current=${currentPosition}ms, target=${newPosition}ms, clamped=${clampedPosition}ms")
        player?.seekTo(clampedPosition)
    }

    // MARK: - Preview/Full Mode Management

    /**
     * Seamlessly swap from preview to full audio while preserving playback position.
     * Used when full audio becomes available while playing preview.
     */
    fun swapToFullAudio(fullAudioUrl: String) {
        // A preview that ran out while waiting continues from its end, playing.
        val ranOut = _playbackState.value.isAwaitingFullAudio
        val currentPosition = player?.currentPosition ?: 0L
        val wasPlaying = player?.isPlaying == true || ranOut

        android.util.Log.d("AudioPlaybackService", "Swapping to full audio at position ${currentPosition}ms, wasPlaying=$wasPlaying")

        // Seek to the preserved position after preparing
        load(_currentArticle.value, fullAudioUrl, seekToMs = currentPosition, play = wasPlaying)

        _playbackState.value = _playbackState.value.copy(
            playerMode = PlayerMode.FULL,
            previewDuration = null,
            isAwaitingFullAudio = false
        )
    }

    /**
     * Replaces the preview being played with a longer one ([audioUrl] holds [durationSec] seconds of the same audio), at the same
     * position. Playing stays playing, paused stays paused; a preview that ran out while the longer one was being made carries on
     * from its end. Does nothing unless a preview of [articleId] is the current audio.
     */
    fun extendPreview(articleId: String, audioUrl: String, durationSec: Double) {
        val state = _playbackState.value
        val p = player ?: return
        if (state.playerMode != PlayerMode.PREVIEW || state.articleId != articleId) return
        val target = PreviewTransition.target(
            ranOut = state.isAwaitingFullAudio || p.playbackState == Player.STATE_ENDED,
            currentMs = p.currentPosition, playerDurationMs = p.duration, previewDurationSec = state.previewDuration,
            wasPlaying = p.isPlaying, loading = state.status == AudioPlaybackStatus.LOADING,
        )
        _playbackState.value = state.copy(previewDuration = durationSec, isAwaitingFullAudio = false)
        load(_currentArticle.value, audioUrl, seekToMs = target.positionMs, play = target.play)
    }

    /**
     * Set the player mode (for external state management)
     */
    fun setPlayerMode(mode: PlayerMode, previewDuration: Double? = null) {
        _playbackState.value = _playbackState.value.copy(
            playerMode = mode,
            previewDuration = previewDuration
        )
    }

    /**
     * Mark that preview audio has ended and we're waiting for full audio
     */
    fun setAwaitingFullAudio(awaiting: Boolean) {
        _playbackState.value = _playbackState.value.copy(
            isAwaitingFullAudio = awaiting
        )
    }

    /**
     * Get maximum seek position based on current mode.
     * In preview mode, seeking is restricted to preview duration.
     */
    fun getMaxSeekPosition(): Double {
        val state = _playbackState.value
        return when {
            state.playerMode == PlayerMode.PREVIEW && state.previewDuration != null -> state.previewDuration
            else -> state.duration
        }
    }

    /**
     * Check if seeking is restricted (in preview mode with known duration)
     */
    fun isSeekRestricted(): Boolean {
        val state = _playbackState.value
        return state.playerMode == PlayerMode.PREVIEW && state.previewDuration != null
    }

    // MARK: - Speed Control

    /**
     * Set playback speed (0.5x to 3.0x)
     * Note: Backend TTS synthesis stays clamped to 0.5-2.0x (SelfHostedTTSService);
     * this only changes the player's playback rate.
     */
    fun setSpeed(speed: Float) {
        currentSpeed = PlaybackSpeedRange.clamp(speed)
        player?.setPlaybackSpeed(currentSpeed)
        _playbackState.value = _playbackState.value.copy(speed = currentSpeed)
    }

    /**
     * Increase speed by 0.25x
     */
    fun increaseSpeed() {
        setSpeed(currentSpeed + 0.25f)
    }

    /**
     * Decrease speed by 0.25x
     */
    fun decreaseSpeed() {
        setSpeed(currentSpeed - 0.25f)
    }

    /**
     * Get current playback speed
     */
    fun getSpeed(): Float = currentSpeed

    // MARK: - Sleep Timer

    /**
     * Set a sleep timer (in minutes)
     */
    fun setSleepTimer(minutes: Int) {
        cancelSleepTimer()

        if (minutes <= 0) return

        sleepTimerEndTime = System.currentTimeMillis() + (minutes * 60 * 1000)

        sleepTimerJob = scope.launch {
            val totalMs = minutes * 60 * 1000L
            val fadeMs = minOf(SleepFade.FADE_MS, totalMs)
            delay(totalMs - fadeMs)
            // Lower the volume in small steps so playback doesn't stop mid-word.
            val stepMs = fadeMs / SleepFade.STEPS
            for (step in 1..SleepFade.STEPS) {
                player?.volume = SleepFade.volumeAt(step, SleepFade.STEPS)
                delay(stepMs)
            }
            pause()
            player?.volume = 1f
            sleepTimerEndTime = null
            _playbackState.value = _playbackState.value.copy(
                sleepTimerRemaining = null
            )
        }

        // Update remaining time every second
        scope.launch {
            while (sleepTimerEndTime != null) {
                val remaining = ((sleepTimerEndTime ?: 0L) - System.currentTimeMillis()) / 1000
                if (remaining > 0) {
                    _playbackState.value = _playbackState.value.copy(
                        sleepTimerRemaining = remaining.toInt()
                    )
                }
                delay(1000)
            }
        }
    }

    /**
     * Cancel the sleep timer
     */
    fun cancelSleepTimer() {
        sleepTimerJob?.cancel()
        sleepTimerJob = null
        sleepTimerEndTime = null
        player?.volume = 1f // never leave playback muted by a cancelled fade
        _playbackState.value = _playbackState.value.copy(
            sleepTimerRemaining = null,
            stopAtEndOfArticle = false
        )
    }

    /**
     * Stop when the current article ends instead of moving to the next EPUB chapter.
     * Replaces any minute timer.
     */
    fun setSleepAtEndOfArticle() {
        cancelSleepTimer()
        _playbackState.value = _playbackState.value.copy(stopAtEndOfArticle = true)
    }

    /**
     * Get remaining sleep timer time in seconds
     */
    fun getSleepTimerRemaining(): Int? {
        val endTime = sleepTimerEndTime ?: return null
        val remaining = (endTime - System.currentTimeMillis()) / 1000
        return if (remaining > 0) remaining.toInt() else null
    }

    // MARK: - Section Navigation

    /**
     * Jump to a specific section by index
     */
    fun jumpToSection(sectionIndex: Int, timestamps: List<Double>) {
        if (sectionIndex in timestamps.indices) {
            seekTo(timestamps[sectionIndex])
        }
    }

    /**
     * Go to next section
     */
    fun nextSection(timestamps: List<Double>) {
        val currentTime = _playbackState.value.currentTime
        val nextIndex = timestamps.indexOfFirst { it > currentTime + 0.5 }
        if (nextIndex >= 0) {
            seekTo(timestamps[nextIndex])
        }
    }

    /**
     * Go to previous section
     */
    fun previousSection(timestamps: List<Double>) {
        val currentTime = _playbackState.value.currentTime
        val prevIndex = timestamps.indexOfLast { it < currentTime - 1.0 }
        if (prevIndex >= 0) {
            seekTo(timestamps[prevIndex])
        }
    }

    // MARK: - Lifecycle

    /**
     * Release player resources
     */
    fun release() {
        stopProgressUpdates()
        cancelSleepTimer()
        stopMediaService()
        player?.release()
        player = null
    }

    /**
     * Check if currently playing
     */
    fun isPlaying(): Boolean = player?.isPlaying == true

    /**
     * Check if there's an article loaded
     */
    fun hasArticle(): Boolean = _currentArticle.value != null
}
