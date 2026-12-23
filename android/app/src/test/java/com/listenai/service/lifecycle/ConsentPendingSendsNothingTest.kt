package com.listenai.service.lifecycle

import com.listenai.service.AnalyticsConsentManager
import com.listenai.service.ConsentState
import com.listenai.service.ConsentStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Owner decision 2026-12-23, version 2.15.11 (124): where the app shows the notice or the consent choice, nothing is sent
 * (heartbeat, Firebase events, rating counters) until the person has answered it. Simulates the wiring of AnalyticsConsent:
 * the manager's onChanged drives Firebase (FirebaseAnalyticsHelper.applyConsent) and the lifecycle gate.
 */
class ConsentPendingSendsNothingTest {
    private class MemStore(var value: Int = 0) : ConsentStore {
        override fun read() = value
        override fun write(value: Int) { this.value = value }
    }

    /** A phone in one region, with the lifecycle switch on (the release default). */
    private class Phone(val needsAllow: Boolean, stored: Int = 0) {
        var firebaseAllowed = false
        var basis: String? = null
        val manager = AnalyticsConsentManager(MemStore(stored)) { granted ->
            firebaseAllowed = granted
            if (!granted) basis = null // LifecycleReporter.onConsentChanged(false) wipes the basis
        }.also { it.applyStored() }

        val prompt get() = ConsentWording.prompt(true, manager.state.value, ConsentBasis.satisfied(basis, needsAllow), needsAllow)
        val heartbeat get() = LifecycleGate.active(false, "https://x.supabase.co/functions/v1/lifecycle", "k",
            manager.isGranted, ConsentBasis.satisfied(basis, needsAllow), null, null, true)
        val counters get() = RatingCounters.allowed(false, false, true, manager.state.value, false)
        val sendsAnything get() = firebaseAllowed || heartbeat || counters
        fun tapOk() = NoticeChoice.accept(manager) { basis = ConsentBasis.NOTICE }
        fun tapTurnOff() = NoticeChoice.turnOff(manager)
        fun tapAllow() { manager.setGranted(true); basis = ConsentBasis.ALLOW }
        fun tapDecline() = manager.setGranted(false)
    }

    @Test fun `notice region - while the notice is on screen nothing is sent`() {
        val p = Phone(needsAllow = false)
        assertEquals(ConsentPrompt.NOTICE, p.prompt)
        assertEquals(ConsentState.UNSET, p.manager.state.value)
        assertFalse(p.sendsAnything)
    }

    @Test fun `notice region - OK starts everything`() {
        val p = Phone(needsAllow = false)
        p.tapOk()
        assertTrue(p.firebaseAllowed); assertTrue(p.heartbeat); assertTrue(p.counters)
        assertEquals(ConsentPrompt.NONE, p.prompt)
    }

    @Test fun `notice region - Turn off sends nothing and is not asked again`() {
        val p = Phone(needsAllow = false)
        p.tapTurnOff()
        assertFalse(p.sendsAnything)
        assertEquals(ConsentState.DECLINED, p.manager.state.value)
        assertEquals(ConsentPrompt.NONE, p.prompt)
    }

    @Test fun `notice region - an earlier Firebase-only yes keeps Firebase but no heartbeat until OK`() {
        val p = Phone(needsAllow = false, stored = 1)
        assertEquals(ConsentPrompt.NOTICE, p.prompt)
        assertTrue(p.firebaseAllowed) // unchanged since before 2.15.4: that person already said yes to Firebase
        assertFalse(p.heartbeat)
        p.tapOk()
        assertTrue(p.heartbeat)
    }

    @Test fun `Allow-step region unchanged - nothing before an answer, Allow sends, Decline does not`() {
        val p = Phone(needsAllow = true)
        assertEquals(ConsentPrompt.ASK, p.prompt)
        assertFalse(p.sendsAnything)
        p.tapAllow()
        assertTrue(p.firebaseAllowed); assertTrue(p.heartbeat); assertTrue(p.counters)
        val q = Phone(needsAllow = true)
        q.tapDecline()
        assertFalse(q.sendsAnything)
    }

    @Test fun `the dialog no longer grants when the notice is shown, only on a tap`() {
        val src = File("src/main/java/com/listenai/ui/privacy/AnalyticsConsentDialog.kt").readText()
        assertFalse(src.contains("LaunchedEffect"))
        assertTrue(src.contains("NoticeChoice.accept(manager, LifecycleReporter::acknowledgeNotice)"))
        assertTrue(src.contains("NoticeChoice.turnOff(manager)"))
        assertTrue(src.contains("dismissOnBackPress = false"))
        // the only setGranted calls left in the dialog are the Allow step's two buttons
        assertEquals(2, Regex("setGranted\\(").findAll(src).count())
    }

    @Test fun `Firebase collection is off by default in the manifest`() {
        val m = File("src/main/AndroidManifest.xml").readText()
        assertTrue(m.contains("""<meta-data android:name="firebase_analytics_collection_enabled" android:value="false" />"""))
    }
}
