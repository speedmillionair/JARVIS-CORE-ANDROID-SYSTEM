package com.jarvis.android.core.network

/**
 * Approved v2.0 HTTP status-specific retry policy.
 * Prevents infinite retries and diagnoses 503 instead of stopping blindly forever.
 */
object RetryPolicy {

    enum class Action {
        MARK_SENT,
        PAUSE_AUTH_INVALID,
        PAUSE_FORBIDDEN_OR_REVOKED,
        ACKNOWLEDGED_CONFLICT,
        DIAGNOSTIC_SLOW_RETRY,
        RETRY_BACKOFF,
        DROP_CLIENT_ERROR,
        EXPIRE_MAX_RETRIES
    }

    data class Decision(
        val action: Action,
        val delayMs: Long = 0L,
        val statusLabel: String,
        val diagnosticMessage: String
    )

    private val TRANSIENT_5XX_DELAYS_MS = longArrayOf(
        15_000L, 30_000L, 60_000L, 180_000L, 300_000L, 900_000L
    )
    private val TIMEOUT_408_DELAYS_MS = longArrayOf(
        10_000L, 30_000L, 60_000L, 180_000L, 300_000L
    )
    private val RATE_LIMIT_429_DELAYS_MS = longArrayOf(
        30_000L, 60_000L, 120_000L, 300_000L, 900_000L
    )
    private val CONFIG_503_DELAYS_MS = longArrayOf(
        300_000L, 900_000L, 1_800_000L // 5m -> 15m -> 30m
    )

    const val MAX_ATTEMPTS_TRANSIENT = 10
    const val MAX_ATTEMPTS_408 = 6
    const val MAX_ATTEMPTS_429 = 8
    const val MAX_ATTEMPTS_503_CONFIG = 6
    const val MAX_ATTEMPTS_409_CONFIG = 4

    fun decide(
        httpStatus: Int,
        attemptCount: Int,
        errorBody: String? = null,
        retryAfterSeconds: Long? = null
    ): Decision {
        val bodyLower = (errorBody ?: "").lowercase()

        if (httpStatus in 200..299) {
            return Decision(Action.MARK_SENT, 0L, "SENT", "Delivered (HTTP $httpStatus)")
        }

        return when (httpStatus) {
            401 -> Decision(
                Action.PAUSE_AUTH_INVALID,
                0L,
                "AUTH_INVALID",
                "HTTP 401: Webhook secret invalid. Update locally and retry."
            )

            403 -> Decision(
                Action.PAUSE_FORBIDDEN_OR_REVOKED,
                0L,
                "FORBIDDEN_OR_REVOKED",
                "HTTP 403: Access forbidden or device revoked."
            )

            409 -> {
                val isConfigConflict =
                    bodyLower.contains("owner") || bodyLower.contains("system_owner_lock")
                if (isConfigConflict) {
                    if (attemptCount >= MAX_ATTEMPTS_409_CONFIG) {
                        Decision(
                            Action.EXPIRE_MAX_RETRIES,
                            0L,
                            "CONFIG_CONFLICT_EXPIRED",
                            "HTTP 409: Owner lock not initialized after $MAX_ATTEMPTS_409_CONFIG checks."
                        )
                    } else {
                        Decision(
                            Action.DIAGNOSTIC_SLOW_RETRY,
                            900_000L,
                            "CONFIG_CONFLICT",
                            "HTTP 409: Server owner not initialized; rechecking in 15m."
                        )
                    }
                } else {
                    Decision(
                        Action.ACKNOWLEDGED_CONFLICT,
                        0L,
                        "ACKNOWLEDGED_CONFLICT",
                        "HTTP 409: Conflict acknowledged without retry."
                    )
                }
            }

            503 -> {
                val isConfigMissing =
                    bodyLower.contains("not configured") ||
                        bodyLower.contains("is required") ||
                        bodyLower.contains("fomo_webhook_secret") ||
                        bodyLower.contains("supabase_service_role_key")

                if (isConfigMissing) {
                    if (attemptCount >= MAX_ATTEMPTS_503_CONFIG) {
                        Decision(
                            Action.EXPIRE_MAX_RETRIES,
                            0L,
                            "CONFIG_MISSING_EXPIRED",
                            "HTTP 503 CONFIG_MISSING: Server still missing configuration after $MAX_ATTEMPTS_503_CONFIG checks."
                        )
                    } else {
                        val idx = (attemptCount - 1).coerceIn(0, CONFIG_503_DELAYS_MS.lastIndex)
                        Decision(
                            Action.DIAGNOSTIC_SLOW_RETRY,
                            CONFIG_503_DELAYS_MS[idx],
                            "CONFIG_MISSING",
                            "HTTP 503 CONFIG_MISSING: Server setup incomplete; slow diagnostic retry."
                        )
                    }
                } else {
                    if (attemptCount >= MAX_ATTEMPTS_TRANSIENT) {
                        Decision(
                            Action.EXPIRE_MAX_RETRIES,
                            0L,
                            "EXPIRED_PENDING_SERVER",
                            "HTTP 503 transient: Max retries ($MAX_ATTEMPTS_TRANSIENT) reached."
                        )
                    } else {
                        val delay = retryAfterSeconds?.let { (it * 1000L).coerceIn(10_000L, 900_000L) }
                            ?: pickDelay(TRANSIENT_5XX_DELAYS_MS, attemptCount)
                        Decision(
                            Action.RETRY_BACKOFF,
                            delay,
                            "RETRY_503_TRANSIENT",
                            "HTTP 503 transient: Retrying in ${delay / 1000}s."
                        )
                    }
                }
            }

            408 -> {
                if (attemptCount >= MAX_ATTEMPTS_408) {
                    Decision(
                        Action.EXPIRE_MAX_RETRIES,
                        0L,
                        "EXPIRED_TIMEOUT",
                        "HTTP 408: Max retries ($MAX_ATTEMPTS_408) reached."
                    )
                } else {
                    Decision(
                        Action.RETRY_BACKOFF,
                        pickDelay(TIMEOUT_408_DELAYS_MS, attemptCount),
                        "RETRY_408",
                        "HTTP 408 timeout: Retrying with original event ID."
                    )
                }
            }

            429 -> {
                if (attemptCount >= MAX_ATTEMPTS_429) {
                    Decision(
                        Action.EXPIRE_MAX_RETRIES,
                        0L,
                        "FAILED_RATE_LIMITED",
                        "HTTP 429: Max retries ($MAX_ATTEMPTS_429) reached."
                    )
                } else {
                    val delay = retryAfterSeconds?.let { (it * 1000L).coerceIn(10_000L, 900_000L) }
                        ?: pickDelay(RATE_LIMIT_429_DELAYS_MS, attemptCount)
                    Decision(
                        Action.RETRY_BACKOFF,
                        delay,
                        "RETRY_429",
                        "HTTP 429 rate-limited: Retrying in ${delay / 1000}s."
                    )
                }
            }

            in 500..599 -> {
                if (attemptCount >= MAX_ATTEMPTS_TRANSIENT) {
                    Decision(
                        Action.EXPIRE_MAX_RETRIES,
                        0L,
                        "FAILED_MAX_RETRIES",
                        "HTTP $httpStatus: Max retries ($MAX_ATTEMPTS_TRANSIENT) reached."
                    )
                } else {
                    Decision(
                        Action.RETRY_BACKOFF,
                        pickDelay(TRANSIENT_5XX_DELAYS_MS, attemptCount),
                        "RETRY_5XX",
                        "HTTP $httpStatus: Transient server error; retrying."
                    )
                }
            }

            400, 413, 422 -> Decision(
                Action.DROP_CLIENT_ERROR,
                0L,
                "REJECTED_CLIENT_ERROR",
                "HTTP $httpStatus: Non-retriable payload error."
            )

            else -> Decision(
                Action.DROP_CLIENT_ERROR,
                0L,
                "REJECTED_HTTP_$httpStatus",
                "HTTP $httpStatus: Unhandled status; stopped retrying."
            )
        }
    }

    private fun pickDelay(table: LongArray, attemptCount: Int): Long {
        val idx = (attemptCount - 1).coerceIn(0, table.lastIndex)
        return table[idx]
    }
}
