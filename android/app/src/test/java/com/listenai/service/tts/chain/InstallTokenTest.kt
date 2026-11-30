package com.listenai.service.tts.chain

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class InstallTokenTest {
    private val server = MockWebServer()
    private val http = OkHttpClient()
    private val good = "v1." + "a".repeat(32) + ".abc." + "A".repeat(43)

    private class MapStore : InstallStore {
        var t: String? = null
        var retry = 0L
        override fun token() = t
        override fun save(token: String) { t = token }
        override fun retryNotBefore() = retry
        override fun setRetryNotBefore(ms: Long) { retry = ms }
    }

    @After fun stop() = server.shutdown()
    private fun base() = server.url("/").toString().trimEnd('/')

    @Test fun `registers once, keeps the token, and asks no more`() {
        server.enqueue(MockResponse().setResponseCode(201).setBody("""{"installToken":"$good"}"""))
        server.start()
        val store = MapStore()
        val it = InstallTokens(store)
        assertEquals(good, it.ensure(http, base()))
        assertEquals(good, it.ensure(http, base()))
        assertEquals(1, server.requestCount)
        assertEquals("/api/install/register", server.takeRequest().path)
        assertEquals(good, it.current())
    }

    @Test fun `404 not enabled leaves the app anonymous and is not asked again for a day`() {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"not_enabled"}"""))
        server.start()
        var now = 1_000L
        val store = MapStore()
        val it = InstallTokens(store) { now }
        assertNull(it.ensure(http, base()))
        assertNull(it.ensure(http, base()))
        assertEquals(1, server.requestCount)
        now += InstallTokens.NOT_ENABLED_BACKOFF_MS + 1
        server.enqueue(MockResponse().setResponseCode(201).setBody("""{"installToken":"$good"}"""))
        assertEquals(good, it.ensure(http, base()))
        assertEquals(2, server.requestCount)
    }

    @Test fun `a failure, a bad body or a refused call never throws and backs off`() {
        server.enqueue(MockResponse().setResponseCode(500))
        server.enqueue(MockResponse().setResponseCode(201).setBody("""{"installToken":"nonsense"}"""))
        server.start()
        var now = 0L
        val store = MapStore()
        val it = InstallTokens(store) { now }
        assertNull(it.ensure(http, base()))
        assertNull(it.ensure(http, base())) // inside the backoff: no second call
        assertEquals(1, server.requestCount)
        now += InstallTokens.FAILURE_BACKOFF_MS + 1
        assertNull(it.ensure(http, base()))
        assertNull(store.t)
        now += InstallTokens.FAILURE_BACKOFF_MS + 1
        server.shutdown()
        assertNull(it.ensure(http, "http://127.0.0.1:1")) // unreachable: still no throw
    }

    @Test fun `only well-formed tokens are kept or sent`() {
        assertTrue(InstallTokens.looksLikeToken(good))
        assertFalse(InstallTokens.looksLikeToken("v1.short"))
        assertFalse(InstallTokens.looksLikeToken(""))
        val store = MapStore().also { it.t = "garbage" }
        // the prefs store drops what does not look like a token; the map store keeps it, so the check is on the shape itself
        assertFalse(InstallTokens.looksLikeToken(store.token()!!))
    }

    @Test fun `the speech authorize call carries the token once the app has one, and nothing before`() {
        server.start()
        server.enqueue(MockResponse().setResponseCode(404))                    // register: not enabled
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"token":"t","url":"ws://127.0.0.1:1/tts"}"""))
        val src = ReadAloudApiSource(OkHttpClient(), base(), { true }, { "custom:en-us-kristin" }, CloudVoiceCatalog.Empty, installTokens = InstallTokens(MapStore()))
        try { kotlinx.coroutines.runBlocking { src.synthesize("Hello there.", TtsRequest("bella", "en-US")) } } catch (_: Exception) { /* the socket is not the subject */ }
        assertEquals("/api/install/register", server.takeRequest().path)
        val authorize = server.takeRequest()
        assertEquals("/api/realtime-tts/authorize", authorize.path)
        assertNull(authorize.getHeader(InstallTokens.HEADER))
    }

    @Test fun `once registered the authorize call carries the signed token`() {
        server.start()
        server.enqueue(MockResponse().setResponseCode(201).setBody("""{"installToken":"$good"}"""))
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"token":"t","url":"ws://127.0.0.1:1/tts"}"""))
        val src = ReadAloudApiSource(OkHttpClient(), base(), { true }, { "custom:en-us-kristin" }, CloudVoiceCatalog.Empty, installTokens = InstallTokens(MapStore()))
        try { kotlinx.coroutines.runBlocking { src.synthesize("Hello there.", TtsRequest("bella", "en-US")) } } catch (_: Exception) { /* the socket is not the subject */ }
        assertEquals("/api/install/register", server.takeRequest().path)
        val authorize = server.takeRequest()
        assertEquals("/api/realtime-tts/authorize", authorize.path)
        assertEquals(good, authorize.getHeader(InstallTokens.HEADER))
    }
}
