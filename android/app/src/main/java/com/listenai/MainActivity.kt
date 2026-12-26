package com.listenai

import android.content.Intent
import android.os.Bundle
import com.kreativekoala.paywallkit.manager.PromoCodeManager
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.lifecycleScope
import com.listenai.service.AppOpenTracker
import com.listenai.service.FirebaseAnalyticsHelper
import com.listenai.service.auth.GoogleAuthService
import com.listenai.service.billing.FreeLimit
import com.listenai.service.billing.RevenueCatManager
import com.listenai.service.import_content.IncomingContentHolder
import com.listenai.service.import_content.IncomingContentParser
import com.listenai.widget.ReadAloudWidget
import androidx.glance.appwidget.updateAll
import com.listenai.ui.MainScreen
import com.listenai.ui.onboarding.OnboardingManager
import com.listenai.ui.onboarding.OnboardingScreen
import com.listenai.ui.privacy.AnalyticsConsentDialog
import com.listenai.ui.subscription.ReadAloudPaywall
import com.listenai.ui.theme.ListenAITheme
import com.kreativekoala.ratingkit.RatingKit
import com.listenai.service.review.ReviewAsk
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.koin.android.ext.android.inject

class MainActivity : AppCompatActivity() {

    private lateinit var onboardingManager: OnboardingManager
    private val authService: GoogleAuthService by inject()

    /** True while the free-limit paywall is up (the server reported today's free limit used; see FreeLimit). */
    private var showPaywall by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PromoCodeManager.handleIntent(intent)
        enableEdgeToEdge()

        // Track app open for RatingKit
        RatingKit.trackAppOpen(this)

        // Only a purchase made now counts, never a subscription that billing merely reports at launch. The short wait lets
        // the paywall close first.
        lifecycleScope.launch {
            RevenueCatManager.getInstance().newPurchases.collect {
                delay(ReviewAsk.SETTLE_MILLIS)
                ReviewAsk.onPurchase(this@MainActivity)
            }
        }

        // Install lifecycle + feedback prompts (no-ops while the feature is off). A rotation is not a new session.
        if (savedInstanceState == null) {
            val daysAway = com.listenai.service.lifecycle.LifecycleReporter.onSessionStart()
            com.listenai.service.lifecycle.FeedbackPrompts.onColdStart(this, daysAway)
        }

        // Initialize onboarding manager
        onboardingManager = OnboardingManager.getInstance(this)

        // Increment app open count (once per session/cold start)
        val openCount = AppOpenTracker.incrementOpenCount()
        Log.d("MainActivity", "App open count: $openCount")

        val revenueCatManager = RevenueCatManager.getInstance()
        // No paywall at launch or in onboarding. It appears only when the server says a free user has used today's free
        // cloud-voice sessions, at most once per UTC day. Reading carries on with the phone's voice when it has one for the
        // language; otherwise the player says the free voice is used up (Upgrade or Back).
        lifecycleScope.launch {
            FreeLimit.hits.collect {
                val ctx = this@MainActivity
                if (!showPaywall && FreeLimit.shouldShow(revenueCatManager.isPremium.value, FreeLimit.lastShownDay(ctx), System.currentTimeMillis())) {
                    FreeLimit.markShown(ctx)
                    showPaywall = true
                }
            }
        }

        // Once the user has Pro, forget the free-limit pause on the ReadAloud voice so the next read can use it at once.
        lifecycleScope.launch {
            revenueCatManager.isPremium.collect { premium ->
                if (premium) runCatching { com.listenai.service.tts.chain.TtsChainProvider.get(this@MainActivity).inApp.resetCooldowns() }
            }
        }

        // Handle OAuth redirect if launched from browser
        handleOAuthRedirect(intent)
        // A rotation or other recreation re-delivers the original intent; only a fresh launch should act on it,
        // otherwise an already-imported share reopens its "Read this aloud" sheet.
        if (savedInstanceState == null) handleIncomingContent(intent)

        setContent {
            ListenAITheme {
                // Opt-in analytics choice; draws over everything while unanswered.
                AnalyticsConsentDialog()
                // One optional feedback question at a risk moment; draws nothing unless a prompt is pending.
                com.listenai.ui.feedback.FeedbackPromptHost()
                val hasCompletedOnboarding by onboardingManager.hasCompletedOnboarding.collectAsState()
                val isPremium by revenueCatManager.isPremium.collectAsState()

                // Dismiss paywall if user becomes premium
                if (isPremium && showPaywall) {
                    showPaywall = false
                }

                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background
                ) {
                    Box(Modifier.fillMaxSize()) {
                        // The app stays composed under the paywall, so closing it returns to exactly where the user was
                        // (usually the player, still reading with the phone's voice).
                        if (hasCompletedOnboarding) {
                            MainScreen()
                        } else {
                            OnboardingScreen(
                                onboardingManager = onboardingManager,
                                onComplete = {
                                    // State is already updated by OnboardingManager
                                }
                            )
                        }
                        if (showPaywall) {
                            // Registered after the app's own handlers, so Back closes the paywall (and only it).
                            BackHandler { showPaywall = false }
                            LaunchedEffect(Unit) {
                                FirebaseAnalyticsHelper.logPaywallViewed("free_limit")
                                revenueCatManager.recordPaywallView("free_limit")
                            }
                            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                                ReadAloudPaywall(
                                    placement = "free_limit",
                                    message = stringResource(R.string.free_limit_reached),
                                    onDismiss = { showPaywall = false }
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        com.listenai.service.lifecycle.FeedbackPrompts.onUiVisible(true)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleOAuthRedirect(intent)
        handleIncomingContent(intent)
    }

    private var pasteRequested = false

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && pasteRequested) {
            pasteRequested = false
            val clip = (getSystemService(CLIPBOARD_SERVICE) as android.content.ClipboardManager).primaryClip
            val text = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString()
            val content = IncomingContentParser.classifyText(text)
            if (content != null) {
                IncomingContentHolder.offer(content)
            } else {
                android.widget.Toast.makeText(this, R.string.widget_clipboard_empty, android.widget.Toast.LENGTH_SHORT).show()
            }
        }
    }

    override fun onStop() {
        super.onStop()
        com.listenai.service.lifecycle.FeedbackPrompts.onUiVisible(false)
        // Keep the home-screen widget's "continue listening" card current.
        lifecycleScope.launch { runCatching { ReadAloudWidget().updateAll(applicationContext) } }
    }

    private fun handleIncomingContent(intent: Intent?) {
        // Skip relaunches from recents/history so a stale share isn't re-offered.
        if (intent == null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        // A tap on one of our notices: log notif_opened {kind}; the "audio ready/failed" notices open their article.
        when (com.listenai.service.notification.ContinueListening.onLaunchIntent(intent)) {
            com.listenai.service.notification.TTSNotificationService.TYPE_ARTICLE_TTS,
            com.listenai.service.notification.TTSNotificationService.TYPE_ARTICLE_TTS_FAILED ->
                intent.getStringExtra(com.listenai.service.notification.TTSNotificationService.EXTRA_ARTICLE_ID)
                    ?.let { IncomingContentHolder.requestOpenArticle(it) }
        }
        when (intent.action) {
            ReadAloudWidget.ACTION_RESUME ->
                IncomingContentHolder.requestOpenArticle(intent.getStringExtra(ReadAloudWidget.EXTRA_ARTICLE_ID))
            // The clipboard is only readable once the window has focus; see onWindowFocusChanged.
            ReadAloudWidget.ACTION_PASTE_AND_READ -> pasteRequested = true
        }
        IncomingContentHolder.offer(IncomingContentParser.parse(intent, contentResolver))
    }

    private fun handleOAuthRedirect(intent: Intent?) {
        val uri = intent?.data ?: return
        if (com.listenai.service.auth.GoogleAuthCallbacks.deliver(uri.toString())) {
            // Supabase browser OAuth (PKCE) callback for voice-cloning sign-in.
            return
        }
        if (uri.scheme?.startsWith("com.googleusercontent.apps") == true) {
            Log.d("MainActivity", "Handling OAuth redirect: $uri")
            lifecycleScope.launch {
                authService.handleOAuthRedirect(uri)
            }
        }
    }
}
