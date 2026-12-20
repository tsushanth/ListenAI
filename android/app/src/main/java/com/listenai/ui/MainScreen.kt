package com.listenai.ui

import android.app.Activity
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.listenai.service.playback.AudioPlaybackService
import com.listenai.service.playback.AudioPlaybackStatus
import com.listenai.service.import_content.IncomingContentHolder
import com.listenai.ui.common.AskForReviewWhenSettled
import com.listenai.ui.common.ShowWhatsNewWhenSettled
import com.listenai.ui.import_content.IncomingContentSheet
import com.listenai.ui.navigation.BottomNavBar
import com.listenai.ui.navigation.NavGraph
import com.listenai.ui.navigation.Screen
import com.listenai.ui.playback.MiniPlayer
import org.koin.compose.koinInject

/**
 * Main screen with bottom navigation and mini player
 */
@Composable
fun MainScreen() {
    val navController = rememberNavController()
    val context = LocalContext.current
    val playbackService: AudioPlaybackService = koinInject()

    // Observe playback state
    val playbackState by playbackService.playbackState.collectAsState()
    val currentArticle by playbackService.currentArticle.collectAsState()

    // Get current route to determine if we should show mini player
    val navBackStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = navBackStackEntry?.destination?.route
    // Last screen for the install lifecycle record (route name only, arguments are dropped); no-op while the feature is off.
    androidx.compose.runtime.LaunchedEffect(currentRoute) {
        com.listenai.service.lifecycle.LifecycleReporter.onScreen(currentRoute)
        com.listenai.service.lifecycle.FeedbackPrompts.onNavigation()
    }

    // Show mini player when:
    // 1. There's an article loaded
    // 2. Playback is active (playing or paused)
    // 3. We're NOT on the player screen
    val isOnPlayerScreen = currentRoute?.startsWith("player/") == true
    val hasActivePlayback = currentArticle != null &&
        playbackState.status in listOf(AudioPlaybackStatus.PLAYING, AudioPlaybackStatus.PAUSED)
    val showMiniPlayer = hasActivePlayback && !isOnPlayerScreen

    // Calculate time remaining
    val timeRemainingMs = if (playbackState.duration > 0) {
        ((playbackState.duration - playbackState.currentTime) * 1000).toLong()
    } else {
        0L
    }

    Scaffold(
        bottomBar = {
            Column {
                // Mini player above bottom nav
                if (showMiniPlayer) {
                    MiniPlayer(
                        title = currentArticle?.title ?: "Unknown",
                        author = currentArticle?.siteName,
                        isPlaying = playbackState.status == AudioPlaybackStatus.PLAYING,
                        progress = playbackState.progress,
                        timeRemaining = timeRemainingMs,
                        onPlayPause = { playbackService.togglePlayPause() },
                        onClose = { playbackService.stop() },
                        onClick = {
                            // Navigate to full player
                            currentArticle?.let { article ->
                                navController.navigate(Screen.Player.createRoute(article.id))
                            }
                        }
                    )
                }

                // Bottom navigation
                BottomNavBar(navController = navController)
            }
        }
    ) { paddingValues ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                // The Scaffold already reserved the system-bar insets above. Without consuming them, every screen's
                // Material TopAppBar adds the status-bar inset a second time (a big empty band above each header).
                .consumeWindowInsets(paddingValues)
        ) {
            NavGraph(navController = navController)
        }
    }

    // Widget "Continue listening" tap
    val openArticleId by IncomingContentHolder.openArticleId.collectAsState()
    LaunchedEffect(openArticleId) {
        openArticleId?.let { navController.navigate(Screen.Player.createRoute(it)) }
        if (openArticleId != null) IncomingContentHolder.consumeOpenArticle()
    }

    // Content shared/opened from another app (Share, "Read aloud" text selection, Open with)
    val incoming by IncomingContentHolder.pending.collectAsState()

    // Play review: a remembered success (a long or finished listen) is asked about when the user is back browsing.
    val browsingAtRest = (currentRoute == Screen.Home.route || currentRoute == Screen.Library.route) &&
        playbackState.status != AudioPlaybackStatus.PLAYING && playbackState.status != AudioPlaybackStatus.LOADING &&
        incoming == null
    AskForReviewWhenSettled(atRest = browsingAtRest, placement = com.listenai.service.review.ReviewAsk.PLACEMENT_HOME, key = currentRoute)
    // Changelog card (update available / what's new); never in the same launch as the review ask.
    ShowWhatsNewWhenSettled(atRest = browsingAtRest)
    incoming?.let { content ->
        IncomingContentSheet(
            content = content,
            onDismiss = { IncomingContentHolder.clear() },
            onReadNow = { articleId ->
                IncomingContentHolder.clear()
                navController.navigate(Screen.Player.createRoute(articleId))
            }
        )
    }
}
