package com.jarvis.android.core.control

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KillSwitchManagerTest {

    @Test
    fun pausesImmediatelyAndInvokesCancellationCallback() {
        var persisted = false
        var cancelCount = 0
        val manager = KillSwitchManager(
            readPersisted = { persisted },
            writePersisted = { persisted = it },
            onPausedCallback = { cancelCount++ }
        )

        assertFalse(manager.isPaused())
        manager.pauseImmediately()
        assertTrue(manager.isPaused())
        assertTrue(persisted)
        assertEquals(1, cancelCount)

        manager.resume()
        assertFalse(manager.isPaused())
        assertFalse(persisted)
    }
}
