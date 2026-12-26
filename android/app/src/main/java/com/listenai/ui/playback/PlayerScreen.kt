package com.listenai.ui.playback

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import com.listenai.service.review.ReviewAsk
import com.listenai.ui.common.AskForReviewWhenSettled
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.listenai.R
import java.io.File
import com.listenai.data.models.Article
import com.listenai.data.models.Plan
import com.listenai.data.models.SourceType
import com.listenai.data.models.VoicePreset
import com.listenai.data.repository.ArticleRepository
import com.listenai.service.playback.AudioPlaybackService
import com.listenai.service.playback.AudioPlaybackStatus
import com.listenai.service.playback.NotificationPermissionPolicy
import com.listenai.service.playback.PlayerMode
import com.listenai.service.tts.BackgroundSynthesis
import com.listenai.service.tts.SynthesisEntry
import com.listenai.service.tts.SynthesisForegroundGuard
import com.listenai.service.tts.TTSCoordinator
import com.listenai.service.tts.TTSError
import com.listenai.service.notification.TTSNotificationService
import com.listenai.ui.theme.Blue
import com.listenai.ui.theme.Orange
import com.listenai.ui.theme.Green
import com.listenai.ui.theme.Yellow
import com.listenai.ui.voice.VoicePickerBottomSheet
import com.listenai.ui.voice.toVoicePreset
import com.listenai.ui.components.FormattedTextView
import com.listenai.service.voice.VoiceCloningService
import kotlinx.coroutines.launch
import org.koin.compose.koinInject
import com.listenai.service.playback.ResumePolicy
import com.listenai.service.settings.SettingsManager
import com.listenai.service.playback.QueueManager
import com.listenai.service.FeatureEvents
import com.listenai.service.FirebaseAnalyticsHelper
import com.listenai.service.AppOpenTracker
import com.listenai.data.local.BookmarkDao
import com.listenai.data.models.Bookmark
import java.util.UUID

sealed class PlayerState {
    object Loading : PlayerState()
    data class Ready(val article: Article) : PlayerState()
    data class Synthesizing(
        val article: Article,
        val progress: Float,
        val detail: com.listenai.service.tts.SynthesisProgress? = null,
    ) : PlayerState()
    data class Playing(val article: Article) : PlayerState()
    /** [installVoiceLanguage] / [installEngine]: show a button that opens the text-to-speech data / engine installer. */
    data class Error(
        val message: String,
        val article: Article? = null,
        val installVoiceLanguage: String? = null,
        val installEngine: Boolean = false,
        /** Today's free ReadAloud voice is used up and the phone has no voice for the language: Upgrade and Back, no generic title. */
        val freeLimit: Boolean = false,
        /** The ReadAloud voice stayed busy and the phone has no voice for the language: no generic title. */
        val busy: Boolean = false,
    ) : PlayerState()
    data class QuotaExceeded(val remaining: Int, val required: Int, val article: Article) : PlayerState()
    data class RateLimited(val retryAfterSeconds: Int, val article: Article) : PlayerState()
}

/**
 * Scope for the synthesis job. Not tied to the screen, so that a preview that is already playing keeps getting its
 * full audio after the user leaves the screen or the activity is destroyed (see the dispose handler in PlayerScreen).
 */
private val synthesisScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlayerScreen(
    articleId: String,
    onNavigateBack: () -> Unit,
    onUpgrade: () -> Unit = {},
    onNavigateToVoiceCloning: () -> Unit = {},
    articleRepository: ArticleRepository = koinInject(),
    playbackService: AudioPlaybackService = koinInject(),
    ttsCoordinator: TTSCoordinator = koinInject(),
    ttsNotificationService: TTSNotificationService = koinInject(),
    voiceCloningService: VoiceCloningService = koinInject(),
    bookmarkDao: BookmarkDao = koinInject(),
    settingsManager: SettingsManager = koinInject(),
    queueManager: QueueManager = koinInject()
) {
    var playerState by remember { mutableStateOf<PlayerState>(PlayerState.Loading) }
    // Audio file whose word timings (sidecar next to it) drive word-level highlighting; null = paragraph highlighting only.
    var wordTimingsAudioPath by remember(articleId) { mutableStateOf<String?>(null) }
    var synthesisProgress by remember { mutableFloatStateOf(0f) }
    var showVoicePicker by remember { mutableStateOf(false) }
    var showMoreOptions by remember { mutableStateOf(false) }
    var showSleepTimerPicker by remember { mutableStateOf(false) }
    var showBookmarks by remember { mutableStateOf(false) }
    // Keep the current paragraph on screen while listening; off lets the reader scroll freely.
    var followAlong by rememberSaveable { mutableStateOf(true) }
    var selectedVoice by remember { mutableStateOf<VoicePreset?>(null) }
    var availableVoices by remember { mutableStateOf<List<VoicePreset>>(emptyList()) }
    // Set the instant the "Use offline AI voice instead" CTA is tapped, so
    // the banner hides it immediately rather than waiting for the first
    // on-device onProgress callback to overwrite queueDepth — that gap
    // left the button visible for a moment after switching, which read as
    // "did my tap not register?" Reset per new synthesis attempt below.
    var switchedToOffline by remember { mutableStateOf(false) }
    // Mutable mirror of the navigation arg so auto-advance can move us to the
    // next EPUB chapter without leaving the player.
    var currentArticleId by remember(articleId) { mutableStateOf(articleId) }
    // When auto-advance loads the next chapter, we also want to kick off
    // synthesis automatically (matches audiobook behavior — the next chapter
    // just starts). Stores the article id we're waiting to auto-play. The
    // observer below clears it once the article has loaded into PlayerState.Ready.
    var pendingAutoStartId by remember { mutableStateOf<String?>(null) }

    val playbackState by playbackService.playbackState.collectAsState()
    val skipInterval by settingsManager.skipInterval.collectAsState()
    val bookmarks by remember(currentArticleId) { bookmarkDao.observeForArticle(currentArticleId) }
        .collectAsState(initial = emptyList())
    val scrollState = rememberScrollState()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    // Load available voices
    LaunchedEffect(Unit) {
        availableVoices = ttsCoordinator.getAvailableVoices()
    }

    // Reading language: the user's choice for this document (null = automatic) and what the phone can speak.
    val languagePrefs = remember { com.listenai.service.tts.LanguagePrefs.get(context) }
    var languageOverride by remember(currentArticleId) { mutableStateOf(languagePrefs.override(currentArticleId)) }
    var speakableLanguages by remember { mutableStateOf<Set<String>>(emptySet()) }
    // Set when the user opens the language menu.
    var languageMenuOpened by remember { mutableStateOf(false) }

    // System voices for the reading language (non-English only: English is read with the app voices).
    val readingLanguage = currentArticleForLanguage(playerState)?.let {
        com.listenai.service.tts.LanguageChoice.resolve(languageOverride, null, it.language)
    } ?: com.listenai.service.LanguageDetector.DEFAULT
    var preferredSystemVoice by remember(readingLanguage) { mutableStateOf(languagePrefs.preferredVoice(readingLanguage)) }
    // What the phone can speak, and which languages the cloud voice list adds, is looked up only when it is needed:
    // the document is not English, or the user opened the language menu. Reading an English document never binds the
    // phone's speech engine or asks the voice list for this.
    LaunchedEffect(readingLanguage != "en", languageMenuOpened) {
        if (readingLanguage == "en" && !languageMenuOpened) return@LaunchedEffect
        speakableLanguages = withContext(Dispatchers.IO) {
            val chain = com.listenai.service.tts.chain.TtsChainProvider.get(context)
            // The phone's languages plus the ones the ReadAloud API lists a voice for.
            chain.system.supportedLanguages() +
                com.listenai.service.tts.chain.CloudVoicePolicy.languages(runCatching { chain.catalog.voices() }.getOrDefault(emptyList()))
        }
    }
    var systemVoices by remember { mutableStateOf<List<com.listenai.service.tts.chain.SystemVoiceInfo>>(emptyList()) }
    // The ReadAloud voices for this language, if the API lists any (shown next to the phone's voices), and the one the user picked.
    var cloudVoices by remember { mutableStateOf<List<com.listenai.service.tts.chain.CloudVoice>>(emptyList()) }
    var preferredCloudVoice by remember(readingLanguage) { mutableStateOf(languagePrefs.preferredCloudVoice(readingLanguage)) }
    LaunchedEffect(readingLanguage) {
        cloudVoices = if (readingLanguage == "en") emptyList() else withContext(Dispatchers.IO) {
            val chain = com.listenai.service.tts.chain.TtsChainProvider.get(context)
            com.listenai.service.tts.chain.CloudVoicePolicy.voicesFor(readingLanguage, runCatching { chain.catalog.voices() }.getOrDefault(emptyList()))
        }
        // A stored pick the API no longer lists for this language stops steering the read and the picker.
        val pick = languagePrefs.preferredCloudVoice(readingLanguage)
        if (pick != null && cloudVoices.isNotEmpty() && cloudVoices.none { it.id == pick }) languagePrefs.setPreferredCloudVoice(readingLanguage, null)
        preferredCloudVoice = languagePrefs.preferredCloudVoice(readingLanguage)
    }
    LaunchedEffect(readingLanguage, speakableLanguages) {
        systemVoices = if (readingLanguage == "en") emptyList() else withContext(Dispatchers.IO) {
            val system = com.listenai.service.tts.chain.TtsChainProvider.get(context).system
            // A stored pick whose voice is gone is cleared, so the picker does not say "Automatic" over a stale choice.
            val pick = languagePrefs.preferredVoice(readingLanguage)
            if (pick != null && system.pickState(readingLanguage, pick) == com.listenai.service.tts.chain.VoiceSelection.PickState.GONE) {
                languagePrefs.setPreferredVoice(readingLanguage, null)
            }
            system.voicesFor(readingLanguage)
        }
        preferredSystemVoice = languagePrefs.preferredVoice(readingLanguage)
    }

    // Load article and set initial voice from article's selectedVoiceId
    LaunchedEffect(currentArticleId) {
        playerState = PlayerState.Loading
        val article = articleRepository.getArticleById(currentArticleId)
        if (article == null) {
            playerState = PlayerState.Error(context.getString(R.string.player_article_not_found))
        } else {
            playerState = PlayerState.Ready(article)
            // Set selectedVoice from article if it has one, otherwise use first available
            val voices = ttsCoordinator.getAvailableVoices()
            selectedVoice = article.selectedVoiceId?.let { voiceId ->
                // First check if it's a cloned voice (ID starts with "cloned_")
                if (voiceId.startsWith("cloned_")) {
                    // Extract the actual voice ID and look up the cloned voice
                    val actualVoiceId = voiceId.removePrefix("cloned_")
                    try {
                        val clonedVoices = voiceCloningService.listClonedVoices()
                        clonedVoices.find { it.id == actualVoiceId }?.toVoicePreset()
                    } catch (e: Exception) {
                        android.util.Log.e("PlayerScreen", "Failed to load cloned voice: ${e.message}")
                        null
                    }
                } else {
                    voices.find { it.id == voiceId }
                }
            } ?: voices.firstOrNull()
            // The read of this document is still going from before the user left: show it, do not wait for a tap.
            if (article.audioFileUrl == null && BackgroundSynthesis.active(article.id) != null) pendingAutoStartId = article.id
        }
    }

    // Get current article from state
    val currentArticle = when (val state = playerState) {
        is PlayerState.Ready -> state.article
        is PlayerState.Synthesizing -> state.article
        is PlayerState.Playing -> state.article
        is PlayerState.Error -> state.article
        is PlayerState.QuotaExceeded -> state.article
        is PlayerState.RateLimited -> state.article
        else -> null
    }

    // Auto-advance to the next EPUB chapter when playback completes. Triggered
    // by ExoPlayer hitting STATE_ENDED for the current article's media. Marks
    // the finished article as completed in the DB, then if the article is an
    // EPUB chapter, swaps currentArticleId to the next chapter in the same
    // book (ordered by createdAt ASC, which is reading order for books
    // imported on 2.13.2+). Non-EPUB articles stay stopped — the user
    // controls what plays next there.
    LaunchedEffect(playbackState.status) {
        if (playbackState.status != AudioPlaybackStatus.COMPLETED) return@LaunchedEffect
        val finishedArticle = currentArticle ?: return@LaunchedEffect

        android.util.Log.i(
            "PlayerScreen",
            "Auto-advance: chapter completed id=${finishedArticle.id} title='${finishedArticle.title}' sourceType=${finishedArticle.sourceType} sourceFileName=${finishedArticle.sourceFileName}"
        )

        articleRepository.updatePlaybackProgress(
            id = finishedArticle.id,
            listenedDuration = (playbackState.duration * 1000).toLong(),
            lastPosition = (playbackState.duration * 1000).toLong(),
            isCompleted = true
        )
        FirebaseAnalyticsHelper.logPlaybackCompleted(
            playbackState.duration.toLong(),
            voiceSource = com.listenai.service.tts.SynthesizedAudioFiles.readVoiceKind(wordTimingsAudioPath ?: finishedArticle.audioFileUrl),
            language = readingLanguage,
        )

        // Sleep timer "End of chapter": stay stopped here and use the timer up.
        if (playbackService.playbackState.value.stopAtEndOfArticle) {
            android.util.Log.i("PlayerScreen", "Auto-advance: end-of-chapter sleep timer, stopping at end")
            playbackService.cancelSleepTimer()
            return@LaunchedEffect
        }

        if (finishedArticle.sourceType != SourceType.EPUB) {
            android.util.Log.i("PlayerScreen", "Auto-advance: not an EPUB chapter, stopping at end")
            return@LaunchedEffect
        }
        val sourceFileName = finishedArticle.sourceFileName?.takeIf { it.isNotBlank() }
        if (sourceFileName == null) {
            android.util.Log.i("PlayerScreen", "Auto-advance: EPUB chapter has no sourceFileName, stopping at end")
            return@LaunchedEffect
        }

        val nextChapter = articleRepository.allArticles.first()
            .filter {
                it.sourceType == SourceType.EPUB
                    && it.sourceFileName == sourceFileName
                    && it.createdAt.time > finishedArticle.createdAt.time
                    && !it.isArchived
            }
            .minByOrNull { it.createdAt.time }

        if (nextChapter == null) {
            android.util.Log.i("PlayerScreen", "Auto-advance: end of book reached, no next chapter")
            return@LaunchedEffect
        }

        android.util.Log.i(
            "PlayerScreen",
            "Auto-advance: advancing to next chapter id=${nextChapter.id} title='${nextChapter.title}'"
        )
        pendingAutoStartId = nextChapter.id
        currentArticleId = nextChapter.id
    }

    // Play review: after a listen that played to the end, once nothing is loading, being made or open over the player.
    // Never while audio plays. A long listen that was paused is asked about from Home or Library (see MainScreen).
    AskForReviewWhenSettled(
        atRest = playbackState.status == AudioPlaybackStatus.COMPLETED && playbackState.playerMode == PlayerMode.FULL &&
            playbackState.articleId == currentArticle?.id &&
            (playerState is PlayerState.Playing || playerState is PlayerState.Ready) && pendingAutoStartId == null &&
            !showVoicePicker && !showMoreOptions && !showSleepTimerPicker && !showBookmarks,
        placement = ReviewAsk.PLACEMENT_LISTEN_DONE,
        key = currentArticleId,
    )
    val readFailed = playerState is PlayerState.Error || playerState is PlayerState.QuotaExceeded ||
        playerState is PlayerState.RateLimited
    LaunchedEffect(readFailed) { if (readFailed) ReviewAsk.onVisibleError() }

    // ---- Resume, progress saving and playback analytics ----
    val latestPlayback by rememberUpdatedState(playbackState)
    val latestArticle by rememberUpdatedState(currentArticle)
    var resumeAppliedFor by remember { mutableStateOf<String?>(null) }
    var startLoggedFor by remember { mutableStateOf<String?>(null) }
    // Settings "Sleep timer default" is started once per player session, not again on auto-advanced chapters.
    var sleepDefaultApplied by remember { mutableStateOf(false) }

    fun savePosition(reason: String = "") {
        val article = latestArticle
        val ps = latestPlayback
        if (article == null) { android.util.Log.d("ResumeSave", "skip($reason): no article"); return }
        if (ps.articleId != null && ps.articleId != article.id) { android.util.Log.d("ResumeSave", "skip($reason): other article"); return }
        if (ps.playerMode != PlayerMode.FULL || ps.duration <= 0.0) { android.util.Log.d("ResumeSave", "skip($reason): mode=${ps.playerMode} dur=${ps.duration}"); return }
        if (ps.status == AudioPlaybackStatus.COMPLETED) { android.util.Log.d("ResumeSave", "skip($reason): completed"); return }
        // Merely opening the player leaves it paused at 0:00; saving that would erase the user's place.
        if (ps.currentTime * 1000 < ResumePolicy.MIN_RESUME_MS) { android.util.Log.d("ResumeSave", "skip($reason): not started"); return }
        android.util.Log.d("ResumeSave", "save($reason): ${(ps.currentTime * 1000).toLong()}ms status=${ps.status}")
        articleRepository.savePositionAsync(article.id, (ps.currentTime * 1000).toLong())
    }

    // First sound of an article: count it, and remember the user has now heard something.
    LaunchedEffect(playbackState.status) {
        if (playbackState.status != AudioPlaybackStatus.PLAYING) return@LaunchedEffect
        val article = latestArticle ?: return@LaunchedEffect
        if (startLoggedFor == article.id) return@LaunchedEffect
        startLoggedFor = article.id
        FirebaseAnalyticsHelper.logPlaybackStarted(
            article.sourceType.name.lowercase(),
            voiceSource = com.listenai.service.tts.SynthesizedAudioFiles.readVoiceKind(wordTimingsAudioPath ?: article.audioFileUrl),
            language = readingLanguage,
        )
        if (AppOpenTracker.markListened()) FirebaseAnalyticsHelper.logFirstListen()
        val ps = latestPlayback
        SleepTimerDefault.minutesToStart(
            settingsManager.sleepTimerDefault.value, ps.sleepTimerRemaining, ps.stopAtEndOfArticle, sleepDefaultApplied
        )?.let { minutes ->
            playbackService.setSleepTimer(minutes)
            Toast.makeText(context, context.getString(R.string.player_sleep_timer_set, minutes), Toast.LENGTH_SHORT).show()
        }
        sleepDefaultApplied = true
    }

    // Reopened a partly listened article: jump back to where the user left off.
    LaunchedEffect(playbackState.status, playbackState.duration, playbackState.playerMode) {
        val article = latestArticle ?: return@LaunchedEffect
        val ps = latestPlayback
        if (ps.status != AudioPlaybackStatus.PLAYING || ps.playerMode != PlayerMode.FULL) return@LaunchedEffect
        if (resumeAppliedFor == article.id) return@LaunchedEffect
        resumeAppliedFor = article.id
        ResumePolicy.startPositionSeconds(article.lastPosition, article.isCompleted, ps.duration)
            ?.let { playbackService.seekTo(it) }
    }

    // Save the position every few seconds while playing, and when paused or leaving the screen.
    LaunchedEffect(playbackState.status, playbackState.playerMode) {
        if (playbackState.playerMode != PlayerMode.FULL) return@LaunchedEffect
        when (playbackState.status) {
            AudioPlaybackStatus.PLAYING -> while (true) {
                delay(5_000)
                savePosition("periodic")
            }
            AudioPlaybackStatus.PAUSED -> savePosition("paused")
            else -> Unit
        }
    }
    DisposableEffect(Unit) { onDispose { savePosition("dispose") } }

    // Track whether we've started preview playback (to avoid duplicates)
    var hasStartedPreviewPlayback by remember { mutableStateOf(false) }

    // At most one synthesis runs. Starting another (a new voice, a new language) or leaving cancels the old one, and
    // anything the old one still tries to write after that is dropped (see LatestJob.isCurrent).
    val synthesisJob = remember { com.listenai.service.tts.LatestJob() }
    // The language / voice pick handlers run one at a time too, so a quick second pick replaces the first.
    val selectionJob = remember { com.listenai.service.tts.LatestJob() }
    // Set when the screen has been left; a synthesis that outlives it must not take over the player from other audio.
    val screenLeft = remember { java.util.concurrent.atomic.AtomicBoolean(false) }
    DisposableEffect(Unit) {
        onDispose {
            screenLeft.set(true)
            // Leaving the screen stops a synthesis nobody is listening to. A preview that is already playing keeps
            // its synthesis, so the audio carries on into the full version while the app is in the background.
            val playing = playbackService.playbackState.value
            val previewPlaying = playing.playerMode == PlayerMode.PREVIEW && playing.articleId == currentArticleId &&
                (playing.status == AudioPlaybackStatus.PLAYING || playing.status == AudioPlaybackStatus.LOADING)
            // A long document keeps being made after the user leaves (it takes minutes, and starting over would throw it all away);
            // coming back to the article picks it up, or plays the finished audio. A short one is cancelled: nothing is lost.
            val keep = BackgroundSynthesis.active(currentArticleId)?.let {
                BackgroundSynthesis.keepWhenLeaving(latestArticle?.rawText?.length ?: 0, previewPlaying)
            } == true
            if (!keep) {
                synthesisJob.cancel()
                BackgroundSynthesis.cancel(currentArticleId)
            }
            selectionJob.cancel()
        }
    }

    // Playing in the background shows a media notification with lock-screen controls; Android 13+ needs the user's
    // OK for notifications. Asked once, at the first play. If the user says no, audio still plays.
    val notificationPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    fun askForNotificationsOnce() {
        val prefs = context.getSharedPreferences(NotificationPermissionPolicy.PREFS, android.content.Context.MODE_PRIVATE)
        val granted = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (NotificationPermissionPolicy.shouldAsk(Build.VERSION.SDK_INT, granted, prefs.getBoolean(NotificationPermissionPolicy.KEY_ASKED, false))) {
            prefs.edit().putBoolean(NotificationPermissionPolicy.KEY_ASKED, true).apply()
            runCatching { notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) }
        }
    }

    // A preview (the audio made so far) is ready: the first one starts playing, each later and longer one replaces it at the
    // same position. Not once the screen is left, unless a preview of this article is already the audio that is playing.
    fun handlePreview(article: Article, previewUrl: String, previewDuration: Double?, isCurrent: () -> Boolean) {
        val first = !hasStartedPreviewPlayback
        if (first) {
            if (screenLeft.get()) return
            hasStartedPreviewPlayback = true
        }
        synthesisScope.launch(Dispatchers.Main) {
            if (!isCurrent()) return@launch
            if (first) {
                android.util.Log.d("PlayerScreen", "Preview ready! Starting preview playback: $previewUrl (${previewDuration}s)")
                playbackService.play(article, previewUrl, PlayerMode.PREVIEW, previewDuration)
                playerState = PlayerState.Playing(article)
            } else if (previewDuration != null) {
                playbackService.extendPreview(article.id, previewUrl, previewDuration)
            }
        }
    }

    // The error screen for a read that failed. Decided by the error TYPE (or the server's error code), never by its English wording.
    fun showSynthesisError(article: Article, e: Throwable) {
        when (e) {
            is TTSError.QuotaExceeded -> {
                android.util.Log.d("PlayerScreen", "Quota exceeded: remaining=${e.remaining}, required=${e.required}")
                FirebaseAnalyticsHelper.logQuotaReached()
                playerState = PlayerState.QuotaExceeded(e.remaining, e.required, article)
            }
            is TTSError.RateLimited -> {
                android.util.Log.d("PlayerScreen", "Rate limited: retryAfter=${e.retryAfterSeconds}")
                playerState = PlayerState.RateLimited(e.retryAfterSeconds.toInt(), article)
            }
            is TTSError.SpeechUnavailable -> {
                playerState = PlayerState.Error(
                    com.listenai.service.tts.SpeechUnavailableText.resolve(context, e), article, e.installVoiceLanguage, e.installEngine,
                    freeLimit = e.kind == TTSError.SpeechUnavailable.Kind.FREE_LIMIT,
                    busy = e.kind == TTSError.SpeechUnavailable.Kind.CLOUD_BUSY,
                )
            }
            else -> {
                val errorMessage = when {
                    e is TTSError.NetworkError || e is java.net.UnknownHostException || e is java.net.ConnectException ||
                        e is java.net.SocketException || e is javax.net.ssl.SSLException ->
                        context.getString(R.string.player_network_error)
                    e is TTSError.SynthesisTimeout || e is java.net.SocketTimeoutException ->
                        context.getString(R.string.player_timeout_error)
                    e is TTSError.ApiError && e.code == 429 ->
                        context.getString(R.string.player_rate_limit_error)
                    else -> com.listenai.service.tts.TTSErrorText.resolve(context, e) ?: context.getString(R.string.player_synthesis_failed)
                }
                playerState = PlayerState.Error(errorMessage, article)
                ttsNotificationService.showArticleTTSFailed(
                    articleId = article.id,
                    articleTitle = article.title ?: context.getString(R.string.player_article_fallback),
                    reason = errorMessage
                )
            }
        }
    }

    // The user came back to an article whose read kept going after they left: show its progress, play the latest preview at once,
    // and play the finished audio when it is done. This screen now handles the end of that read.
    fun attachToRunningSynthesis(article: Article, running: SynthesisEntry) {
        // A preview of this article may still be the audio playing (the user left while it played): later previews continue it.
        val playing = playbackService.playbackState.value
        hasStartedPreviewPlayback = playing.playerMode == PlayerMode.PREVIEW && playing.articleId == article.id
        running.owner = screenLeft
        val first = running.progress.value
        playerState = PlayerState.Synthesizing(article, first?.overallProgress ?: 0f, first)
        synthesisJob.launch(synthesisScope) { isCurrent ->
            var handled: String? = null
            val mirror = launch {
                running.progress.collect { p ->
                    if (p == null || !isCurrent()) return@collect
                    synthesisProgress = p.overallProgress
                    playerState = PlayerState.Synthesizing(article, p.overallProgress, p)
                    val url = p.previewUrl
                    if (url != null && url != handled) { handled = url; handlePreview(article, url, p.previewDurationSec, isCurrent) }
                }
            }
            running.done.await()
            mirror.cancel()
            if (!isCurrent() || running.owner !== screenLeft) return@launch
            val fresh = articleRepository.getArticleById(article.id)
            val path = fresh?.audioFileUrl
            if (!running.success || fresh == null || path == null) {
                val err = running.error
                if (err != null) showSynthesisError(article, err) else playerState = PlayerState.Ready(fresh ?: article)
                return@launch
            }
            wordTimingsAudioPath = path
            withContext(Dispatchers.Main) {
                val now = playbackService.playbackState.value
                if (hasStartedPreviewPlayback && now.playerMode == PlayerMode.PREVIEW && now.articleId == fresh.id) {
                    playbackService.swapToFullAudio(path)
                } else {
                    playbackService.play(fresh, path, PlayerMode.FULL, null)
                }
                playerState = PlayerState.Playing(fresh)
            }
        }
    }

    // Function to start synthesis and play
    fun startSynthesisAndPlay(article: Article) {
        android.util.Log.d("PlayerScreen", "startSynthesisAndPlay: articleId=${article.id}, hasAudio=${article.audioFileUrl != null}, textLength=${article.rawText.length}")

        // The read of this article is already going (the user left and came back): join it instead of starting it twice.
        val running = BackgroundSynthesis.active(article.id)
        if (running != null && article.audioFileUrl == null) {
            askForNotificationsOnce()
            attachToRunningSynthesis(article, running)
            return
        }

        // Reset preview tracking
        hasStartedPreviewPlayback = false
        synthesisJob.cancel()
        askForNotificationsOnce()

        // Check if audio already exists
        if (article.audioFileUrl != null) {
            android.util.Log.d("PlayerScreen", "Playing existing audio: ${article.audioFileUrl}")
            wordTimingsAudioPath = article.audioFileUrl
            playbackService.play(article, article.audioFileUrl, PlayerMode.FULL, null)
            playerState = PlayerState.Playing(article)
            return
        }

        // Check if there's text to synthesize
        if (article.rawText.isBlank()) {
            android.util.Log.e("PlayerScreen", "No text to synthesize")
            playerState = PlayerState.Error(context.getString(R.string.player_no_text_content), article)
            return
        }

        // Start synthesis
        switchedToOffline = false
        playerState = PlayerState.Synthesizing(article, 0f)

        // Tracked process-wide so the read survives leaving the screen (see BackgroundSynthesis).
        val entry = BackgroundSynthesis.begin(article.id)
        entry.owner = screenLeft
        entry.job = synthesisJob.launch(synthesisScope) { isCurrent ->
            try {
                // Articles imported before language detection were all stamped "en"; re-check once
                // so a Spanish PDF from last month is read in Spanish, not mangled by an English voice.
                // A language the user picked for this document is never overwritten by detection.
                val chosen = languagePrefs.override(article.id)
                val detected = if (com.listenai.service.tts.LanguageChoice.shouldRedetect(chosen)) {
                    com.listenai.service.LanguageDetector.detectOrNull(article.rawText)
                } else null
                if (detected != null && detected != article.language) articleRepository.updateLanguage(article.id, detected)
                val language = com.listenai.service.tts.LanguageChoice.resolve(chosen, detected, article.language)

                // Use currently selected voice or fall back to first available
                val voice = selectedVoice ?: article.selectedVoiceId?.let { voiceId ->
                    availableVoices.find { it.id == voiceId }
                } ?: availableVoices.firstOrNull()

                if (voice == null) {
                    android.util.Log.e("PlayerScreen", "No voice available")
                    playerState = PlayerState.Error(context.getString(R.string.player_no_voice_available), article)
                    return@launch
                }

                android.util.Log.d("PlayerScreen", "Using voice: ${voice.name} (${voice.kokoroVoiceId ?: voice.providerVoiceId})")

                // Keeps the process (and its network) alive while the screen is off or the app is in the background.
                SynthesisForegroundGuard.acquire(context)
                val result = try { ttsCoordinator.synthesize(
                    text = article.rawText,
                    voice = voice,
                    language = language,
                    onProgress = { progress ->
                      entry.publish(progress)
                      if (isCurrent()) {
                        // Update UI state (called from IO dispatcher, but Compose state is thread-safe)
                        synthesisProgress = progress.overallProgress
                        playerState = PlayerState.Synthesizing(article, progress.overallProgress, progress)

                        // Part of the audio is ready: start playing it now (or move the playing preview on to the longer one).
                        val previewUrl = progress.previewUrl
                        if (progress.hasPreviewReady && previewUrl != null) handlePreview(article, previewUrl, progress.previewDurationSec, isCurrent)
                      }
                    }
                ) } finally { SynthesisForegroundGuard.release(context) }

                // A newer synthesis (another voice or language) has replaced this one: its audio is for the wrong
                // voice or language, so it must not be saved, played or shown.
                if (!isCurrent()) {
                    runCatching { result.audioFile.delete() }
                    return@launch
                }

                // Full audio synthesis complete
                val audioFile = result.audioFile
                val durationMs = (result.duration * 1000).toLong()
                wordTimingsAudioPath = audioFile.absolutePath

                android.util.Log.d("PlayerScreen", "Synthesis complete: file=${audioFile.absolutePath}, duration=$durationMs ms")

                // Update article with audio URL and voice ID. Use article.id
                // (the local parameter) NOT articleId (the outer navigation
                // arg) — when auto-advance loads a different chapter,
                // articleId still points at the original chapter and writing
                // to it would corrupt that chapter's cached audio path.
                articleRepository.updateSynthesisStatus(
                    id = article.id,
                    status = "completed",
                    audioUrl = audioFile.absolutePath,
                    duration = durationMs,
                    voiceId = voice.id
                )
                entry.success = true

                // Show notification that TTS is complete
                val durationFormatted = formatDuration(durationMs, context)
                ttsNotificationService.showArticleTTSComplete(
                    articleId = article.id,
                    articleTitle = article.title ?: context.getString(R.string.player_article_fallback),
                    durationFormatted = durationFormatted
                )

                // Start playback on main thread (ExoPlayer requirement)
                withContext(Dispatchers.Main) {
                    // Another screen has joined this read (the user came back): it plays the result.
                    if (entry.owner !== screenLeft) return@withContext
                    // The user may have left the screen while the preview played and started something else:
                    // the finished audio is saved, but it must not take over the player.
                    val nowPlaying = playbackService.playbackState.value
                    if (screenLeft.get() && nowPlaying.articleId != null && nowPlaying.articleId != article.id && nowPlaying.status != AudioPlaybackStatus.IDLE) {
                        return@withContext
                    }
                    // Left on purpose and nothing of this article playing: the audio is saved and a notification says so; do not start it.
                    if (screenLeft.get() && !(nowPlaying.playerMode == PlayerMode.PREVIEW && nowPlaying.articleId == article.id)) {
                        return@withContext
                    }
                    // If we were playing preview, seamlessly swap to full audio
                    if (hasStartedPreviewPlayback && nowPlaying.playerMode == PlayerMode.PREVIEW) {
                        android.util.Log.d("PlayerScreen", "Swapping from preview to full audio")
                        playbackService.swapToFullAudio(audioFile.absolutePath)
                    } else {
                        // Start full playback (wasn't playing preview)
                        android.util.Log.d("PlayerScreen", "Starting full audio playback")
                        playbackService.play(article, audioFile.absolutePath, PlayerMode.FULL, null)
                    }
                    playerState = PlayerState.Playing(article)
                }

            } catch (e: kotlinx.coroutines.CancellationException) {
                // Structured-concurrency cancellation (e.g. user navigated
                // away, LeftCompositionCancellationException) — not a real
                // failure. Must rethrow so coroutine cancellation still
                // propagates; swallowing it here would leak the job.
                throw e
            } catch (e: Exception) {
                android.util.Log.e("PlayerScreen", "Synthesis failed", e)
                entry.error = e
                // Another screen has joined this read: it shows the error.
                if (!isCurrent() || entry.owner !== screenLeft) return@launch
                showSynthesisError(article, e)
            } finally {
                BackgroundSynthesis.finish(entry)
            }
        }
    }

    // Auto-start synthesis for chapters loaded by the auto-advance flow.
    // When chapter N+1 was queued by the COMPLETED-state observer above,
    // `pendingAutoStartId` was set. Once the article-loading LaunchedEffect
    // transitions PlayerState to Ready for that id, kick off synthesis so
    // playback continues seamlessly (no user tap required). Cleared after
    // firing so we don't re-trigger if the screen recomposes.
    LaunchedEffect(playerState) {
        val state = playerState
        val targetId = pendingAutoStartId
        if (targetId != null && state is PlayerState.Ready && state.article.id == targetId) {
            android.util.Log.i(
                "PlayerScreen",
                "Auto-advance: PlayerState.Ready reached for queued chapter, starting synthesis id=$targetId"
            )
            pendingAutoStartId = null
            startSynthesisAndPlay(state.article)
        }
    }

    // Function to regenerate audio with new voice - defined here so it's accessible from error handling
    fun regenerateWithVoice(voice: VoicePreset, article: Article, forceOnDevice: Boolean = false) {
        selectedVoice = voice
        showVoicePicker = false

        // Stop current playback
        playbackService.stop()

        // Reset preview tracking for regeneration
        hasStartedPreviewPlayback = false

        // Clear existing audio URL and update voice ID immediately
        val entry = BackgroundSynthesis.begin(article.id)
        entry.owner = screenLeft
        entry.job = synthesisJob.launch(synthesisScope) { isCurrent ->
            // Update voiceId immediately so "Try Again" uses correct voice
            articleRepository.updateSynthesisStatus(
                id = article.id,
                status = "pending",
                audioUrl = null,
                duration = 0L,
                voiceId = voice.id
            )

            // Start fresh synthesis with new voice. Don't reset
            // switchedToOffline when this call IS the offline switch
            // (forceOnDevice=true) — it was just set true by the caller
            // and this new Synthesizing state is the on-device attempt
            // the CTA should stay hidden for.
            if (!forceOnDevice) switchedToOffline = false
            playerState = PlayerState.Synthesizing(article, 0f)

            try {
                android.util.Log.d("PlayerScreen", "Regenerating with voice: ${voice.name}")

                SynthesisForegroundGuard.acquire(context)
                val result = try { ttsCoordinator.synthesize(
                    text = article.rawText,
                    voice = voice,
                    forceOnDevice = forceOnDevice,
                    // The reading language of this document (the user's pick first), also for the forced offline read: it keeps a non-English read off the English-only model.
                    language = com.listenai.service.tts.LanguageChoice.resolve(languagePrefs.override(article.id), null, article.language),
                    onProgress = { progress ->
                      entry.publish(progress)
                      if (isCurrent()) {
                        // Update UI state (called from IO dispatcher, but Compose state is thread-safe)
                        synthesisProgress = progress.overallProgress
                        playerState = PlayerState.Synthesizing(article, progress.overallProgress, progress)

                        val previewUrl = progress.previewUrl
                        if (progress.hasPreviewReady && previewUrl != null) handlePreview(article, previewUrl, progress.previewDurationSec, isCurrent)
                      }
                    }
                ) } finally { SynthesisForegroundGuard.release(context) }

                if (!isCurrent()) {
                    runCatching { result.audioFile.delete() }
                    return@launch
                }

                val audioFile = result.audioFile
                val durationMs = (result.duration * 1000).toLong()
                wordTimingsAudioPath = audioFile.absolutePath

                // Update article with new audio URL
                articleRepository.updateSynthesisStatus(
                    id = article.id,
                    status = "completed",
                    audioUrl = audioFile.absolutePath,
                    duration = durationMs,
                    voiceId = voice.id
                )
                entry.success = true

                // Show notification that TTS is complete
                val durationFormatted = formatDuration(durationMs, context)
                ttsNotificationService.showArticleTTSComplete(
                    articleId = article.id,
                    articleTitle = article.title ?: context.getString(R.string.player_article_fallback),
                    durationFormatted = durationFormatted
                )

                // Start playback on main thread (ExoPlayer requirement)
                withContext(Dispatchers.Main) {
                    if (entry.owner !== screenLeft) return@withContext
                    // If we were playing preview, seamlessly swap to full audio
                    val currentPlaybackState = playbackService.playbackState.value
                    if (screenLeft.get() && currentPlaybackState.articleId != null && currentPlaybackState.articleId != article.id &&
                        currentPlaybackState.status != AudioPlaybackStatus.IDLE) {
                        return@withContext
                    }
                    if (screenLeft.get() && !(currentPlaybackState.playerMode == PlayerMode.PREVIEW && currentPlaybackState.articleId == article.id)) {
                        return@withContext
                    }
                    if (hasStartedPreviewPlayback && currentPlaybackState.playerMode == PlayerMode.PREVIEW) {
                        android.util.Log.d("PlayerScreen", "Swapping from preview to full audio (regeneration)")
                        playbackService.swapToFullAudio(audioFile.absolutePath)
                    } else {
                        // Start full playback
                        playbackService.play(article, audioFile.absolutePath, PlayerMode.FULL, null)
                    }
                    playerState = PlayerState.Playing(article)
                }

            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.e("PlayerScreen", "Regeneration failed", e)
                entry.error = e
                if (!isCurrent() || entry.owner !== screenLeft) return@launch
                val unavailable = e as? TTSError.SpeechUnavailable
                val errorMessage = unavailable?.let { com.listenai.service.tts.SpeechUnavailableText.resolve(context, it) }
                    ?: com.listenai.service.tts.TTSErrorText.resolve(context, e) ?: context.getString(R.string.player_regeneration_failed)
                playerState = PlayerState.Error(
                    errorMessage, article, unavailable?.installVoiceLanguage, unavailable?.installEngine == true,
                    freeLimit = unavailable?.kind == TTSError.SpeechUnavailable.Kind.FREE_LIMIT,
                    busy = unavailable?.kind == TTSError.SpeechUnavailable.Kind.CLOUD_BUSY,
                )
                ttsNotificationService.showArticleTTSFailed(
                    articleId = article.id,
                    articleTitle = article.title ?: context.getString(R.string.player_article_fallback),
                    reason = errorMessage
                )
            } finally {
                BackgroundSynthesis.finish(entry)
            }
        }
    }

    // The user picked a reading language for this document (null = automatic). Audio already made was spoken in the
    // wrong language, so it is dropped; if the user was listening, read it again in the new language.
    fun onLanguageSelected(article: Article, code: String?) {
        // The chip is also shown while audio is being made: that synthesis is for the old language, stop it first.
        // Listening or waiting for audio both mean "read it again in the new language".
        val wasActive = playerState is PlayerState.Playing || playerState is PlayerState.Synthesizing
        synthesisJob.cancel()
        BackgroundSynthesis.cancel(article.id)
        selectionJob.launch(scope) { _ ->
            playbackService.stop()
            val updated = com.listenai.service.tts.LanguageOverrideAction.apply(
                articleRepository, languagePrefs, article, code,
                deleteAudio = { com.listenai.service.tts.SynthesizedAudioFiles.deleteIfOurs(it, context.cacheDir) },
            )
            languageOverride = code
            val voice = selectedVoice
            if (wasActive && voice != null) regenerateWithVoice(voice, updated) else playerState = PlayerState.Ready(updated)
        }
    }

    // The user picked a system voice for this language (null = best available). Same effect as a language change:
    // audio made with the old voice is dropped, and playback restarts if the user was listening.
    fun onSystemVoicePicked(article: Article, voiceName: String?) {
        val wasActive = playerState is PlayerState.Playing || playerState is PlayerState.Synthesizing
        synthesisJob.cancel()
        BackgroundSynthesis.cancel(article.id)
        selectionJob.launch(scope) { _ ->
            playbackService.stop()
            languagePrefs.setPreferredVoice(readingLanguage, voiceName)
            preferredSystemVoice = voiceName
            // "Automatic" (null) clears a ReadAloud pick too; a phone voice replaces it (the prefs hold one choice per language).
            if (voiceName == null) languagePrefs.setPreferredCloudVoice(readingLanguage, null)
            preferredCloudVoice = languagePrefs.preferredCloudVoice(readingLanguage)
            articleRepository.updateSynthesisStatus(article.id, "pending", null, 0L, article.selectedVoiceId)
            article.audioFileUrl?.let { com.listenai.service.tts.SynthesizedAudioFiles.deleteIfOurs(it, context.cacheDir) }
            val updated = article.copy(audioFileUrl = null)
            val voice = selectedVoice
            if (wasActive && voice != null) regenerateWithVoice(voice, updated) else playerState = PlayerState.Ready(updated)
        }
    }

    // The user picked one of the ReadAloud voices for this language. Same effect as picking a phone voice: audio made with the old
    // voice is dropped, and playback restarts if the user was listening.
    fun onCloudVoicePicked(article: Article, voiceId: String) {
        val wasActive = playerState is PlayerState.Playing || playerState is PlayerState.Synthesizing
        synthesisJob.cancel()
        BackgroundSynthesis.cancel(article.id)
        selectionJob.launch(scope) { _ ->
            playbackService.stop()
            languagePrefs.setPreferredCloudVoice(readingLanguage, voiceId)
            preferredCloudVoice = voiceId
            preferredSystemVoice = languagePrefs.preferredVoice(readingLanguage)
            articleRepository.updateSynthesisStatus(article.id, "pending", null, 0L, article.selectedVoiceId)
            article.audioFileUrl?.let { com.listenai.service.tts.SynthesizedAudioFiles.deleteIfOurs(it, context.cacheDir) }
            val updated = article.copy(audioFileUrl = null)
            val voice = selectedVoice
            if (wasActive && voice != null) regenerateWithVoice(voice, updated) else playerState = PlayerState.Ready(updated)
        }
    }

    // Back from installing voice data: look again, and read the article if the voice is there now.
    var resumeTick by remember { mutableIntStateOf(0) }
    val lifecycleOwner = androidx.compose.ui.platform.LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) resumeTick++
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(resumeTick) {
        val st = playerState as? PlayerState.Error ?: return@LaunchedEffect
        val language = st.installVoiceLanguage ?: return@LaunchedEffect
        val article = st.article ?: return@LaunchedEffect
        val system = com.listenai.service.tts.chain.TtsChainProvider.get(context).system
        val state = withContext(Dispatchers.IO) { system.refresh(); system.voiceState(language) }
        if (state == com.listenai.service.tts.chain.LanguageVoiceState.USABLE) {
            speakableLanguages = withContext(Dispatchers.IO) { system.supportedLanguages() }
            startSynthesisAndPlay(article)
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.player_back)
                        )
                    }
                },
                actions = {
                    // Voice picker
                    IconButton(onClick = { showVoicePicker = true }) {
                        Icon(Icons.Default.RecordVoiceOver, contentDescription = stringResource(R.string.player_change_voice))
                    }
                    // More options
                    IconButton(onClick = { showMoreOptions = true }) {
                        Icon(Icons.Default.MoreVert, contentDescription = stringResource(R.string.player_more_options))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface
                )
            )
        },
        bottomBar = {
            currentArticle?.let { article ->
                // While the rest is still being made, a preview of this article is the audio the user is listening to: the
                // controls work on it (pause, seek inside it) instead of showing an hourglass.
                val previewActive = playbackState.playerMode == PlayerMode.PREVIEW && playbackState.articleId == article.id
                PlayerBar(
                    isPlaying = playbackState.status == AudioPlaybackStatus.PLAYING,
                    isSynthesizing = playerState is PlayerState.Synthesizing && !previewActive,
                    synthesisProgress = synthesisProgress,
                    progress = playbackState.progress,
                    currentTime = playbackState.currentTime,
                    totalDuration = playbackState.duration,
                    speed = playbackState.speed,
                    selectedVoice = selectedVoice,
                    playerMode = playbackState.playerMode,
                    previewDuration = playbackState.previewDuration,
                    isAwaitingFullAudio = playbackState.isAwaitingFullAudio,
                    onPlayPause = {
                        when (playerState) {
                            is PlayerState.Ready -> {
                                startSynthesisAndPlay(article)
                            }
                            is PlayerState.Playing -> {
                                playbackService.togglePlayPause()
                            }
                            is PlayerState.Synthesizing -> {
                                if (previewActive) playbackService.togglePlayPause()
                            }
                            else -> { }
                        }
                    },
                    onSeek = { progress ->
                        val seekPosition = progress * playbackState.duration
                        playbackService.seekTo(seekPosition)
                    },
                    skipIntervalSeconds = skipInterval,
                    onSkipBackward = { playbackService.seekBackward(skipInterval.toDouble()) },
                    onSkipForward = { playbackService.seekForward(skipInterval.toDouble()) },
                    onSpeedChange = { newSpeed -> playbackService.setSpeed(newSpeed) },
                    onVoiceChange = { showVoicePicker = true }
                )
            }
        }
    ) { padding ->
        // Check if audio has been generated
        val hasGeneratedAudio = currentArticle?.audioFileUrl != null

        // Voice Picker Bottom Sheet
        if (showVoicePicker) {
            VoicePickerBottomSheet(
                voices = availableVoices,
                selectedVoice = selectedVoice,
                hasGeneratedAudio = hasGeneratedAudio,
                onVoiceSelected = { voice ->
                    if (voice.id != selectedVoice?.id) FirebaseAnalyticsHelper.logVoiceChanged(voice, regenerate = false)
                    selectedVoice = voice
                    showVoicePicker = false
                },
                onRegenerateWithVoice = { voice ->
                    FirebaseAnalyticsHelper.logVoiceChanged(voice, regenerate = true)
                    currentArticle?.let { article ->
                        regenerateWithVoice(voice, article)
                    }
                },
                onNavigateToVoiceCloning = {
                    showVoicePicker = false
                    onNavigateToVoiceCloning()
                },
                onDismiss = { showVoicePicker = false }
            )
        }

        // More Options Bottom Sheet
        if (showMoreOptions && currentArticle != null) {
            MoreOptionsSheet(
                article = currentArticle,
                selectedVoice = selectedVoice,
                hasAudio = hasGeneratedAudio,
                sleepTimerRemaining = playbackState.sleepTimerRemaining,
                bookmarkCount = bookmarks.size,
                canBookmark = playbackState.duration > 0,
                followAlong = followAlong,
                onToggleFollowAlong = { followAlong = !followAlong },
                onAddBookmark = {
                    scope.launch {
                        bookmarkDao.insert(
                            Bookmark(
                                id = UUID.randomUUID().toString(),
                                articleId = currentArticle.id,
                                positionSeconds = playbackState.currentTime,
                                createdAt = System.currentTimeMillis()
                            )
                        )
                        Toast.makeText(
                            context,
                            context.getString(R.string.bookmarks_added, formatBookmarkTime(playbackState.currentTime)),
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                    showMoreOptions = false
                },
                onShowBookmarks = {
                    showBookmarks = true
                    showMoreOptions = false
                },
                onAddToQueue = {
                    if (!queueManager.contains(currentArticle.id)) {
                        queueManager.addToQueue(currentArticle)
                        FirebaseAnalyticsHelper.logFeature(
                            FeatureEvents.QUEUE_ADDED, mapOf("queue_size" to queueManager.queue.value.size.toString())
                        )
                    }
                    Toast.makeText(context, context.getString(R.string.player_added_to_queue), Toast.LENGTH_SHORT).show()
                    showMoreOptions = false
                },
                onMarkAsFinished = {
                    scope.launch {
                        articleRepository.updatePlaybackProgress(
                            id = currentArticle.id,
                            listenedDuration = (playbackState.duration * 1000).toLong(),
                            lastPosition = (playbackState.duration * 1000).toLong(),
                            isCompleted = true
                        )
                        Toast.makeText(context, context.getString(R.string.player_marked_finished), Toast.LENGTH_SHORT).show()
                    }
                    showMoreOptions = false
                },
                onToggleFavorite = {
                    scope.launch {
                        articleRepository.toggleFavorite(currentArticle)
                        // Refresh article state
                        val updatedArticle = articleRepository.getArticleById(currentArticle.id)
                        if (updatedArticle != null) {
                            playerState = when (playerState) {
                                is PlayerState.Ready -> PlayerState.Ready(updatedArticle)
                                is PlayerState.Playing -> PlayerState.Playing(updatedArticle)
                                is PlayerState.Synthesizing -> PlayerState.Synthesizing(updatedArticle, synthesisProgress)
                                else -> playerState
                            }
                        }
                        val message = if (currentArticle.isFavorite) context.getString(R.string.player_removed_from_favorites) else context.getString(R.string.player_added_to_favorites)
                        Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
                    }
                    showMoreOptions = false
                },
                onSleepTimer = {
                    showSleepTimerPicker = true
                    showMoreOptions = false
                },
                onExportAudio = {
                    currentArticle.audioFileUrl?.let { audioPath ->
                        try {
                            val audioFile = File(audioPath)
                            if (audioFile.exists()) {
                                val uri = FileProvider.getUriForFile(
                                    context,
                                    "${context.packageName}.fileprovider",
                                    audioFile
                                )
                                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                                    type = "audio/mpeg"
                                    putExtra(Intent.EXTRA_STREAM, uri)
                                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                }
                                context.startActivity(Intent.createChooser(shareIntent, context.getString(R.string.player_export_audio)))
                            } else {
                                Toast.makeText(context, context.getString(R.string.player_audio_not_found), Toast.LENGTH_SHORT).show()
                            }
                        } catch (e: Exception) {
                            Toast.makeText(context, context.getString(R.string.player_export_failed, e.message ?: ""), Toast.LENGTH_SHORT).show()
                        }
                    }
                    showMoreOptions = false
                },
                onDeleteArticle = {
                    scope.launch {
                        articleRepository.deleteArticleById(currentArticle.id)
                        bookmarkDao.deleteForArticle(currentArticle.id)
                        playbackService.stop()
                        onNavigateBack()
                    }
                },
                onDismiss = { showMoreOptions = false }
            )
        }

        if (showBookmarks) {
            BookmarksSheet(
                bookmarks = bookmarks,
                onJumpTo = { playbackService.seekTo(it.positionSeconds); showBookmarks = false },
                onDelete = { b -> scope.launch { bookmarkDao.delete(b.id) } },
                onDismiss = { showBookmarks = false }
            )
        }

        // Sleep Timer Picker
        if (showSleepTimerPicker) {
            SleepTimerPickerDialog(
                currentTimerRemaining = playbackState.sleepTimerRemaining,
                stopAtEndOfArticle = playbackState.stopAtEndOfArticle,
                onTimerSet = { minutes ->
                    val message = if (minutes == SLEEP_TIMER_END_OF_CHAPTER) {
                        playbackService.setSleepAtEndOfArticle()
                        context.getString(R.string.more_options_timer_active, context.getString(R.string.sleep_timer_end_of_chapter))
                    } else {
                        playbackService.setSleepTimer(minutes)
                        if (minutes > 0) context.getString(R.string.player_sleep_timer_set, minutes) else context.getString(R.string.player_sleep_timer_cancelled)
                    }
                    Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
                    showSleepTimerPicker = false
                },
                onDismiss = { showSleepTimerPicker = false }
            )
        }

        when (val state = playerState) {
            is PlayerState.Loading -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    contentAlignment = Alignment.Center
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(
                            text = "⏳",
                            style = MaterialTheme.typography.displayLarge
                        )
                        Spacer(modifier = Modifier.height(16.dp))
                        Text(
                            text = stringResource(R.string.player_loading_article),
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }

            is PlayerState.Error -> {
                if (state.freeLimit && state.article != null) {
                    // Bought Pro (or restored it) while this message is up: read again with the ReadAloud voice.
                    val revenueCatManager = remember { com.listenai.service.billing.RevenueCatManager.getInstance() }
                    val isPremiumNow by revenueCatManager.isPremium.collectAsState()
                    if (isPremiumNow) {
                        LaunchedEffect(Unit) {
                            com.listenai.service.tts.chain.TtsChainProvider.get(context).inApp.resetCooldowns()
                            playerState = PlayerState.Synthesizing(state.article, 0f)
                            startSynthesisAndPlay(state.article)
                        }
                    }
                }
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    contentAlignment = Alignment.Center
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.padding(24.dp)
                    ) {
                        Icon(
                            Icons.Default.Error,
                            contentDescription = null,
                            modifier = Modifier.size(64.dp),
                            tint = MaterialTheme.colorScheme.error
                        )
                        Spacer(modifier = Modifier.height(16.dp))
                        // The free limit and a busy ReadAloud voice are not "something went wrong": the message says what happened.
                        if (!state.freeLimit && !state.busy) {
                            Text(
                                text = stringResource(R.string.player_something_went_wrong),
                                style = MaterialTheme.typography.headlineSmall
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                        }
                        Text(
                            text = state.message,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        if (state.installVoiceLanguage != null || state.installEngine) {
                            Spacer(modifier = Modifier.height(16.dp))
                            Button(onClick = {
                                // Voice data: the engine's installer, else the system text-to-speech settings, else Settings.
                                // No engine: Speech Services by Google in the store. On return the screen re-checks (see ON_RESUME).
                                com.listenai.service.tts.TtsInstall.open(context, state.installEngine)
                            }) {
                                Text(stringResource(if (state.installEngine) R.string.player_install_tts_engine else R.string.player_install_voice_data))
                            }
                        }
                        // No voice for this language: the other way out is to read the document in a language the phone can speak.
                        if (state.installVoiceLanguage != null && state.article != null) {
                            LanguageChip(
                                article = state.article,
                                override = languageOverride,
                                speakable = speakableLanguages,
                                onOpen = { languageMenuOpened = true },
                                onSelect = { code -> onLanguageSelected(state.article, code) },
                            )
                        }
                        Spacer(modifier = Modifier.height(24.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                            OutlinedButton(onClick = onNavigateBack) {
                                Text(stringResource(R.string.player_go_back))
                            }
                            // Free limit: retrying cannot help today, so the second action is Upgrade (the paywall; no weekly plan).
                            if (state.freeLimit) Button(
                                onClick = onUpgrade,
                                colors = ButtonDefaults.buttonColors(containerColor = Blue)
                            ) {
                                Text(stringResource(R.string.quota_upgrade_to_pro))
                            } else Button(
                                onClick = {
                                    // Retry - force regeneration with current voice
                                    if (state.article != null && selectedVoice != null) {
                                        // Use regenerateWithVoice to ensure fresh synthesis
                                        regenerateWithVoice(selectedVoice!!, state.article)
                                    } else if (state.article != null) {
                                        // Fallback to startSynthesisAndPlay, but clear audio first
                                        scope.launch {
                                            articleRepository.updateSynthesisStatus(
                                                id = state.article.id,
                                                status = "pending",
                                                audioUrl = null,
                                                duration = 0L,
                                                voiceId = selectedVoice?.id
                                            )
                                            // Reload article to get updated state
                                            val freshArticle = articleRepository.getArticleById(state.article.id)
                                            if (freshArticle != null) {
                                                startSynthesisAndPlay(freshArticle)
                                            }
                                        }
                                    } else {
                                        playerState = PlayerState.Loading
                                    }
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = Blue)
                            ) {
                                Text(stringResource(R.string.player_try_again))
                            }
                        }
                    }
                }
            }

            is PlayerState.QuotaExceeded -> {
                // Auto-retry if user becomes premium (e.g. just purchased)
                val revenueCatManager = remember { com.listenai.service.billing.RevenueCatManager.getInstance() }
                val isPremiumNow by revenueCatManager.isPremium.collectAsState()
                val hasTriggeredRetry = remember { mutableStateOf(false) }
                if (isPremiumNow && !hasTriggeredRetry.value) {
                    hasTriggeredRetry.value = true
                    LaunchedEffect(Unit) {
                        playerState = PlayerState.Synthesizing(state.article, 0f)
                        startSynthesisAndPlay(state.article)
                    }
                }

                QuotaExceededContent(
                    remaining = state.remaining,
                    required = state.required,
                    onUpgrade = onUpgrade,
                    onGoBack = onNavigateBack,
                    modifier = Modifier.padding(padding)
                )
            }

            is PlayerState.RateLimited -> {
                val revenueCatManager = remember { com.listenai.service.billing.RevenueCatManager.getInstance() }
                val isPremiumNow by revenueCatManager.isPremium.collectAsState()

                RateLimitedContent(
                    retryAfterSeconds = state.retryAfterSeconds,
                    isPremium = isPremiumNow,
                    onUpgrade = onUpgrade,
                    onRetry = {
                        scope.launch {
                            playerState = PlayerState.Synthesizing(state.article, 0f)
                            startSynthesisAndPlay(state.article)
                        }
                    },
                    onGoBack = onNavigateBack,
                    modifier = Modifier.padding(padding)
                )
            }

            is PlayerState.Ready, is PlayerState.Synthesizing, is PlayerState.Playing -> {
                val article = currentArticle!!

                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding)
                ) {
                    // Synthesis banner if synthesizing
                    if (state is PlayerState.Synthesizing) {
                        SynthesisBanner(
                            progress = state.progress,
                            detail = state.detail,
                            showOfflineCta = !switchedToOffline,
                            onUseOffline = {
                                switchedToOffline = true
                                selectedVoice?.let { regenerateWithVoice(it, article, forceOnDevice = true) }
                            },
                        )
                    }

                    // Scrollable article content
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(scrollState)
                            .padding(horizontal = 16.dp)
                    ) {
                        Spacer(modifier = Modifier.height(16.dp))

                        // Article header
                        ArticleHeader(article = article)

                        LanguageChip(
                            article = article,
                            override = languageOverride,
                            speakable = speakableLanguages,
                            onOpen = { languageMenuOpened = true },
                            onSelect = { code -> onLanguageSelected(article, code) },
                        )

                        if (readingLanguage != "en" && (systemVoices.isNotEmpty() || cloudVoices.isNotEmpty())) {
                            SystemVoiceRow(
                                language = readingLanguage,
                                voices = systemVoices,
                                cloudVoices = cloudVoices,
                                selectedCloudId = cloudVoices.firstOrNull { it.id == preferredCloudVoice }?.id,
                                selectedName = systemVoices.firstOrNull { it.name == preferredSystemVoice }?.name,
                                onPick = { name -> onSystemVoicePicked(article, name) },
                                onPickCloud = { id -> onCloudVoicePicked(article, id) },
                            )
                        }

                        Divider(
                            modifier = Modifier.padding(vertical = 16.dp),
                            color = MaterialTheme.colorScheme.outlineVariant
                        )

                        // Article body text with highlighting
                        // Calculate current highlight index based on playback progress
                        // Weighted per rendered block so the index matches FormattedTextView's highlight/tap index.
                        val paragraphs = remember(article.rawText) {
                            com.listenai.ui.components.blockTexts(article.rawText)
                        }

                        val isPlaying = playbackState.status == AudioPlaybackStatus.PLAYING ||
                                        playbackState.status == AudioPlaybackStatus.PAUSED
                        val currentHighlightIndex = if (isPlaying && playbackState.articleId == article.id) {
                            // In preview mode, always highlight first paragraph
                            if (playbackState.playerMode == PlayerMode.PREVIEW) {
                                0
                            } else {
                                calculateHighlightIndex(
                                    currentTime = playbackState.currentTime,
                                    totalDuration = playbackState.duration,
                                    paragraphs = paragraphs
                                )
                            }
                        } else {
                            null
                        }

                        val wordTimings = remember(wordTimingsAudioPath) {
                            wordTimingsAudioPath?.let { com.listenai.service.tts.WordTimings.load(it) }
                        }
                        val activeWordIndex = if (isPlaying && playbackState.articleId == article.id &&
                            playbackState.playerMode != PlayerMode.PREVIEW) {
                            wordTimings?.indexAt(playbackState.currentTime)
                        } else null
                        ArticleContent(
                            text = article.rawText,
                            wordTimings = wordTimings,
                            activeWordIndex = activeWordIndex,
                            currentHighlightIndex = currentHighlightIndex,
                            scrollState = scrollState,
                            scope = scope,
                            followAlong = followAlong && playbackState.status == AudioPlaybackStatus.PLAYING,
                            // Tap a paragraph to listen from there; ignored while audio is still being made.
                            onParagraphClick = if (playerState is PlayerState.Playing &&
                                playbackState.articleId == article.id &&
                                playbackState.playerMode == PlayerMode.FULL) {
                                { index: Int ->
                                    val start = paragraphStartSeconds(index, paragraphs, playbackState.duration)
                                    if (start != null) playbackService.seekTo(start)
                                }
                            } else null
                        )

                        // Bottom padding for player bar
                        Spacer(modifier = Modifier.height(120.dp))
                    }
                }
            }
        }
    }
}

/**
 * For non-English articles: one tap to tell us the user wants a natural voice for this language.
 * Remembered per language so it turns into a thank-you instead of asking again.
 */
@Composable
private fun VoiceRequestPrompt(language: String?) {
    val lang = language?.substringBefore('-')?.lowercase()
    if (lang.isNullOrBlank() || lang == "en") return
    val name = com.listenai.service.LanguageDetector.displayName(lang) ?: return
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("voice_requests", android.content.Context.MODE_PRIVATE) }
    var requested by remember(lang) { mutableStateOf(prefs.getBoolean(lang, false)) }
    if (requested) {
        Text(
            text = stringResource(R.string.voice_request_thanks, name),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    } else {
        androidx.compose.material3.TextButton(
            onClick = {
                prefs.edit().putBoolean(lang, true).apply()
                com.listenai.service.FirebaseAnalyticsHelper.logVoiceRequest(lang)
                requested = true
            },
            contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)
        ) {
            Text(stringResource(R.string.voice_request_cta, name))
        }
    }
}

private fun currentArticleForLanguage(state: PlayerState): Article? = when (state) {
    is PlayerState.Ready -> state.article
    is PlayerState.Synthesizing -> state.article
    is PlayerState.Playing -> state.article
    is PlayerState.Error -> state.article
    is PlayerState.QuotaExceeded -> state.article
    is PlayerState.RateLimited -> state.article
    else -> null
}

/** "Voice: Voice 1 · Spain" and a dialog listing the voices the phone has for this language. */
@Composable
private fun SystemVoiceRow(
    language: String,
    voices: List<com.listenai.service.tts.chain.SystemVoiceInfo>,
    /** The ReadAloud voices the API lists for this language (empty = none): the first is the automatic choice, and the phone's voices are the fallback. */
    cloudVoices: List<com.listenai.service.tts.chain.CloudVoice>,
    selectedCloudId: String?,
    selectedName: String?,
    onPick: (String?) -> Unit,
    onPickCloud: (String) -> Unit,
) {
    val cloudAvailable = cloudVoices.isNotEmpty()
    var open by remember { mutableStateOf(false) }
    val languageName = com.listenai.service.LanguageDetector.displayName(language) ?: language
    @Composable
    fun label(v: com.listenai.service.tts.chain.SystemVoiceInfo): String {
        val index = voices.indexOf(v) + 1
        val region = if (v.region.isBlank()) "" else java.util.Locale(v.language, v.region).getDisplayCountry(java.util.Locale.getDefault())
        val quality = stringResource(
            if (v.quality >= com.listenai.service.tts.chain.VoiceSelection.QUALITY_HIGH) R.string.lang_voice_quality_high else R.string.lang_voice_quality_standard
        )
        val parts = listOfNotNull(
            stringResource(R.string.lang_voice_numbered, index),
            region.takeIf { it.isNotBlank() },
            quality,
            if (v.networkRequired) stringResource(R.string.lang_voice_needs_internet) else null,
        )
        return parts.joinToString(" \u00b7 ")
    }
    val current = voices.firstOrNull { it.name == selectedName } ?: voices.firstOrNull()
    val automaticLabel = stringResource(if (cloudAvailable) R.string.lang_voice_cloud_beta else R.string.lang_voice_auto)
    @Composable
    fun cloudLabel(v: com.listenai.service.tts.chain.CloudVoice): String = stringResource(R.string.lang_voice_cloud_named, v.name ?: v.id)
    val pickedCloud = cloudVoices.firstOrNull { it.id == selectedCloudId }
    val currentLabel = when {
        pickedCloud != null -> cloudLabel(pickedCloud)
        selectedName == null && cloudAvailable || current == null -> automaticLabel
        else -> label(current)
    }
    androidx.compose.material3.TextButton(
        onClick = { open = true },
        contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp),
    ) {
        Text(stringResource(R.string.lang_voice_row, currentLabel))
    }
    if (open) {
        AlertDialog(
            onDismissRequest = { open = false },
            title = { Text(stringResource(R.string.lang_voice_dialog_title, languageName)) },
            text = {
                Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                    @Composable
                    fun option(text: String, selected: Boolean, onClick: () -> Unit) {
                        Row(
                            modifier = Modifier.fillMaxWidth().clickable { open = false; onClick() }.padding(vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = selected, onClick = null)
                            Spacer(modifier = Modifier.width(12.dp))
                            Text(text)
                        }
                    }
                    option(automaticLabel, selectedName == null && pickedCloud == null) { if (selectedName != null || pickedCloud != null) onPick(null) }
                    cloudVoices.forEach { v ->
                        option(cloudLabel(v), v.id == pickedCloud?.id) { if (v.id != pickedCloud?.id) onPickCloud(v.id) }
                    }
                    voices.forEach { v ->
                        option(label(v), pickedCloud == null && v.name == selectedName) { if (v.name != selectedName) onPick(v.name) }
                    }
                }
            },
            confirmButton = {
                androidx.compose.material3.TextButton(onClick = { open = false }) { Text(stringResource(R.string.cancel)) }
            },
        )
    }
}

/**
 * The reading language of this document, as a small chip. Tapping it opens a menu: Auto (what was detected) and the
 * languages this phone can speak. The choice is remembered for this document only.
 */
@Composable
private fun LanguageChip(article: Article, override: String?, speakable: Set<String>, onOpen: () -> Unit, onSelect: (String?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val detected = article.language
    fun nameOf(code: String): String = com.listenai.service.LanguageDetector.displayName(code) ?: code
    val currentName = nameOf(override ?: detected ?: com.listenai.service.LanguageDetector.DEFAULT)
    val label = if (override != null) currentName else stringResource(R.string.lang_chip_auto, currentName)
    val options = remember(speakable, detected, override) {
        com.listenai.service.tts.LanguageChoice.menuLanguages(speakable, detected, override) { nameOf(it) }
    }
    Spacer(modifier = Modifier.height(8.dp))
    Box {
        AssistChip(
            onClick = { open = true; onOpen() },
            label = { Text(stringResource(R.string.lang_chip_label, label)) },
            leadingIcon = { Icon(Icons.Default.Language, contentDescription = null, modifier = Modifier.size(18.dp)) },
        )
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.lang_chip_auto, nameOf(detected ?: com.listenai.service.LanguageDetector.DEFAULT))) },
                leadingIcon = { if (override == null) Icon(Icons.Default.Check, contentDescription = null) },
                onClick = { open = false; if (override != null) onSelect(null) },
            )
            options.forEach { code ->
                DropdownMenuItem(
                    text = { Text(nameOf(code)) },
                    leadingIcon = { if (override == code) Icon(Icons.Default.Check, contentDescription = null) },
                    onClick = { open = false; if (override != code) onSelect(code) },
                )
            }
        }
    }
}

@Composable
private fun ArticleHeader(article: Article) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // Title
        Text(
            text = article.displayTitle,
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold
        )

        // Email-specific header
        if (article.sourceType == SourceType.EMAIL) {
            EmailMetadataHeader(article)
        } else {
            // Standard metadata row
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                // Source type badge
                SourceBadge(sourceType = article.sourceType)

                // Author
                Text(
                    text = stringResource(R.string.player_by_author, article.displayAuthor),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }

        VoiceRequestPrompt(article.language)

        // Stats row
        Row(
            horizontalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            // Word count
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    Icons.Default.TextFields,
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Text(
                    text = androidx.compose.ui.res.pluralStringResource(R.plurals.player_words_count, article.wordCount, article.wordCount),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            // Duration
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    Icons.Default.Schedule,
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Text(
                    text = article.estimatedMinutes.let { minutes ->
                        if (minutes < 1) stringResource(R.string.duration_less_than_min) else stringResource(R.string.duration_min, minutes)
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            // Site name if available (for non-email sources)
            if (article.sourceType != SourceType.EMAIL) {
                article.siteName?.let { siteName ->
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            Icons.Default.Language,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Text(
                            text = siteName,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
    }
}

/**
 * Email-specific metadata display showing sender info in email format
 */
@Composable
private fun EmailMetadataHeader(article: Article) {
    val dateFormat = remember { java.text.SimpleDateFormat(
        android.text.format.DateFormat.getBestDateTimePattern(java.util.Locale.getDefault(), "yMMMdjm"),
        java.util.Locale.getDefault(),
    ) }

    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        // Source badge row
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            SourceBadge(sourceType = SourceType.EMAIL)

            // Email date if available
            article.emailDate?.let { date ->
                Text(
                    text = dateFormat.format(date),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }

        // From line - sender info
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(
                text = stringResource(R.string.player_from_label),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontWeight = FontWeight.Medium
            )

            // Sender name and email
            val unknownSender = stringResource(R.string.player_unknown_sender)
            val senderDisplay = buildString {
                append(article.author ?: unknownSender)
                article.senderEmail?.let { email ->
                    if (email != article.author) {
                        append(" <$email>")
                    }
                }
            }

            Text(
                text = senderDisplay,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun SourceBadge(sourceType: SourceType) {
    val (icon, label) = when (sourceType) {
        SourceType.WEB -> Icons.Default.Link to stringResource(R.string.source_web)
        SourceType.PDF -> Icons.Default.Description to stringResource(R.string.source_pdf)
        SourceType.EPUB -> Icons.Default.Book to stringResource(R.string.source_epub)
        SourceType.CLIPBOARD -> Icons.Default.ContentPaste to stringResource(R.string.source_clipboard)
        SourceType.FILE -> Icons.Default.Folder to stringResource(R.string.source_file)
        SourceType.MANUAL -> Icons.Default.Edit to stringResource(R.string.source_text)
        SourceType.EMAIL -> Icons.Default.Email to stringResource(R.string.source_email)
    }

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = Blue.copy(alpha = 0.1f)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                icon,
                contentDescription = null,
                modifier = Modifier.size(12.dp),
                tint = Blue
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = Blue
            )
        }
    }
}

/**
 * Calculate which paragraph should be highlighted based on playback progress.
 * Uses character count weighting so longer paragraphs get proportionally more time.
 */
internal fun calculateHighlightIndex(
    currentTime: Double,
    totalDuration: Double,
    paragraphs: List<String>
): Int? {
    if (totalDuration <= 0 || paragraphs.isEmpty()) return null

    val totalChars = paragraphs.sumOf { it.length }
    if (totalChars == 0) return null

    val progress = (currentTime / totalDuration).coerceIn(0.0, 1.0)
    // Rounded, and a paragraph only covers positions strictly before its end, so a seek to
    // paragraphStartSeconds (truncated to whole milliseconds by the player) highlights that paragraph.
    val targetCharPosition = (progress * totalChars).roundToInt()

    var cumulativeChars = 0
    for ((index, paragraph) in paragraphs.withIndex()) {
        cumulativeChars += paragraph.length
        if (cumulativeChars > targetCharPosition) {
            return index
        }
    }

    return paragraphs.lastIndex
}

/**
 * Estimated playback time (seconds) where paragraph [index] starts: the reverse of [calculateHighlightIndex],
 * using the same character weighting. Null when the index is out of range or there is nothing to weigh.
 */
internal fun paragraphStartSeconds(index: Int, paragraphs: List<String>, totalDuration: Double): Double? {
    if (totalDuration <= 0 || index !in paragraphs.indices) return null
    val totalChars = paragraphs.sumOf { it.length }
    if (totalChars == 0) return null
    val charsBefore = paragraphs.subList(0, index).sumOf { it.length }
    return charsBefore.toDouble() / totalChars * totalDuration
}

@Composable
private fun ArticleContent(
    text: String,
    wordTimings: com.listenai.service.tts.WordTimings?,
    activeWordIndex: Int?,
    currentHighlightIndex: Int?,
    scrollState: ScrollState,
    scope: CoroutineScope,
    followAlong: Boolean,
    onParagraphClick: ((Int) -> Unit)? = null
) {
    // Use FormattedTextView for markdown rendering with highlighting
    FormattedTextView(
        content = text,
        fontSize = 18.sp,
        lineSpacing = 8.dp,
        highlightIndex = currentHighlightIndex,
        spokenText = wordTimings?.spokenText,
        activeWordRange = activeWordIndex?.let { i -> wordTimings?.words?.getOrNull(i)?.let { it.startChar until it.endChar } },
        highlightColor = Yellow,
        highlightWordOnly = false,
        followHighlight = followAlong,
        onParagraphClick = onParagraphClick,
        modifier = Modifier.fillMaxWidth()
    )
}

@Composable
private fun SynthesisBanner(
    progress: Float,
    detail: com.listenai.service.tts.SynthesisProgress? = null,
    showOfflineCta: Boolean = true,
    onUseOffline: (() -> Unit)? = null
) {
    val isQueued = detail?.isQueued == true
    val totalSections = detail?.totalSections ?: 0
    val sectionsCompleted = detail?.sectionsCompleted ?: 0
    val queueDepth = detail?.queueDepth
    val queuePosition = detail?.queuePosition

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        shape = RoundedCornerShape(12.dp),
        color = Blue.copy(alpha = 0.1f)
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = if (isQueued) "⏳" else "🎙️",
                    style = MaterialTheme.typography.titleMedium
                )

                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        // The synthesizers report English progress text ("Generating audio...", "Generating audio (2/9)");
                        // show the localized label instead. Other messages pass through unchanged.
                        text = detail?.statusMessage?.takeIf { it.isNotBlank() }
                            ?.let { if (it.startsWith("Generating audio")) stringResource(R.string.player_generating_audio) else it }
                            ?: stringResource(R.string.player_preparing_audio),
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium
                    )
                    if (!isQueued) {
                        Text(
                            text = stringResource(R.string.player_percent_complete, (progress * 100).toInt()),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }

            // Chunk strip — uniform-width bars, one per section, filled as they complete
            if (totalSections > 1) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    for (i in 0 until totalSections) {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(4.dp)
                                .clip(RoundedCornerShape(2.dp))
                                .background(
                                    if (i < sectionsCompleted) Blue
                                    else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.2f)
                                )
                        )
                    }
                }
                Text(
                    text = detail?.estimatedTimeRemaining?.let {
                        stringResource(R.string.synth_chunk_progress_remaining, sectionsCompleted.coerceAtMost(totalSections), totalSections, it.toInt())
                    } ?: stringResource(R.string.synth_chunk_progress, sectionsCompleted.coerceAtMost(totalSections), totalSections),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            // Queue row — only while genuinely queued
            if ((queueDepth ?: 0) > 1 && (queuePosition != null || queueDepth != null)) {
                Text(
                    text = listOfNotNull(
                        queuePosition?.let { stringResource(R.string.synth_queue_position, it) },
                        queueDepth?.let { androidx.compose.ui.res.pluralStringResource(R.plurals.synth_queue_depth, it, it) },
                    ).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            // Offline switch CTA — this backend runs a single physical worker
            // machine, so any depth beyond this job's own request already
            // means real queueing (unlike a multi-worker fleet where a >5
            // threshold would make sense). Show it as soon as something else
            // is contending for the worker.
            if (showOfflineCta && onUseOffline != null && (queueDepth ?: 0) > 1) {
                TextButton(onClick = onUseOffline) {
                    Text(stringResource(R.string.synth_use_offline_voice))
                }
            }
        }
    }
}



@Composable
private fun PlayerBar(
    isPlaying: Boolean,
    isSynthesizing: Boolean,
    synthesisProgress: Float,
    progress: Float,
    currentTime: Double,
    totalDuration: Double,
    speed: Float,
    selectedVoice: VoicePreset?,
    playerMode: PlayerMode,
    previewDuration: Double?,
    isAwaitingFullAudio: Boolean,
    onPlayPause: () -> Unit,
    onSeek: (Float) -> Unit,
    skipIntervalSeconds: Int,
    onSkipBackward: () -> Unit,
    onSkipForward: () -> Unit,
    onSpeedChange: (Float) -> Unit,
    onVoiceChange: () -> Unit
) {
    // Don't key sliderPosition to progress - only update when not sliding
    var sliderPosition by remember { mutableFloatStateOf(progress) }
    var isSliding by remember { mutableStateOf(false) }

    // Update slider position from progress only when not sliding
    LaunchedEffect(progress, isSliding) {
        if (!isSliding) {
            sliderPosition = progress
        }
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shadowElevation = 8.dp,
        color = MaterialTheme.colorScheme.surface
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
        ) {
            // Seek slider - show 0 during synthesis to keep it at beginning
            val displayProgress = if (isSynthesizing) 0f else sliderPosition
            Slider(
                value = displayProgress,
                onValueChange = { newValue ->
                    isSliding = true
                    sliderPosition = newValue
                },
                onValueChangeFinished = {
                    onSeek(sliderPosition)
                    isSliding = false
                },
                modifier = Modifier.fillMaxWidth(),
                enabled = !isSynthesizing,
                colors = SliderDefaults.colors(
                    thumbColor = Blue,
                    activeTrackColor = Blue,
                    inactiveTrackColor = MaterialTheme.colorScheme.surfaceVariant
                )
            )

            // Time labels with player mode badge
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = formatTime(currentTime),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )

                // Player mode badge (Preview / Full / Loading)
                if (playerMode.isActive || isAwaitingFullAudio) {
                    PlayerModeBadge(
                        mode = playerMode,
                        isAwaitingFullAudio = isAwaitingFullAudio
                    )
                }

                Text(
                    text = formatTime(totalDuration),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Controls
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically
            ) {
                // Speed button with dropdown menu
                SpeedSelector(
                    currentSpeed = speed,
                    onSpeedChange = onSpeedChange
                )

                // Skip backward by the Settings skip interval
                IconButton(
                    onClick = onSkipBackward,
                    enabled = !isSynthesizing
                ) {
                    Icon(
                        SkipIntervalIcons.back(skipIntervalSeconds),
                        contentDescription = pluralStringResource(R.plurals.player_skip_back_seconds, skipIntervalSeconds, skipIntervalSeconds),
                        modifier = Modifier.size(32.dp)
                    )
                }

                // Play/Pause button
                IconButton(
                    onClick = onPlayPause,
                    modifier = Modifier
                        .size(64.dp)
                        .clip(CircleShape)
                        .background(Color(0xFFFDD835)) // Yellow color like iOS
                ) {
                    if (isSynthesizing) {
                        Text(
                            text = "⏳",
                            style = MaterialTheme.typography.headlineSmall
                        )
                    } else {
                        Icon(
                            imageVector = if (isPlaying) Icons.Default.Pause else Icons.Default.PlayArrow,
                            contentDescription = if (isPlaying) stringResource(R.string.pause) else stringResource(R.string.play),
                            modifier = Modifier.size(32.dp),
                            tint = Color.Black
                        )
                    }
                }

                // Skip forward by the Settings skip interval
                IconButton(
                    onClick = onSkipForward,
                    enabled = !isSynthesizing
                ) {
                    Icon(
                        SkipIntervalIcons.forward(skipIntervalSeconds),
                        contentDescription = pluralStringResource(R.plurals.player_skip_forward_seconds, skipIntervalSeconds, skipIntervalSeconds),
                        modifier = Modifier.size(32.dp)
                    )
                }

                // Voice button with current voice indicator
                VoiceIndicatorButton(
                    voice = selectedVoice,
                    onClick = onVoiceChange
                )
            }

            Spacer(modifier = Modifier.height(8.dp))
        }
    }
}

private fun formatTime(seconds: Double): String {
    val totalSeconds = seconds.toInt()
    val minutes = totalSeconds / 60
    val secs = totalSeconds % 60
    return String.format("%d:%02d", minutes, secs)
}

/**
 * Format duration in milliseconds to a human-readable string (e.g., "5 min", "1 hr 23 min")
 */
private fun formatDuration(durationMs: Long, context: android.content.Context? = null): String {
    val totalSeconds = (durationMs / 1000).toInt()
    val hours = totalSeconds / 3600
    val minutes = (totalSeconds % 3600) / 60
    val seconds = totalSeconds % 60

    return if (context != null) {
        when {
            hours > 0 -> {
                if (minutes > 0) context.getString(R.string.duration_hr_min, hours, minutes) else context.getString(R.string.duration_hr, hours)
            }
            minutes > 0 -> {
                context.getString(R.string.duration_min, minutes)
            }
            else -> {
                context.getString(R.string.duration_sec, seconds)
            }
        }
    } else {
        when {
            hours > 0 -> {
                if (minutes > 0) "$hours hr $minutes min" else "$hours hr"
            }
            minutes > 0 -> {
                "$minutes min"
            }
            else -> {
                "$seconds sec"
            }
        }
    }
}

/**
 * Badge showing Preview vs Full audio mode, or loading state
 * Matches iOS playerModeBadge implementation
 */
@Composable
private fun PlayerModeBadge(
    mode: PlayerMode,
    isAwaitingFullAudio: Boolean
) {
    val loadingFullText = stringResource(R.string.player_mode_loading_full)
    val previewText = stringResource(R.string.player_mode_preview)
    val fullText = stringResource(R.string.player_mode_full)

    val (backgroundColor, textColor, text) = when {
        isAwaitingFullAudio -> Triple(
            Blue.copy(alpha = 0.15f),
            Blue,
            loadingFullText
        )
        mode == PlayerMode.PREVIEW -> Triple(
            Orange.copy(alpha = 0.15f),
            Orange,
            previewText
        )
        mode == PlayerMode.FULL -> Triple(
            Green.copy(alpha = 0.15f),
            Green,
            fullText
        )
        else -> return // Don't show badge for NONE mode
    }

    Surface(
        shape = RoundedCornerShape(4.dp),
        color = backgroundColor
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (isAwaitingFullAudio) {
                // Show loading indicator
                CircularProgressIndicator(
                    modifier = Modifier.size(12.dp),
                    strokeWidth = 2.dp,
                    color = textColor
                )
            }
            Text(
                text = text,
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = textColor
            )
        }
    }
}

/**
 * Speed selector with dropdown menu
 */
@Composable
private fun SpeedSelector(
    currentSpeed: Float,
    onSpeedChange: (Float) -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    val speeds = com.listenai.data.models.PlaybackSpeed.speeds.map { it.rate }

    Box {
        TextButton(onClick = { expanded = true }) {
            Text(
                text = "${currentSpeed}x",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Medium
            )
            Icon(
                Icons.Default.ArrowDropDown,
                contentDescription = stringResource(R.string.player_select_speed),
                modifier = Modifier.size(20.dp)
            )
        }

        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false }
        ) {
            speeds.forEach { speed ->
                DropdownMenuItem(
                    text = {
                        Row(
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(
                                text = "${speed}x",
                                fontWeight = if (speed == currentSpeed) FontWeight.Bold else FontWeight.Normal
                            )
                            if (speed == currentSpeed) {
                                Icon(
                                    Icons.Default.Check,
                                    contentDescription = stringResource(R.string.selected_check),
                                    tint = Blue,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                    },
                    onClick = {
                        onSpeedChange(speed)
                        expanded = false
                    }
                )
            }
        }
    }
}

/**
 * Voice indicator button showing the current voice with avatar emoji
 */
@Composable
private fun VoiceIndicatorButton(
    voice: VoicePreset?,
    onClick: () -> Unit
) {
    // Check if this is a cloned voice (ID starts with "cloned_" or uses chatterbox model)
    val isClonedVoice = voice?.id?.startsWith("cloned_") == true || voice?.providerModelId == "chatterbox"

    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (isClonedVoice) {
                // Show "C" badge for cloned voices
                Box(
                    modifier = Modifier
                        .size(20.dp)
                        .clip(CircleShape)
                        .background(Yellow),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = "C",
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        color = Color.Black
                    )
                }
                // Just show "Cloned" text
                Text(
                    text = stringResource(R.string.player_cloned_voice),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            } else {
                // Avatar emoji or fallback icon for built-in voices
                if (voice?.avatarEmoji != null) {
                    Text(
                        text = voice.avatarEmoji,
                        style = MaterialTheme.typography.bodyMedium
                    )
                } else {
                    Icon(
                        Icons.Default.RecordVoiceOver,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }

                // Voice name
                Text(
                    text = voice?.name ?: stringResource(R.string.player_voice_fallback),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }

            // Dropdown arrow
            Icon(
                Icons.Default.ArrowDropDown,
                contentDescription = stringResource(R.string.player_change_voice_button),
                modifier = Modifier.size(16.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
private fun QuotaExceededContent(
    remaining: Int,
    required: Int,
    onUpgrade: () -> Unit,
    onGoBack: () -> Unit,
    modifier: Modifier = Modifier
) {
    Box(
        modifier = modifier.fillMaxSize(),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(24.dp)
        ) {
            // Warning icon
            Surface(
                shape = CircleShape,
                color = Color(0xFFFFF3E0) // Orange light background
            ) {
                Icon(
                    Icons.Default.Warning,
                    contentDescription = null,
                    modifier = Modifier
                        .padding(16.dp)
                        .size(48.dp),
                    tint = Color(0xFFF57C00) // Orange
                )
            }

            Spacer(modifier = Modifier.height(24.dp))

            Text(
                text = stringResource(R.string.quota_exceeded_title),
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold
            )

            Spacer(modifier = Modifier.height(12.dp))

            Text(
                text = stringResource(R.string.quota_exceeded_message, remaining, required),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp),
                textAlign = androidx.compose.ui.text.style.TextAlign.Center
            )

            Spacer(modifier = Modifier.height(32.dp))

            // Plan comparison card
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
            ) {
                Column(
                    modifier = Modifier.padding(20.dp)
                ) {
                    Text(
                        text = stringResource(R.string.quota_upgrade_to_pro),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = Color(0xFF8B5CF6) // Purple
                    )
                    Spacer(modifier = Modifier.height(12.dp))

                    // Benefits list
                    QuotaBenefit(text = stringResource(R.string.quota_benefit_chars_day))
                    QuotaBenefit(text = stringResource(R.string.quota_benefit_chars_month))
                    QuotaBenefit(text = stringResource(R.string.quota_benefit_premium_voices))
                    QuotaBenefit(text = stringResource(R.string.quota_benefit_priority))
                }
            }

            Spacer(modifier = Modifier.height(24.dp))

            // Action buttons
            Button(
                onClick = onUpgrade,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = Color(0xFF8B5CF6) // Purple
                ),
                shape = RoundedCornerShape(12.dp)
            ) {
                Icon(
                    Icons.Default.Star,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = stringResource(R.string.quota_upgrade_to_pro),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold
                )
            }

            Spacer(modifier = Modifier.height(12.dp))

            TextButton(onClick = onGoBack) {
                Text(
                    text = stringResource(R.string.quota_maybe_later),
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Quota reset info
            Text(
                text = stringResource(R.string.quota_reset_info),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
private fun RateLimitedContent(
    retryAfterSeconds: Int,
    isPremium: Boolean = false,
    onUpgrade: () -> Unit,
    onRetry: () -> Unit,
    onGoBack: () -> Unit,
    modifier: Modifier = Modifier
) {
    // Countdown timer
    var secondsLeft by remember { mutableStateOf(retryAfterSeconds) }
    LaunchedEffect(retryAfterSeconds) {
        while (secondsLeft > 0) {
            delay(1000L)
            secondsLeft--
        }
    }

    // Auto-retry when countdown finishes for premium users
    LaunchedEffect(secondsLeft, isPremium) {
        if (secondsLeft == 0 && isPremium) {
            onRetry()
        }
    }

    Box(
        modifier = modifier.fillMaxSize(),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(24.dp)
        ) {
            // Timer icon
            Surface(
                shape = CircleShape,
                color = if (isPremium) Color(0xFFE8F5E9) else Color(0xFFEDE9FE)
            ) {
                Icon(
                    if (isPremium) Icons.Default.HourglassBottom else Icons.Default.Timer,
                    contentDescription = null,
                    modifier = Modifier
                        .padding(16.dp)
                        .size(48.dp),
                    tint = if (isPremium) Color(0xFF4CAF50) else Color(0xFF8B5CF6)
                )
            }

            Spacer(modifier = Modifier.height(24.dp))

            Text(
                text = stringResource(if (isPremium) R.string.rate_limited_title_premium else R.string.rate_limited_title_free),
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold
            )

            Spacer(modifier = Modifier.height(12.dp))

            Text(
                text = stringResource(if (isPremium) R.string.rate_limited_body_premium else R.string.rate_limited_body_free),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp),
                textAlign = androidx.compose.ui.text.style.TextAlign.Center
            )

            if (!isPremium) {
                Spacer(modifier = Modifier.height(32.dp))

                // Pro benefits card
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
                ) {
                    Column(
                        modifier = Modifier.padding(20.dp)
                    ) {
                        Text(
                            text = stringResource(R.string.quota_upgrade_to_pro),
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = Color(0xFF8B5CF6)
                        )
                        Spacer(modifier = Modifier.height(12.dp))
                        QuotaBenefit(text = stringResource(R.string.rate_limited_benefit_unlimited))
                        QuotaBenefit(text = stringResource(R.string.rate_limited_benefit_articles_per_day))
                        QuotaBenefit(text = stringResource(R.string.rate_limited_benefit_hd_voices))
                        QuotaBenefit(text = stringResource(R.string.quota_benefit_priority))
                    }
                }

                Spacer(modifier = Modifier.height(24.dp))

                // Upgrade button
                Button(
                    onClick = onUpgrade,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(52.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Color(0xFF8B5CF6)
                    ),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Icon(
                        Icons.Default.Star,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.quota_upgrade_to_pro),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold
                    )
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Retry button with countdown
            if (secondsLeft > 0) {
                if (isPremium) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(24.dp),
                        color = Color(0xFF4CAF50),
                        strokeWidth = 2.dp
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = stringResource(R.string.rate_limited_retrying_in, secondsLeft),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                } else {
                    TextButton(onClick = {}, enabled = false) {
                        Text(
                            text = stringResource(R.string.rate_limited_try_again_in, secondsLeft),
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            } else {
                TextButton(onClick = onRetry) {
                    Text(
                        text = stringResource(R.string.player_try_again),
                        color = Blue
                    )
                }
            }
        }
    }
}

@Composable
private fun QuotaBenefit(text: String) {
    Row(
        modifier = Modifier.padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            Icons.Default.Check,
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            tint = Color(0xFF10B981) // Green
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(
            text = text,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface
        )
    }
}

/**
 * More Options Bottom Sheet - matches iOS MoreOptionsSheet
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MoreOptionsSheet(
    article: Article,
    selectedVoice: VoicePreset?,
    hasAudio: Boolean,
    sleepTimerRemaining: Int?,
    bookmarkCount: Int,
    canBookmark: Boolean,
    followAlong: Boolean,
    onToggleFollowAlong: () -> Unit,
    onAddBookmark: () -> Unit,
    onShowBookmarks: () -> Unit,
    onAddToQueue: () -> Unit,
    onMarkAsFinished: () -> Unit,
    onToggleFavorite: () -> Unit,
    onSleepTimer: () -> Unit,
    onExportAudio: () -> Unit,
    onDeleteArticle: () -> Unit,
    onDismiss: () -> Unit
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 32.dp)
        ) {
            // Article header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                // Source icon
                Box(
                    modifier = Modifier
                        .size(50.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(MaterialTheme.colorScheme.surfaceVariant),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = when (article.sourceType) {
                            SourceType.WEB -> Icons.Default.Language
                            SourceType.PDF -> Icons.Default.PictureAsPdf
                            SourceType.EMAIL -> Icons.Default.Email
                            SourceType.CLIPBOARD, SourceType.MANUAL -> Icons.Default.TextSnippet
                            else -> Icons.Default.Article
                        },
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }

                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = article.title ?: stringResource(R.string.player_untitled),
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = article.sourceType.name.uppercase(),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            HorizontalDivider()

            // Download Audio / Voice info
            if (hasAudio) {
                MoreOptionsRow(
                    icon = Icons.Default.Download,
                    title = stringResource(R.string.more_options_download_audio),
                    subtitle = stringResource(R.string.more_options_download_subtitle),
                    trailing = selectedVoice?.name
                ) { }
                HorizontalDivider(modifier = Modifier.padding(start = 60.dp))
            }

            if (canBookmark) {
                MoreOptionsRow(
                    icon = Icons.Default.BookmarkAdd,
                    title = stringResource(R.string.bookmarks_add_here)
                ) { onAddBookmark() }
            }
            MoreOptionsRow(
                icon = Icons.Default.Bookmarks,
                title = stringResource(R.string.bookmarks_title),
                trailing = if (bookmarkCount > 0) bookmarkCount.toString() else null,
                showVoiceIcon = false
            ) { onShowBookmarks() }

            MoreOptionsRow(
                icon = Icons.Default.VerticalAlignCenter,
                title = stringResource(R.string.follow_along),
                subtitle = stringResource(R.string.follow_along_subtitle),
                trailing = stringResource(if (followAlong) R.string.on else R.string.off),
                showVoiceIcon = false
            ) { onToggleFollowAlong() }

            // Add to Queue
            MoreOptionsRow(
                icon = Icons.Default.PlaylistAdd,
                title = stringResource(R.string.more_options_add_to_queue)
            ) { onAddToQueue() }

            // Mark as Finished
            MoreOptionsRow(
                icon = Icons.Default.CheckCircleOutline,
                title = stringResource(R.string.more_options_mark_finished)
            ) { onMarkAsFinished() }

            // Add to/Remove from Favorites
            MoreOptionsRow(
                icon = if (article.isFavorite) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                title = if (article.isFavorite) stringResource(R.string.remove_from_favorites) else stringResource(R.string.add_to_favorites)
            ) { onToggleFavorite() }

            HorizontalDivider(modifier = Modifier.padding(start = 60.dp))

            // Sleep Timer
            MoreOptionsRow(
                icon = Icons.Default.Bedtime,
                title = stringResource(R.string.more_options_sleep_timer),
                trailing = sleepTimerRemaining?.let { formatSleepTimer(it) }
            ) { onSleepTimer() }

            // Export Audio
            if (hasAudio) {
                MoreOptionsRow(
                    icon = Icons.Default.Share,
                    title = stringResource(R.string.more_options_export_audio),
                    subtitle = stringResource(R.string.more_options_export_subtitle)
                ) { onExportAudio() }
            }

            HorizontalDivider(modifier = Modifier.padding(start = 60.dp))

            // Delete File
            MoreOptionsRow(
                icon = Icons.Default.Delete,
                title = stringResource(R.string.more_options_delete_article),
                isDestructive = true
            ) { onDeleteArticle() }
        }
    }
}

@Composable
private fun MoreOptionsRow(
    icon: ImageVector,
    title: String,
    subtitle: String? = null,
    trailing: String? = null,
    showVoiceIcon: Boolean = true,
    isDestructive: Boolean = false,
    onClick: () -> Unit
) {
    Surface(
        onClick = onClick,
        color = Color.Transparent
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                modifier = Modifier.size(24.dp),
                tint = if (isDestructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
            )

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.bodyLarge,
                    color = if (isDestructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
                )
                if (subtitle != null) {
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            if (trailing != null) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    if (showVoiceIcon) {
                        Icon(
                            Icons.Default.GraphicEq,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Text(
                        text = trailing,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }
}

/** Sentinel passed to onTimerSet for "stop at the end of this chapter". */
private const val SLEEP_TIMER_END_OF_CHAPTER = -1

/**
 * Sleep Timer Picker Dialog
 */
@Composable
private fun SleepTimerPickerDialog(
    currentTimerRemaining: Int?,
    stopAtEndOfArticle: Boolean,
    onTimerSet: (Int) -> Unit,
    onDismiss: () -> Unit
) {
    val timerOptions = listOf(
        0 to R.string.sleep_timer_off,
        SLEEP_TIMER_END_OF_CHAPTER to R.string.sleep_timer_end_of_chapter,
        5 to R.string.sleep_timer_5_min,
        10 to R.string.sleep_timer_10_min,
        15 to R.string.sleep_timer_15_min,
        30 to R.string.sleep_timer_30_min,
        45 to R.string.sleep_timer_45_min,
        60 to R.string.sleep_timer_1_hour,
        90 to R.string.sleep_timer_1_5_hours,
        120 to R.string.sleep_timer_2_hours
    )

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(
                text = stringResource(R.string.sleep_timer_picker_title),
                fontWeight = FontWeight.Bold
            )
        },
        text = {
            Column {
                val activeLabel = when {
                    stopAtEndOfArticle -> stringResource(R.string.sleep_timer_end_of_chapter)
                    currentTimerRemaining != null && currentTimerRemaining > 0 -> formatSleepTimer(currentTimerRemaining)
                    else -> null
                }
                if (activeLabel != null) {
                    Surface(
                        color = Blue.copy(alpha = 0.1f),
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 16.dp)
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                Icons.Default.Timer,
                                contentDescription = null,
                                tint = Blue,
                                modifier = Modifier.size(20.dp)
                            )
                            Text(
                                text = stringResource(R.string.more_options_timer_active, activeLabel),
                                style = MaterialTheme.typography.bodyMedium,
                                color = Blue
                            )
                        }
                    }
                }

                timerOptions.forEach { (minutes, labelRes) ->
                    Surface(
                        onClick = { onTimerSet(minutes) },
                        color = Color.Transparent,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 12.dp, horizontal = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = stringResource(labelRes),
                                style = MaterialTheme.typography.bodyLarge
                            )
                            val isCurrent = if (stopAtEndOfArticle) minutes == SLEEP_TIMER_END_OF_CHAPTER
                                else currentTimerRemaining == null && minutes == 0
                            if (isCurrent) {
                                Icon(
                                    Icons.Default.Check,
                                    contentDescription = stringResource(R.string.more_options_current),
                                    tint = Blue,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.cancel))
            }
        }
    )
}

private fun formatSleepTimer(seconds: Int): String {
    val minutes = seconds / 60
    val remainingSeconds = seconds % 60
    return when {
        minutes >= 60 -> {
            val hours = minutes / 60
            val mins = minutes % 60
            if (mins > 0) "${hours}h ${mins}m" else "${hours}h"
        }
        minutes > 0 -> "${minutes}m ${remainingSeconds}s"
        else -> "${remainingSeconds}s"
    }
}
