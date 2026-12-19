package com.jarvis.android

import android.app.Application
import com.jarvis.android.core.control.KillSwitchManager
import com.jarvis.android.core.network.JarvisApiClient
import com.jarvis.android.core.security.SecretStore
import com.jarvis.android.core.storage.JarvisDatabase
import com.jarvis.android.features.fomo_bridge.FomoUploadWorker

class JarvisApplication : Application() {

    lateinit var secretStore: SecretStore
        private set

    lateinit var database: JarvisDatabase
        private set

    lateinit var apiClient: JarvisApiClient
        private set

    lateinit var killSwitch: KillSwitchManager
        private set

    override fun onCreate() {
        super.onCreate()
        secretStore = SecretStore(this)
        database = JarvisDatabase.getInstance(this)
        apiClient = JarvisApiClient()
        killSwitch = KillSwitchManager.create(this) {
            FomoUploadWorker.cancelAll(this)
        }
    }
}
