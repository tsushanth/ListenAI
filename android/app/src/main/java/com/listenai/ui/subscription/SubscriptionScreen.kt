package com.listenai.ui.subscription

import android.app.Activity
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.kreativekoala.paywallkit.models.PaywallFeature
import com.kreativekoala.paywallkit.models.PaywallProduct
import com.kreativekoala.paywallkit.models.PaywallTheme
import com.kreativekoala.paywallkit.view.PaywallView
import com.listenai.service.billing.PaywallPackages
import com.listenai.service.billing.RevenueCatManager
import com.listenai.service.billing.hasFreeTrial
import kotlinx.coroutines.launch

/** The paywall opened from Settings ("Upgrade"). */
@Composable
fun SubscriptionScreen(
    onNavigateBack: () -> Unit = {},
    onPurchaseComplete: (() -> Unit)? = null
) {
    BackHandler { onNavigateBack() }
    val isPremium by RevenueCatManager.getInstance().isPremium.collectAsState()
    LaunchedEffect(isPremium) {
        if (isPremium) {
            onPurchaseComplete?.invoke() ?: onNavigateBack()
        }
    }
    ReadAloudPaywall(placement = "settings", message = null, onDismiss = onNavigateBack)
}

/**
 * The one ReadAloud paywall. Offers only the packages [PaywallPackages] allows (never weekly). [message], when set, is shown
 * above the paywall (used for the free-limit paywall). Waits for the store products with Retry and Close instead of spinning.
 */
@Composable
fun ReadAloudPaywall(placement: String, message: String?, onDismiss: () -> Unit) {
    val revenueCatManager = remember { RevenueCatManager.getInstance() }
    val packages by revenueCatManager.packages.collectAsState()
    val context = LocalContext.current
    val activity = context as? Activity
    val scope = rememberCoroutineScope()

    val offered = packages.mapNotNull { pkg -> PaywallPackages.periodOf(pkg.packageType)?.let { pkg to it } }
    if (offered.isEmpty()) {
        PaywallWaiting(
            onRetry = { scope.launch { revenueCatManager.loadOfferings() } },
            onClose = onDismiss,
        )
        return
    }

    val paywallProducts = offered.map { (pkg, period) ->
        PaywallProduct(
            id = pkg.product.id,
            localizedPrice = pkg.product.price.formatted,
            price = pkg.product.price.amountMicros / 1_000_000.0,
            currencyCode = pkg.product.price.currencyCode,
            trialDays = if (pkg.hasFreeTrial) 3 else null,
            period = period
        )
    }

    Box(Modifier.fillMaxSize()) {
        PaywallView(
            appId = "readaloudai",
            placement = placement,
            appName = "ReadAloud AI",
            features = listOf(
                PaywallFeature("🔊", "Unlimited Listening", "No daily limit on the AI voice"),
                PaywallFeature("🎙️", "Premium Voices", "Natural AI voices all day")
            ),
            products = paywallProducts,
            theme = PaywallTheme(accent = Color(0xFF6C63FF), accent2 = Color(0xFF9C27B0)),
            // One dismissal, not the multi-screen win-back chain: the paywall is an offer, never a wall.
            showWinback = false,
            isDismissible = true,
            onPurchase = { productId ->
                val pkg = offered.firstOrNull { it.first.product.id == productId }?.first
                revenueCatManager.purchaseFromPaywall(activity, pkg)
            },
            onRestore = {
                scope.launch { revenueCatManager.restorePurchases() }
            },
            onRedeemCode = {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/redeem?code=promo-1month-free"))
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try { activity?.startActivity(intent) } catch (_: Exception) {}
            },
            onDismiss = onDismiss
        )
        if (message != null) {
            Surface(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .statusBarsPadding()
                    .padding(start = 56.dp, end = 56.dp, top = 8.dp)
                    .fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                color = Color(0xFF6C63FF)
            ) {
                Text(
                    text = message,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = TextAlign.Center,
                    color = Color.White
                )
            }
        }
    }
}
