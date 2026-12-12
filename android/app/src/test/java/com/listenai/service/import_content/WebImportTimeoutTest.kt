package com.listenai.service.import_content

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class WebImportTimeoutTest {
    @Test fun `the default server wait is short, well under the old 30 seconds`() {
        assertTrue(WebImportService.SERVER_CALL_TIMEOUT_MS in 5_000..10_000)
        assertEquals(WebImportService.SERVER_CALL_TIMEOUT_MS, WebImportService().serverClient.callTimeoutMillis.toLong())
    }

    @Test fun `a server that never answers gives up at the deadline so the phone can extract the page`() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
            server.start()
            val service = WebImportService(serverCallTimeoutMs = 500)
            val started = System.nanoTime()
            try {
                runBlocking { service.extractFromServer("https://example.com/", server.url("/").toString().trimEnd('/'), { "token" }) }
                fail("expected a timeout")
            } catch (e: java.io.IOException) {
                // okhttp throws InterruptedIOException("timeout") for a call deadline
            }
            val tookMs = (System.nanoTime() - started) / 1_000_000
            assertTrue("gave up after $tookMs ms", tookMs in 400..5_000)
        }
    }
}
