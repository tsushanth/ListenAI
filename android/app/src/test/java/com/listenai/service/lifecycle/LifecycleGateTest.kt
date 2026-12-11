package com.listenai.service.lifecycle

import com.listenai.service.ConsentState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LifecycleGateTest {
    private fun gate(
        voice: Boolean = false, url: String = "https://x.supabase.co/functions/v1/lifecycle", key: String = "k",
        consent: Boolean = true, acked: Boolean = true, override: Boolean? = null, remote: Boolean? = null, build: Boolean = false,
    ) = LifecycleGate.active(voice, url, key, consent, acked, override, remote, build)

    @Test fun `off by default - nothing set means off`() = assertFalse(gate())

    @Test fun `build default or remote switch turns it on when everything else holds`() {
        assertTrue(gate(build = true)); assertTrue(gate(remote = true))
    }

    @Test fun `remote beats the build default and a local override beats both`() {
        assertFalse(gate(build = true, remote = false)); assertTrue(gate(remote = false, override = true)); assertFalse(gate(build = true, remote = true, override = false))
    }

    @Test fun `no switch can bypass consent, the endpoint, the key or the voice flavor`() {
        assertFalse(gate(override = true, consent = false))
        assertFalse(gate(override = true, url = "")); assertFalse(gate(override = true, url = "http://insecure.example"))
        assertFalse(gate(override = true, key = "")); assertFalse(gate(override = true, voice = true))
    }

    @Test fun `a yes given under the old Firebase-only wording is not enough until the new wording is accepted`() {
        assertFalse(gate(build = true, acked = false))
        assertTrue(gate(build = true, acked = true))
        assertFalse(gate(override = true, consent = false, acked = true))
    }

    @Test fun `which consent screen is shown`() {
        // flag off: exactly today's behaviour, nobody is asked again
        assertEquals(ConsentPrompt.ASK, ConsentWording.prompt(false, ConsentState.UNSET, false))
        assertEquals(ConsentPrompt.NONE, ConsentWording.prompt(false, ConsentState.GRANTED, false))
        assertEquals(ConsentPrompt.NONE, ConsentWording.prompt(false, ConsentState.DECLINED, false))
        // flag on: new people see the new wording, earlier yes-sayers are asked once more, decliners are left alone
        assertEquals(ConsentPrompt.ASK, ConsentWording.prompt(true, ConsentState.UNSET, false))
        assertEquals(ConsentPrompt.REASK, ConsentWording.prompt(true, ConsentState.GRANTED, false))
        assertEquals(ConsentPrompt.NONE, ConsentWording.prompt(true, ConsentState.GRANTED, true))
        assertEquals(ConsentPrompt.NONE, ConsentWording.prompt(true, ConsentState.DECLINED, false))
    }

    @Test fun `switch part alone ignores consent`() {
        assertTrue(LifecycleGate.featureOn(false, "https://x.supabase.co/functions/v1/lifecycle", "k", null, null, true))
        assertFalse(LifecycleGate.featureOn(true, "https://x.supabase.co/functions/v1/lifecycle", "k", true, null, true))
        assertFalse(LifecycleGate.featureOn(false, "", "k", true, null, true))
    }

    @Test fun `remote config parsing`() {
        assertEquals(true, LifecycleGate.parseRemote("""{"tts":{"apiEnabled":true},"lifecycle":{"enabled":true}}"""))
        assertEquals(false, LifecycleGate.parseRemote("""{"lifecycle": { "enabled" : false }}"""))
        assertNull(LifecycleGate.parseRemote("""{"tts":{"apiEnabled":true}}"""))
        assertNull(LifecycleGate.parseRemote("""{"lifecycle":{"enabled":"yes"}}"""))
        assertNull(LifecycleGate.parseRemote("not json"))
    }
}
