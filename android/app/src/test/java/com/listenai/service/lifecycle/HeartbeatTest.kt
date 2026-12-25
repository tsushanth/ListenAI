package com.listenai.service.lifecycle

import com.kreativekoala.usersignal.HttpClient
import com.kreativekoala.usersignal.HttpResponse
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class HeartbeatTest {
    private val facts = DeviceFacts("2.14.63", 107, 35, "Pixel 8", "US", "en", installedDay = 20_760L)
    private val state = LifecycleState(installId = "11111111-1111-1111-1111-111111111111", sessions = 12, lastScreen = "player", lastError = "tts_no_audio")

    @Test fun `payload carries exactly the agreed fields and nothing personal`() {
        val o = JSONObject(HeartbeatPayload.build(state, facts))
        val keys = o.keys().asSequence().toSet()
        assertEquals(
            setOf("app", "iid", "ver", "vc", "os", "model", "sessions", "basis", "country", "lang", "installed_day", "last_screen", "last_error"),
            keys,
        )
        assertEquals("readaloud", o.getString("app")); assertEquals("US", o.getString("country")); assertEquals("en", o.getString("lang"))
        assertEquals(java.time.LocalDate.ofEpochDay(20_760L).toString(), o.getString("installed_day"))
        assertTrue("under 500 bytes", HeartbeatPayload.build(state, facts).toByteArray().size < 500)
    }

    @Test fun `the basis sent is how the person agreed, allow by default, capped at 24 characters`() {
        assertEquals("allow", JSONObject(HeartbeatPayload.build(state, facts)).getString("basis"))
        assertEquals("notice", JSONObject(HeartbeatPayload.build(state, facts.copy(basis = ConsentBasis.NOTICE))).getString("basis"))
        assertEquals(24, JSONObject(HeartbeatPayload.build(state, facts.copy(basis = "x".repeat(40)))).getString("basis").length)
    }

    @Test fun `optional fields are left out when unknown`() {
        val o = JSONObject(HeartbeatPayload.build(LifecycleState(installId = "x"), facts.copy(country = null, lang = "", installedDay = null)))
        assertFalse(o.has("country")); assertFalse(o.has("lang")); assertFalse(o.has("installed_day")); assertFalse(o.has("last_screen")); assertFalse(o.has("last_error"))
    }

    @Test fun `a region that is not two letters is not sent`() {
        assertFalse(JSONObject(HeartbeatPayload.build(state, facts.copy(country = "USA"))).has("country"))
    }

    private class Fake(val code: Int = 200, val boom: Exception? = null) : HttpClient {
        var url: String? = null; var headers: Map<String, String> = emptyMap(); var body = ""
        override fun post(url: String, headers: Map<String, String>, body: ByteArray, connectTimeoutMs: Int, readTimeoutMs: Int): HttpResponse {
            boom?.let { throw it }
            this.url = url; this.headers = headers; this.body = String(body)
            return HttpResponse(code)
        }
    }

    @Test fun `2xx is sent, with the key header and the heartbeat path`() {
        val c = Fake(200)
        assertEquals(SendOutcome.SENT, HeartbeatSender("https://x.supabase.co/functions/v1/lifecycle/", "k123", c).send("{}"))
        assertEquals("https://x.supabase.co/functions/v1/lifecycle/v1/heartbeat", c.url)
        assertEquals("k123", c.headers["X-Report-Key"])
    }

    @Test fun `every failure means try later and never throws`() {
        for (code in listOf(400, 403, 404, 429, 500, 503)) assertEquals(SendOutcome.RETRY_LATER, HeartbeatSender("https://x.co", "k", Fake(code)).send("{}"))
        assertEquals(SendOutcome.RETRY_LATER, HeartbeatSender("https://x.co", "k", Fake(boom = IOException("offline"))).send("{}"))
        assertEquals(SendOutcome.RETRY_LATER, HeartbeatSender("https://x.co", "k", Fake(boom = IllegalStateException("x"))).send("{}"))
    }

    @Test fun `only https endpoints, and an empty config sends nothing`() {
        assertNull(HeartbeatSender.validUrl("")); assertNull(HeartbeatSender.validUrl("http://evil.example")); assertNull(HeartbeatSender.validUrl("not a url"))
        assertEquals("http://localhost:54321/v1/heartbeat", HeartbeatSender.validUrl("http://localhost:54321"))
        val c = Fake()
        assertFalse(HeartbeatSender("", "k", c).configured); assertFalse(HeartbeatSender("https://x.co", " ", c).configured)
        assertEquals(SendOutcome.RETRY_LATER, HeartbeatSender("", "k", c).send("{}")); assertNull(c.url)
    }

    @Test fun deviceTagsAreTopLevelKeysAndNeverOverrideAgreedFields() {
        val t = mapOf("device_model" to "OnePlus OnePlus8Pro", "sdk_int" to 30, "installer" to null, "robot_suspect" to true, "prtest" to false, "model" to "evil")
        val o = org.json.JSONObject(HeartbeatPayload.build(state, facts.copy(tags = t)))
        org.junit.Assert.assertEquals("OnePlus OnePlus8Pro", o.getString("device_model"))
        org.junit.Assert.assertEquals(30, o.getInt("sdk_int"))
        org.junit.Assert.assertTrue(o.isNull("installer"))
        org.junit.Assert.assertTrue(o.getBoolean("robot_suspect"))
        org.junit.Assert.assertFalse(o.getString("model") == "evil")
        org.junit.Assert.assertTrue(HeartbeatPayload.build(state, facts.copy(tags = t)).toByteArray().size < 4096)
    }
}
