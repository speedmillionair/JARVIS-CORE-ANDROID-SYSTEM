package com.jarvis.android.features.fomo_bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FomoNotificationFilterTest {

    private fun sampleSnapshot(
        pkg: String = "com.example.fomo.test",
        groupSummary: Boolean = false,
        ongoing: Boolean = false,
        title: String = "@pointfarmcap",
        text: String = "bought \$2,500 of BONK"
    ) = RawNotificationSnapshot(
        packageName = pkg,
        notificationKey = "0|$pkg|101|null|1000",
        postTimeMs = 1797643200000L,
        isGroupSummary = groupSummary,
        isOngoing = ongoing,
        title = title,
        text = text,
        bigText = "",
        subText = ""
    )

    @Test
    fun rejectsWhenKillSwitchIsPaused() {
        val result = FomoNotificationFilter.evaluate(
            snapshot = sampleSnapshot(),
            targetPackageName = "com.example.fomo.test",
            killSwitchPaused = true
        )
        assertTrue(result is FomoNotificationFilter.FilterResult.Rejected)
        assertEquals("KILL_SWITCH_PAUSED", (result as FomoNotificationFilter.FilterResult.Rejected).reason)
    }

    @Test
    fun rejectsAllWhenTargetPackageNameIsBlank() {
        val result = FomoNotificationFilter.evaluate(
            snapshot = sampleSnapshot(),
            targetPackageName = "",
            killSwitchPaused = false
        )
        assertTrue(result is FomoNotificationFilter.FilterResult.Rejected)
        assertEquals(
            "TARGET_PACKAGE_NOT_CONFIGURED",
            (result as FomoNotificationFilter.FilterResult.Rejected).reason
        )
    }

    @Test
    fun rejectsPackageMismatch() {
        val result = FomoNotificationFilter.evaluate(
            snapshot = sampleSnapshot(pkg = "com.other.app"),
            targetPackageName = "com.example.fomo.test",
            killSwitchPaused = false
        )
        assertTrue(result is FomoNotificationFilter.FilterResult.Rejected)
        assertEquals("PACKAGE_MISMATCH", (result as FomoNotificationFilter.FilterResult.Rejected).reason)
    }

    @Test
    fun ignoresGroupSummaryNotification() {
        val result = FomoNotificationFilter.evaluate(
            snapshot = sampleSnapshot(groupSummary = true),
            targetPackageName = "com.example.fomo.test",
            killSwitchPaused = false
        )
        assertTrue(result is FomoNotificationFilter.FilterResult.Rejected)
        assertEquals("GROUP_SUMMARY_IGNORED", (result as FomoNotificationFilter.FilterResult.Rejected).reason)
    }

    @Test
    fun ignoresOngoingAndEmptyNotifications() {
        val ongoingRes = FomoNotificationFilter.evaluate(
            snapshot = sampleSnapshot(ongoing = true),
            targetPackageName = "com.example.fomo.test",
            killSwitchPaused = false
        )
        assertEquals("ONGOING_IGNORED", (ongoingRes as FomoNotificationFilter.FilterResult.Rejected).reason)

        val emptyRes = FomoNotificationFilter.evaluate(
            snapshot = sampleSnapshot(title = "  ", text = ""),
            targetPackageName = "com.example.fomo.test",
            killSwitchPaused = false
        )
        assertEquals("EMPTY_CONTENT", (emptyRes as FomoNotificationFilter.FilterResult.Rejected).reason)
    }

    @Test
    fun acceptsValidMatchingNotificationWhenActive() {
        val result = FomoNotificationFilter.evaluate(
            snapshot = sampleSnapshot(),
            targetPackageName = "com.example.fomo.test",
            killSwitchPaused = false
        )
        assertTrue(result is FomoNotificationFilter.FilterResult.Accepted)
    }
}
