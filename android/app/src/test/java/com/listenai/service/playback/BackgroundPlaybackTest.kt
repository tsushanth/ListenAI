package com.listenai.service.playback

import androidx.media3.common.C
import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundPlaybackTest {

    @Test fun filesPlayWithCpuWakeLockOnly() {
        assertEquals(C.WAKE_MODE_LOCAL, BackgroundPlayback.wakeModeFor("file:/data/user/0/com.listenai/cache/tts_1.wav"))
        assertEquals(C.WAKE_MODE_LOCAL, BackgroundPlayback.wakeModeFor("/data/user/0/com.listenai/cache/tts_1.wav"))
        assertEquals(C.WAKE_MODE_LOCAL, BackgroundPlayback.wakeModeFor(null))
        assertEquals(C.WAKE_MODE_LOCAL, BackgroundPlayback.wakeModeFor(""))
    }

    @Test fun streamedAudioAlsoHoldsTheNetworkAwake() {
        assertEquals(C.WAKE_MODE_NETWORK, BackgroundPlayback.wakeModeFor("https://example.com/preview.mp3"))
        assertEquals(C.WAKE_MODE_NETWORK, BackgroundPlayback.wakeModeFor("  HTTP://example.com/a.mp3"))
    }

    @Test fun serviceStopsWhenPlayerGoesIdle() {
        assertEquals(BackgroundPlayback.ServiceAction.STOP_NOW, BackgroundPlayback.serviceActionFor(Player.STATE_IDLE))
    }

    @Test fun serviceLingersBrieflyAfterAnArticleEnds() {
        assertEquals(BackgroundPlayback.ServiceAction.STOP_AFTER_GRACE, BackgroundPlayback.serviceActionFor(Player.STATE_ENDED))
    }

    @Test fun serviceStaysWhileBufferingOrReady() {
        assertEquals(BackgroundPlayback.ServiceAction.KEEP, BackgroundPlayback.serviceActionFor(Player.STATE_BUFFERING))
        assertEquals(BackgroundPlayback.ServiceAction.KEEP, BackgroundPlayback.serviceActionFor(Player.STATE_READY))
    }

    @Test fun swipingAwayTheAppKeepsPlayingAudioAlive() {
        assertFalse(BackgroundPlayback.stopOnTaskRemoved(playWhenReady = true, mediaItemCount = 1, playbackState = Player.STATE_READY))
        assertFalse(BackgroundPlayback.stopOnTaskRemoved(playWhenReady = true, mediaItemCount = 1, playbackState = Player.STATE_BUFFERING))
    }

    @Test fun swipingAwayTheAppStopsAServiceWithNothingPlaying() {
        assertTrue(BackgroundPlayback.stopOnTaskRemoved(false, 1, Player.STATE_READY))
        assertTrue(BackgroundPlayback.stopOnTaskRemoved(true, 0, Player.STATE_READY))
        assertTrue(BackgroundPlayback.stopOnTaskRemoved(true, 1, Player.STATE_ENDED))
        assertTrue(BackgroundPlayback.stopOnTaskRemoved(true, 1, Player.STATE_IDLE))
    }

    @Test fun emptyPlayerIsNothingToPlay() {
        assertTrue(BackgroundPlayback.hasNothingToPlay(0))
        assertFalse(BackgroundPlayback.hasNothingToPlay(1))
    }

    @Test fun skipStaysInsideTheAudio() {
        assertEquals(15_000L, BackgroundPlayback.skipTarget(5_000, 10_000, 60_000))
        assertEquals(0L, BackgroundPlayback.skipTarget(4_000, -10_000, 60_000))
        assertEquals(60_000L, BackgroundPlayback.skipTarget(55_000, 10_000, 60_000))
        // Unknown duration: only the lower bound applies.
        assertEquals(65_000L, BackgroundPlayback.skipTarget(55_000, 10_000, C.TIME_UNSET))
    }

    @Test fun previewSeekIsLimitedToThePreview() {
        assertEquals(30_000L, BackgroundPlayback.clampSeek(90_000, 30_000))
        assertEquals(10_000L, BackgroundPlayback.clampSeek(10_000, 30_000))
        assertEquals(0L, BackgroundPlayback.clampSeek(-5, 30_000))
        assertEquals(90_000L, BackgroundPlayback.clampSeek(90_000, null))
    }

    @Test fun previousAndNextAreHidden() {
        assertTrue(Player.COMMAND_SEEK_TO_NEXT in BackgroundPlayback.HIDDEN_COMMANDS)
        assertTrue(Player.COMMAND_SEEK_TO_PREVIOUS in BackgroundPlayback.HIDDEN_COMMANDS)
        assertFalse(Player.COMMAND_PLAY_PAUSE in BackgroundPlayback.HIDDEN_COMMANDS)
        assertFalse(Player.COMMAND_SEEK_BACK in BackgroundPlayback.HIDDEN_COMMANDS)
    }

    @Test fun notificationPermissionIsAskedOnceOnAndroid13Plus() {
        assertTrue(NotificationPermissionPolicy.shouldAsk(sdkInt = 34, granted = false, alreadyAsked = false))
        assertFalse(NotificationPermissionPolicy.shouldAsk(34, granted = true, alreadyAsked = false))
        assertFalse(NotificationPermissionPolicy.shouldAsk(34, granted = false, alreadyAsked = true))
        assertFalse(NotificationPermissionPolicy.shouldAsk(32, granted = false, alreadyAsked = false))
    }
}
