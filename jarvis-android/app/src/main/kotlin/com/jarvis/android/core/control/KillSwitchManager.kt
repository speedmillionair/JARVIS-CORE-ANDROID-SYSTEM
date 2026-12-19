package com.jarvis.android.core.control

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Immediate local Kill Switch checked by NotificationListenerService, WorkManager workers,
 * and BootReceiver BEFORE reading or sending any notification.
 *
 * Defaults to PAUSED (true) on fresh install until the owner explicitly configures and enables it.
 */
class KillSwitchManager(
    private val readPersisted: () -> Boolean,
    private val writePersisted: (Boolean) -> Unit,
    private val onPausedCallback: () -> Unit = {}
) {
    private val _pausedFlow = MutableStateFlow(readPersisted())
    val pausedFlow: StateFlow<Boolean> = _pausedFlow.asStateFlow()

    fun isPaused(): Boolean = _pausedFlow.value

    fun pauseImmediately() {
        writePersisted(true)
        _pausedFlow.value = true
        onPausedCallback()
    }

    fun resume() {
        writePersisted(false)
        _pausedFlow.value = false
    }

    companion object {
        private const val PREFS_NAME = "jarvis_kill_switch"
        private const val KEY_PAUSED = "paused"

        fun create(context: Context, onPaused: () -> Unit = {}): KillSwitchManager {
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return KillSwitchManager(
                readPersisted = { prefs.getBoolean(KEY_PAUSED, true) },
                writePersisted = { paused -> prefs.edit().putBoolean(KEY_PAUSED, paused).commit() },
                onPausedCallback = onPaused
            )
        }
    }
}
