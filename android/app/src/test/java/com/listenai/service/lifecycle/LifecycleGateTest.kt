package com.listenai.service.lifecycle

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LifecycleGateTest {
    private fun gate(
        voice: Boolean = false, url: String = "https://x.supabase.co/functions/v1/lifecycle", key: String = "k",
        consent: Boolean = true, override: Boolean? = null, remote: Boolean? = null, build: Boolean = false,
    ) = LifecycleGate.active(voice, url, key, consent, override, remote, build)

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

    @Test fun `remote config parsing`() {
        assertEquals(true, LifecycleGate.parseRemote("""{"tts":{"apiEnabled":true},"lifecycle":{"enabled":true}}"""))
        assertEquals(false, LifecycleGate.parseRemote("""{"lifecycle": { "enabled" : false }}"""))
        assertNull(LifecycleGate.parseRemote("""{"tts":{"apiEnabled":true}}"""))
        assertNull(LifecycleGate.parseRemote("""{"lifecycle":{"enabled":"yes"}}"""))
        assertNull(LifecycleGate.parseRemote("not json"))
    }
}
