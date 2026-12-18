package com.listenai.service.tts.chain

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The authorize call carries the per-install id, and its refusals carry the server's refusal code for analytics. */
class AuthorizeInstallIdTest {
    private val server = MockWebServer()
    @After fun stop() = server.shutdown()
    private fun base() = server.url("/").toString().trimEnd('/')
    private val id = "0f8fad5b-d9cb-469f-a165-70867728950e"

    private fun source(installId: () -> String?) = ReadAloudApiSource(
        OkHttpClient(), base(), { true }, { "custom:en-us-kristin" }, CloudVoiceCatalog.Empty, installId = installId,
    )

    private fun run(src: ReadAloudApiSource): Throwable? =
        try { kotlinx.coroutines.runBlocking { src.synthesize("Hello there.", TtsRequest("bella", "en-US")) }; null } catch (e: Throwable) { e }

    @Test fun `authorize sends X-Install-Id and a 402 cost cap carries its code`() {
        server.enqueue(MockResponse().setResponseCode(402).setBody("""{"error":"QUOTA_EXCEEDED","message":"daily"}"""))
        server.start()
        val e = run(source { id })
        assertEquals(id, server.takeRequest().getHeader(InstallId.HEADER))
        assertTrue(e is SourceFailure && e.reason == FallbackReason.QUOTA)
        assertEquals("402_quota_exceeded", (e as SourceFailure).detail)
    }

    @Test fun `free limit and server errors carry their codes`() {
        server.enqueue(MockResponse().setResponseCode(402).setBody("""{"error":"FREE_LIMIT_REACHED","retryAfterSeconds":60}"""))
        server.enqueue(MockResponse().setResponseCode(502).setBody("""{"error":"realtime-tts gateway unreachable"}"""))
        server.start()
        assertEquals("402_free_limit_reached", (run(source { id }) as SourceFailure).detail)
        assertEquals("502_realtime_tts_gateway_unreachable", (run(source { id }) as SourceFailure).detail)
    }

    @Test fun `no id, no header, and the call still goes out`() {
        server.enqueue(MockResponse().setResponseCode(429).setBody("""{"error":"RATE_LIMITED"}"""))
        server.start()
        val e = run(source { null }) as SourceFailure
        assertNull(server.takeRequest().getHeader(InstallId.HEADER))
        assertEquals("429_rate_limited", e.detail)
    }
}
