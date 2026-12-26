package com.listenai.service.sample

import android.content.Context
import android.content.SharedPreferences
import com.listenai.R
import com.listenai.data.models.Article
import com.listenai.data.models.SourceType
import com.listenai.data.repository.ArticleRepository
import com.listenai.service.FirebaseAnalyticsHelper
import com.listenai.service.playback.AudioPlaybackState
import com.listenai.service.playback.AudioPlaybackStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/**
 * The sample article a new install finds on Home after onboarding (owner 2026-12-25: 12 of 29 new users never imported
 * anything, so they had nothing to play).
 *
 * Its audio is bundled in the app (res/raw/sample_article, made once with the default Kokoro voice reading
 * R.string.sample_article_text), so it plays in one tap with no network and no speech request. Only installs that go
 * through onboarding get it: [markPending] is called when onboarding completes and [seedIfPending] adds the row once.
 *
 * Analytics keep it apart from real listening: the player and the review ask skip it ([isSample]); it reports
 * sample_played / sample_finished instead of playback_started / playback_completed / first_listen.
 */
object SampleArticle {
    const val ID = "readaloud_sample_v1"
    private const val PREFS = "readaloud_sample"
    private const val K_PENDING = "pending"
    private const val K_SEEDED = "seeded"
    private const val K_FINISHED = "finished"
    private const val AUDIO_FILE = "sample_article_v1.m4a"
    /** Length of res/raw/sample_article in ms (21.9 s). */
    const val DURATION_MS = 21_909L

    fun isSample(id: String?): Boolean = id == ID

    private val _finished = MutableStateFlow(false)
    /** True once the sample played to the end on this install: Home then offers "Now hear your own". */
    val finished: StateFlow<Boolean> = _finished.asStateFlow()

    @Volatile private var prefs: SharedPreferences? = null

    fun init(context: Context) {
        val p = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs = p
        _finished.value = p.getBoolean(K_FINISHED, false)
    }

    private fun prefs(context: Context): SharedPreferences =
        prefs ?: context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).also { prefs = it }

    /** Onboarding just finished on this install: the sample is added the next time Home is shown. */
    fun markPending(context: Context) {
        val p = prefs(context)
        if (!p.getBoolean(K_SEEDED, false)) p.edit().putBoolean(K_PENDING, true).apply()
    }

    /** Adds the sample row (and copies its audio out of the APK) once, if onboarding asked for it. */
    suspend fun seedIfPending(context: Context, repository: ArticleRepository) {
        val p = prefs(context)
        if (!p.getBoolean(K_PENDING, false) || p.getBoolean(K_SEEDED, false)) return
        val audio = withContext(Dispatchers.IO) { copyAudio(context) } ?: return
        val text = context.getString(R.string.sample_article_text)
        repository.saveArticle(
            Article(
                id = ID,
                title = context.getString(R.string.sample_article_title),
                author = null,
                siteName = context.getString(R.string.app_name),
                publishDate = null,
                rawText = text,
                wordCount = text.split(Regex("\\s+")).count { it.isNotBlank() },
                language = "en",
                heroImageUrl = null,
                sourceType = SourceType.MANUAL,
                sourceUrl = null,
                sourceFileName = null,
                audioFileUrl = audio.absolutePath,
                selectedVoiceId = "af_heart",
                synthesisStatus = "completed",
                totalDuration = DURATION_MS,
            )
        )
        p.edit().putBoolean(K_SEEDED, true).putBoolean(K_PENDING, false).apply()
    }

    private fun copyAudio(context: Context): File? = runCatching {
        val dir = File(context.filesDir, "sample").apply { mkdirs() }
        val out = File(dir, AUDIO_FILE)
        if (!out.exists() || out.length() == 0L) {
            context.resources.openRawResource(R.raw.sample_article).use { input ->
                out.outputStream().use { input.copyTo(it) }
            }
        }
        out
    }.getOrNull()

    /** Follows the player for the life of the process; reports sample starts and ends wherever they were started. */
    fun watch(states: Flow<AudioPlaybackState>, scope: CoroutineScope) {
        val watcher = SampleWatcher(
            onPlayed = { FirebaseAnalyticsHelper.logSamplePlayed() },
            onFinished = {
                FirebaseAnalyticsHelper.logSampleFinished()
                prefs?.edit()?.putBoolean(K_FINISHED, true)?.apply()
                _finished.value = true
            },
        )
        scope.launch { states.collect { watcher.onState(it) } }
    }
}

/**
 * Pure state machine behind [SampleArticle.watch]. Every play() passes through LOADING, so a LOADING of the sample
 * followed by PLAYING is one start (pause/resume is not); COMPLETED of the sample is one finish.
 */
class SampleWatcher(private val onPlayed: () -> Unit, private val onFinished: () -> Unit) {
    private var armed = false
    private var finishedFor = false

    fun onState(state: AudioPlaybackState) {
        if (!SampleArticle.isSample(state.articleId)) {
            armed = false
            finishedFor = false
            return
        }
        when (state.status) {
            AudioPlaybackStatus.LOADING -> { armed = true; finishedFor = false }
            AudioPlaybackStatus.PLAYING -> if (armed) { armed = false; onPlayed() }
            AudioPlaybackStatus.COMPLETED -> if (!finishedFor) { finishedFor = true; onFinished() }
            else -> Unit
        }
    }
}
