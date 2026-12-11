# Install lifecycle + feedback prompts (reader flavor, OFF by default)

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
- the user's analytics opt-in (`AnalyticsConsent`); withdrawing it stops the work and deletes the on-phone record
- `-PlifecycleDefault=true`, or remote `{"lifecycle":{"enabled":true}}` in `GET /api/config` (the backend does not serve this key yet)

The install id lives in `noBackupFilesDir` so Auto Backup does not copy it to a new phone.

## Before turning it on

- The consent text names only Google Firebase today. It must also say that the app sends a random install id, device model,
  OS version, country and last-used screen to the developer's own server once a day. Play Data safety must list: device or other IDs,
  app interactions, diagnostics, and user-provided feedback.
- Localize the feedback strings (`translatable="false"` in `strings.xml` is a placeholder) and the question texts in `ReadAloudSignals`.
- Server side (not part of this PR): see `~/Documents/reports/uninstall-capture-1211/` (SQL migration, Edge Function, queries).
