package com.jarvis.android.features.fomo_bridge

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.jarvis.android.JarvisApplication
import com.jarvis.android.core.capabilities.DeviceCapability
import com.jarvis.android.core.network.TimePolicy
import com.jarvis.android.core.storage.OutboxEntity
import com.jarvis.android.core.telemetry.LocalAuditLog
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Official Android NotificationListenerService (Phase 1 ONLY).
 * Does NOT use Root, Accessibility, private file access, or FOMO login tokens.
 * Default targetPackageName is "" (rejects everything until owner verifies and sets it).
 */
class FomoNotificationListener : NotificationListenerService(), DeviceCapability {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override val capabilityId: String = "fomo_notification_bridge"
    override val displayName: String = "FOMO Notification Bridge (DRY_RUN_ONLY)"
    override val isEnabledByUser: Boolean
        get() = !(application as JarvisApplication).killSwitch.isPaused()
    override val statusSummary: String
        get() = if (isListenerBound) "Bound (DRY_RUN_ONLY)" else "Unbound"

    override fun stopImmediately() {
        (application as JarvisApplication).killSwitch.pauseImmediately()
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        isListenerBound = true
        LocalAuditLog.info("NotificationListenerService connected.")
    }

    override fun onListenerDisconnected() {
        isListenerBound = false
        super.onListenerDisconnected()
        LocalAuditLog.warn("NotificationListenerService disconnected.")
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        val app = application as JarvisApplication

        // Fast Kill Switch check before reading notification extras
        if (app.killSwitch.isPaused()) return

        val notification = sbn.notification ?: return
        val extras = notification.extras

        val snapshot = RawNotificationSnapshot(
            packageName = sbn.packageName.orEmpty(),
            notificationKey = sbn.key.orEmpty(),
            postTimeMs = sbn.postTime,
            isGroupSummary = (notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0,
            isOngoing = (notification.flags and Notification.FLAG_ONGOING_EVENT) != 0,
            title = extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty(),
            text = extras?.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty(),
            bigText = extras?.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString().orEmpty(),
            subText = extras?.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString().orEmpty()
        )

        val targetPackage = app.secretStore.getTargetPackageName()
        when (val evaluation = FomoNotificationFilter.evaluate(snapshot, targetPackage, false)) {
            is FomoNotificationFilter.FilterResult.Rejected -> {
                // Silent rejection for non-target apps / group summaries / empty packageName
                return
            }

            is FomoNotificationFilter.FilterResult.Accepted -> {
                enqueueAcceptedNotification(app, evaluation.snapshot)
            }
        }
    }

    private fun enqueueAcceptedNotification(
        app: JarvisApplication,
        snapshot: RawNotificationSnapshot
    ) {
        scope.launch {
            if (app.killSwitch.isPaused()) return@launch
            val nowMs = System.currentTimeMillis()
            val (payload, jsonBody) = FomoPayloadBuilder.buildPayload(
                snapshot = snapshot,
                deviceId = app.secretStore.getDeviceId(),
                referenceNowMs = nowMs,
                explicitTradeEventTimeIso = null // NEVER copy postTime into tradeEventTime
            )

            val entity = OutboxEntity(
                externalEventId = payload.externalEventId,
                payloadJson = jsonBody,
                notificationPostTimeMs = snapshot.postTimeMs,
                tradeEventTimeIso = payload.tradeEventTimeIso,
                createdAtMs = nowMs,
                status = OutboxEntity.STATUS_PENDING,
                nextAttemptAtMs = 0L
            )

            val dao = app.database.outboxDao()
            val rowId = dao.insertIgnoreDuplicate(entity)
            if (rowId == -1L) {
                LocalAuditLog.info("Duplicate notification ignored locally: ${payload.externalEventId}")
                return@launch
            }
            dao.enforceMaxRows(TimePolicy.OUTBOX_MAX_ROWS)
            FomoUploadWorker.scheduleUpload(app, initialDelayMs = 0L)
        }
    }

    override fun onDestroy() {
        isListenerBound = false
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        @Volatile
        var isListenerBound: Boolean = false
    }
}
