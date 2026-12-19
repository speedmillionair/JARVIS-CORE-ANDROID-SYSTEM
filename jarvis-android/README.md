# J.A.R.V.I.S. Android Native — Phase 1 (FOMO Notification Bridge · DRY_RUN_ONLY)

## Safety Scope
- **Phase 1 only**: Official `NotificationListenerService` forwarding to `POST /api/fomo/webhook`.
- **`DRY_RUN_ONLY = true`**: No Binance connection, no real trading, no Root, no Accessibility, no MediaProjection, no Voice, no File Management.
- **No secrets inside APK or Git**: HTTPS URL, webhook secret, and verified FOMO `packageName` are entered locally on the device and stored in Android Keystore (`EncryptedSharedPreferences`).
- **Default `targetPackageName` is empty (`""`)**: All notifications are rejected until you verify and enter the exact FOMO package name from your phone.
- **Debug APK only**: The GitHub Actions workflow produces an unsigned/debug-keyed `app-debug.apk` for testing only — NOT a production release build.

## Build via GitHub Actions
1. Push this repository to GitHub (including `jarvis-android/` and `.github/workflows/build-android-debug.yml`).
2. Open **Actions → Build J.A.R.V.I.S. Android Debug APK (Phase 1)**.
3. Wait for the job to pass (runs secret scan → `testDebugUnitTest` → `assembleDebug`).
4. Download the artifact **`jarvis-android-debug-apk`** (`app-debug.apk`).

## Install & Configure on Android
1. Transfer `app-debug.apk` to your Android phone and open it to install (allow *Install unknown apps* if prompted).
2. **Android 13+/14+ Restricted Settings**: If Notification Access is greyed out, open *Settings → Apps → J.A.R.V.I.S. Bridge → Menu (⋮) → Allow restricted settings*.
3. Open **J.A.R.V.I.S. Bridge** (Kill Switch starts **PAUSED** by default).
4. Enter your permanent **HTTPS** server webhook URL (`https://<host>/api/fomo/webhook`), your **Webhook Secret** (stored in Keystore only), and the verified **FOMO `packageName`** from your device, then tap **Save Settings**.
5. Tap **Open Notification Access Settings** and enable *J.A.R.V.I.S. FOMO Notification Bridge*.
6. Tap **Open Battery Optimization Settings** and exclude *J.A.R.V.I.S. Bridge* (also lock it in recents on OEM phones).
7. Tap **KILL SWITCH: PAUSED** to activate `DRY_RUN_ONLY` forwarding. Tap again anytime to stop immediately.
