package com.listenai.service.lifecycle

import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * What the phone remembers about this install, for the daily heartbeat. No personal data: a random id, counters, and two
 * short ids from fixed vocabularies (last screen, last error code). Never text the user typed or read.
 */
data class LifecycleState(
    val installId: String = "",
    /** UTC epoch day of the first launch seen by this feature. */
    val firstDay: Long = 0,
    val sessions: Int = 0,
    /** UTC epoch day of the previous cold start (before the current one), -1 if none. Drives "welcome back" prompts. */
    val previousSessionDay: Long = -1,
    val lastSessionDay: Long = -1,
    val lastScreen: String? = null,
    val lastError: String? = null,
    val lastHeartbeatDay: Long = -1,
    val retryNotBeforeMs: Long = 0,
    val failures: Int = 0,
) {
    fun toJson(): String = JSONObject()
        .put("iid", installId).put("first", firstDay).put("sessions", sessions)
        .put("prev", previousSessionDay).put("last", lastSessionDay)
        .put("screen", lastScreen ?: JSONObject.NULL).put("error", lastError ?: JSONObject.NULL)
        .put("hb", lastHeartbeatDay).put("retry", retryNotBeforeMs).put("fail", failures)
        .toString()

    companion object {
        fun fromJson(s: String): LifecycleState? = try {
            val o = JSONObject(s)
            LifecycleState(
                installId = o.optString("iid"), firstDay = o.optLong("first"), sessions = o.optInt("sessions"),
                previousSessionDay = o.optLong("prev", -1), lastSessionDay = o.optLong("last", -1),
                lastScreen = if (o.isNull("screen")) null else o.optString("screen"),
                lastError = if (o.isNull("error")) null else o.optString("error"),
                lastHeartbeatDay = o.optLong("hb", -1), retryNotBeforeMs = o.optLong("retry"), failures = o.optInt("fail"),
            )
        } catch (e: Exception) {
            null
        }
    }
}

/** Where the state lives. Production: a file in noBackupFilesDir, so a restore to a new phone makes a NEW install id. */
interface LifecycleStore {
    fun load(): LifecycleState
    fun save(state: LifecycleState)
    fun clear()
}

class InMemoryLifecycleStore(var state: LifecycleState = LifecycleState()) : LifecycleStore {
    override fun load() = state
    override fun save(state: LifecycleState) { this.state = state }
    override fun clear() { state = LifecycleState() }
}

/** One small JSON file, written to a temp file and renamed so a crash cannot leave half a file. Never throws. */
class FileLifecycleStore(private val file: File) : LifecycleStore {
    override fun load(): LifecycleState = try {
        if (file.exists()) LifecycleState.fromJson(file.readText()) ?: LifecycleState() else LifecycleState()
    } catch (e: Exception) {
        LifecycleState()
    }

    override fun save(state: LifecycleState) {
        try {
            val tmp = File(file.parentFile, file.name + ".tmp")
            tmp.writeText(state.toJson())
            if (!tmp.renameTo(file)) { file.writeText(state.toJson()); tmp.delete() }
        } catch (_: Exception) {
        }
    }

    override fun clear() {
        try { file.delete() } catch (_: Exception) {}
    }
}

/** Ids that may leave the phone: lowercase ASCII, 1..32 chars. Anything else is dropped, so free text can never slip in. */
object LifecycleIds {
    private val RE = Regex("^[a-z0-9_.-]{1,32}$")
    fun clean(raw: String?): String? = raw?.trim()?.lowercase()?.takeIf { RE.matches(it) }

    /** "player/abc123" -> "player"; "import?mode=URL" -> "import". Route arguments never leave the phone. */
    fun screenOf(route: String?): String? = clean(route?.substringBefore('/')?.substringBefore('?'))
}

const val MS_PER_DAY = 86_400_000L
fun epochDay(ms: Long): Long = Math.floorDiv(ms, MS_PER_DAY)

/**
 * The pure logic: counting sessions, remembering the last screen/error, deciding when a heartbeat is due and how to back off.
 * Android-free so it is unit tested on the JVM with a fake clock.
 */
class LifecycleRecorder(
    private val store: LifecycleStore,
    private val newId: () -> String = { UUID.randomUUID().toString() },
) {
    private val lock = Any()
    private var state: LifecycleState = store.load()

    fun snapshot(): LifecycleState = synchronized(lock) { state }

    fun installId(): String = synchronized(lock) {
        if (state.installId.isEmpty()) update { it.copy(installId = newId()) }
        state.installId
    }

    /** Once per cold start. Returns the days since the previous cold start (null on the first ever). */
    fun onSessionStart(nowMs: Long): Long? = synchronized(lock) {
        val today = epochDay(nowMs)
        val prev = state.lastSessionDay
        update {
            it.copy(
                installId = it.installId.ifEmpty { newId() },
                firstDay = if (it.firstDay == 0L) today else it.firstDay,
                sessions = it.sessions + 1,
                previousSessionDay = prev,
                lastSessionDay = today,
            )
        }
        if (prev < 0) null else today - prev
    }

    fun onScreen(route: String?) = synchronized(lock) {
        val id = LifecycleIds.screenOf(route) ?: return
        if (id != state.lastScreen) update { it.copy(lastScreen = id) }
    }

    fun onError(code: String?) = synchronized(lock) {
        val id = LifecycleIds.clean(code) ?: return
        if (id != state.lastError) update { it.copy(lastError = id) }
    }

    /** One heartbeat per UTC day, and not before a back-off from earlier failures has passed. */
    fun heartbeatDue(nowMs: Long): Boolean = synchronized(lock) {
        state.installId.isNotEmpty() && epochDay(nowMs) > state.lastHeartbeatDay && nowMs >= state.retryNotBeforeMs
    }

    fun markHeartbeatSent(nowMs: Long) = synchronized(lock) {
        update { it.copy(lastHeartbeatDay = epochDay(nowMs), failures = 0, retryNotBeforeMs = 0) }
    }

    /** Back-off 6h, 12h, 24h, then 24h: a dead endpoint costs the phone one short request a day at worst. */
    fun markHeartbeatFailed(nowMs: Long) = synchronized(lock) {
        val n = state.failures + 1
        val wait = minOf(6L shl (n - 1).coerceAtMost(2), 24L) * 3_600_000L
        update { it.copy(failures = n, retryNotBeforeMs = nowMs + wait) }
    }

    /** A new random id; counters and history are cleared with it (the user's reset). */
    fun reset() = synchronized(lock) {
        store.clear()
        state = LifecycleState(installId = newId())
        store.save(state)
    }

    /** Declined or revoked consent: forget everything on the phone. */
    fun wipe() = synchronized(lock) {
        store.clear()
        state = LifecycleState()
    }

    private inline fun update(f: (LifecycleState) -> LifecycleState) {
        state = f(state)
        store.save(state)
    }
}
