package com.listenai.service.tts.chain

import com.listenai.service.billing.FreeLimit
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FreeLimitApiTest {
    private val server = MockWebServer()
    @After fun stop() = server.shutdown()
    private fun base() = server.url("/").toString().trimEnd('/')

    private fun source(pro: Boolean, hits: IntArray) = ReadAloudApiSource(
        OkHttpClient(), base(), { true }, { "custom:en-us-kristin" }, CloudVoiceCatalog.Empty,
        isPro = { pro }, onFreeLimit = { hits[0]++ },
    )

    private fun run(src: ReadAloudApiSource): Throwable? =
        try { kotlinx.coroutines.runBlocking { src.synthesize("Hello there.", TtsRequest("bella", "en-US")) }; null } catch (e: Throwable) { e }

    @Test fun `the free-limit 402 reports a hit and falls back as a free-limit failure`() {
        server.enqueue(MockResponse().setResponseCode(402).setHeader("Retry-After", "600")
            .setBody("""{"error":"FREE_LIMIT_REACHED","code":"free_limit_daily","limit":20,"retryAfterSeconds":600}"""))
        server.start()
        val hits = intArrayOf(0)
        val e = run(source(pro = false, hits = hits))
        assertEquals(1, hits[0])
        assertTrue(e is SourceFailure && e.reason == FallbackReason.FREE_LIMIT)
        assertEquals(600_000L, (e as SourceFailure).retryAfterMs)
        val req = server.takeRequest()
        assertNull(req.getHeader(FreeLimit.PRO_HEADER))
        assertEquals("1", req.getHeader(FreeLimit.CAPABILITY_HEADER))
    }

    @Test fun `a cost-cap 402 shows no paywall`() {
        server.enqueue(MockResponse().setResponseCode(402).setBody("""{"error":"QUOTA_EXCEEDED","message":"daily"}"""))
        server.start()
        val hits = intArrayOf(0)
        val e = run(source(pro = false, hits = hits))
        assertEquals(0, hits[0])
        assertTrue(e is SourceFailure && e.reason == FallbackReason.QUOTA)
    }

    @Test fun `Pro users send the Pro header`() {
        server.enqueue(MockResponse().setResponseCode(402).setBody("""{"error":"QUOTA_EXCEEDED"}"""))
        server.start()
        run(source(pro = true, hits = intArrayOf(0)))
        val req = server.takeRequest()
        assertEquals("1", req.getHeader(FreeLimit.PRO_HEADER))
        assertEquals("1", req.getHeader(FreeLimit.CAPABILITY_HEADER))
    }
}
