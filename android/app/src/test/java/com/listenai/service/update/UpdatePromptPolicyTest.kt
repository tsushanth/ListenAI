package com.listenai.service.update

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

class UpdatePromptPolicyTest {
    private val now = 1_800_000_000_000L
    private val day = TimeUnit.DAYS.toMillis(1)

    private fun prompt(
        installerIsPlay: Boolean = true,
        updateAvailable: Boolean = true,
        flexibleAllowed: Boolean = true,
        stalenessDays: Int? = 5,
        versionCode: Int = 108,
        lastPromptedVersion: Int = 0,
        lastPromptedAtMillis: Long = 0L,
        nowMillis: Long = now,
        canInterrupt: () -> Boolean = { true },
    ) = UpdatePromptPolicy.shouldPrompt(
        installerIsPlay, updateAvailable, flexibleAllowed, stalenessDays, versionCode,
        lastPromptedVersion, lastPromptedAtMillis, nowMillis, canInterrupt,
    )

    @Test fun `prompts when every rule is met`() = assertTrue(prompt())

    @Test fun `not installed by Play never prompts`() = assertFalse(prompt(installerIsPlay = false))

    @Test fun `no update available never prompts`() = assertFalse(prompt(updateAvailable = false))

    @Test fun `flexible not allowed never prompts`() = assertFalse(prompt(flexibleAllowed = false))

    @Test fun `staleness under two days waits`() {
        assertFalse(prompt(stalenessDays = 0))
        assertFalse(prompt(stalenessDays = 1))
    }

    @Test fun `staleness of two days or more prompts`() {
        assertTrue(prompt(stalenessDays = 2))
        assertTrue(prompt(stalenessDays = 30))
    }

    @Test fun `unknown staleness prompts`() = assertTrue(prompt(stalenessDays = null))

    @Test fun `same version prompted under seven days ago is suppressed`() {
        assertFalse(prompt(lastPromptedVersion = 108, lastPromptedAtMillis = now - 1))
        assertFalse(prompt(lastPromptedVersion = 108, lastPromptedAtMillis = now - 6 * day))
        assertFalse(prompt(lastPromptedVersion = 108, lastPromptedAtMillis = now))
    }

    @Test fun `same version prompted seven days ago or more prompts again`() {
        assertTrue(prompt(lastPromptedVersion = 108, lastPromptedAtMillis = now - 7 * day))
        assertTrue(prompt(lastPromptedVersion = 108, lastPromptedAtMillis = now - 30 * day))
    }

    @Test fun `a newer version prompts even right after an older prompt`() {
        assertTrue(prompt(versionCode = 109, lastPromptedVersion = 108, lastPromptedAtMillis = now - 1))
    }

    @Test fun `a clock set back does not lock the prompt out`() {
        assertTrue(prompt(lastPromptedVersion = 108, lastPromptedAtMillis = now + day))
    }

    @Test fun `canInterrupt false blocks the prompt`() = assertFalse(prompt(canInterrupt = { false }))

    @Test fun `canInterrupt defaults to true and is not asked when another rule fails`() {
        var asked = false
        assertFalse(prompt(updateAvailable = false, canInterrupt = { asked = true; true }))
        assertFalse(asked)
        assertTrue(UpdatePromptPolicy.shouldPrompt(true, true, true, 3, 108, 0, 0L, now))
    }

    @Test fun `immediate is off by default whatever the priority`() {
        assertFalse(UpdatePromptPolicy.IMMEDIATE_ENABLED)
        assertFalse(UpdatePromptPolicy.useImmediate(updatePriority = 5, immediateAllowed = true))
    }
}
