package com.listenai.ui.common

import android.app.Activity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.listenai.service.review.ReviewAsk
import kotlinx.coroutines.delay

/**
 * While [atRest] holds and the screen is in front, waits [ReviewAsk.SETTLE_MILLIS] and then lets a remembered success
 * be asked about. Anything that ends [atRest], or leaving the screen, cancels the wait.
 */
@Composable
fun AskForReviewWhenSettled(atRest: Boolean, placement: String, key: Any? = Unit) {
    val activity = LocalContext.current as? Activity
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(atRest, key, lifecycleOwner) {
        if (!atRest) return@LaunchedEffect
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            delay(ReviewAsk.SETTLE_MILLIS)
            ReviewAsk.askIfPending(activity, placement)
        }
    }
}
