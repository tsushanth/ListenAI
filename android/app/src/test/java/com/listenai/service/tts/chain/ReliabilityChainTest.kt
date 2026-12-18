package com.listenai.service.tts.chain

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

private fun audio(ms: Int = 1000) = PcmChunk(ByteArray(24_000 * 2 * ms / 1000), 24_000)

private class RSource(
    override val id: SourceId,
    private val unavailable: () -> FallbackReason? = { null },
    private val behave: suspend (call: Int) -> PcmChunk = { audio() },
) : TtsSource {
    val calls = AtomicInteger()
    override suspend fun unavailableReason(request: TtsRequest) = unavailable()
    override suspend fun synthesize(text: String, request: TtsRequest): PcmChunk = behave(calls.incrementAndGet())
}

private val SPANISH = (1..8).joinToString(" ") { "Esta es la frase número $it del párrafo de prueba." }
private val ES = TtsRequest(voiceId = "bella", language = "es")

/** Reliability fixes: a cloud "rate limited" in the middle of a read, and the answer shown when nothing could speak. */
@OptIn(ExperimentalCoroutinesApi::class)
class ReliabilityChainTest {

    private fun TestScope.chain(api: TtsSource, system: TtsSource, config: ChainConfig = ChainConfig()) = TtsSourceChain(
        sources = listOf(api, system).associateBy { it.id },
        order = { listOf(SourceId.API, SourceId.SYSTEM) },
        config = config,
        nowMs = { currentTime },
    )

    @Test fun `rate limited mid-document with a phone voice for the language - the phone reads the rest`() = runTest {
        val api = RSource(SourceId.API) { call -> if (call == 1) audio() else throw SourceFailure(FallbackReason.RATE_LIMITED) }
        val system = RSource(SourceId.SYSTEM)
        val out = chain(api, system, ChainConfig(nonEnglishMaxChunkChars = 120, nonEnglishFirstChunkChars = 60)).speak(SPANISH, ES).toList()
        assertEquals(out.indices.toList(), out.map { it.index })
        assertEquals(SourceId.API, out.first().source)
        assertTrue("the rest came from the phone", out.drop(1).isNotEmpty() && out.drop(1).all { it.source == SourceId.SYSTEM })
    }

    @Test fun `rate limited and no phone voice - waits once, then the cloud serves the read instead of failing it`() = runTest {
        // The cloud says "busy" once (the other prefetched chunk finds it cooling down), then recovers.
        val api = RSource(SourceId.API) { call -> if (call == 1) throw SourceFailure(FallbackReason.RATE_LIMITED) else audio() }
        val system = RSource(SourceId.SYSTEM, unavailable = { FallbackReason.LANGUAGE_MISSING })
        val c = chain(api, system, ChainConfig(nonEnglishMaxChunkChars = 120, nonEnglishFirstChunkChars = 60))
        val out = c.speak(SPANISH, ES).toList()
        assertTrue(out.isNotEmpty() && out.all { it.source == SourceId.API })
        assertTrue("waited the default 6 s once, virtual time was $currentTime", currentTime >= 6_000)
    }

    @Test fun `cloud failed the last read and no phone voice - the next read asks the cloud again instead of failing unasked`() = runTest {
        // A brief server error ends the first read (nothing else can speak); the cloud is fine again right after.
        val api = RSource(SourceId.API) { call -> if (call <= 2) throw SourceFailure(FallbackReason.SERVER_ERROR) else audio() }
        val system = RSource(SourceId.SYSTEM, unavailable = { FallbackReason.LANGUAGE_MISSING })
        val c = chain(api, system)
        try {
            c.speak("Hello there.", TtsRequest("bella", "en")).toList()
            fail("expected NoSourceAvailableException")
        } catch (e: NoSourceAvailableException) {
            assertEquals(FallbackReason.SERVER_ERROR, e.failures[SourceId.API])
        }
        // Within the cooldown: the cloud is the only voice, so it is asked again rather than skipped.
        val out = c.speak("Hello again.", TtsRequest("bella", "en")).toList()
        assertTrue(out.isNotEmpty() && out.all { it.source == SourceId.API })
        assertEquals(3, api.calls.get())
    }

    @Test fun `cloud cooling down after a server error is still skipped when the phone can read`() = runTest {
        val api = RSource(SourceId.API) { call -> if (call <= 2) throw SourceFailure(FallbackReason.SERVER_ERROR) else audio() }
        val system = RSource(SourceId.SYSTEM)
        val c = chain(api, system)
        c.speak("Hello there.", TtsRequest("bella", "en")).toList()
        val out = c.speak("Hello again.", TtsRequest("bella", "en")).toList()
        assertTrue(out.all { it.source == SourceId.SYSTEM })
        assertEquals(2, api.calls.get())
    }

    @Test fun `rate limited with a Retry-After beyond the wait limit is not waited for`() = runTest {
        val api = RSource(SourceId.API) { throw SourceFailure(FallbackReason.RATE_LIMITED, retryAfterMs = 61_000) }
        val system = RSource(SourceId.SYSTEM, unavailable = { FallbackReason.LANGUAGE_MISSING })
        try {
            chain(api, system).speak("Una frase corta.", ES).toList()
            fail("expected NoSourceAvailableException")
        } catch (e: NoSourceAvailableException) {
            assertTrue("no long wait, virtual time $currentTime", currentTime < 6_000)
            assertEquals(FallbackReason.RATE_LIMITED, e.failures[SourceId.API])
        }
    }

    @Test fun `still rate limited after the one wait - ends with the busy message and not install-a-voice`() = runTest {
        val api = RSource(SourceId.API) { throw SourceFailure(FallbackReason.RATE_LIMITED) }
        val system = RSource(SourceId.SYSTEM, unavailable = { FallbackReason.LANGUAGE_MISSING })
        try {
            chain(api, system).speak("Una frase corta.", ES).toList()
            fail("expected NoSourceAvailableException")
        } catch (e: NoSourceAvailableException) {
            assertEquals(UserAction.CloudBusy, e.action)
            assertEquals(2, api.calls.get())
        }
    }

    @Test fun `rate limited with a Retry-After of 60 s and no phone voice - waits for it, then retries the cloud once`() = runTest {
        val api = RSource(SourceId.API) { call -> if (call == 1) throw SourceFailure(FallbackReason.RATE_LIMITED, retryAfterMs = 60_000) else audio() }
        val system = RSource(SourceId.SYSTEM, unavailable = { FallbackReason.LANGUAGE_MISSING })
        val out = chain(api, system).speak("Una frase corta.", ES).toList()
        assertTrue(out.isNotEmpty() && out.all { it.source == SourceId.API })
        assertTrue("waited the 60 s Retry-After, virtual time was $currentTime", currentTime >= 60_000)
        assertEquals(2, api.calls.get())
    }

    @Test fun `free limit and no phone voice - ends with the free-limit message, not install-a-voice, and does not wait`() = runTest {
        val api = RSource(SourceId.API) { throw SourceFailure(FallbackReason.FREE_LIMIT, retryAfterMs = 3_600_000) }
        val system = RSource(SourceId.SYSTEM, unavailable = { FallbackReason.LANGUAGE_MISSING })
        val c = chain(api, system)
        try {
            c.speak("日本語の短い文です。", TtsRequest("bella", "ja")).toList()
            fail("expected NoSourceAvailableException")
        } catch (e: NoSourceAvailableException) {
            assertEquals(UserAction.FreeLimitReached, e.action)
            assertEquals(1, api.calls.get())
            assertTrue("no wait, virtual time $currentTime", currentTime < 6_000)
        }
        // The next read within the hour finds the cloud paused for the free limit and says the same, without asking it again.
        try {
            c.speak("もう一つの文です。", TtsRequest("bella", "ja")).toList()
            fail("expected NoSourceAvailableException")
        } catch (e: NoSourceAvailableException) {
            assertEquals(UserAction.FreeLimitReached, e.action)
            assertEquals(1, api.calls.get())
        }
    }

    @Test fun `free limit with a phone voice for the language - the phone reads it`() = runTest {
        val api = RSource(SourceId.API) { throw SourceFailure(FallbackReason.FREE_LIMIT) }
        val system = RSource(SourceId.SYSTEM)
        val out = chain(api, system).speak("Una frase corta.", ES).toList()
        assertTrue(out.isNotEmpty() && out.all { it.source == SourceId.SYSTEM })
    }

    @Test fun `free limit and no engine at all - still the free-limit message`() {
        val c = TtsSourceChain(sources = emptyMap(), order = { emptyList() })
        assertEquals(UserAction.FreeLimitReached, c.actionFor(mapOf(SourceId.API to FallbackReason.FREE_LIMIT, SourceId.SYSTEM to FallbackReason.ENGINE_MISSING), ES))
        assertEquals(UserAction.CloudBusy, c.actionFor(mapOf(SourceId.API to FallbackReason.RATE_LIMITED, SourceId.SYSTEM to FallbackReason.LANGUAGE_MISSING), ES))
        assertEquals(UserAction.InstallVoiceData("es"), c.actionFor(mapOf(SourceId.API to FallbackReason.QUOTA, SourceId.SYSTEM to FallbackReason.LANGUAGE_MISSING), ES))
    }

    @Test fun `cloud refuses the language and the phone has no voice - asks to install voice data`() = runTest {
        val api = RSource(SourceId.API, unavailable = { FallbackReason.UNSUPPORTED_LANGUAGE })
        val system = RSource(SourceId.SYSTEM, unavailable = { FallbackReason.LANGUAGE_MISSING })
        try {
            chain(api, system).speak("你好,世界。", TtsRequest("bella", "zh")).toList()
            fail("expected NoSourceAvailableException")
        } catch (e: NoSourceAvailableException) {
            assertEquals(UserAction.InstallVoiceData("zh"), e.action)
        }
    }

    // ---- the phone's engines ----

    @Test fun `engines are asked in order Google, Samsung, the rest, and never our own`() {
        val installed = listOf("com.acme.tts", "com.samsung.SMT", "com.listenai.voice", "com.google.android.tts", "com.abc.tts")
        assertEquals(listOf("com.google.android.tts", "com.samsung.SMT", "com.abc.tts", "com.acme.tts"), TtsEnginePicker.order(installed, "com.listenai"))
        assertEquals(listOf("com.samsung.SMT"), TtsEnginePicker.order(listOf("com.samsung.SMT", "com.samsung.SMT")))
        assertEquals(emptyList<String>(), TtsEnginePicker.order(emptyList()))
        assertEquals(emptyList<String>(), TtsEnginePicker.order(listOf("com.listenai.voice", "org.me"), "org.me"))
        assertEquals("com.google.android.tts", TtsEnginePicker.pick(installed))
    }

    @Test fun `the best answer among engines wins`() {
        assertEquals(LanguageVoiceState.USABLE, LanguageVoiceState.best(listOf(LanguageVoiceState.MISSING, LanguageVoiceState.USABLE)))
        assertEquals(LanguageVoiceState.LISTED_UNUSABLE, LanguageVoiceState.best(listOf(LanguageVoiceState.MISSING, LanguageVoiceState.LISTED_UNUSABLE)))
        assertEquals(LanguageVoiceState.MISSING, LanguageVoiceState.best(listOf(LanguageVoiceState.MISSING, LanguageVoiceState.NO_ENGINE)))
        assertEquals(LanguageVoiceState.NO_ENGINE, LanguageVoiceState.best(emptyList()))
        assertNull(null)
    }
}
