package com.jarvis.android.core.security

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import java.util.UUID

/**
 * Hardware-backed Android Keystore secret & config store (AES-256-SIV keys / AES-256-GCM values).
 * Zero secrets are ever stored in APK, BuildConfig, source code, or Git.
 */
class SecretStore(context: Context) {

    private val prefs: SharedPreferences = EncryptedSharedPreferences.create(
        context.applicationContext,
        PREFS_FILE,
        MasterKey.Builder(context.applicationContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )

    fun getDeviceId(): String {
        val existing = prefs.getString(KEY_DEVICE_ID, null)
        if (!existing.isNullOrBlank()) return existing
        val generated = "and-${UUID.randomUUID().toString().take(12)}"
        prefs.edit().putString(KEY_DEVICE_ID, generated).apply()
        return generated
    }

    fun getServerUrl(): String = prefs.getString(KEY_SERVER_URL, "")?.trim().orEmpty()

    fun getWebhookSecret(): String = prefs.getString(KEY_WEBHOOK_SECRET, "")?.trim().orEmpty()

    /**
     * Empty by default! Must be explicitly verified and set by the owner from their device.
     */
    fun getTargetPackageName(): String = prefs.getString(KEY_TARGET_PACKAGE, "")?.trim().orEmpty()

    fun saveConfig(
        serverUrl: String,
        webhookSecret: String?,
        targetPackageName: String
    ) {
        val trimmedUrl = serverUrl.trim()
        require(trimmedUrl.isEmpty() || trimmedUrl.startsWith("https://")) {
            "Server URL must use HTTPS."
        }
        val editor = prefs.edit()
            .putString(KEY_SERVER_URL, trimmedUrl)
            .putString(KEY_TARGET_PACKAGE, targetPackageName.trim())

        // Leave existing secret unchanged if user leaves the masked input blank on save
        if (!webhookSecret.isNullOrBlank()) {
            editor.putString(KEY_WEBHOOK_SECRET, webhookSecret.trim())
        }
        editor.apply()
    }

    fun clearWebhookSecret() {
        prefs.edit().remove(KEY_WEBHOOK_SECRET).apply()
    }

    companion object {
        private const val PREFS_FILE = "jarvis_android_keystore_prefs"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_WEBHOOK_SECRET = "webhook_secret"
        private const val KEY_TARGET_PACKAGE = "target_package_name"
    }
}
