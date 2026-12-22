package com.listenai.service.lifecycle

import com.kreativekoala.usersignal.Answer
import com.kreativekoala.usersignal.AnswerResult
import com.kreativekoala.usersignal.BusyReason
import com.kreativekoala.usersignal.Clock
import com.kreativekoala.usersignal.DenyReason
import com.kreativekoala.usersignal.DeviceInfo
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.HostState
import com.kreativekoala.usersignal.Origin
import com.kreativekoala.usersignal.Payload
import com.kreativekoala.usersignal.PromptResult
import com.kreativekoala.usersignal.SignalStores
import com.kreativekoala.usersignal.Transport
import com.kreativekoala.usersignal.TransportResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ReadAloudSignalsTest {
    private val day = 86_400_000L
    private var now = 1_000 * day
    private val clock = Clock { now }
    private var busy: Set<BusyReason> = emptySet()
    private val sent = ArrayList<Map<String, Any?>>()
    private val transport = object : Transport {
        override val enabled = true
        override fun send(payload: Payload): TransportResult { sent += payload.toWire(); return TransportResult.Success }
    }
    private fun engine() = ReadAloudSignals.create(
        stores = SignalStores.inMemory(), transport = transport, installId = { "11111111-1111-1111-1111-111111111111" },
        device = DeviceInfo("2.14.63", 35, "en-US"), host = HostState { busy }, clock = clock,
    ).also { now += 60_000 }   // past the 20 s quiet window after session start

    @Test fun `config is valid with no errors`() {
        assertEquals(emptyList<String>(), ReadAloudSignals.config().errors)
    }

    @Test fun `every trigger the app uses has a form in the right family`() {
        val c = ReadAloudSignals.config()
        assertEquals(FormFamily.FRICTION, c.formForTrigger(ReadAloudSignals.TRIGGER_TTS_NO_AUDIO)?.family)
        assertEquals(FormFamily.RETURN, c.formForTrigger(ReadAloudSignals.TRIGGER_RETURN)?.family)
        assertEquals(FormFamily.EXIT, c.formForTrigger(ReadAloudSignals.TRIGGER_SETTINGS)?.family)
        assertEquals(FormFamily.EXIT, c.formForTrigger(ReadAloudSignals.TRIGGER_DELETE)?.family)
        assertEquals(FormFamily.EXIT, c.formForTrigger(ReadAloudSignals.TRIGGER_CANCEL)?.family)
        assertEquals("cancel_subscription", ReadAloudSignals.TRIGGER_CANCEL)
    }

    @Test fun `back from the Play subscription page, the cancel question is granted and its answer sent`() {
        val e = engine()
        val r = e.requestPrompt(ReadAloudSignals.TRIGGER_CANCEL, Origin.USER_ACTION, FormFamily.EXIT) as PromptResult.Granted
        r.handle.answer(Answer(chips = listOf("price"), note = null)) as AnswerResult.Ok
        e.flush()
        val body = sent.single { it["type"] == "answer" }
        assertEquals("exit", body["form"]); assertEquals("cancel_subscription", body["trigger"])
    }

    @Test fun `friction prompt after a failed read is granted, answered, and sent with the install id`() {
        val e = engine()
        val r = e.requestPrompt("tts_no_audio", Origin.AUTOMATIC, FormFamily.FRICTION) as PromptResult.Granted
        val ok = r.handle.answer(Answer(chips = listOf("no_sound"), note = "nothing plays")) as AnswerResult.Ok
        assertEquals(listOf("no_sound"), ok.submission.chips)
        e.flush()
        val body = sent.single { it["type"] == "answer" }
        assertEquals("readaloud", body["app"]); assertEquals("friction", body["form"]); assertEquals("tts_no_audio", body["trigger"])
        assertEquals("11111111-1111-1111-1111-111111111111", body["sig_id"])   // same id as the heartbeat: feedback joins to the install
        assertEquals("nothing plays", body["note"]); assertEquals("en", body["locale"])
    }

    @Test fun `no automatic prompt while audio plays, but it works once playback stops`() {
        val e = engine(); busy = setOf(BusyReason.PLAYING)
        assertEquals(DenyReason.HOST_BUSY, (e.requestPrompt("tts_no_audio", Origin.AUTOMATIC, FormFamily.FRICTION) as PromptResult.Denied).reason)
        busy = emptySet()
        assertTrue(e.requestPrompt("tts_no_audio", Origin.AUTOMATIC, FormFamily.FRICTION) is PromptResult.Granted)
    }

    @Test fun `at most one prompt per session and 3 days between prompts`() {
        val e = engine()
        (e.requestPrompt("tts_no_audio", Origin.AUTOMATIC, FormFamily.FRICTION) as PromptResult.Granted).handle.dismiss()
        assertTrue(e.requestPrompt("return_after_inactivity", Origin.AUTOMATIC, FormFamily.RETURN) is PromptResult.Denied)
        e.onSessionStart(); now += 4 * day
        assertTrue(e.requestPrompt("return_after_inactivity", Origin.AUTOMATIC, FormFamily.RETURN) is PromptResult.Granted)
    }

    @Test fun `a dismissed form is snoozed for at least 14 days`() {
        val e = engine()
        (e.requestPrompt("tts_no_audio", Origin.AUTOMATIC, FormFamily.FRICTION) as PromptResult.Granted).handle.dismiss()
        e.onSessionStart(); now += 5 * day
        assertEquals(DenyReason.FORM_SNOOZED, (e.requestPrompt("tts_no_audio", Origin.AUTOMATIC, FormFamily.FRICTION) as PromptResult.Denied).reason)
        now += 10 * day
        assertTrue(e.requestPrompt("tts_no_audio", Origin.AUTOMATIC, FormFamily.FRICTION) is PromptResult.Granted)
    }

    @Test fun `the Settings row and the delete flow are allowed even right after another prompt`() {
        val e = engine()
        (e.requestPrompt("tts_no_audio", Origin.AUTOMATIC, FormFamily.FRICTION) as PromptResult.Granted).handle.dismiss()
        assertTrue(e.requestPrompt("settings_feedback", Origin.USER_REQUESTED, FormFamily.EXIT) is PromptResult.Granted)
        assertTrue(e.requestPrompt("delete_account", Origin.USER_ACTION, FormFamily.EXIT) is PromptResult.Granted)
    }

    @Test fun `dont ask again silences every automatic prompt`() {
        val e = engine()
        (e.requestPrompt("tts_no_audio", Origin.AUTOMATIC, FormFamily.FRICTION) as PromptResult.Granted).handle.dontAskAgain()
        e.onSessionStart(); now += 30 * day
        assertEquals(DenyReason.DONT_ASK_AGAIN, (e.requestPrompt("return_after_inactivity", Origin.AUTOMATIC, FormFamily.RETURN) as PromptResult.Denied).reason)
    }

    @Test fun `a chip outside the allow-list is refused and an email in the note is stored only as typed text`() {
        val e = engine()
        val h = (e.requestPrompt("tts_no_audio", Origin.AUTOMATIC, FormFamily.FRICTION) as PromptResult.Granted).handle
        assertTrue(h.answer(Answer(chips = listOf("not_an_option"))) is AnswerResult.Invalid)
        // contact is OFF for every ReadAloud form: a contact field is dropped, never sent
        val ok = h.answer(Answer(chips = listOf("other"), contact = "a@b.com")) as AnswerResult.Ok
        assertEquals(null, ok.submission.contact)
    }
}
