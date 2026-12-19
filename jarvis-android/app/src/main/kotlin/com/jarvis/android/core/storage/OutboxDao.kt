package com.jarvis.android.core.storage

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query

@Dao
interface OutboxDao {

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertIgnoreDuplicate(entity: OutboxEntity): Long

    @Query(
        """
        SELECT * FROM fomo_outbox
        WHERE status = :status AND nextAttemptAtMs <= :nowMs
        ORDER BY notificationPostTimeMs ASC
        LIMIT :limit
        """
    )
    suspend fun getReadyBatch(
        status: String = OutboxEntity.STATUS_PENDING,
        nowMs: Long,
        limit: Int = 20
    ): List<OutboxEntity>

    @Query(
        """
        UPDATE fomo_outbox
        SET status = :status,
            attemptCount = :attemptCount,
            nextAttemptAtMs = :nextAttemptAtMs,
            lastHttpStatus = :httpStatus,
            lastDiagnostic = :diagnostic,
            payloadJson = CASE WHEN :wipePayload = 1 THEN '{}' ELSE payloadJson END
        WHERE id = :id
        """
    )
    suspend fun updateDeliveryState(
        id: Long,
        status: String,
        attemptCount: Int,
        nextAttemptAtMs: Long,
        httpStatus: Int?,
        diagnostic: String?,
        wipePayload: Int = 0
    )

    @Query(
        """
        UPDATE fomo_outbox
        SET status = 'PENDING', nextAttemptAtMs = 0
        WHERE status = 'PAUSED_AUTH'
        """
    )
    suspend fun resumeAuthPausedEvents(): Int

    @Query("SELECT COUNT(*) FROM fomo_outbox WHERE status = :status")
    suspend fun countByStatus(status: String): Int

    @Query("SELECT * FROM fomo_outbox ORDER BY id DESC LIMIT 1")
    suspend fun getLatestEvent(): OutboxEntity?

    @Query("DELETE FROM fomo_outbox WHERE status = 'SENT' AND createdAtMs < :cutoffMs")
    suspend fun pruneOldSent(cutoffMs: Long): Int

    @Query("UPDATE fomo_outbox SET status = 'EXPIRED', payloadJson = '{}', lastDiagnostic = 'Expired by 48h TTL' WHERE status IN ('PENDING', 'PAUSED_AUTH') AND notificationPostTimeMs < :cutoffMs")
    suspend fun expireOlderThan(cutoffMs: Long): Int

    @Query(
        """
        DELETE FROM fomo_outbox
        WHERE id IN (
            SELECT id FROM fomo_outbox
            ORDER BY id ASC
            LIMIT MAX(0, (SELECT COUNT(*) FROM fomo_outbox) - :maxRows)
        )
        """
    )
    suspend fun enforceMaxRows(maxRows: Int): Int
}
