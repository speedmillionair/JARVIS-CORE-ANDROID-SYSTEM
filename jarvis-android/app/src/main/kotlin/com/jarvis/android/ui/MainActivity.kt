package com.jarvis.android.ui

import android.content.Intent
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.lifecycleScope
import com.jarvis.android.JarvisApplication
import com.jarvis.android.R
import com.jarvis.android.core.storage.OutboxEntity
import com.jarvis.android.features.fomo_bridge.FomoNotificationListener
import com.jarvis.android.features.fomo_bridge.FomoUploadWorker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Minimal Phase 1 control screen:
 * - Immediate Kill Switch (ON/PAUSED by default)
 * - Encrypted Keystore setup for HTTPS URL, Webhook Secret, and FOMO packageName
 * - Direct shortcuts to Android Notification Access & Battery Optimization settings
 * - Live outbox queue counters & diagnostics (never prints secrets)
 */
class MainActivity : AppCompatActivity() {

    private lateinit var app: JarvisApplication
    private lateinit var tvStatusSummary: TextView
    private lateinit var btnToggleKillSwitch: Button
    private lateinit var etServerUrl: EditText
    private lateinit var etWebhookSecret: EditText
    private lateinit var etPackageName: EditText

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        app = application as JarvisApplication

        tvStatusSummary = findViewById(R.id.tvStatusSummary)
        btnToggleKillSwitch = findViewById(R.id.btnToggleKillSwitch)
        etServerUrl = findViewById(R.id.etServerUrl)
        etWebhookSecret = findViewById(R.id.etWebhookSecret)
        etPackageName = findViewById(R.id.etPackageName)

        etServerUrl.setText(app.secretStore.getServerUrl())
        etPackageName.setText(app.secretStore.getTargetPackageName())

        btnToggleKillSwitch.setOnClickListener {
            if (app.killSwitch.isPaused()) {
                if (app.secretStore.getTargetPackageName().isBlank()) {
                    Toast.makeText(
                        this,
                        "Set and verify FOMO packageName before enabling.",
                        Toast.LENGTH_LONG
                    ).show()
                    return@setOnClickListener
                }
                if (app.secretStore.getServerUrl().isBlank() || app.secretStore.getWebhookSecret().isBlank()) {
                    Toast.makeText(
                        this,
                        "Save HTTPS URL and webhook secret locally first.",
                        Toast.LENGTH_LONG
                    ).show()
                    return@setOnClickListener
                }
                app.killSwitch.resume()
                FomoUploadWorker.scheduleUpload(this, initialDelayMs = 0L)
            } else {
                app.killSwitch.pauseImmediately()
            }
            refreshStatus()
        }

        findViewById<Button>(R.id.btnSaveConfig).setOnClickListener {
            try {
                app.secretStore.saveConfig(
                    serverUrl = etServerUrl.text.toString(),
                    webhookSecret = etWebhookSecret.text.toString().ifBlank { null },
                    targetPackageName = etPackageName.text.toString()
                )
                etWebhookSecret.text?.clear()
                Toast.makeText(this, "Saved in Android Keystore.", Toast.LENGTH_SHORT).show()
                refreshStatus()
            } catch (ex: IllegalArgumentException) {
                Toast.makeText(this, ex.message ?: "Invalid configuration.", Toast.LENGTH_LONG).show()
            }
        }

        findViewById<Button>(R.id.btnRetryQueue).setOnClickListener {
            if (app.killSwitch.isPaused()) {
                Toast.makeText(this, "Kill Switch is PAUSED.", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            lifecycleScope.launch(Dispatchers.IO) {
                app.database.outboxDao().resumeAuthPausedEvents()
                FomoUploadWorker.scheduleUpload(this@MainActivity, initialDelayMs = 0L)
                withContext(Dispatchers.Main) {
                    Toast.makeText(this@MainActivity, "Upload retry scheduled.", Toast.LENGTH_SHORT).show()
                    refreshStatus()
                }
            }
        }

        findViewById<Button>(R.id.btnOpenNotificationAccess).setOnClickListener {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }

        findViewById<Button>(R.id.btnOpenBatterySettings).setOnClickListener {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    override fun onResume() {
        super.onResume()
        refreshStatus()
    }

    private fun refreshStatus() {
        val paused = app.killSwitch.isPaused()
        btnToggleKillSwitch.text = if (paused) {
            "KILL SWITCH: PAUSED (TAP TO START)"
        } else {
            "ACTIVE — TAP TO STOP IMMEDIATELY"
        }

        val notifAccessGranted = NotificationManagerCompat
            .getEnabledListenerPackages(this)
            .contains(packageName)

        val powerManager = getSystemService(PowerManager::class.java)
        val ignoringBatteryOpt = powerManager?.isIgnoringBatteryOptimizations(packageName) == true

        val secretConfigured = app.secretStore.getWebhookSecret().isNotBlank()
        val urlConfigured = app.secretStore.getServerUrl().isNotBlank()
        val pkg = app.secretStore.getTargetPackageName().ifBlank { "(not set — blocking all)" }

        lifecycleScope.launch(Dispatchers.IO) {
            val dao = app.database.outboxDao()
            val pending = dao.countByStatus(OutboxEntity.STATUS_PENDING)
            val pausedAuth = dao.countByStatus(OutboxEntity.STATUS_PAUSED_AUTH)
            val sent = dao.countByStatus(OutboxEntity.STATUS_SENT)
            val expired = dao.countByStatus(OutboxEntity.STATUS_EXPIRED)
            val rejected = dao.countByStatus(OutboxEntity.STATUS_REJECTED)
            val latest = dao.getLatestEvent()

            val text = buildString {
                appendLine("Mode: DRY_RUN_ONLY (no live trading)")
                appendLine("Device ID: ${app.secretStore.getDeviceId()}")
                appendLine("Kill Switch: ${if (paused) "PAUSED" else "ACTIVE"}")
                appendLine("Notification Access: ${if (notifAccessGranted) "GRANTED" else "MISSING"}")
                appendLine("Listener Service: ${if (FomoNotificationListener.isListenerBound) "BOUND" else "UNBOUND"}")
                appendLine("Battery Optimization Ignored: ${if (ignoringBatteryOpt) "YES" else "NO"}")
                appendLine("HTTPS URL Configured: ${if (urlConfigured) "YES" else "NO"}")
                appendLine("Webhook Secret Stored: ${if (secretConfigured) "YES (Keystore)" else "NO"}")
                appendLine("Target Package: $pkg")
                appendLine("Queue -> Pending:$pending | AuthPaused:$pausedAuth | Sent:$sent | Expired:$expired | Rejected:$rejected")
                appendLine("Latest HTTP: ${latest?.lastHttpStatus ?: "—"} · ${latest?.lastDiagnostic ?: "No events yet"}")
            }

            withContext(Dispatchers.Main) {
                tvStatusSummary.text = text
            }
        }
    }
}
