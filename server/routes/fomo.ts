import { Router } from 'express';
import { createServiceClient } from '../supabase.ts';
import {
  ingestFomoSignalEvent,
  verifyFomoWebhookSecret,
} from '../fomo/fomoConnector.ts';
import type { FomoSignalSource } from '../fomo/types.ts';
import {
  createSupabaseDemoStore,
  executeFomoSignalInDemo,
  isDemoSchemaMissingError,
} from '../demo/demoTradingEngine.ts';

export const fomoRouter = Router();

const FOMO_RATE_LIMIT_WINDOW_MS = 60_000;
const FOMO_RATE_LIMIT_MAX_REQUESTS = 30;
const FOMO_RATE_LIMIT_MAX_KEYS = 500;
const FOMO_MAX_RAW_TEXT_LENGTH = 4096;
const FOMO_MAX_EXTERNAL_EVENT_ID_LENGTH = 256;
const FOMO_MAX_DEVICE_ID_LENGTH = 128;
const FOMO_MAX_PAYLOAD_BYTES = 32 * 1024;

const fomoRateBuckets = new Map<string, number[]>();

export function checkFomoWebhookRateLimit(
  clientKey: string,
  nowMs: number = Date.now()
): { allowed: boolean; retryAfterSeconds: number; remaining: number } {
  const windowStart = nowMs - FOMO_RATE_LIMIT_WINDOW_MS;
  const existing = fomoRateBuckets.get(clientKey) ?? [];
  const active = existing.filter((ts) => ts > windowStart);

  if (active.length >= FOMO_RATE_LIMIT_MAX_REQUESTS) {
    const oldest = active[0] ?? nowMs;
    const retryAfterMs = Math.max(1000, oldest + FOMO_RATE_LIMIT_WINDOW_MS - nowMs);
    fomoRateBuckets.set(clientKey, active);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      remaining: 0,
    };
  }

  active.push(nowMs);
  fomoRateBuckets.set(clientKey, active);

  // Bound in-memory map size on long-running instances
  if (fomoRateBuckets.size > FOMO_RATE_LIMIT_MAX_KEYS) {
    for (const [key, timestamps] of fomoRateBuckets.entries()) {
      const stillActive = timestamps.filter((ts) => ts > windowStart);
      if (stillActive.length === 0) {
        fomoRateBuckets.delete(key);
      } else {
        fomoRateBuckets.set(key, stillActive);
      }
    }
    if (fomoRateBuckets.size > FOMO_RATE_LIMIT_MAX_KEYS) {
      const oldestKey = fomoRateBuckets.keys().next().value;
      if (typeof oldestKey === 'string') {
        fomoRateBuckets.delete(oldestKey);
      }
    }
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.max(0, FOMO_RATE_LIMIT_MAX_REQUESTS - active.length),
  };
}

/** Reset helper used by unit tests only. */
export function resetFomoWebhookRateLimitForTests(): void {
  fomoRateBuckets.clear();
}

/**
 * Provider-independent server-side FOMO signal ingestion webhook.
 * Supports future Android Notification Listener forwarding or third-party webhook feeds.
 * Strictly authenticated via FOMO_WEBHOOK_SECRET (timing-safe comparison).
 * Never executes any Binance order (Spot dry-run guard only in Phase 2).
 */
fomoRouter.post('/webhook', async (req, res) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const rate = checkFomoWebhookRateLimit(clientIp);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSeconds));
    res.status(429).json({
      error: 'Too many FOMO webhook requests. Retry later.',
      retryAfterSeconds: rate.retryAfterSeconds,
    });
    return;
  }

  const deviceIdHeader = req.header('x-device-id');
  if (typeof deviceIdHeader === 'string' && deviceIdHeader.length > FOMO_MAX_DEVICE_ID_LENGTH) {
    res.status(400).json({ error: 'X-Device-Id header exceeds maximum allowed length.' });
    return;
  }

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

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    res.status(400).json({ error: 'Webhook body must be a JSON object.' });
    return;
  }

  const body = req.body as Record<string, unknown>;
  const serializedBytes = Buffer.byteLength(JSON.stringify(body), 'utf8');
  if (serializedBytes > FOMO_MAX_PAYLOAD_BYTES) {
    res.status(413).json({ error: 'Webhook payload exceeds maximum allowed size (32 KB).' });
    return;
  }

  if (typeof body.rawText === 'string' && body.rawText.length > FOMO_MAX_RAW_TEXT_LENGTH) {
    res.status(413).json({ error: 'rawText exceeds maximum allowed length (4096 chars).' });
    return;
  }

  if (
    typeof body.externalEventId === 'string' &&
    body.externalEventId.length > FOMO_MAX_EXTERNAL_EVENT_ID_LENGTH
  ) {
    res.status(400).json({ error: 'externalEventId exceeds maximum allowed length (256 chars).' });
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
        notificationPostTimeIso:
          typeof body.notificationPostTimeIso === 'string' ? body.notificationPostTimeIso : null,
        tradeEventTimeIso:
          typeof body.tradeEventTimeIso === 'string' ? body.tradeEventTimeIso : null,
        clientObservedStale:
          typeof body.clientObservedStale === 'boolean' ? body.clientObservedStale : null,
        clientTimeAssessment:
          typeof body.clientTimeAssessment === 'string' ? body.clientTimeAssessment : null,
        exitScope: typeof body.exitScope === 'string' ? body.exitScope : null,
        exitPercent:
          typeof body.exitPercent === 'number' || typeof body.exitPercent === 'string'
            ? body.exitPercent
            : null,
        exitQty:
          typeof body.exitQty === 'number' || typeof body.exitQty === 'string'
            ? body.exitQty
            : null,
        availableBalanceQty:
          typeof body.availableBalanceQty === 'number' || typeof body.availableBalanceQty === 'string'
            ? body.availableBalanceQty
            : null,
        availableQuoteUsd:
          typeof body.availableQuoteUsd === 'number' || typeof body.availableQuoteUsd === 'string'
            ? body.availableQuoteUsd
            : null,
        marketType: typeof body.marketType === 'string' ? body.marketType : null,
        isTest: Boolean(body.isTest),
      }
    );

    let demoResult: Record<string, unknown> | null = null;
    if (!result.duplicate && result.spotGuard.allowedForFutureExecution) {
      try {
        const demoStore = createSupabaseDemoStore(serviceClient);
        const execOutcome = await executeFomoSignalInDemo({
          store: demoStore,
          ownerId: String(lockRow.owner_user_id),
          parsed: result.parsed,
          spotGuard: result.spotGuard,
          rawLogId: result.rawLogId,
          parsedLogId: result.parsedLogId,
        });
        demoResult = {
          attempted: execOutcome.attempted,
          status: execOutcome.status,
          duplicate: execOutcome.duplicate,
          isTest: execOutcome.isTest,
          orderId: execOutcome.orderId,
          positionId: execOutcome.positionId,
          symbol: execOutcome.symbol,
          reason: execOutcome.reason,
          executedLiveOrder: false,
        };
      } catch (demoErr) {
        demoResult = {
          attempted: false,
          status: 'SKIPPED',
          schemaMissing: isDemoSchemaMissingError(demoErr),
          reason: isDemoSchemaMissingError(demoErr)
            ? 'Demo schema not applied yet in Supabase.'
            : demoErr instanceof Error
              ? demoErr.message
              : 'Demo evaluation skipped.',
          executedLiveOrder: false,
        };
      }
    }

    res.status(200).json({
      ok: true,
      rawLogId: result.rawLogId,
      parsedLogId: result.parsedLogId,
      duplicate: result.duplicate,
      classification: result.parsed.classification,
      timeAssessment: result.parsed.timeAssessment,
      exitScope: result.parsed.exitScope,
      eligibleForSpotCopy: result.parsed.eligibleForSpotCopy,
      orderIdempotencyKey: result.spotGuard.orderIdempotencyKey,
      spotGuardMode: result.spotGuard.mode,
      executedLiveOrder: false,
      ...(demoResult ? { demoResult } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'FOMO webhook ingestion error.';
    res.status(500).json({ error: message });
  }
});
