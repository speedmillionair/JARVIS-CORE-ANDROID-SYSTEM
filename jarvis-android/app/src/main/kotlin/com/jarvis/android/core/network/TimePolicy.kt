package com.jarvis.android.core.network

/**
 * Approved v2.0 time separation & staleness constants.
 * Server remains authoritative for final STALE classification.
 */
object TimePolicy {
    const val MAX_TRADE_AGE_MS: Long = 90_000L          // 90 seconds
    const val MAX_NOTIFICATION_LAG_MS: Long = 60_000L   // 60 seconds
    const val CLOCK_SKEW_THRESHOLD_MS: Long = 30_000L   // +30 seconds future skew
    const val OUTBOX_MAX_AGE_MS: Long = 48L * 60L * 60L * 1000L // 48 hours
    const val OUTBOX_MAX_ROWS: Int = 500

    enum class ClientTimeAssessment {
        FRESH,
        STALE,
        CLOCK_SKEW_UNVERIFIED
    }

    fun assessNotificationAge(
        notificationPostTimeMs: Long,
        referenceNowMs: Long,
        maxNotificationLagMs: Long = MAX_NOTIFICATION_LAG_MS,
        clockSkewThresholdMs: Long = CLOCK_SKEW_THRESHOLD_MS
    ): ClientTimeAssessment {
        val deltaMs = referenceNowMs - notificationPostTimeMs
        if (deltaMs < -clockSkewThresholdMs) {
            return ClientTimeAssessment.CLOCK_SKEW_UNVERIFIED
        }
        return if (deltaMs > maxNotificationLagMs) {
            ClientTimeAssessment.STALE
        } else {
            ClientTimeAssessment.FRESH
        }
    }

    fun assessTradeAge(
        tradeEventTimeMs: Long,
        referenceNowMs: Long,
        maxTradeAgeMs: Long = MAX_TRADE_AGE_MS,
        clockSkewThresholdMs: Long = CLOCK_SKEW_THRESHOLD_MS
    ): ClientTimeAssessment {
        val deltaMs = referenceNowMs - tradeEventTimeMs
        if (deltaMs < -clockSkewThresholdMs) {
            return ClientTimeAssessment.CLOCK_SKEW_UNVERIFIED
        }
        return if (deltaMs > maxTradeAgeMs) {
            ClientTimeAssessment.STALE
        } else {
            ClientTimeAssessment.FRESH
        }
    }
}
