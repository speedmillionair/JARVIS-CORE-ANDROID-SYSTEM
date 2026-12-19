package com.jarvis.android.features.fomo_bridge

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.jarvis.android.JarvisApplication
import com.jarvis.android.core.network.RetryPolicy
import com.jarvis.android.core.network.TimePolicy
import com.jarvis.android.core.storage.OutboxEntity
import com.jarvis.android.core.telemetry.LocalAuditLog
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Drains durable Room outbox over HTTPS when network is connected.
 * Strictly obeys KillSwitchManager, RetryPolicy (401/403/409/503/408/429/5xx),
 * and NEVER re-stamps notificationPostTime on delayed retries.
 */
class FomoUploadWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val app = applicationContext as JarvisApplication

        if (app.killSwitch.isPaused()) {
            LocalAuditLog.info("Upload skipped: Kill Switch is PAUSED.")
            return Result.success()
        }

        val serverUrl = app.secretStore.getServerUrl()
        val webhookSecret = app.secretStore.getWebhookSecret()
        val deviceId = app.secretStore.getDeviceId()
        val dao = app.database.outboxDao()

        val nowMs = System.currentTimeMillis()
        dao.expireOlderThan(nowMs - TimePolicy.OUTBOX_MAX_AGE_MS)
        dao.pruneOldSent(nowMs - 24L * 60L * 60L * 1000L)

        if (serverUrl.isBlank() || webhookSecret.isBlank()) {
            LocalAuditLog.warn("Upload paused: server URL or webhook secret not configured locally.")
            return Result.success()
        }

        val batch = dao.getReadyBatch(nowMs = nowMs, limit = 20)
        if (batch.isEmpty()) {
            return Result.success()
        }

        var earliestNextDelayMs: Long? = null

        for (item in batch) {
            if (app.killSwitch.isPaused()) {
                return Result.success()
            }

            val nextAttempt = item.attemptCount + 1
            val result = try {
                app.apiClient.postJson(
                    serverUrl = serverUrl,
                    webhookSecret = webhookSecret,
                    deviceId = deviceId,
                    jsonBody = item.payloadJson
                )
            } catch (io: IOException) {
                val backoffMs = 15_000L * nextAttempt.coerceAtMost(8)
                val expired = nextAttempt >= RetryPolicy.MAX_ATTEMPTS_TRANSIENT
                dao.updateDeliveryState(
                    id = item.id,
                    status = if (expired) OutboxEntity.STATUS_EXPIRED else OutboxEntity.STATUS_PENDING,
                    attemptCount = nextAttempt,
                    nextAttemptAtMs = System.currentTimeMillis() + backoffMs,
                    httpStatus = null,
                    diagnostic = if (expired) "Network outage: max retries reached." else "Network error: retrying later.",
                    wipePayload = if (expired) 1 else 0
                )
                if (!expired) {
                    earliestNextDelayMs = minDelay(earliestNextDelayMs, backoffMs)
                }
                continue
            } catch (ex: IllegalArgumentException) {
                dao.updateDeliveryState(
                    id = item.id,
                    status = OutboxEntity.STATUS_REJECTED,
                    attemptCount = nextAttempt,
                    nextAttemptAtMs = 0L,
                    httpStatus = null,
                    diagnostic = "Invalid local URL or HTTPS requirement failed.",
                    wipePayload = 1
                )
                continue
            }

            val decision = RetryPolicy.decide(
                httpStatus = result.httpStatus,
                attemptCount = nextAttempt,
                errorBody = result.body,
                retryAfterSeconds = result.retryAfterSeconds
            )

            when (decision.action) {
                RetryPolicy.Action.MARK_SENT -> {
                    dao.updateDeliveryState(
                        id = item.id,
                        status = OutboxEntity.STATUS_SENT,
                        attemptCount = nextAttempt,
                        nextAttemptAtMs = 0L,
                        httpStatus = result.httpStatus,
                        diagnostic = decision.diagnosticMessage,
                        wipePayload = 1
                    )
                }

                RetryPolicy.Action.PAUSE_AUTH_INVALID,
                RetryPolicy.Action.PAUSE_FORBIDDEN_OR_REVOKED -> {
                    dao.updateDeliveryState(
                        id = item.id,
                        status = OutboxEntity.STATUS_PAUSED_AUTH,
                        attemptCount = nextAttempt,
                        nextAttemptAtMs = 0L,
                        httpStatus = result.httpStatus,
                        diagnostic = decision.diagnosticMessage,
                        wipePayload = 0
                    )
                    LocalAuditLog.warn(decision.diagnosticMessage)
                    return Result.success()
                }

                RetryPolicy.Action.ACKNOWLEDGED_CONFLICT,
                RetryPolicy.Action.DROP_CLIENT_ERROR -> {
                    dao.updateDeliveryState(
                        id = item.id,
                        status = OutboxEntity.STATUS_REJECTED,
                        attemptCount = nextAttempt,
                        nextAttemptAtMs = 0L,
                        httpStatus = result.httpStatus,
                        diagnostic = decision.diagnosticMessage,
                        wipePayload = 1
                    )
                }

                RetryPolicy.Action.EXPIRE_MAX_RETRIES -> {
                    dao.updateDeliveryState(
                        id = item.id,
                        status = OutboxEntity.STATUS_EXPIRED,
                        attemptCount = nextAttempt,
                        nextAttemptAtMs = 0L,
                        httpStatus = result.httpStatus,
                        diagnostic = decision.diagnosticMessage,
                        wipePayload = 1
                    )
                }

                RetryPolicy.Action.DIAGNOSTIC_SLOW_RETRY,
                RetryPolicy.Action.RETRY_BACKOFF -> {
                    dao.updateDeliveryState(
                        id = item.id,
                        status = OutboxEntity.STATUS_PENDING,
                        attemptCount = nextAttempt,
                        nextAttemptAtMs = System.currentTimeMillis() + decision.delayMs,
                        httpStatus = result.httpStatus,
                        diagnostic = decision.diagnosticMessage,
                        wipePayload = 0
                    )
                    earliestNextDelayMs = minDelay(earliestNextDelayMs, decision.delayMs)
                }
            }
        }

        if (earliestNextDelayMs != null && !app.killSwitch.isPaused()) {
            scheduleUpload(applicationContext, initialDelayMs = earliestNextDelayMs)
        }
        return Result.success()
    }

    private fun minDelay(current: Long?, candidate: Long): Long {
        return if (current == null || candidate < current) candidate else current
    }

    companion object {
        const val UNIQUE_WORK_NAME = "jarvis_fomo_outbox_upload"

        fun scheduleUpload(context: Context, initialDelayMs: Long = 0L) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()

            val request = OneTimeWorkRequestBuilder<FomoUploadWorker>()
                .setConstraints(constraints)
                .setInitialDelay(initialDelayMs.coerceAtLeast(0L), TimeUnit.MILLISECONDS)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
                .build()

            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                UNIQUE_WORK_NAME,
                if (initialDelayMs > 0L) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP,
                request
            )
        }

        fun cancelAll(context: Context) {
            WorkManager.getInstance(context.applicationContext).cancelUniqueWork(UNIQUE_WORK_NAME)
        }
    }
}
