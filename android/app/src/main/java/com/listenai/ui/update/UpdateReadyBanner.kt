package com.listenai.ui.update

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.Snackbar
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.listenai.R
import kotlinx.coroutines.delay

/**
 * "Update ready - Restart" once a Play update has finished downloading. Shown at the top so it stays clear of the
 * player and the bottom bar; it hides itself after [SHOW_MILLIS] and comes back on the next resume while the
 * update is still waiting to be installed.
 */
@Composable
fun UpdateReadyBanner(visible: Boolean, onRestart: () -> Unit, onHide: () -> Unit) {
    LaunchedEffect(visible) {
        if (visible) {
            delay(SHOW_MILLIS)
            onHide()
        }
    }
    Box(modifier = Modifier.fillMaxSize().statusBarsPadding().padding(12.dp), contentAlignment = Alignment.TopCenter) {
        AnimatedVisibility(
            visible = visible,
            enter = slideInVertically { -it },
            exit = slideOutVertically { -it },
        ) {
            Snackbar(
                action = {
                    TextButton(onClick = onRestart) { Text(stringResource(R.string.update_restart)) }
                },
            ) {
                Text(stringResource(R.string.update_ready))
            }
        }
    }
}

private const val SHOW_MILLIS = 12_000L
