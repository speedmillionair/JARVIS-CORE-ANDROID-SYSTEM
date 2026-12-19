package com.jarvis.android.core.network

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

data class HttpWebhookResult(
    val httpStatus: Int,
    val body: String,
    val retryAfterSeconds: Long?
)

/**
 * HTTPS-only webhook client for Phase 1 (one-way Android -> J.A.R.V.I.S. server).
 *
 * SECURITY NOTE:
 * - X-Payload-Sha256 is an INTEGRITY CHECK ONLY — it is NOT authentication and NOT a signature.
 * - Authentication in Phase 1 uses x-fomo-webhook-secret (matching existing POST /api/fomo/webhook).
 * - Phase 2 (Server -> Phone control commands) requires Per-Device Token + HMAC-SHA256(method+path+timestamp+nonce+bodySha256).
 */
class JarvisApiClient(
    private val client: OkHttpClient = defaultOkHttpClient()
) {
    fun postJson(
        serverUrl: String,
        webhookSecret: String,
        deviceId: String,
        jsonBody: String,
        allowLoopbackHttpForTests: Boolean = false
    ): HttpWebhookResult {
        val trimmedUrl = serverUrl.trim()
        val isHttps = trimmedUrl.startsWith("https://")
        val isTestLoopback = allowLoopbackHttpForTests &&
            (trimmedUrl.startsWith("http://127.0.0.1:") || trimmedUrl.startsWith("http://localhost:"))

        require(isHttps || isTestLoopback) { "HTTPS is mandatory for webhook delivery." }
        require(webhookSecret.isNotBlank()) { "Webhook secret is missing." }

        val bodySha256 = sha256Hex(jsonBody)
        val request = Request.Builder()
            .url(trimmedUrl)
            .header("Content-Type", "application/json; charset=utf-8")
            .header("x-fomo-webhook-secret", webhookSecret)
            .header("X-Device-Id", deviceId)
            // Integrity check ONLY — NOT authentication or digital signature.
            .header("X-Payload-Sha256", bodySha256)
            .post(jsonBody.toRequestBody(JSON_MEDIA_TYPE))
            .build()

        client.newCall(request).execute().use { response ->
            val respBody = try {
                response.body?.string().orEmpty().take(2048)
            } catch (_: IOException) {
                ""
            }
            val retryAfter = response.header("Retry-After")?.trim()?.toLongOrNull()
            return HttpWebhookResult(
                httpStatus = response.code,
                body = respBody,
                retryAfterSeconds = retryAfter
            )
        }
    }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        fun defaultOkHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .retryOnConnectionFailure(false) // Managed explicitly by Room + WorkManager RetryPolicy
            .build()

        fun sha256Hex(input: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
            return digest.joinToString("") { "%02x".format(it) }
        }
    }
}
