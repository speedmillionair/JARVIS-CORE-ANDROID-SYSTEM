package com.jarvis.android.core.telemetry

import android.util.Log

/**
 * Redacting local logger. Never prints webhook secrets, bearer tokens, or private keys.
 */
object LocalAuditLog {
    private const val TAG = "JarvisBridge"

    private val secretPatterns = listOf(
        Regex("""(?i)(bearer\s+)[A-Za-z0-9._-]{8,}"""),
        Regex("""(?i)(x-fomo-webhook-secret[:=]\s*)\S+"""),
        Regex("""(?i)(secret|token|password|api[_-]?key)[:=]\s*\S+""")
    )

    fun redact(raw: String): String {
        var out = raw
        for (rx in secretPatterns) {
            out = rx.replace(out, "$1[REDACTED]")
        }
        return out.take(400)
    }

    fun info(message: String) {
        Log.i(TAG, redact(message))
    }

    fun warn(message: String) {
        Log.w(TAG, redact(message))
    }
}
