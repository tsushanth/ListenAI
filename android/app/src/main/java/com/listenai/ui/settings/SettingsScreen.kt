package com.listenai.ui.settings

import android.content.Intent
import android.net.Uri
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.os.LocaleListCompat
import com.listenai.BuildConfig
import com.listenai.R
import com.listenai.service.AnalyticsConsent
import com.listenai.service.FirebaseAnalyticsHelper
import com.listenai.service.ConsentState
import com.listenai.service.account.AccountDeletionFailure
import com.listenai.service.billing.RevenueCatManager
import com.listenai.service.voice.VoiceCloneAuth
import com.listenai.service.settings.SettingsManager
import com.listenai.service.tts.KokoroModelDownloader
import com.listenai.service.tts.KokoroOnDeviceService
import com.listenai.ui.theme.*
import com.kreativekoala.crosspromokit.analytics.CrossPromoEvent
import com.kreativekoala.crosspromokit.models.AppId
import com.kreativekoala.crosspromokit.view.CrossPromoSection
import kotlinx.coroutines.launch
import com.listenai.service.auth.GoogleAuthService
import org.koin.androidx.compose.koinViewModel
import org.koin.compose.koinInject

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    onNavigateToVoices: () -> Unit = {},
    onNavigateToUsage: () -> Unit = {},
    onNavigateToVoiceCloning: () -> Unit = {},
    onNavigateToMarketplace: () -> Unit = {},
    onNavigateToSubscription: () -> Unit = {},
    settingsManager: SettingsManager = koinInject(),
    deleteAccountViewModel: DeleteAccountViewModel = koinViewModel()
) {
    val context = LocalContext.current
    val scrollState = rememberScrollState()

    // Dialog states
    var showSpeedDialog by remember { mutableStateOf(false) }
    var showAppearanceDialog by remember { mutableStateOf(false) }
    var showSkipIntervalDialog by remember { mutableStateOf(false) }
    var showSleepTimerDialog by remember { mutableStateOf(false) }
    var showLanguageDialog by remember { mutableStateOf(false) }

    // Settings state from SettingsManager (persisted)
    val playbackSpeed by settingsManager.playbackSpeed.collectAsState()
    val appearanceMode by settingsManager.appearanceMode.collectAsState()
    val skipInterval by settingsManager.skipInterval.collectAsState()
    val sleepTimerDefault by settingsManager.sleepTimerDefault.collectAsState()

    // Offline AI (on-device Kokoro) state
    val useOfflineKokoro by settingsManager.useOfflineKokoro.collectAsState()
    val allowCellularDownload by settingsManager.allowCellularModelDownload.collectAsState()
    val kokoroDownloader = remember { KokoroModelDownloader.getInstance(context) }
    val kokoroState by kokoroDownloader.state.collectAsState()
    val isOnDeviceEligible = remember { KokoroOnDeviceService.isDeviceEligible(context) }

    // Subscription state
    val revenueCatManager = remember { RevenueCatManager.getInstance() }
    val isPremium by revenueCatManager.isPremium.collectAsState()

    // Account (Delete account row is only offered while signed in; the dialogs outlive the sign-out that follows a deletion)
    val voiceCloneAuth: VoiceCloneAuth = koinInject()
    val signedInFlow = remember { runCatching { voiceCloneAuth.isSignedIn }.getOrNull() }
    val isSignedIn by (signedInFlow ?: remember { kotlinx.coroutines.flow.MutableStateFlow(false) }).collectAsState()
    val deleteState by deleteAccountViewModel.state.collectAsState()

    // Language picker state
    val languages = remember {
        listOf(
            "en" to R.string.language_english,
            "es" to R.string.language_spanish,
            "fr" to R.string.language_french,
            "de" to R.string.language_german,
            "ja" to R.string.language_japanese,
            "zh-CN" to R.string.language_chinese,
            "zh-TW" to R.string.language_chinese_tw,
            "zh-HK" to R.string.language_chinese_hk,
            "ko" to R.string.language_korean,
            "pt-BR" to R.string.language_portuguese,
            "it" to R.string.language_italian,
            "hi" to R.string.language_hindi,
            "ar" to R.string.language_arabic,
            "id" to R.string.language_indonesian,
            "ms" to R.string.language_malay,
            "nl" to R.string.language_dutch,
            "pl" to R.string.language_polish,
            "ru" to R.string.language_russian,
            "th" to R.string.language_thai,
            "fil" to R.string.language_filipino,
            "tr" to R.string.language_turkish,
            "vi" to R.string.language_vietnamese,
            "cs" to R.string.language_czech,
            "el" to R.string.language_greek,
            "fi" to R.string.language_finnish,
            "hu" to R.string.language_hungarian,
            "ro" to R.string.language_romanian,
            "sv" to R.string.language_swedish,
            "uk" to R.string.language_ukrainian
        )
    }
    val currentLocaleTag = AppCompatDelegate.getApplicationLocales().toLanguageTags().ifEmpty { "en" }
    val currentLanguageRes = languages.firstOrNull { it.first == currentLocaleTag }?.second ?: R.string.language_english

    // Localized share strings (resolved here so they can be used in Intent)
    val shareSubject = stringResource(R.string.share_subject)
    val shareBody = stringResource(R.string.share_body)
    val shareChooserTitle = stringResource(R.string.share_chooser_title)
    val feedbackEmailSubject = stringResource(R.string.feedback_email_subject)

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = stringResource(R.string.settings_title),
                        fontWeight = FontWeight.Bold
                    )
                },
                actions = {
                    // Only for subscribers: ReadAloud is free, so a PRO badge for everyone would say nothing true.
                    if (isPremium) ProBadge()
                }
            )
        }
    ) { paddingValues ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                .verticalScroll(scrollState)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(24.dp)
        ) {
            // Preferences Section
            SettingsSection(title = stringResource(R.string.settings_preferences)) {
                SettingsRow(
                    icon = Icons.Default.RecordVoiceOver,
                    iconColor = Blue,
                    title = stringResource(R.string.settings_voice),
                    subtitle = stringResource(R.string.settings_voice_subtitle),
                    onClick = onNavigateToVoices
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                SettingsRow(
                    icon = Icons.Default.Mic,
                    iconColor = Purple,
                    title = stringResource(R.string.settings_voice_cloning),
                    subtitle = stringResource(R.string.settings_voice_cloning_subtitle),
                    onClick = onNavigateToVoiceCloning
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                SettingsRow(
                    icon = Icons.Default.Store,
                    iconColor = Green,
                    title = stringResource(R.string.settings_voice_marketplace),
                    subtitle = stringResource(R.string.settings_voice_marketplace_subtitle),
                    onClick = onNavigateToMarketplace
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                OfflineAIRow(
                    eligible = isOnDeviceEligible,
                    enabled = useOfflineKokoro,
                    state = kokoroState,
                    allowCellularDownload = allowCellularDownload,
                    onToggle = { newValue ->
                        settingsManager.setUseOfflineKokoro(newValue)
                        if (newValue && isOnDeviceEligible) {
                            kokoroDownloader.startIfPossible()
                        } else {
                            kokoroDownloader.cancel()
                        }
                    },
                    onToggleCellular = { newValue ->
                        settingsManager.setAllowCellularModelDownload(newValue)
                        if (useOfflineKokoro && isOnDeviceEligible) {
                            kokoroDownloader.startIfPossible()
                        }
                    }
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                SettingsRow(
                    icon = Icons.Default.Speed,
                    iconColor = Orange,
                    title = stringResource(R.string.settings_speed),
                    subtitle = "${playbackSpeed}x",
                    onClick = { showSpeedDialog = true }
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                SettingsRow(
                    icon = Icons.Default.DarkMode,
                    iconColor = Purple,
                    title = stringResource(R.string.settings_appearance),
                    subtitle = appearanceMode,
                    onClick = { showAppearanceDialog = true }
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                SettingsRow(
                    icon = Icons.Default.Language,
                    iconColor = Blue,
                    title = stringResource(R.string.language),
                    subtitle = stringResource(currentLanguageRes),
                    onClick = { showLanguageDialog = true }
                )
            }

            // Linked Accounts: Gmail for the Mail import (real state from GoogleAuthService)
            SettingsSection(title = stringResource(R.string.settings_linked_accounts)) {
                GmailConnectRow()
            }

            // Account Section: in-app account deletion (Google Play requirement)
            if (isSignedIn) {
                SettingsSection(title = stringResource(R.string.settings_account)) {
                    SettingsRow(
                        icon = Icons.Default.DeleteForever,
                        iconColor = Red,
                        title = stringResource(R.string.settings_delete_account),
                        subtitle = stringResource(R.string.settings_delete_account_subtitle),
                        onClick = { deleteAccountViewModel.request() }
                    )
                }
            }

            // Feedback row: while the install-lifecycle feature switch is on. Not tied to the usage-statistics opt-in since 2.15.10 (123):
            // it asks an exit question, and only an answer the user sends leaves the phone (FeedbackConsent).
            if (com.listenai.service.lifecycle.FeedbackPrompts.isAvailable()) {
                SettingsSection(title = stringResource(R.string.lifecycle_row_title)) {
                    SettingsRow(
                        icon = Icons.Default.Info,
                        iconColor = Blue,
                        title = stringResource(R.string.lifecycle_row_title),
                        subtitle = stringResource(R.string.lifecycle_row_subtitle),
                        onClick = { com.listenai.service.lifecycle.FeedbackPrompts.onSettingsRow() }
                    )
                }
            }

            // Share Section
            SettingsSection(title = stringResource(R.string.settings_share)) {
                SettingsRow(
                    icon = Icons.Default.Share,
                    iconColor = Green,
                    title = stringResource(R.string.settings_share_app),
                    subtitle = stringResource(R.string.settings_share_app_subtitle),
                    onClick = {
                        val shareIntent = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_SUBJECT, shareSubject)
                            putExtra(Intent.EXTRA_TEXT, shareBody)
                        }
                        context.startActivity(Intent.createChooser(shareIntent, shareChooserTitle))
                    }
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                SettingsRow(
                    icon = Icons.Default.Star,
                    iconColor = Orange,
                    title = stringResource(R.string.settings_rate_app),
                    subtitle = stringResource(R.string.settings_rate_app_subtitle),
                    onClick = {
                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=com.listenai"))
                        try {
                            context.startActivity(intent)
                        } catch (e: Exception) {
                            // Play Store not available, open in browser
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.listenai")))
                        }
                    }
                )
            }

            // Playback Section
            SettingsSection(title = stringResource(R.string.settings_playback)) {
                SettingsRow(
                    icon = Icons.Default.Headphones,
                    iconColor = Blue,
                    title = stringResource(R.string.settings_audio_quality),
                    subtitle = stringResource(R.string.settings_audio_quality_hd),
                    onClick = { /* Audio quality is always HD with self-hosted TTS */ }
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                SettingsRow(
                    icon = Icons.Default.SkipNext,
                    iconColor = Purple,
                    title = stringResource(R.string.settings_skip_interval),
                    subtitle = stringResource(R.string.seconds_format, skipInterval),
                    onClick = { showSkipIntervalDialog = true }
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                SettingsRow(
                    icon = Icons.Default.Timer,
                    iconColor = Green,
                    title = stringResource(R.string.settings_sleep_timer),
                    subtitle = if (sleepTimerDefault == 0) stringResource(R.string.sleep_timer_off) else stringResource(R.string.sleep_timer_minutes_format, sleepTimerDefault),
                    onClick = { showSleepTimerDialog = true }
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                ContinueListeningRow()
            }

            // Support Section
            SettingsSection(title = stringResource(R.string.settings_support)) {
                SettingsRow(
                    icon = Icons.Default.DataUsage,
                    iconColor = Blue,
                    title = stringResource(R.string.settings_usage),
                    subtitle = stringResource(R.string.settings_usage_subtitle),
                    onClick = onNavigateToUsage
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                SettingsRow(
                    icon = Icons.Default.Feedback,
                    iconColor = Purple,
                    title = stringResource(R.string.settings_feedback),
                    subtitle = stringResource(R.string.settings_feedback_subtitle),
                    onClick = {
                        val intent = Intent(Intent.ACTION_SENDTO).apply {
                            data = Uri.parse("mailto:support@kreativekoala.llc")
                            putExtra(Intent.EXTRA_SUBJECT, feedbackEmailSubject)
                        }
                        context.startActivity(intent)
                    }
                )
            }

            // Subscription: a plain row near the bottom, not a promo at the top. ReadAloud is free; Pro only removes the daily
            // limit on the AI voice.
            SettingsSection(title = stringResource(R.string.settings_subscription)) {
                SettingsRow(
                    icon = Icons.Default.WorkspacePremium,
                    iconColor = if (isPremium) Green else Color.Gray,
                    title = stringResource(if (isPremium) R.string.settings_readaloud_pro else R.string.settings_upgrade_to_pro),
                    subtitle = stringResource(if (isPremium) R.string.settings_pro_member_subtitle else R.string.settings_upgrade_subtitle_limits),
                    // A subscriber's row opens Google Play's subscription page (manage or cancel). The paywall screen would only
                    // close itself for them. On return the app may ask one optional "Why are you cancelling?" question.
                    onClick = if (isPremium) {
                        { openPlaySubscriptions(context) }
                    } else onNavigateToSubscription
                )
            }

            // About Section
            SettingsSection(title = stringResource(R.string.settings_about)) {
                SettingsRow(
                    icon = Icons.Default.Info,
                    iconColor = Blue,
                    title = stringResource(R.string.settings_version),
                    subtitle = "1.0.0",
                    onClick = {}
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                AnalyticsConsentRow()
                LifecycleDeleteRow()

                SettingsRow(
                    icon = Icons.Default.Policy,
                    iconColor = Green,
                    title = stringResource(R.string.settings_privacy),
                    subtitle = stringResource(R.string.settings_privacy_subtitle),
                    onClick = {
                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://kreativekoala.llc/privacy"))
                        context.startActivity(intent)
                    }
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                SettingsRow(
                    icon = Icons.Default.Description,
                    iconColor = Orange,
                    title = stringResource(R.string.settings_terms),
                    subtitle = stringResource(R.string.settings_terms_subtitle),
                    onClick = {
                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://kreativekoala.llc/terms"))
                        context.startActivity(intent)
                    }
                )

                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

                // CC BY 4.0 requires crediting the data behind the Spanish voice; the full list is on the credits page.
                SettingsRow(
                    icon = Icons.Default.Info,
                    iconColor = Blue,
                    title = stringResource(R.string.settings_credits),
                    subtitle = stringResource(R.string.settings_credits_subtitle),
                    onClick = {
                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://readaloudai.org/credits"))
                        runCatching { context.startActivity(intent) }
                    }
                )
            }

            CrossPromoSection(
                currentApp = AppId.READALOUD,
                onPromoTapped = { app ->
                    FirebaseAnalyticsHelper.logCrossPromoTap(CrossPromoEvent.params(AppId.READALOUD, app, placement = "settings"))
                },
            )

            Spacer(modifier = Modifier.height(32.dp))
        }

        DeleteAccountDialogs(
            state = deleteState,
            onConfirm = deleteAccountViewModel::confirm,
            onConfirmWithSubscription = deleteAccountViewModel::confirmWithActiveSubscription,
            onRetry = deleteAccountViewModel::retry,
            onDismiss = {
                val wasDeleted = deleteState is DeleteAccountState.Deleted
                deleteAccountViewModel.dismiss()
                // After a finished deletion, one optional "why are you leaving" question (no-op while the feature is off).
                if (wasDeleted) com.listenai.service.lifecycle.FeedbackPrompts.onAccountDeleted()
            },
            onOpenPlay = {
                runCatching {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/account/subscriptions")))
                }
            }
        )

        // Playback Speed Dialog
        if (showSpeedDialog) {
            SpeedSelectionDialog(
                currentSpeed = playbackSpeed,
                onSpeedSelected = { speed ->
                    settingsManager.setPlaybackSpeed(speed)
                    showSpeedDialog = false
                },
                onDismiss = { showSpeedDialog = false }
            )
        }

        // Appearance Dialog
        if (showAppearanceDialog) {
            AppearanceSelectionDialog(
                currentMode = appearanceMode,
                onModeSelected = { mode ->
                    settingsManager.setAppearanceMode(mode)
                    showAppearanceDialog = false
                },
                onDismiss = { showAppearanceDialog = false }
            )
        }

        // Skip Interval Dialog
        if (showSkipIntervalDialog) {
            SkipIntervalSelectionDialog(
                currentInterval = skipInterval,
                onIntervalSelected = { interval ->
                    settingsManager.setSkipInterval(interval)
                    showSkipIntervalDialog = false
                },
                onDismiss = { showSkipIntervalDialog = false }
            )
        }

        // Sleep Timer Default Dialog
        if (showSleepTimerDialog) {
            SleepTimerSelectionDialog(
                currentMinutes = sleepTimerDefault,
                onMinutesSelected = { minutes ->
                    settingsManager.setSleepTimerDefault(minutes)
                    showSleepTimerDialog = false
                },
                onDismiss = { showSleepTimerDialog = false }
            )
        }

        // Language Picker Dialog
        if (showLanguageDialog) {
            AlertDialog(
                onDismissRequest = { showLanguageDialog = false },
                title = { Text(stringResource(R.string.language_picker_title)) },
                text = {
                    // 20 languages no longer fit a small screen: let the list scroll.
                    Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                        languages.forEach { (code, nameRes) ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                RadioButton(
                                    selected = currentLocaleTag == code,
                                    onClick = {
                                        AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(code))
                                        showLanguageDialog = false
                                    }
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(stringResource(nameRes), style = MaterialTheme.typography.bodyLarge)
                            }
                        }
                    }
                },
                confirmButton = {
                    TextButton(onClick = { showLanguageDialog = false }) {
                        Text(stringResource(R.string.cancel))
                    }
                }
            )
        }
    }
}

@Composable
private fun SpeedSelectionDialog(
    currentSpeed: Float,
    onSpeedSelected: (Float) -> Unit,
    onDismiss: () -> Unit
) {
    val speeds = com.listenai.data.models.PlaybackSpeed.speeds.map { it.rate }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.dialog_playback_speed)) },
        text = {
            Column {
                speeds.forEach { speed ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSpeedSelected(speed) }
                            .padding(vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "${speed}x",
                            style = MaterialTheme.typography.bodyLarge
                        )
                        if (speed == currentSpeed) {
                            Icon(
                                Icons.Default.Check,
                                contentDescription = stringResource(R.string.selected_check),
                                tint = Blue
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.cancel))
            }
        }
    )
}

@Composable
private fun AppearanceSelectionDialog(
    currentMode: String,
    onModeSelected: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val modes = listOf("System", "Light", "Dark")

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.dialog_appearance)) },
        text = {
            Column {
                modes.forEach { mode ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onModeSelected(mode) }
                            .padding(vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                when (mode) {
                                    "Light" -> Icons.Default.LightMode
                                    "Dark" -> Icons.Default.DarkMode
                                    else -> Icons.Default.BrightnessAuto
                                },
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            Text(
                                text = mode,
                                style = MaterialTheme.typography.bodyLarge
                            )
                        }
                        if (mode == currentMode) {
                            Icon(
                                Icons.Default.Check,
                                contentDescription = stringResource(R.string.selected_check),
                                tint = Blue
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.cancel))
            }
        }
    )
}

@Composable
private fun SkipIntervalSelectionDialog(
    currentInterval: Int,
    onIntervalSelected: (Int) -> Unit,
    onDismiss: () -> Unit
) {
    val intervals = listOf(5, 10, 15, 30, 60)

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.dialog_skip_interval)) },
        text = {
            Column {
                intervals.forEach { interval ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onIntervalSelected(interval) }
                            .padding(vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = stringResource(R.string.seconds_format, interval),
                            style = MaterialTheme.typography.bodyLarge
                        )
                        if (interval == currentInterval) {
                            Icon(
                                Icons.Default.Check,
                                contentDescription = stringResource(R.string.selected_check),
                                tint = Blue
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.cancel))
            }
        }
    )
}

@Composable
private fun SleepTimerSelectionDialog(
    currentMinutes: Int,
    onMinutesSelected: (Int) -> Unit,
    onDismiss: () -> Unit
) {
    val options = listOf(
        0 to R.string.sleep_timer_off,
        15 to R.string.sleep_timer_15_min,
        30 to R.string.sleep_timer_30_min,
        45 to R.string.sleep_timer_45_min,
        60 to R.string.sleep_timer_1_hour
    )

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.dialog_sleep_timer_default)) },
        text = {
            Column {
                options.forEach { (minutes, labelRes) ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onMinutesSelected(minutes) }
                            .padding(vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = stringResource(labelRes),
                            style = MaterialTheme.typography.bodyLarge
                        )
                        if (minutes == currentMinutes) {
                            Icon(
                                Icons.Default.Check,
                                contentDescription = stringResource(R.string.selected_check),
                                tint = Blue
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.cancel))
            }
        }
    )
}

@Composable
private fun ProBadge() {
    Surface(
        // TopAppBar actions only inset 4dp from the edge; add 12dp so the pill lines up with the 16dp content margin.
        modifier = Modifier.padding(end = 12.dp),
        shape = CircleShape,
        color = Green.copy(alpha = 0.9f)
    ) {
        Text(
            text = stringResource(R.string.pro),
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
            color = Color.White
        )
    }
}

@Composable
private fun SettingsSection(
    title: String,
    content: @Composable ColumnScope.() -> Unit
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 4.dp)
        )

        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(12.dp),
            colors = CardDefaults.cardColors(
                containerColor = MaterialTheme.colorScheme.surfaceVariant
            )
        ) {
            Column {
                content()
            }
        }
    }
}

/**
 * Settings row for the on-device Kokoro (Offline AI) toggle. Mirrors the
 * iOS `offlineAIRow` shape:
 *   - Always-visible icon + title + status subtitle + toggle
 *   - Toggle disabled when the device isn't eligible
 *   - Progress bar + percent label while the model is downloading
 *   - "Waiting for Wi-Fi" hint when WorkManager is gating the download
 *   - Inline error message under the toggle when the last download failed
 *   - "Allow cellular download" sub-toggle, hidden once the model is on disk
 */
@Composable
private fun OfflineAIRow(
    eligible: Boolean,
    enabled: Boolean,
    state: KokoroModelDownloader.State,
    allowCellularDownload: Boolean,
    onToggle: (Boolean) -> Unit,
    onToggleCellular: (Boolean) -> Unit
) {
    val subtitleRes = when {
        !eligible -> R.string.settings_offline_ai_subtitle_ineligible
        state is KokoroModelDownloader.State.Ready -> R.string.settings_offline_ai_subtitle_ready
        else -> R.string.settings_offline_ai_subtitle_not_ready
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(Teal.copy(alpha = 0.15f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.PhoneAndroid,
                    contentDescription = null,
                    tint = Teal,
                    modifier = Modifier.size(20.dp)
                )
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                Text(
                    text = stringResource(R.string.settings_offline_ai),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium
                )
                Text(
                    text = stringResource(subtitleRes),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Switch(
                checked = enabled && eligible,
                onCheckedChange = onToggle,
                enabled = eligible
            )
        }

        if (enabled && eligible && state is KokoroModelDownloader.State.Downloading) {
            Column(
                modifier = Modifier.padding(start = 48.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    LinearProgressIndicator(
                        progress = { state.percent / 100f },
                        modifier = Modifier.weight(1f)
                    )
                    Text(
                        text = "${state.percent}%",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Text(
                    text = stringResource(R.string.settings_offline_ai_downloading),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }

        if (enabled && eligible && state is KokoroModelDownloader.State.Waiting) {
            // The reason carries the device-specific cause (battery,
            // thermal, network, etc.) — render it verbatim rather than
            // hardcoding "Waiting for Wi-Fi" which lies on Samsung when
            // the actual block is thermal/battery throttling.
            Text(
                text = state.reason,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 48.dp)
            )
        }

        if (enabled && eligible && state is KokoroModelDownloader.State.Failed) {
            Text(
                text = stringResource(R.string.model_dl_failed), // state.message is English diagnostics (in the log)
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(start = 48.dp)
            )
        }

        // Cellular policy sub-toggle. Only meaningful when offline AI is on
        // AND the model isn't already downloaded. Hide once Ready to keep
        // the row tidy — matches iOS behavior.
        if (enabled && eligible && state !is KokoroModelDownloader.State.Ready) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 48.dp, top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = stringResource(R.string.settings_offline_ai_allow_cellular),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f)
                )
                Switch(
                    checked = allowCellularDownload,
                    onCheckedChange = onToggleCellular,
                    modifier = Modifier.scale(0.85f)
                )
            }
        }
    }
}

@Composable
private fun SettingsRow(
    icon: ImageVector,
    iconColor: Color,
    title: String,
    subtitle: String,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        // Icon with colored background
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(iconColor.copy(alpha = 0.15f)),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = iconColor,
                modifier = Modifier.size(20.dp)
            )
        }

        // Text
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }

        // Chevron
        Icon(
            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

/** Off switch for the "Pick up where you left off" notice (ContinueListening). */
@Composable
private fun ContinueListeningRow() {
    val context = LocalContext.current
    var on by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(com.listenai.service.notification.ContinueListening.isEnabled(context)) }
    val set: (Boolean) -> Unit = { v -> on = v; com.listenai.service.notification.ContinueListening.setEnabled(context, v) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { set(!on) }
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(Orange.copy(alpha = 0.15f)),
            contentAlignment = Alignment.Center
        ) {
            Icon(imageVector = Icons.Default.Notifications, contentDescription = null, tint = Orange, modifier = Modifier.size(20.dp))
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = stringResource(R.string.notif_continue_setting_title),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium
            )
            Text(
                text = stringResource(R.string.notif_continue_setting_subtitle),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        Switch(checked = on, onCheckedChange = set)
    }
}

/** Settings toggle for the opt-in Firebase Analytics choice. Hidden in the voice flavor (no analytics there). */
@Composable
private fun AnalyticsConsentRow() {
    if (BuildConfig.FLAVOR == "voice") return
    val manager = AnalyticsConsent.get() ?: return
    val state by manager.state.collectAsState()
    val granted = state == ConsentState.GRANTED

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { manager.setGranted(!granted); if (!granted) com.listenai.service.lifecycle.LifecycleReporter.acknowledgeWording() }
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(Blue.copy(alpha = 0.15f)),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = Icons.Default.Analytics,
                contentDescription = null,
                tint = Blue,
                modifier = Modifier.size(20.dp)
            )
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Text(
                text = stringResource(R.string.settings_analytics_title),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium
            )
            Text(
                text = stringResource(if (com.listenai.service.lifecycle.LifecycleReporter.featureOn) R.string.settings_analytics_subtitle_lifecycle else R.string.settings_analytics_subtitle),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        Switch(checked = granted, onCheckedChange = { manager.setGranted(it); if (it) com.listenai.service.lifecycle.LifecycleReporter.acknowledgeWording() })
    }

    HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
}

/**
 * "Delete my usage data": shown only while the install lifecycle record is actually being collected (feature on, analytics allowed),
 * so it is hidden while the flag is off. Shows the install id (selectable, to copy or email us), asks to confirm, then asks the
 * server to delete everything for that id and turns capture off on this phone. A failure changes nothing.
 */
@Composable
private fun LifecycleDeleteRow() {
    val manager = AnalyticsConsent.get() ?: return
    val consent by manager.state.collectAsState()
    var confirm by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val installId = remember(consent) {
        if (com.listenai.service.lifecycle.LifecycleReporter.featureOn && com.listenai.service.lifecycle.LifecycleReporter.enabled)
            com.listenai.service.lifecycle.LifecycleReporter.installId() else null
    } ?: return

    SettingsRow(
        icon = Icons.Default.DeleteSweep,
        iconColor = Red,
        title = stringResource(R.string.lifecycle_delete_title),
        subtitle = stringResource(R.string.lifecycle_delete_subtitle),
        onClick = { confirm = true }
    )
    androidx.compose.foundation.text.selection.SelectionContainer {
        Text(
            text = stringResource(R.string.lifecycle_delete_id, installId),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 64.dp, end = 16.dp, bottom = 8.dp)
        )
    }
    HorizontalDivider(modifier = Modifier.padding(start = 56.dp))

    if (confirm) {
        AlertDialog(
            onDismissRequest = { if (!busy) confirm = false },
            title = { Text(stringResource(R.string.lifecycle_delete_confirm_title)) },
            text = {
                androidx.compose.foundation.text.selection.SelectionContainer {
                    Text(stringResource(R.string.lifecycle_delete_confirm_body, installId))
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        busy = true
                        // The toast is posted from this coroutine, not from composition: on success the row leaves the screen (capture is off).
                        scope.launch(kotlinx.coroutines.Dispatchers.IO) {
                            val out = com.listenai.service.lifecycle.LifecycleReporter.deleteMyData()
                            val msg = if (out == com.listenai.service.lifecycle.DeleteOutcome.DELETED) R.string.lifecycle_delete_done else R.string.lifecycle_delete_failed
                            val app = context.applicationContext
                            android.os.Handler(android.os.Looper.getMainLooper()).post {
                                android.widget.Toast.makeText(app, app.getString(msg), android.widget.Toast.LENGTH_LONG).show()
                            }
                            busy = false
                            confirm = false
                        }
                    }
                ) { Text(stringResource(R.string.lifecycle_delete_confirm_ok)) }
            },
            dismissButton = { TextButton(enabled = !busy, onClick = { confirm = false }) { Text(stringResource(R.string.lifecycle_delete_cancel)) } }
        )
    }
}


/** Gmail for the Mail import. Shows the real connection state; Connect starts the same sign-in as the Mail screen. */
@Composable
private fun GmailConnectRow(authService: GoogleAuthService = koinInject()) {
    val isConnected by authService.gmailConnected.collectAsState()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var isConnecting by remember { mutableStateOf(false) }
    val connect: () -> Unit = {
        val activity = context as? android.app.Activity
        if (activity != null && !isConnecting) {
            isConnecting = true
            scope.launch {
                val result = authService.startGmailOAuthFlow(activity)
                isConnecting = false
                if (result.isFailure) {
                    android.widget.Toast.makeText(context, context.getString(R.string.mail_err_start_signin), android.widget.Toast.LENGTH_SHORT).show()
                }
            }
        }
    }
    val onClick: () -> Unit = { if (isConnected) authService.disconnectGmail() else connect() }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = !isConnecting, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(if (isConnected) Red.copy(alpha = 0.15f) else Blue.copy(alpha = 0.15f)),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = Icons.Default.Email,
                contentDescription = null,
                tint = if (isConnected) Red else Blue,
                modifier = Modifier.size(20.dp)
            )
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(text = stringResource(R.string.settings_google), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            Text(
                text = stringResource(if (isConnected) R.string.settings_google_connected else R.string.settings_google_subtitle),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        Button(
            onClick = onClick,
            enabled = !isConnecting,
            colors = ButtonDefaults.buttonColors(containerColor = if (isConnected) Red else Blue),
            shape = RoundedCornerShape(8.dp),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)
        ) {
            Text(
                text = stringResource(if (isConnected) R.string.settings_disconnect else R.string.settings_connect),
                style = MaterialTheme.typography.labelMedium
            )
        }
    }
}

/** Google Play's subscription page for this app; marks the "Why are you cancelling?" question for the return to the app. */
internal fun openPlaySubscriptions(context: android.content.Context) {
    runCatching {
        context.startActivity(
            Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/account/subscriptions?package=${context.packageName}"))
        )
    }.onSuccess { com.listenai.service.lifecycle.FeedbackPrompts.onSubscriptionPageOpened(context) }
}
