package com.listenai.service.tts.chain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.SocketTimeoutException

class InstallIdAndRefusalDetailTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test fun installIdIsMadeOnceAndKept() {
        val f = java.io.File(tmp.root, "sub/tts_install_id")
        val a = InstallId(f).get()!!
        assertTrue(InstallId.valid(a))
        assertEquals(a, InstallId(f).get()) // a new instance reads the same id back
    }

    @Test fun aBrokenStoredIdIsReplaced() {
        val f = tmp.newFile("id")
        f.writeText("not-a-uuid")
        val id = InstallId(f).get()!!
        assertTrue(InstallId.valid(id))
        assertNotEquals("not-a-uuid", f.readText())
    }

    @Test fun nilOrUppercaseGeneratorOutputIsNormalisedOrRefused() {
        assertNull(InstallId(tmp.newFile("a"), { "00000000-0000-0000-0000-000000000000" }).get())
        assertEquals("abcdef01-2345-4678-9abc-def012345678", InstallId(tmp.newFile("b"), { "ABCDEF01-2345-4678-9ABC-DEF012345678" }).get())
    }

    @Test fun refusalDetailFromServerAnswers() {
        assertEquals("402_free_limit_reached", RefusalDetail.fromHttp(402, """{"error":"FREE_LIMIT_REACHED","message":"x"}"""))
        assertEquals("429_rate_limited", RefusalDetail.fromHttp(429, """{"error":"RATE_LIMITED"}"""))
        assertEquals("502_realtime_tts_gateway_unreachable", RefusalDetail.fromHttp(502, """{"error":"realtime-tts gateway unreachable"}"""))
        assertEquals("500", RefusalDetail.fromHttp(500, "<html>oops</html>"))
        assertEquals("503", RefusalDetail.fromHttp(503, null))
    }

    @Test fun refusalDetailIsBoundedAndClean() {
        val d = RefusalDetail.fromHttp(400, """{"error":"${"Q".repeat(200)}"}""")
        assertTrue(d.length <= RefusalDetail.MAX && Regex("^[a-z0-9_]+$").matches(d))
        assertEquals("io_sockettimeoutexception", RefusalDetail.fromThrowable(SocketTimeoutException("https://x/secret")))
        assertEquals("ws_closed_1011", RefusalDetail.fromWs("ws_closed", 1011))
    }

    @Test fun withDetailKeepsTheFailure() {
        val f = ApiFailureMapping.fromHttp(429, "7").withDetail("429_rate_limited")
        assertEquals(FallbackReason.RATE_LIMITED, f.reason)
        assertEquals(7_000L, f.retryAfterMs)
        assertEquals("429_rate_limited", f.detail)
    }
}
