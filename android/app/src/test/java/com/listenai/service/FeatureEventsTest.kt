package com.listenai.service

import com.listenai.data.models.VoicePreset
import com.listenai.data.models.VoiceProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FeatureEventsTest {

    @Test
    fun `event names are valid GA4 names and unique`() {
        val re = Regex("^[a-z][a-z0-9_]{0,39}$")
        FeatureEvents.ALL.forEach { assertTrue(it, re.matches(it)) }
        assertEquals(FeatureEvents.ALL.size, FeatureEvents.ALL.toSet().size)
    }

    @Test
    fun `voice changed params carry codes, never the voice name or id`() {
        val cloned = VoicePreset(id = "cloned_abc123", name = "Grandma Rose", provider = VoiceProvider.SELF_HOSTED, providerVoiceId = "abc123")
        val p = FeatureEvents.voiceChangedParams(cloned, regenerate = true)
        assertEquals(mapOf("voice_kind" to "cloned", "provider" to "self_hosted", "regenerate" to "true"), p)
        assertFalse(p.values.any { it.contains("Grandma") || it.contains("abc123") })

        val builtIn = VoicePreset(id = "af_heart", name = "Heart", isBuiltIn = true, provider = VoiceProvider.KOKORO_ON_DEVICE, providerVoiceId = "af_heart")
        assertEquals("built_in", FeatureEvents.voiceKind(builtIn))
        val character = builtIn.copy(isBuiltIn = false, isCharacterVoice = true)
        assertEquals("character", FeatureEvents.voiceKind(character))
        assertEquals("other", FeatureEvents.voiceKind(builtIn.copy(isBuiltIn = false)))
    }

    @Test
    fun `read text sends a length bucket only`() {
        assertEquals("0", FeatureEvents.lengthBucket(0))
        assertEquals("lt200", FeatureEvents.lengthBucket(199))
        assertEquals("lt1k", FeatureEvents.lengthBucket(200))
        assertEquals("lt5k", FeatureEvents.lengthBucket(4999))
        assertEquals("5k_plus", FeatureEvents.lengthBucket(5000))
        assertEquals(setOf("length_bucket"), FeatureEvents.readTextParams(123).keys)
    }

    @Test
    fun `cloning mode codes`() {
        assertEquals(mapOf("mode" to "attested"), FeatureEvents.cloningParams(true))
        assertEquals(mapOf("mode" to "consent"), FeatureEvents.cloningParams(false))
    }
}
