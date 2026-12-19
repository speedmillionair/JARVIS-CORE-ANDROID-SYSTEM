package com.jarvis.android.core.network

import org.junit.Assert.assertEquals
import org.junit.Test

class RetryPolicyTest {

    @Test
    fun http401And403PauseImmediately() {
        assertEquals(
            RetryPolicy.Action.PAUSE_AUTH_INVALID,
            RetryPolicy.decide(401, 1, """{"error":"Invalid FOMO webhook secret."}""").action
        )
        assertEquals(
            RetryPolicy.Action.PAUSE_FORBIDDEN_OR_REVOKED,
            RetryPolicy.decide(403, 1).action
        )
    }

    @Test
    fun http409DistinguishesOwnerConfigFromGenericConflict() {
        val ownerConflict = RetryPolicy.decide(409, 1, """{"error":"Owner account not initialized in system_owner_lock."}""")
        assertEquals(RetryPolicy.Action.DIAGNOSTIC_SLOW_RETRY, ownerConflict.action)
        assertEquals(900_000L, ownerConflict.delayMs)

        val ackConflict = RetryPolicy.decide(409, 1, """{"error":"Already exists"}""")
        assertEquals(RetryPolicy.Action.ACKNOWLEDGED_CONFLICT, ackConflict.action)
    }

    @Test
    fun http503DiagnosesConfigMissingAndTransientSeparately() {
        val cfg = RetryPolicy.decide(503, 1, """{"error":"FOMO_WEBHOOK_SECRET is not configured on the server."}""")
        assertEquals(RetryPolicy.Action.DIAGNOSTIC_SLOW_RETRY, cfg.action)
        assertEquals("CONFIG_MISSING", cfg.statusLabel)
        assertEquals(300_000L, cfg.delayMs)

        val cfgExpired = RetryPolicy.decide(503, RetryPolicy.MAX_ATTEMPTS_503_CONFIG, """{"error":"FOMO_WEBHOOK_SECRET is not configured"}""")
        assertEquals(RetryPolicy.Action.EXPIRE_MAX_RETRIES, cfgExpired.action)

        val transient = RetryPolicy.decide(503, 1, """{"error":"Service restarting"}""")
        assertEquals(RetryPolicy.Action.RETRY_BACKOFF, transient.action)
        assertEquals("RETRY_503_TRANSIENT", transient.statusLabel)
    }

    @Test
    fun http408And429And5xxRespectMaxRetries() {
        assertEquals(RetryPolicy.Action.RETRY_BACKOFF, RetryPolicy.decide(408, 1).action)
        assertEquals(RetryPolicy.Action.EXPIRE_MAX_RETRIES, RetryPolicy.decide(408, 6).action)

        val r429 = RetryPolicy.decide(429, 1, retryAfterSeconds = 45)
        assertEquals(RetryPolicy.Action.RETRY_BACKOFF, r429.action)
        assertEquals(45_000L, r429.delayMs)
        assertEquals(RetryPolicy.Action.EXPIRE_MAX_RETRIES, RetryPolicy.decide(429, 8).action)

        assertEquals(RetryPolicy.Action.RETRY_BACKOFF, RetryPolicy.decide(502, 1).action)
        assertEquals(RetryPolicy.Action.EXPIRE_MAX_RETRIES, RetryPolicy.decide(502, 10).action)
    }

    @Test
    fun malformedPayloadDropsWithoutRetry() {
        assertEquals(RetryPolicy.Action.DROP_CLIENT_ERROR, RetryPolicy.decide(400, 1).action)
        assertEquals(RetryPolicy.Action.DROP_CLIENT_ERROR, RetryPolicy.decide(413, 1).action)
        assertEquals(RetryPolicy.Action.DROP_CLIENT_ERROR, RetryPolicy.decide(422, 1).action)
    }
}
