package com.listenai

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import com.kreativekoala.paywallkit.manager.PromoCodeManager
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.lifecycle.lifecycleScope
import com.listenai.service.AppOpenTracker
import com.listenai.service.FirebaseAnalyticsHelper
import com.listenai.service.PaywallPolicy
import com.listenai.service.PaywallRemoteConfig
import com.listenai.service.auth.GoogleAuthService
import com.listenai.service.billing.RevenueCatManager
import com.listenai.service.import_content.IncomingContentHolder
import com.listenai.service.import_content.IncomingContentParser
import com.listenai.widget.ReadAloudWidget
import androidx.glance.appwidget.updateAll
import com.listenai.ui.MainScreen
import com.listenai.ui.onboarding.OnboardingManager
import com.listenai.ui.onboarding.OnboardingScreen
import com.listenai.ui.privacy.AnalyticsConsentDialog
import com.listenai.ui.subscription.PaywallWaiting
import com.listenai.ui.theme.ListenAITheme
import com.kreativekoala.paywallkit.models.PaywallFeature
import com.kreativekoala.paywallkit.models.PaywallProduct
import com.kreativekoala.paywallkit.models.PaywallTheme
import com.kreativekoala.paywallkit.view.PaywallView
import com.kreativekoala.ratingkit.RatingKit
import com.listenai.service.review.ReviewAsk
import com.revenuecat.purchases.PackageType
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.koin.android.ext.android.inject

class MainActivity : AppCompatActivity() {

    private lateinit var onboardingManager: OnboardingManager
    private val authService: GoogleAuthService by inject()

    /** Tracks whether the soft paywall should be shown */
    private var showPaywall by mutableStateOf(false)

    /** Tracks whether the user dismissed the paywall this session */
    private var paywallDismissed by mutableStateOf(false)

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
        Log.d("MainActivity", "App open count: $openCount / ${AppOpenTracker.FREE_OPEN_LIMIT}")

        // Check if we need to show the paywall
        val revenueCatManager = RevenueCatManager.getInstance()
        // The paywall shows only after the user has had a chance to get value (or has opened the
        // app many times without listening), and at most once per cooldown. See PaywallPolicy.
        if (PaywallPolicy.shouldShow(
                openCount = openCount,
                hasListened = AppOpenTracker.hasListened(),
                lastShownAtMs = AppOpenTracker.lastPaywallShownAt(),
                nowMs = System.currentTimeMillis(),
                isPremium = revenueCatManager.isPremium.value,
                config = PaywallRemoteConfig.current(this)
            )
        ) {
            showPaywall = true
            // Starts the cooldown now, not once the products have loaded: with no network they never do, and the paywall
            // would come back on every launch.
            AppOpenTracker.markPaywallShown()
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
                val packages by revenueCatManager.packages.collectAsState()

                // Dismiss paywall if user becomes premium
                if (isPremium && showPaywall) {
                    showPaywall = false
                }

                // Back closes the paywall (and only it), whatever it is showing: products, spinner or the error.
                BackHandler(enabled = showPaywall && !paywallDismissed) { paywallDismissed = true }

                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background
                ) {
                    when {
                        // Soft paywall after free limit exceeded
                        showPaywall && !paywallDismissed -> {
                            // Wait for products to load; if they do not (no network, no products in the store), say so with Retry and Close.
                            if (packages.isEmpty()) {
                                PaywallWaiting(
                                    onRetry = { lifecycleScope.launch { revenueCatManager.loadOfferings() } },
                                    onClose = { paywallDismissed = true },
                                )
                            } else {
                                // Map RevenueCat packages to PaywallKit products
                                val paywallProducts = packages.map { pkg ->
                                    PaywallProduct(
                                        id = pkg.product.id,
                                        localizedPrice = pkg.product.price.formatted,
                                        price = pkg.product.price.amountMicros / 1_000_000.0,
                                        currencyCode = pkg.product.price.currencyCode,
                                        trialDays = 3,
                                        period = when (pkg.packageType) {
                                            PackageType.WEEKLY -> PaywallProduct.Period.WEEKLY
                                            PackageType.MONTHLY -> PaywallProduct.Period.MONTHLY
                                            PackageType.ANNUAL -> PaywallProduct.Period.YEARLY
                                            else -> PaywallProduct.Period.MONTHLY
                                        }
                                    )
                                }

                                val features = listOf(
                                    PaywallFeature("\uD83D\uDD0A", "Unlimited Listening", "Listen without limits"),
                                    PaywallFeature("\uD83C\uDF99\uFE0F", "Premium Voices", "Natural AI voices"),
                                    PaywallFeature("\uD83D\uDCC4", "Any Document", "PDF, ePub, web pages"),
                                    PaywallFeature("\u26A1", "Speed Controls", "Adjust playback speed"),
                                    PaywallFeature("\uD83D\uDCE5", "Offline Mode", "Download for offline")
                                )

                                val activity = this@MainActivity as Activity

                                LaunchedEffect(Unit) {
                                    AppOpenTracker.markPaywallShown()
                                    FirebaseAnalyticsHelper.logPaywallViewed("open_policy")
                                    revenueCatManager.recordPaywallView("open_policy")
                                }

                                PaywallView(
                                    appId = "readaloudai",
                                    placement = if (com.kreativekoala.paywallkit.manager.PromoCodeManager.activeCode != null) "promo_code_onboarding" else "onboarding",
                                    appName = "ReadAloud AI",
                                    features = features,
                                    products = paywallProducts,
                                    theme = PaywallTheme(
                                        accent = Color(0xFF6C63FF),
                                        accent2 = Color(0xFF9C27B0)
                                    ),
                                    // One dismissal, not the multi-screen win-back chain, for returning users.
                                    showWinback = false,
                                    isDismissible = true,
                                    onPurchase = { productId ->
                                        val pkg = packages.firstOrNull { it.product.id == productId }
                                        if (pkg != null) {
                                            lifecycleScope.launch {
                                                revenueCatManager.purchase(activity, pkg)
                                                // The review ask follows newPurchases (above), whichever screen sold it.
                                            }
                                        }
                                    },
                                    onRestore = {
                                        lifecycleScope.launch {
                                            revenueCatManager.restorePurchases()
                                        }
                                    },
                                    onRedeemCode = {
                                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/redeem?code=promo-1month-free"))
                                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                        try { startActivity(intent) } catch (_: Exception) {}
                                    },
                                    onDismiss = {
                                        paywallDismissed = true
                                    }
                                )
                            }
                        }
                        hasCompletedOnboarding -> {
                            MainScreen()
                        }
                        else -> {
                            OnboardingScreen(
                                onboardingManager = onboardingManager,
                                onComplete = {
                                    // State is already updated by OnboardingManager
                                }
                            )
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
