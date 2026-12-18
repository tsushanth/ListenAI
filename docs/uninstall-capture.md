# Install lifecycle + feedback prompts (reader flavor, ON in release builds since 2.15.4 (117))

Android sends an app no signal when it is uninstalled and gives it no chance to show a screen or make a request at that
moment (`ACTION_PACKAGE_REMOVED`: "The package that is being removed does not receive this Intent."). So an uninstall cannot be
captured directly. This feature does the closest things that work:

1. **Daily heartbeat** (`service/lifecycle/`): a random install id, app version, OS level, device model, country-level locale,
   session count, last screen id and last error code, sent at most once per UTC day by WorkManager (network required, never on
   the main thread, silent on failure, 6/12/24 h back-off). "Probably uninstalled" is inferred on the server from missing heartbeats.
2. **Feedback at risk moments** through UserSignalKit-Android: after a failed read (`tts_no_audio`), on the first open after
   14+ days away, from a Settings row, and after account deletion. One question, optional note, never while audio plays, at most
   one prompt per session, 3 days apart, 14 days snooze after a dismissal.

## Switches (all must hold; default OFF)

- reader flavor (never `voice`)
- `-PlifecycleBaseUrl` and `-PlifecycleAppKey` compiled in (empty in the default build, so nothing can be sent)
- the shared analytics switch (`AnalyticsConsent`) is on AND the person has seen or accepted the wording that names our own server. While the flag is off, the consent text is exactly the old Firebase-only text. Once it is on (owner decision 2026-12-12, notice-only consent):
  - **EU, EEA, UK, Switzerland, and any phone whose country cannot be determined** (language region, system locale list, SIM country, network country: one signal in a listed country is enough; no usable signal = listed) keep the explicit **Allow** step (`analytics_consent_body_lifecycle`; earlier yes-sayers are asked once more; declining turns analytics off entirely). Fails closed.
  - **Everywhere else** the person sees a one-time dismissible **notice** (`lifecycle_notice_*`, buttons OK and Turn off). Capture is on by default from the moment the notice is shown (it sets the shared switch on and records basis `notice`); the Settings switch turns it off. A person who earlier declined analytics is never switched back on. A stored `notice` basis does not count if the phone later reports an Allow-step region (fail closed). The heartbeat `basis` field says `allow` or `notice`.
  - Withdrawing consent (Settings switch, Turn off, or Delete my usage data) stops the work and deletes the on-phone record
- The switch: ON in release builds since 2.15.4 (117), owner decision 2026-12-18 ("turn on immediately"). `LIFECYCLE_DEFAULT` is true for the release build type and false for debug (`-PlifecycleDefault=true` turns a debug build on for testing; its version is then sent as `<version>-debug`). The endpoint `https://shufmkocfnjnlwshqrue.supabase.co/functions/v1/lifecycle` is the default in `build.gradle.kts`. The per-app key (write-only ingest key, Keychain item `LIFECYCLE_KEY_READALOUD`) is never committed: it is read from `readaloudLifecycleKey` in `~/.gradle/gradle.properties` (or `-PlifecycleAppKey`), and a reader release build without it fails instead of silently shipping the feature off (which is what happened in 2.15.2 (115) and 2.15.3 (116)). A remote `{"lifecycle":{"enabled":false}}` in `GET /api/config` turns it off without a release (the backend does not serve this key yet).

The install id lives in `noBackupFilesDir` so Auto Backup does not copy it to a new phone.

## Delete my usage data (owner decision 2026-12-11)

Settings, under the analytics switch (visible only while the feature is on and analytics are allowed): shows the install id (selectable), asks to confirm, then `POST {base}/v1/delete {"app","iid"}` with `X-Report-Key`. The server deletes the install row and every feedback row for that id, answers 200 (also on a repeat, so the call is idempotent) and refuses the id afterwards (HTTP 410 `{"ok":false,"deleted":true}` on heartbeat and answers). Only after the server confirms does the app turn analytics off (`AnalyticsConsent.setGranted(false)`: the Firebase choice and the lifecycle record share one switch) and wipe the local id; a failure changes nothing and can be retried. A 410 on the daily heartbeat does the same, so an id deleted by email by the owner also stops sending. Re-enabling the switch creates a new random id with no link to the old one. Not covered: aggregate counts with no install id, anything already sent to Firebase, and queued feedback answers on the phone (they are dropped by the server's 410 if ever sent). Owner-only path by id: `sql/admin_delete_by_install_id.sql` in the report folder.
`RECEIVE_BOOT_COMPLETED` is allowed in the manifest (WorkManager merges it in anyway) so the daily check-in is rescheduled after a reboot; `FOREGROUND_SERVICE` was already declared for playback.
Strings: `lifecycle_delete_*` in English and the 29 shipped locales (machine-translated, no native read).

## Before turning it on

- Consent wording: done in this PR for the consent dialog and the Settings subtitle (`analytics_consent_body_lifecycle`, `settings_analytics_subtitle_lifecycle`) in English and all 29 shipped locales. The translations are machine-written and need a native read. Keys to translate when the feedback prompts are localized: `feedback_prompt_send`, `feedback_prompt_not_now`, `feedback_prompt_never`, `feedback_prompt_note_hint`, `lifecycle_row_title`, `lifecycle_row_subtitle` (all `translatable="false"` today), plus the question and option texts in `ReadAloudSignals`.
- Play Data safety form and the privacy policy (kreative-koala-legal, section 29) must be updated to match before the flag is on. See the design notes.
- Localize the feedback strings (`translatable="false"` in `strings.xml` is a placeholder) and the question texts in `ReadAloudSignals`.
- Server side (not part of this PR): see `~/Documents/reports/uninstall-capture-1211/` (SQL migration, Edge Function, queries).
