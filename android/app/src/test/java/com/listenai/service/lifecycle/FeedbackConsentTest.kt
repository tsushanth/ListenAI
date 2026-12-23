package com.listenai.service.lifecycle

import com.kreativekoala.usersignal.Answer
import com.kreativekoala.usersignal.AnswerResult
import com.kreativekoala.usersignal.Clock
import com.kreativekoala.usersignal.DeviceInfo
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.HostState
import com.kreativekoala.usersignal.Origin
import com.kreativekoala.usersignal.Payload
import com.kreativekoala.usersignal.PromptResult
import com.kreativekoala.usersignal.SignalStores
import com.kreativekoala.usersignal.Signals
import com.kreativekoala.usersignal.Transport
import com.kreativekoala.usersignal.TransportResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Owner 2026-12-22: exit, return and cancel questions are asked without the usage-statistics opt-in; nothing else changes. */
class FeedbackConsentTest {
    private val day = 86_400_000L

    @Test fun `exit and return questions may be asked without usage statistics, friction may not`() {
        assertTrue(FeedbackConsent.mayAsk(FormFamily.EXIT, featureOn = true, usageStatsOn = false))
        assertTrue(FeedbackConsent.mayAsk(FormFamily.RETURN, featureOn = true, usageStatsOn = false))
        assertFalse(FeedbackConsent.mayAsk(FormFamily.FRICTION, featureOn = true, usageStatsOn = false))
        assertFalse(FeedbackConsent.mayAsk(FormFamily.PULSE, featureOn = true, usageStatsOn = false))
        assertFalse(FeedbackConsent.mayAsk(FormFamily.INTENT, featureOn = true, usageStatsOn = false))
    }

    @Test fun `with usage statistics on every family may be asked, as before`() {
        FormFamily.values().forEach { assertTrue(it.name, FeedbackConsent.mayAsk(it, featureOn = true, usageStatsOn = true)) }
    }

    @Test fun `nothing is asked while the feature switch is off`() {
        FormFamily.values().forEach {
            assertFalse(FeedbackConsent.mayAsk(it, featureOn = false, usageStatsOn = true))
            assertFalse(FeedbackConsent.mayAsk(it, featureOn = false, usageStatsOn = false))
        }
    }

    @Test fun `every ReadAloud trigger maps to the intended gate`() {
        val c = ReadAloudSignals.config()
        fun askedWithoutStats(trigger: String) =
            FeedbackConsent.mayAsk(c.formForTrigger(trigger)!!.family, featureOn = true, usageStatsOn = false)
        assertTrue(askedWithoutStats(ReadAloudSignals.TRIGGER_SETTINGS))
        assertTrue(askedWithoutStats(ReadAloudSignals.TRIGGER_DELETE))
        assertTrue(askedWithoutStats(ReadAloudSignals.TRIGGER_CANCEL))
        assertTrue(askedWithoutStats(ReadAloudSignals.TRIGGER_RETURN))
        assertFalse(askedWithoutStats(ReadAloudSignals.TRIGGER_TTS_NO_AUDIO))
    }

    @Test fun `prompt counters only with usage statistics`() {
        assertTrue(FeedbackConsent.countersAllowed(true))
        assertFalse(FeedbackConsent.countersAllowed(false))
    }

    @Test fun `sig id is the install id with the opt-in and a fresh random id without`() {
        assertEquals("iid", FeedbackConsent.sigId("iid") { "random" })
        assertEquals("random", FeedbackConsent.sigId(null) { "random" })
        assertNotEquals(FeedbackConsent.sigId(null), FeedbackConsent.sigId(null))
    }

    @Test fun `days away from the phone-only last open`() {
        val now = 1_000 * day
        assertNull(FeedbackConsent.daysAway(null, now))
        assertNull(FeedbackConsent.daysAway(0L, now))
        assertNull(FeedbackConsent.daysAway(now + 1, now))          // clock set back
        assertEquals(0L, FeedbackConsent.daysAway(now - 1_000, now))
        assertEquals(14L, FeedbackConsent.daysAway(now - 14 * day - 1, now))
    }

    // --- engine level: what reaches the transport for someone without the opt-in ---

    private var now = 1_000 * day
    private val sent = ArrayList<Map<String, Any?>>()
    private val transport = object : Transport {
        override val enabled = true
        override fun send(payload: Payload): TransportResult { sent += payload.toWire(); return TransportResult.Success }
    }

    /** Wired like FeedbackPrompts for a user without the opt-in: install id null, counters off. */
    private fun engineWithoutOptIn(installId: String? = null): Signals = ReadAloudSignals.create(
        stores = SignalStores.inMemory(), transport = transport, installId = { FeedbackConsent.sigId(installId) },
        device = DeviceInfo("2.15.10", 35, "en-US"), host = HostState { emptySet() }, clock = Clock { now },
    ).also {
        it.setAggregateCountersEnabled(FeedbackConsent.countersAllowed(installId != null))
        now += 60_000
    }

    private fun answer(e: Signals, trigger: String, family: FormFamily, origin: Origin, chip: String): AnswerResult {
        val h = (e.requestPrompt(trigger, origin, family) as PromptResult.Granted).handle
        e.resetSigId()   // what FeedbackPrompts.answer does before every answer
        return h.answer(Answer(chips = listOf(chip)))
    }

    @Test fun `without the opt-in a dismissed or ignored question sends nothing`() {
        val e = engineWithoutOptIn()
        (e.requestPrompt(ReadAloudSignals.TRIGGER_SETTINGS, Origin.USER_REQUESTED, FormFamily.EXIT) as PromptResult.Granted).handle.dismiss()
        (e.requestPrompt(ReadAloudSignals.TRIGGER_DELETE, Origin.USER_ACTION, FormFamily.EXIT) as PromptResult.Granted).handle.ignore()
        e.flush()
        assertEquals(emptyList<Map<String, Any?>>(), sent)
    }

    @Test fun `without the opt-in an answer sends exactly one answer, no counters, no install id`() {
        val e = engineWithoutOptIn()
        assertTrue(answer(e, ReadAloudSignals.TRIGGER_CANCEL, FormFamily.EXIT, Origin.USER_ACTION, "price") is AnswerResult.Ok)
        e.flush()
        assertEquals(1, sent.size)
        val body = sent.single()
        assertEquals("answer", body["type"]); assertEquals("exit", body["form"]); assertEquals("cancel_subscription", body["trigger"])
        assertEquals(listOf("price"), body["answer"])
        assertFalse(body.containsKey("ctx"))
    }

    @Test fun `without the opt-in two answers carry different one-time ids`() {
        val e = engineWithoutOptIn()
        answer(e, ReadAloudSignals.TRIGGER_SETTINGS, FormFamily.EXIT, Origin.USER_REQUESTED, "voices")
        answer(e, ReadAloudSignals.TRIGGER_DELETE, FormFamily.EXIT, Origin.USER_ACTION, "price")
        e.flush()
        val ids = sent.filter { it["type"] == "answer" }.map { it["sig_id"] }
        assertEquals(2, ids.size)
        assertNotEquals(ids[0], ids[1])
    }

    @Test fun `with the opt-in the answer keeps the install id and counters are sent, as before`() {
        val iid = "11111111-1111-1111-1111-111111111111"
        val e = engineWithoutOptIn(installId = iid)
        answer(e, ReadAloudSignals.TRIGGER_SETTINGS, FormFamily.EXIT, Origin.USER_REQUESTED, "voices")
        e.flush()
        assertEquals(iid, sent.single { it["type"] == "answer" }["sig_id"])
        assertTrue(sent.any { it["type"] == "event" })
    }
}
