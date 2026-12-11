package com.listenai.service.lifecycle

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class LifecycleRecorderTest {
    private val day = 86_400_000L
    private var n = 0
    private fun recorder(store: LifecycleStore = InMemoryLifecycleStore()) = LifecycleRecorder(store) { "id-${++n}" }

    @Test fun `first session makes an id and reports no previous session`() {
        val r = recorder()
        assertNull(r.onSessionStart(10 * day))
        val s = r.snapshot()
        assertEquals("id-1", s.installId); assertEquals(1, s.sessions); assertEquals(10L, s.firstDay)
    }

    @Test fun `later sessions report days since the previous one and keep the id`() {
        val r = recorder()
        r.onSessionStart(10 * day)
        assertEquals(0L, r.onSessionStart(10 * day + 5_000))
        assertEquals(20L, r.onSessionStart(30 * day))
        assertEquals(3, r.snapshot().sessions); assertEquals("id-1", r.snapshot().installId)
    }

    @Test fun `screen keeps only the route name and rejects anything that is not a short id`() {
        val r = recorder()
        r.onScreen("player/9f2c-article-id"); assertEquals("player", r.snapshot().lastScreen)
        r.onScreen("import?mode=URL"); assertEquals("import", r.snapshot().lastScreen)
        r.onScreen("Some Free Text With Spaces"); assertEquals("import", r.snapshot().lastScreen)
        r.onScreen(null); r.onScreen(""); assertEquals("import", r.snapshot().lastScreen)
        r.onScreen("a".repeat(33)); assertEquals("import", r.snapshot().lastScreen)
    }

    @Test fun `error code is kept lowercase and bad codes are ignored`() {
        val r = recorder()
        r.onError("TTS_NO_AUDIO"); assertEquals("tts_no_audio", r.snapshot().lastError)
        r.onError("has space"); r.onError("a@b.com"); assertEquals("tts_no_audio", r.snapshot().lastError)
    }

    @Test fun `heartbeat is due once per UTC day`() {
        val r = recorder(); r.onSessionStart(10 * day + 1000)
        assertTrue(r.heartbeatDue(10 * day + 2000))
        r.markHeartbeatSent(10 * day + 2000)
        assertFalse(r.heartbeatDue(10 * day + 80_000_000L))     // same day
        assertTrue(r.heartbeatDue(11 * day))                      // next day
    }

    @Test fun `no heartbeat before the install has an id`() {
        assertFalse(recorder().heartbeatDue(10 * day))
    }

    @Test fun `failures back off 6h 12h then 24h and a success clears them`() {
        val r = recorder(); r.onSessionStart(10 * day)
        val t = 10 * day + 1000
        r.markHeartbeatFailed(t);        assertFalse(r.heartbeatDue(t + 5 * 3_600_000L)); assertTrue(r.heartbeatDue(t + 6 * 3_600_000L))
        assertEquals(t + 6 * 3_600_000L, r.snapshot().retryNotBeforeMs)
        r.markHeartbeatFailed(t);        assertEquals(t + 12 * 3_600_000L, r.snapshot().retryNotBeforeMs)
        r.markHeartbeatFailed(t);        assertEquals(t + 24 * 3_600_000L, r.snapshot().retryNotBeforeMs)
        r.markHeartbeatFailed(t);        assertEquals(t + 24 * 3_600_000L, r.snapshot().retryNotBeforeMs)
        r.markHeartbeatSent(t + 25 * 3_600_000L)
        assertEquals(0, r.snapshot().failures); assertEquals(0L, r.snapshot().retryNotBeforeMs)
    }

    @Test fun `state survives a restart through the store`() {
        val store = InMemoryLifecycleStore()
        recorder(store).apply { onSessionStart(10 * day); onScreen("home"); onError("TTS_NO_AUDIO") }
        val again = LifecycleRecorder(store) { "new" }
        assertEquals("id-1", again.installId()); assertEquals("home", again.snapshot().lastScreen)
    }

    @Test fun `reset gives a new id and clears history, wipe forgets everything`() {
        val r = recorder(); r.onSessionStart(10 * day); r.onScreen("home")
        val old = r.installId(); r.reset()
        assertNotEquals(old, r.snapshot().installId); assertNull(r.snapshot().lastScreen); assertEquals(0, r.snapshot().sessions)
        r.wipe(); assertEquals("", r.snapshot().installId)
    }

    @Test fun `file store round trips, survives garbage, and clear removes the file`() {
        val f = File.createTempFile("lifecycle", ".json"); f.delete()
        val store = FileLifecycleStore(f)
        assertEquals(LifecycleState(), store.load())                       // missing file
        val s = LifecycleState(installId = "abc", sessions = 3, lastScreen = "home", lastError = null, lastHeartbeatDay = 7)
        store.save(s); assertEquals(s, store.load())
        f.writeText("{not json"); assertEquals(LifecycleState(), store.load())  // corrupt file never crashes
        store.save(s); store.clear(); assertFalse(f.exists())
    }
}
