package com.listenai.ui.subscription

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.listenai.R
import com.listenai.service.PaywallLoad
import kotlinx.coroutines.delay

/**
 * Shown in place of the paywall while its store products load. A spinner first; after [PaywallLoad.TIMEOUT_MS] without products
 * it says the plans cannot be loaded and offers Retry and Close, so the user is never stuck on a screen that cannot end.
 */
@Composable
fun PaywallWaiting(onRetry: () -> Unit, onClose: () -> Unit) {
    var attempt by remember { mutableIntStateOf(0) }
    var phase by remember { mutableStateOf(PaywallLoad.Phase.LOADING) }
    LaunchedEffect(attempt) {
        phase = PaywallLoad.Phase.LOADING
        delay(PaywallLoad.TIMEOUT_MS)
        phase = PaywallLoad.phase(hasProducts = false, waitedMs = PaywallLoad.TIMEOUT_MS)
    }
    Box(
        modifier = Modifier.fillMaxSize().background(Color(0xFF0A0A0F)),
        contentAlignment = Alignment.Center,
    ) {
        if (phase == PaywallLoad.Phase.FAILED) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(32.dp)) {
                Text(
                    text = stringResource(R.string.paywall_unavailable),
                    color = Color.White,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(24.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    OutlinedButton(onClick = onClose) { Text(stringResource(R.string.close), color = Color.White) }
                    Button(
                        onClick = { attempt++; onRetry() },
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF6C63FF)),
                    ) { Text(stringResource(R.string.retry)) }
                }
            }
        } else {
            CircularProgressIndicator(color = Color(0xFF6C63FF))
        }
    }
}
