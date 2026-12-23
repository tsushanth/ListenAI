package com.listenai.ui.privacy

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.window.DialogProperties
import com.listenai.BuildConfig
import com.listenai.R
import com.listenai.service.AnalyticsConsent
import com.listenai.service.lifecycle.ConsentPrompt
import com.listenai.service.lifecycle.ConsentWording
import com.listenai.service.lifecycle.LifecycleReporter
import com.listenai.service.lifecycle.NoticeChoice

/**
 * First-run (and once for existing installs) analytics screen.
 *  - Flag off: exactly the old Firebase-only choice, shown while unset.
 *  - Flag on, EU/EEA/UK/CH or an unknown country: the explicit Allow step (also re-asked once of people who said yes under the
 *    old wording). Both buttons have equal weight; nothing is collected before an answer; declining turns everything off.
 *  - Flag on, elsewhere: a one-time NOTICE. Since 2.15.11 (owner decision 2026-12-23) nothing is sent while it is on screen:
 *    OK starts capture, "Turn off" declines, and it cannot be dismissed without one of the two. The Settings switch can change
 *    the choice later. A person who earlier declined analytics is never switched back on.
 */
@Composable
fun AnalyticsConsentDialog() {
    if (BuildConfig.FLAVOR == "voice") return
    val manager = AnalyticsConsent.get() ?: return
    val state by manager.state.collectAsState()
    val featureOn = LifecycleReporter.featureOn
    val prompt = ConsentWording.prompt(featureOn, state, LifecycleReporter.wordingAcked, LifecycleReporter.needsAllow)

    // Since 2.15.11 showing the notice changes nothing: capture starts only when the person taps OK, and "Turn off" declines.
    // It cannot be dismissed without a choice. [answered] closes it at once, also when the stored choice was already a yes
    // (an earlier Firebase-only yes), where the state flow does not change.
    var answered by rememberSaveable { mutableStateOf(false) }
    if (prompt == ConsentPrompt.NOTICE && !answered) {
        AlertDialog(
            onDismissRequest = {},
            properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false),
            title = { Text(stringResource(R.string.lifecycle_notice_title)) },
            text = { Text(stringResource(R.string.lifecycle_notice_body)) },
            confirmButton = {
                TextButton(onClick = { answered = true; NoticeChoice.accept(manager, LifecycleReporter::acknowledgeNotice) }) {
                    Text(stringResource(R.string.lifecycle_notice_ok))
                }
            },
            dismissButton = {
                TextButton(onClick = { answered = true; NoticeChoice.turnOff(manager) }) { Text(stringResource(R.string.lifecycle_notice_off)) }
            },
        )
        return
    }
    if (prompt != ConsentPrompt.ASK && prompt != ConsentPrompt.REASK) return

    AlertDialog(
        onDismissRequest = {},
        properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false),
        title = { Text(stringResource(R.string.analytics_consent_title)) },
        text = { Text(stringResource(if (featureOn) R.string.analytics_consent_body_lifecycle else R.string.analytics_consent_body)) },
        confirmButton = {
            TextButton(onClick = {
                manager.setGranted(true)
                LifecycleReporter.acknowledgeWording()
            }) {
                Text(stringResource(R.string.analytics_consent_allow))
            }
        },
        dismissButton = {
            TextButton(onClick = { manager.setGranted(false) }) {
                Text(stringResource(R.string.analytics_consent_decline))
            }
        }
    )
}
