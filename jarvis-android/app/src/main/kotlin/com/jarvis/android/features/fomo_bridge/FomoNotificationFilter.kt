package com.jarvis.android.features.fomo_bridge

/**
 * Pure Kotlin notification filter (unit-testable on JVM without Robolectric).
 * Enforces:
 * - Kill Switch respected first.
 * - Empty targetPackageName rejects ALL notifications (never guesses FOMO's packageName).
 * - Ignores GROUP_SUMMARY and ONGOING notifications.
 * - Ignores blank title + body.
 */
data class RawNotificationSnapshot(
    val packageName: String,
    val notificationKey: String,
    val postTimeMs: Long,
    val isGroupSummary: Boolean,
    val isOngoing: Boolean,
    val title: String,
    val text: String,
    val bigText: String,
    val subText: String
)

object FomoNotificationFilter {

    sealed class FilterResult {
        data class Accepted(val snapshot: RawNotificationSnapshot) : FilterResult()
        data class Rejected(val reason: String) : FilterResult()
    }

    fun evaluate(
        snapshot: RawNotificationSnapshot,
        targetPackageName: String,
        killSwitchPaused: Boolean
    ): FilterResult {
        if (killSwitchPaused) {
            return FilterResult.Rejected("KILL_SWITCH_PAUSED")
        }

        val allowedPkg = targetPackageName.trim()
        if (allowedPkg.isEmpty()) {
            return FilterResult.Rejected("TARGET_PACKAGE_NOT_CONFIGURED")
        }

        if (snapshot.packageName.trim() != allowedPkg) {
            return FilterResult.Rejected("PACKAGE_MISMATCH")
        }

        if (snapshot.isGroupSummary) {
            return FilterResult.Rejected("GROUP_SUMMARY_IGNORED")
        }

        if (snapshot.isOngoing) {
            return FilterResult.Rejected("ONGOING_IGNORED")
        }

        val combinedText = listOf(snapshot.title, snapshot.bigText, snapshot.text, snapshot.subText)
            .joinToString(" ")
            .trim()
        if (combinedText.isEmpty()) {
            return FilterResult.Rejected("EMPTY_CONTENT")
        }

        return FilterResult.Accepted(snapshot)
    }
}
