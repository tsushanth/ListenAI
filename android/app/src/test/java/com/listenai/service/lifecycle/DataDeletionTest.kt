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

class DataDeletionTest {
    private class Fake(val code: Int = 200, val boom: Exception? = null) : HttpClient {
        var calls = 0; var url: String? = null; var headers: Map<String, String> = emptyMap(); var body = ""
        override fun post(url: String, headers: Map<String, String>, body: ByteArray, connectTimeoutMs: Int, readTimeoutMs: Int): HttpResponse {
            calls++
            boom?.let { throw it }
            this.url = url; this.headers = headers; this.body = String(body)
            return HttpResponse(code)
        }
    }

    private val iid = "11111111-1111-4111-8111-111111111111"

    @Test fun `delete posts the app and install id to the delete path with the key`() {
        val c = Fake(200)
        assertEquals(DeleteOutcome.DELETED, DataDeleter("https://x.supabase.co/functions/v1/lifecycle/", "k123", c).delete("readaloud", iid))
        assertEquals("https://x.supabase.co/functions/v1/lifecycle/v1/delete", c.url)
        assertEquals("k123", c.headers["X-Report-Key"])
        val o = JSONObject(c.body)
        assertEquals(setOf("app", "iid"), o.keys().asSequence().toSet())
        assertEquals("readaloud", o.getString("app")); assertEquals(iid, o.getString("iid"))
    }

    @Test fun `only a 2xx confirms the deletion, everything else is a failure that never throws`() {
        for (code in listOf(400, 403, 404, 410, 429, 500, 503)) assertEquals(DeleteOutcome.FAILED, DataDeleter("https://x.co", "k", Fake(code)).delete("readaloud", iid))
        assertEquals(DeleteOutcome.FAILED, DataDeleter("https://x.co", "k", Fake(boom = IOException("offline"))).delete("readaloud", iid))
        assertEquals(DeleteOutcome.FAILED, DataDeleter("https://x.co", "k", Fake(boom = IllegalStateException("x"))).delete("readaloud", iid))
    }

    @Test fun `no endpoint, key or id means no request`() {
        val c = Fake()
        assertEquals(DeleteOutcome.FAILED, DataDeleter("", "k", c).delete("readaloud", iid))
        assertEquals(DeleteOutcome.FAILED, DataDeleter("http://evil.example", "k", c).delete("readaloud", iid))
        assertEquals(DeleteOutcome.FAILED, DataDeleter("https://x.co", " ", c).delete("readaloud", iid))
        assertEquals(DeleteOutcome.FAILED, DataDeleter("https://x.co", "k", c).delete("readaloud", ""))
        assertEquals(0, c.calls)
        assertNull(HeartbeatSender.validUrl("", "/v1/delete"))
        assertEquals("http://localhost:54321/v1/delete", HeartbeatSender.validUrl("http://localhost:54321", "/v1/delete"))
    }

    @Test fun `deleting twice is fine for the client, the second answer is also a success`() {
        val c = Fake(200)
        val d = DataDeleter("https://x.co", "k", c)
        assertEquals(DeleteOutcome.DELETED, d.delete("readaloud", iid)); assertEquals(DeleteOutcome.DELETED, d.delete("readaloud", iid))
    }

    @Test fun `a 410 on the heartbeat means the install was deleted`() {
        assertEquals(SendOutcome.DELETED, HeartbeatSender("https://x.co", "k", Fake(410)).send("{}"))
        assertEquals(SendOutcome.RETRY_LATER, HeartbeatSender("https://x.co", "k", Fake(403)).send("{}"))
    }

    @Test fun `capture switches off only after the server confirms`() {
        var stopped = 0
        assertEquals(DeleteOutcome.DELETED, LifecycleDeletion.deleteMyData(true, iid, DataDeleter("https://x.co", "k", Fake(200))) { stopped++ })
        assertEquals(1, stopped)
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(true, iid, DataDeleter("https://x.co", "k", Fake(503))) { stopped++ })
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(true, iid, DataDeleter("https://x.co", "k", Fake(boom = IOException())) ) { stopped++ })
        assertEquals("a failed delete must leave capture on so the person can retry", 1, stopped)
    }

    @Test fun `nothing to delete while capture is off or there is no id, and no request is made`() {
        val c = Fake(); var stopped = 0
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(false, iid, DataDeleter("https://x.co", "k", c)) { stopped++ })
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(true, null, DataDeleter("https://x.co", "k", c)) { stopped++ })
        assertEquals(DeleteOutcome.FAILED, LifecycleDeletion.deleteMyData(true, "", DataDeleter("https://x.co", "k", c)) { stopped++ })
        assertEquals(0, c.calls); assertEquals(0, stopped)
    }

    @Test fun `heartbeat outcomes - sent and failed keep their back-off, a 410 stops capture and leaves the back-off alone`() {
        val r = LifecycleRecorder(InMemoryLifecycleStore(LifecycleState(installId = iid)))
        var stopped = 0
        val day = 20_000L * MS_PER_DAY
        LifecycleDeletion.afterHeartbeat(SendOutcome.RETRY_LATER, r, day) { stopped++ }
        assertEquals(1, r.snapshot().failures); assertEquals(0, stopped)
        LifecycleDeletion.afterHeartbeat(SendOutcome.SENT, r, day) { stopped++ }
        assertEquals(0, r.snapshot().failures); assertEquals(epochDay(day), r.snapshot().lastHeartbeatDay); assertEquals(0, stopped)
        LifecycleDeletion.afterHeartbeat(SendOutcome.DELETED, r, day + MS_PER_DAY) { stopped++ }
        assertEquals(1, stopped); assertEquals(epochDay(day), r.snapshot().lastHeartbeatDay)
    }

    @Test fun `the delete request body carries no personal data`() {
        val c = Fake(); DataDeleter("https://x.co", "k", c).delete("readaloud", iid)
        assertFalse(c.body.contains("model")); assertTrue(c.body.length < 120)
    }
}
