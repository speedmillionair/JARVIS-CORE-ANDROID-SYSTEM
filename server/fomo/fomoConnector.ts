import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sanitizePayloadForLog } from '../security/guards.ts';
import { evaluateBinanceSpotGuard } from './binanceSpotGuard.ts';
import { parseAndClassifyFomoSignal } from './signalParser.ts';
import type {
  BinanceSpotGuardDecision,
  FomoConnectorStatus,
  FomoParsedSignal,
  FomoRawSignalInput,
  FomoTraderWatchItem,
} from './types.ts';

const FOMOAPI_BASE_URL = 'https://api.fomoapi.io';

export const DEFAULT_FOMO_WATCHLIST: FomoTraderWatchItem[] = [
  {
    handle: 'pointfarmcap',
    displayName: '@pointfarmcap',
    aliases: ['@pointfarmcap', 'pointfarmcap', 'Point Farm Capital'],
    verificationStatus: 'UNVERIFIED',
    wallets: {
      solana: null,
      evm: null,
    },
    walletProofSource: null,
    verificationNote:
      'Username added to watchlist only. Wallet ownership has NOT been verified on-chain or confirmed by owner yet.',
    enabled: true,
    addedAt: '2026-12-19T02:30:00.000Z',
  },
  {
    handle: 'unipcs',
    displayName: 'Unipcs',
    aliases: ['Unipcs', '@unipcs', 'unipcs'],
    verificationStatus: 'UNVERIFIED',
    wallets: {
      solana: null,
      evm: null,
    },
    walletProofSource: null,
    verificationNote:
      'Username added to watchlist only. Wallet ownership has NOT been verified on-chain or confirmed by owner yet.',
    enabled: true,
    addedAt: '2026-12-19T02:30:00.000Z',
  },
];

export function isFomoWebhookSecretConfigured(): boolean {
  return Boolean(process.env.FOMO_WEBHOOK_SECRET?.trim());
}

export function isFomoApiKeyConfigured(): boolean {
  return Boolean(process.env.FOMO_API_KEY?.trim());
}

export function verifyFomoWebhookSecret(
  headerValue: string | undefined,
  authHeader: string | undefined
): { configured: boolean; valid: boolean } {
  const expected = process.env.FOMO_WEBHOOK_SECRET?.trim() ?? '';
  if (!expected) {
    return { configured: false, valid: false };
  }

  let provided = (headerValue ?? '').trim();
  if (!provided && authHeader?.trim().toLowerCase().startsWith('bearer ')) {
    provided = authHeader.trim().slice(7).trim();
  }
  if (!provided) {
    return { configured: true, valid: false };
  }

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return { configured: true, valid: false };
  }

  return {
    configured: true,
    valid: crypto.timingSafeEqual(expectedBuf, providedBuf),
  };
}

export async function getOrInitFomoWatchlist(
  db: SupabaseClient,
  ownerId: string
): Promise<{ watchlist: FomoTraderWatchItem[]; logId: string; initializedNow: boolean }> {
  const { data: existing } = await db
    .from('execution_logs')
    .select('id, output_payload')
    .eq('owner_id', ownerId)
    .eq('tool_name', 'fomo_watchlist')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const existingList = (existing?.output_payload as { traders?: FomoTraderWatchItem[] } | undefined)
    ?.traders;

  if (existing?.id && Array.isArray(existingList) && existingList.length > 0) {
    return {
      watchlist: existingList,
      logId: String(existing.id),
      initializedNow: false,
    };
  }

  const { data: inserted, error } = await db
    .from('execution_logs')
    .insert({
      owner_id: ownerId,
      tool_name: 'fomo_watchlist',
      action_summary: 'Initialized FOMO watchlist (@pointfarmcap, Unipcs) as UNVERIFIED',
      status: 'success',
      input_payload: {
        action: 'init_watchlist',
        storage_mode: 'reused_execution_logs_pending_schema_approval',
      },
      output_payload: sanitizePayloadForLog({
        traders: DEFAULT_FOMO_WATCHLIST,
        verifiedCount: 0,
        note: 'Usernames alone do not prove wallet ownership.',
      }),
    })
    .select('id')
    .single();

  if (error || !inserted?.id) {
    throw new Error(error?.message ?? 'Failed to persist FOMO watchlist in execution_logs.');
  }

  return {
    watchlist: DEFAULT_FOMO_WATCHLIST.map((item) => ({ ...item, wallets: { ...item.wallets } })),
    logId: String(inserted.id),
    initializedNow: true,
  };
}

export function getFomoConnectorStatus(watchlist: FomoTraderWatchItem[]): FomoConnectorStatus {
  const webhookSecretConfigured = isFomoWebhookSecretConfigured();
  const fomoApiKeyConfigured = isFomoApiKeyConfigured();
  const verifiedTradersCount = watchlist.filter(
    (t) => t.enabled && t.verificationStatus === 'VERIFIED'
  ).length;

  return {
    engine: 'FOMO_WHALE_COPY_ENGINE',
    phase: 'phase_2_connector_and_ingestion',
    liveFeedConnected: fomoApiKeyConfigured,
    tradingExecutionEnabled: false,
    phoneRequiredForServerIngestion: false,
    webhookSecretConfigured,
    fomoApiKeyConfigured,
    binanceSpotCopyMode: 'DRY_RUN_BLUEPRINT_ONLY',
    priorities: [
      {
        priority: 1,
        channel: 'official_fomo_api',
        label: 'Official FOMO API (fomo.family)',
        status: 'unavailable',
        detail: 'No official public developer API or native webhook portal is provided by fomo.family.',
      },
      {
        priority: 2,
        channel: 'android_notification',
        label: 'Android Notification Listener Webhook (/api/fomo/webhook)',
        status: webhookSecretConfigured ? 'configured' : 'awaiting_device_or_secret',
        detail: webhookSecretConfigured
          ? 'Webhook secret configured; awaiting Android Notification Listener integration (deferred engine).'
          : 'Endpoint ready. Requires FOMO_WEBHOOK_SECRET env var and Android Notification Listener (deferred).',
      },
      {
        priority: 3,
        channel: 'fomoapi_io',
        label: 'Third-party Data Provider (fomoapi.io v2 REST/WebSocket)',
        status: fomoApiKeyConfigured ? 'configured' : 'awaiting_api_key',
        detail: fomoApiKeyConfigured
          ? 'FOMO_API_KEY configured on server for REST polling.'
          : 'Adapter ready. Requires server-side FOMO_API_KEY (Free tier: $0/mo, 250k credits/mo, 20 req/min).',
      },
      {
        priority: 4,
        channel: 'onchain_verifier',
        label: 'On-Chain Verification (Solana / EVM)',
        status: 'verification_only',
        detail: 'Reserved strictly to verify trader wallets and transaction hashes — not as primary signal source.',
      },
    ],
    watchlistCount: watchlist.length,
    verifiedTradersCount,
    storageMode: 'reused_execution_logs_pending_schema_approval',
  };
}

export interface FomoIngestionResult {
  rawLogId: string;
  parsedLogId: string;
  dedupLogId: string | null;
  duplicate: boolean;
  parsed: FomoParsedSignal;
  spotGuard: BinanceSpotGuardDecision;
}

export async function ingestFomoSignalEvent(
  db: SupabaseClient,
  ownerId: string,
  input: FomoRawSignalInput,
  options?: { watchlistOverride?: FomoTraderWatchItem[] }
): Promise<FomoIngestionResult> {
  const watchlist =
    options?.watchlistOverride ?? (await getOrInitFomoWatchlist(db, ownerId)).watchlist;

  // 1. Persist raw event first for complete auditability
  const { data: rawRow, error: rawErr } = await db
    .from('execution_logs')
    .insert({
      owner_id: ownerId,
      tool_name: 'fomo_raw_signal',
      action_summary: `${input.isTest ? '[TEST] ' : ''}FOMO raw signal from ${input.source}`,
      status: 'success',
      input_payload: sanitizePayloadForLog({
        source: input.source,
        externalEventId: input.externalEventId ?? null,
        rawText: input.rawText ?? null,
        payload: input.payload ?? null,
        traderHandle: input.traderHandle ?? null,
        side: input.side ?? null,
        tokenSymbol: input.tokenSymbol ?? null,
        contractAddress: input.contractAddress ?? null,
        network: input.network ?? null,
        tradeValueUsd: input.tradeValueUsd ?? null,
        eventTimestampIso: input.eventTimestampIso ?? null,
        notificationPostTimeIso: input.notificationPostTimeIso ?? null,
        tradeEventTimeIso: input.tradeEventTimeIso ?? null,
        clientObservedStale: input.clientObservedStale ?? null,
        clientTimeAssessment: input.clientTimeAssessment ?? null,
        exitScope: input.exitScope ?? null,
        exitPercent: input.exitPercent ?? null,
        exitQty: input.exitQty ?? null,
        availableBalanceQty: input.availableBalanceQty ?? null,
        availableQuoteUsd: input.availableQuoteUsd ?? null,
        marketType: input.marketType ?? null,
        is_test: Boolean(input.isTest),
        test_run_id: input.testRunId ?? null,
      }),
      output_payload: {
        receivedAtIso: input.receivedAtIso ?? new Date().toISOString(),
      },
    })
    .select('id')
    .single();

  if (rawErr || !rawRow?.id) {
    throw new Error(rawErr?.message ?? 'Failed to persist raw FOMO signal.');
  }
  const rawLogId = String(rawRow.id);

  // 2. Preliminary parse to compute deterministic dedupKey
  const preliminary = parseAndClassifyFomoSignal(input, watchlist, { isDuplicate: false });

  // 3. Durable deduplication lookup in execution_logs (fomo_signal_dedup)
  const { data: existingDedup } = await db
    .from('execution_logs')
    .select('id')
    .eq('owner_id', ownerId)
    .eq('tool_name', 'fomo_signal_dedup')
    .contains('input_payload', { dedup_key: preliminary.dedupKey })
    .limit(1)
    .maybeSingle();

  const isDuplicate = Boolean(existingDedup?.id);
  const parsed = isDuplicate
    ? parseAndClassifyFomoSignal(input, watchlist, { isDuplicate: true })
    : preliminary;

  // 4. Evaluate Binance Spot-only guard (DRY-RUN ONLY, zero execution)
  const spotGuard = evaluateBinanceSpotGuard(parsed, { isDuplicateOrder: isDuplicate });

  // 5. Persist parsed signal classification
  const { data: parsedRow, error: parsedErr } = await db
    .from('execution_logs')
    .insert({
      owner_id: ownerId,
      tool_name: 'fomo_parsed_signal',
      action_summary: `${input.isTest ? '[TEST] ' : ''}${parsed.classification} · ${parsed.traderHandle ?? 'unknown'} · ${parsed.tokenSymbol ?? '—'}`,
      status: parsed.classification === 'DUPLICATE' ? 'success' : 'success',
      input_payload: sanitizePayloadForLog({
        raw_log_id: rawLogId,
        dedup_key: parsed.dedupKey,
        source: parsed.source,
        is_test: parsed.isTest,
        test_run_id: input.testRunId ?? null,
      }),
      output_payload: sanitizePayloadForLog({
        parsed,
        spotGuard,
      }),
    })
    .select('id')
    .single();

  if (parsedErr || !parsedRow?.id) {
    throw new Error(parsedErr?.message ?? 'Failed to persist parsed FOMO signal.');
  }
  const parsedLogId = String(parsedRow.id);

  // 6. Persist dedup marker only for first occurrence
  let dedupLogId: string | null = existingDedup?.id ? String(existingDedup.id) : null;
  if (!isDuplicate) {
    const { data: dedupRow } = await db
      .from('execution_logs')
      .insert({
        owner_id: ownerId,
        tool_name: 'fomo_signal_dedup',
        action_summary: `${input.isTest ? '[TEST] ' : ''}Dedup marker for ${parsed.dedupKey}`,
        status: 'success',
        input_payload: {
          dedup_key: parsed.dedupKey,
          external_event_id: parsed.externalEventId,
          classification: parsed.classification,
          is_test: parsed.isTest,
          test_run_id: input.testRunId ?? null,
        },
        output_payload: {
          raw_log_id: rawLogId,
          parsed_log_id: parsedLogId,
        },
      })
      .select('id')
      .single();
    dedupLogId = dedupRow?.id ? String(dedupRow.id) : null;
  }

  return {
    rawLogId,
    parsedLogId,
    dedupLogId,
    duplicate: isDuplicate,
    parsed,
    spotGuard,
  };
}

export async function probeFomoApiHealth(): Promise<{
  ok: boolean;
  httpStatus: number | null;
  detail: string;
}> {
  try {
    const res = await fetch(`${FOMOAPI_BASE_URL}/health`, {
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) {
      return {
        ok: false,
        httpStatus: res.status,
        detail: `fomoapi.io health returned HTTP ${res.status}`,
      };
    }
    const body = (await res.json()) as { ok?: boolean };
    return {
      ok: Boolean(body.ok),
      httpStatus: res.status,
      detail: body.ok ? 'fomoapi.io /health reachable and ok:true' : 'fomoapi.io /health returned ok:false',
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: null,
      detail: err instanceof Error ? err.message : 'Network error reaching fomoapi.io',
    };
  }
}

export async function fetchFomoApiTraderTrades(
  handle: string,
  options?: { limit?: number; timeoutMs?: number }
): Promise<{
  ok: boolean;
  status: 'ok' | 'unconfigured' | 'unauthorized' | 'rate_limited' | 'error';
  httpStatus: number | null;
  trades: Array<Record<string, unknown>>;
  error?: string;
}> {
  const apiKey = process.env.FOMO_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      status: 'unconfigured',
      httpStatus: null,
      trades: [],
      error: 'FOMO_API_KEY is not configured on the server.',
    };
  }

  const cleanHandle = encodeURIComponent(handle.trim().replace(/^@+/, ''));
  const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
  const url = `${FOMOAPI_BASE_URL}/v2/users/${cleanHandle}/trades?limit=${limit}`;

  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(options?.timeoutMs ?? 8000),
    });

    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 'unauthorized', httpStatus: res.status, trades: [], error: 'FOMO_API_KEY rejected.' };
    }
    if (res.status === 429) {
      return { ok: false, status: 'rate_limited', httpStatus: res.status, trades: [], error: 'Rate limit exceeded.' };
    }
    if (!res.ok) {
      return { ok: false, status: 'error', httpStatus: res.status, trades: [], error: `HTTP ${res.status}` };
    }

    const body = (await res.json()) as unknown;
    const trades = Array.isArray(body)
      ? (body as Array<Record<string, unknown>>)
      : Array.isArray((body as { trades?: unknown[] })?.trades)
        ? ((body as { trades: Array<Record<string, unknown>> }).trades)
        : [];

    return { ok: true, status: 'ok', httpStatus: res.status, trades };
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      httpStatus: null,
      trades: [],
      error: err instanceof Error ? err.message : 'Network error calling fomoapi.io',
    };
  }
}

export async function recordConnectorHealthEvent(
  db: SupabaseClient,
  ownerId: string,
  params: {
    state: 'healthy' | 'outage' | 'recovered';
    channel: string;
    detail: string;
    httpStatus?: number | null;
    isTest?: boolean;
    testRunId?: string | null;
  }
): Promise<string> {
  const { data, error } = await db
    .from('execution_logs')
    .insert({
      owner_id: ownerId,
      tool_name: 'fomo_connector_health',
      action_summary: `${params.isTest ? '[TEST] ' : ''}FOMO connector ${params.state} (${params.channel})`,
      status: params.state === 'outage' ? 'failed' : 'success',
      input_payload: {
        channel: params.channel,
        state: params.state,
        is_test: Boolean(params.isTest),
        test_run_id: params.testRunId ?? null,
      },
      output_payload: {
        state: params.state,
        httpStatus: params.httpStatus ?? null,
        detail: params.detail,
        checkedAtIso: new Date().toISOString(),
      },
      error_message: params.state === 'outage' ? params.detail : null,
    })
    .select('id')
    .single();

  if (error || !data?.id) {
    throw new Error(error?.message ?? 'Failed to record FOMO connector health event.');
  }
  return String(data.id);
}
