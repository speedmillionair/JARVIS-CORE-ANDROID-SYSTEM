package com.jarvis.android.core.network

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class JarvisApiClientTest {

    @Test
    fun rejectsNonHttpsUrlWhenLoopbackDisabled() {
        val client = JarvisApiClient()
        assertThrows(IllegalArgumentException::class.java) {
            client.postJson(
                serverUrl = "http://example.com/api/fomo/webhook",
                webhookSecret = "test-only-dummy-value",
                deviceId = "and-test",
                jsonBody = """{"ok":true}""",
                allowLoopbackHttpForTests = false
            )
        }
    }

    @Test
    fun sendsExpectedHeadersAndRetriesAfterMockedOutage() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(503).setBody("""{"error":"restarting"}"""))
            server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true,"duplicate":false}"""))
            server.start()

            val url = server.url("/api/fomo/webhook").toString()
            val body = """{"source":"android_notification","dryRunOnly":true}"""
            val client = JarvisApiClient()

            // First attempt during simulated outage
            val first = client.postJson(
                serverUrl = url,
                webhookSecret = "test-only-dummy-value",
                deviceId = "and-test-01",
                jsonBody = body,
                allowLoopbackHttpForTests = true
            )
            assertEquals(503, first.httpStatus)
            assertEquals(RetryPolicy.Action.RETRY_BACKOFF, RetryPolicy.decide(first.httpStatus, 1, first.body).action)

            val req1 = server.takeRequest()
            assertEquals("test-only-dummy-value", req1.getHeader("x-fomo-webhook-secret"))
            assertEquals("and-test-01", req1.getHeader("X-Device-Id"))
            assertEquals(JarvisApiClient.sha256Hex(body), req1.getHeader("X-Payload-Sha256"))

            // Second attempt after connectivity/server returns
            val second = client.postJson(
                serverUrl = url,
                webhookSecret = "test-only-dummy-value",
                deviceId = "and-test-01",
                jsonBody = body,
                allowLoopbackHttpForTests = true
            )
            assertEquals(200, second.httpStatus)
            assertEquals(RetryPolicy.Action.MARK_SENT, RetryPolicy.decide(second.httpStatus, 2, second.body).action)
        }
    }
}
