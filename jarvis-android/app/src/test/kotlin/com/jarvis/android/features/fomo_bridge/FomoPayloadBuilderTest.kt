package com.jarvis.android.features.fomo_bridge

import com.jarvis.android.core.network.TimePolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class FomoPayloadBuilderTest {

    private val basePostTimeMs = Instant.parse("2026-12-19T02:00:00Z").toEpochMilli()

    private fun sample(
        key: String = "0|test|1",
        postTimeMs: Long = basePostTimeMs,
        text: String = "Unipcs sold 25% of WIF"
    ) = RawNotificationSnapshot(
        packageName = "com.example.fomo.test",
        notificationKey = key,
        postTimeMs = postTimeMs,
        isGroupSummary = false,
        isOngoing = false,
        title = "FOMO Alert",
        text = text,
        bigText = "",
        subText = ""
    )

    @Test
    fun deduplicationProducesSameIdForIdenticalNotificationAndDifferentForDistinct() {
        val id1 = FomoPayloadBuilder.buildExternalEventId(sample())
        val id2 = FomoPayloadBuilder.buildExternalEventId(sample())
        val id3 = FomoPayloadBuilder.buildExternalEventId(sample(key = "0|test|2", text = "Unipcs sold 25% of WIF again"))
        assertEquals(id1, id2)
        assertNotEquals(id1, id3)
        assertTrue(id1.startsWith("android:"))
    }

    @Test
    fun neverCopiesNotificationPostTimeIntoTradeEventTime() {
        val (payload, json) = FomoPayloadBuilder.buildPayload(
            snapshot = sample(),
            deviceId = "and-test-01",
            referenceNowMs = basePostTimeMs + 5_000L,
            explicitTradeEventTimeIso = null
        )
        assertEquals("2026-12-19T02:00:00Z", payload.notificationPostTimeIso)
        assertNull(payload.tradeEventTimeIso)
        assertNull(payload.eventTimestampIso)
        assertTrue(payload.dryRunOnly)
        assertFalse(payload.clientObservedStale)
        assertTrue(json.contains("\"tradeEventTimeIso\":null"))
    }

    @Test
    fun flagsDelayedOfflineNotificationAsStaleWithoutRestampingPostTime() {
        val delayedNowMs = basePostTimeMs + TimePolicy.MAX_NOTIFICATION_LAG_MS + 10_000L
        val (payload, _) = FomoPayloadBuilder.buildPayload(
            snapshot = sample(),
            deviceId = "and-test-01",
            referenceNowMs = delayedNowMs,
            explicitTradeEventTimeIso = null
        )
        // Original notificationPostTime MUST remain unchanged on delayed resend
        assertEquals("2026-12-19T02:00:00Z", payload.notificationPostTimeIso)
        assertTrue(payload.clientObservedStale)
        assertEquals("STALE", payload.clientTimeAssessment)
    }

    @Test
    fun detectsFutureClockSkewBeyond30Seconds() {
        val futurePostTime = basePostTimeMs + 45_000L
        val assessment = TimePolicy.assessNotificationAge(futurePostTime, basePostTimeMs)
        assertEquals(TimePolicy.ClientTimeAssessment.CLOCK_SKEW_UNVERIFIED, assessment)
    }

    @Test
    fun tradeAgeThresholdIs90Seconds() {
        assertEquals(
            TimePolicy.ClientTimeAssessment.FRESH,
            TimePolicy.assessTradeAge(basePostTimeMs, basePostTimeMs + 90_000L)
        )
        assertEquals(
            TimePolicy.ClientTimeAssessment.STALE,
            TimePolicy.assessTradeAge(basePostTimeMs, basePostTimeMs + 90_001L)
        )
    }

    @Test
    fun rawTextAtExact4096CharsIsNotTruncated() {
        val exactText = "a".repeat(FomoPayloadBuilder.MAX_RAW_TEXT_CHARS)
        val clamped = FomoPayloadBuilder.clampRawText(exactText)
        assertEquals(FomoPayloadBuilder.MAX_RAW_TEXT_CHARS, clamped.length)
        assertFalse(clamped.endsWith("[TRUNCATED]"))
    }

    @Test
    fun rawTextOver4096CharsIsTruncatedWithSuffix() {
        val longText = "x".repeat(5000)
        val (payload, _) = FomoPayloadBuilder.buildPayload(
            snapshot = sample(text = longText),
            deviceId = "and-test-01",
            referenceNowMs = basePostTimeMs
        )
        assertTrue(payload.rawText.length <= FomoPayloadBuilder.MAX_RAW_TEXT_CHARS)
        assertTrue(payload.rawText.endsWith("[TRUNCATED]"))
    }

    @Test
    fun truncationNeverSplitsUtf16SurrogatePair() {
        val emoji = "\uD83D\uDE80" // rocket emoji (2 UTF-16 chars)
        val suffixLen = " …[TRUNCATED]".length
        val budget = FomoPayloadBuilder.MAX_RAW_TEXT_CHARS - suffixLen
        // Place emoji so its high surrogate sits right at index (budget - 1)
        val prefix = "b".repeat(budget - 1)
        val textWithBoundaryEmoji = prefix + emoji + "c".repeat(200)
        val clamped = FomoPayloadBuilder.clampRawText(textWithBoundaryEmoji)

        assertTrue(clamped.length <= FomoPayloadBuilder.MAX_RAW_TEXT_CHARS)
        assertTrue(clamped.endsWith("[TRUNCATED]"))
        val contentBeforeSuffix = clamped.removeSuffix(" …[TRUNCATED]")
        assertFalse(
            "Last character before suffix must not be an unpaired high surrogate",
            contentBeforeSuffix.isNotEmpty() && Character.isHighSurrogate(contentBeforeSuffix.last())
        )
    }

    @Test
    fun longArabicTextIsTruncatedSafelyWithinLimit() {
        val arabicText = "اشترى متداول موثق عملة جديدة ".repeat(250)
        val clamped = FomoPayloadBuilder.clampRawText(arabicText)
        assertTrue(clamped.length <= FomoPayloadBuilder.MAX_RAW_TEXT_CHARS)
        assertTrue(clamped.endsWith("[TRUNCATED]"))
        assertTrue(clamped.startsWith("اشترى"))
    }

    @Test
    fun externalEventIdHashesFullUntruncatedText() {
        val commonPrefix = "z".repeat(4500)
        val s1 = sample(key = "0|long|1", text = commonPrefix + "_ONE")
        val s2 = sample(key = "0|long|1", text = commonPrefix + "_TWO")
        assertNotEquals(
            FomoPayloadBuilder.buildExternalEventId(s1),
            FomoPayloadBuilder.buildExternalEventId(s2)
        )
    }

    @Test
    fun buildPayloadSupportsIsolatedDryRunTestFlag() {
        val (payload, json) = FomoPayloadBuilder.buildPayload(
            snapshot = sample(key = "dryrun-test-1", text = "[TEST] Connectivity probe"),
            deviceId = "and-test-01",
            referenceNowMs = basePostTimeMs,
            explicitTradeEventTimeIso = null,
            isTest = true
        )
        assertTrue(payload.isTest)
        assertTrue(payload.dryRunOnly)
        assertNull(payload.tradeEventTimeIso)
        assertTrue(json.contains("\"isTest\":true"))
        assertTrue(json.contains("\"dryRunOnly\":true"))
    }
}
