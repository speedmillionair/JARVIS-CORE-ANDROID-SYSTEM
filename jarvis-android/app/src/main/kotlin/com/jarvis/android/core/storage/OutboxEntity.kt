package com.jarvis.android.core.storage

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

@Entity(
    tableName = "fomo_outbox",
    indices = [
        Index(value = ["externalEventId"], unique = true),
        Index(value = ["status", "nextAttemptAtMs"])
    ]
)
data class OutboxEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val externalEventId: String,
    val payloadJson: String,
    val notificationPostTimeMs: Long,
    val tradeEventTimeIso: String? = null,
    val createdAtMs: Long,
    val status: String = STATUS_PENDING,
    val attemptCount: Int = 0,
    val nextAttemptAtMs: Long = 0L,
    val lastHttpStatus: Int? = null,
    val lastDiagnostic: String? = null
) {
    companion object {
        const val STATUS_PENDING = "PENDING"
        const val STATUS_PAUSED_AUTH = "PAUSED_AUTH"
        const val STATUS_SENT = "SENT"
        const val STATUS_EXPIRED = "EXPIRED"
        const val STATUS_REJECTED = "REJECTED"
    }
}
