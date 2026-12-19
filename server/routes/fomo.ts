import { Router } from 'express';
import { createServiceClient } from '../supabase.ts';
import {
  ingestFomoSignalEvent,
  verifyFomoWebhookSecret,
} from '../fomo/fomoConnector.ts';
import type { FomoSignalSource } from '../fomo/types.ts';

export const fomoRouter = Router();

/**
 * Provider-independent server-side FOMO signal ingestion webhook.
 * Supports future Android Notification Listener forwarding or third-party webhook feeds.
 * Strictly authenticated via FOMO_WEBHOOK_SECRET (timing-safe comparison).
 * Never executes any Binance order (Spot dry-run guard only in Phase 2).
 */
fomoRouter.post('/webhook', async (req, res) => {
  const auth = verifyFomoWebhookSecret(
    req.header('x-fomo-webhook-secret'),
    req.header('authorization')
  );

  if (!auth.configured) {
    res.status(503).json({
      error: 'FOMO_WEBHOOK_SECRET is not configured on the server.',
    });
    return;
  }

  if (!auth.valid) {
    res.status(401).json({ error: 'Invalid FOMO webhook secret.' });
    return;
  }

  const serviceClient = createServiceClient();
  if (!serviceClient) {
    res.status(503).json({
      error: 'SUPABASE_SERVICE_ROLE_KEY is required for FOMO signal ingestion.',
    });
    return;
  }

  const { data: lockRow } = await serviceClient
    .from('system_owner_lock')
    .select('owner_user_id')
    .eq('id', 1)
    .maybeSingle();

  if (!lockRow?.owner_user_id) {
    res.status(409).json({ error: 'Owner account not initialized in system_owner_lock.' });
    return;
  }

  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const allowedSources: FomoSignalSource[] = [
    'official_fomo_api',
    'android_notification',
    'fomoapi_io',
    'onchain_verifier',
    'test_synthetic',
  ];
  const rawSource = typeof body.source === 'string' ? body.source : 'android_notification';
  const source: FomoSignalSource = allowedSources.includes(rawSource as FomoSignalSource)
    ? (rawSource as FomoSignalSource)
    : 'android_notification';

  try {
    const result = await ingestFomoSignalEvent(
      serviceClient,
      String(lockRow.owner_user_id),
      {
        source,
        externalEventId: typeof body.externalEventId === 'string' ? body.externalEventId : null,
        rawText: typeof body.rawText === 'string' ? body.rawText : null,
        payload: body,
        traderHandle: typeof body.traderHandle === 'string' ? body.traderHandle : null,
        side: typeof body.side === 'string' ? body.side : null,
        tokenSymbol: typeof body.tokenSymbol === 'string' ? body.tokenSymbol : null,
        contractAddress: typeof body.contractAddress === 'string' ? body.contractAddress : null,
        network: typeof body.network === 'string' ? body.network : null,
        tradeValueUsd:
          typeof body.tradeValueUsd === 'number' || typeof body.tradeValueUsd === 'string'
            ? body.tradeValueUsd
            : null,
        eventTimestampIso: typeof body.eventTimestampIso === 'string' ? body.eventTimestampIso : null,
        marketType: typeof body.marketType === 'string' ? body.marketType : null,
        isTest: Boolean(body.isTest),
      }
    );

    res.status(200).json({
      ok: true,
      rawLogId: result.rawLogId,
      parsedLogId: result.parsedLogId,
      duplicate: result.duplicate,
      classification: result.parsed.classification,
      eligibleForSpotCopy: result.parsed.eligibleForSpotCopy,
      spotGuardMode: result.spotGuard.mode,
      executedLiveOrder: false,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'FOMO webhook ingestion error.';
    res.status(500).json({ error: message });
  }
});
