package com.jarvis.android.core.capabilities

/**
 * Common contract for Phase 1 (FOMO Notification Bridge) and future
 * Android Device Control Engine capabilities (Voice, Capture, Accessibility, Files).
 * All future capabilities remain disabled in Phase 1.
 */
interface DeviceCapability {
    val capabilityId: String
    val displayName: String
    val isEnabledByUser: Boolean
    val statusSummary: String
    fun stopImmediately()
}
