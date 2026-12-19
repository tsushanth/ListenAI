package com.listenai.ui.common

import android.app.Activity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.kreativekoala.whatsnew.WhatsNew
import kotlinx.coroutines.delay

/**
 * "New in version X" (update on Play) or "What's new" (after an update) card from the changelog feed
 * (https://kreativekoala.llc/changelog/com.listenai.json). Same rest rule as the review ask: Home or Library, nothing playing,
 * no shared content sheet. At most one card per launch, and never in a launch where the review card was asked for.
 */
@Composable
fun ShowWhatsNewWhenSettled(atRest: Boolean) {
    val activity = LocalContext.current as? Activity ?: return
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(atRest, lifecycleOwner) {
        if (!atRest) return@LaunchedEffect
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            delay(1_500)
            WhatsNew.maybeShow(activity)
        }
    }
}
