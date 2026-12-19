package com.jarvis.android.features.fomo_bridge

import com.jarvis.android.core.network.JarvisApiClient
import com.jarvis.android.core.network.TimePolicy
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.time.Instant

/**
 * Approved v2.0 webhook payload matching existing POST /api/fomo/webhook contract
 * while strictly separating time fields:
 * - tradeEventTimeIso: NULL unless explicitly provided in notification text (NEVER postTime!)
 * - notificationPostTimeIso: Android StatusBarNotification.postTime (ISO 8601 UTC)
 * - serverReceivedTime: Generated exclusively by J.A.R.V.I.S. server on arrival.
 *
 * Also sends DRY_RUN_ONLY flag and never guesses trader wallet addresses or sell exit scope.
 */
@Serializable
data class FomoWebhookPayload(
    val source: String = "android_notification",
    val externalEventId: String,
    val rawText: String,
    val title: String,
    val subText: String,
    val packageName: String,
    val deviceId: String,
    val notificationPostTimeIso: String,
    val tradeEventTimeIso: String? = null,
    val eventTimestampIso: String? = null, // Remains null unless tradeEventTimeIso is explicit
    val clientObservedStale: Boolean,
    val clientTimeAssessment: String,
    val dryRunOnly: Boolean = true,
    val isTest: Boolean = false
)

object FomoPayloadBuilder {

    @OptIn(ExperimentalSerializationApi::class)
    private val json = Json {
        encodeDefaults = true
        explicitNulls = true
    }

    fun buildExternalEventId(snapshot: RawNotificationSnapshot): String {
        val body = preferredBody(snapshot)
        val normalized = "${snapshot.notificationKey}|${snapshot.postTimeMs}|${snapshot.title.trim()}|$body"
            .replace(Regex("\\s+"), " ")
            .trim()
        val hash = JarvisApiClient.sha256Hex(normalized).take(24)
        return "android:$hash"
    }

    fun buildPayload(
        snapshot: RawNotificationSnapshot,
        deviceId: String,
        referenceNowMs: Long = snapshot.postTimeMs,
        explicitTradeEventTimeIso: String? = null,
        isTest: Boolean = false
    ): Pair<FomoWebhookPayload, String> {
        val body = preferredBody(snapshot)
        val rawText = listOf(snapshot.title.trim(), body, snapshot.subText.trim())
            .filter { it.isNotEmpty() }
            .joinToString(" | ")

        val externalEventId = buildExternalEventId(snapshot)
        val notificationPostTimeIso = Instant.ofEpochMilli(snapshot.postTimeMs).toString()
        val assessment = TimePolicy.assessNotificationAge(snapshot.postTimeMs, referenceNowMs)

        // Strictly NEVER substitute notificationPostTime as tradeEventTime!
        val payload = FomoWebhookPayload(
            source = "android_notification",
            externalEventId = externalEventId,
            rawText = rawText,
            title = snapshot.title.trim(),
            subText = snapshot.subText.trim(),
            packageName = snapshot.packageName.trim(),
            deviceId = deviceId,
            notificationPostTimeIso = notificationPostTimeIso,
            tradeEventTimeIso = explicitTradeEventTimeIso,
            eventTimestampIso = explicitTradeEventTimeIso,
            clientObservedStale = assessment == TimePolicy.ClientTimeAssessment.STALE,
            clientTimeAssessment = assessment.name,
            dryRunOnly = true,
            isTest = isTest
        )
        return payload to json.encodeToString(payload)
    }

    private fun preferredBody(snapshot: RawNotificationSnapshot): String {
        val big = snapshot.bigText.trim()
        return if (big.isNotEmpty()) big else snapshot.text.trim()
    }
}
