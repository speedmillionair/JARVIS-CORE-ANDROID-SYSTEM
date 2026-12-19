package com.jarvis.android.features.fomo_bridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.jarvis.android.JarvisApplication
import com.jarvis.android.core.telemetry.LocalAuditLog

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Intent.ACTION_BOOT_COMPLETED) return
        val app = context.applicationContext as? JarvisApplication ?: return
        if (app.killSwitch.isPaused()) {
            LocalAuditLog.info("Boot completed: Kill Switch is PAUSED; skipping upload schedule.")
            return
        }
        FomoUploadWorker.scheduleUpload(app, initialDelayMs = 5_000L)
    }
}
