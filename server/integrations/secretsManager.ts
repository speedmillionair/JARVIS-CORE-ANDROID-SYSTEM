import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ApiIntegrationsOverview,
  GoldMarginConfig,
  IntegrationConnectionStatus,
  IntegrationProviderInfo,
  IntegrationStorageSource,
  TwelveDataUsageReport,
} from '../types.ts';
import {
  getLegacyCooldownState,
  getSwiftActionRuntimeState,
  getSwiftActionUrl,
} from '../agent/swiftActionEngine.ts';

export interface TwelveDataCandle {
  datetime: string;
  timestampMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

const DEFAULT_TWELVE_DATA_EDGE_URL =
  'https://jxglwfrjpgnwsknnpdbf.supabase.co/functions/v1/bright-responder';

interface ProviderRuntimeState {
  status: IntegrationConnectionStatus;
  lastTestedAt: string | null;
  lastError: string | null;
  usage: TwelveDataUsageReport | null;
  edgeFunctionReachable: boolean;
  edgeFunctionError: string | null;
  edgeSecretConfirmed: boolean;
}

// Strict server-memory-only store (never persisted in public DB tables, localStorage, logs, or client files)
const runtimeSecrets: Record<string, string> = {};

const runtimeState: Record<string, ProviderRuntimeState> = {
  twelvedata: {
    status: 'not_configured',
    lastTestedAt: null,
    lastError: null,
    usage: null,
    edgeFunctionReachable: false,
    edgeFunctionError: null,
    edgeSecretConfirmed: false,
  },
};

const DEFAULT_MARGIN_CONFIG: GoldMarginConfig = {
  mode: 'points',
  value: 0,
  lookbackCandles: 20,
};

let cachedMarginConfig: GoldMarginConfig | null = null;

export function maskSecret(raw: string | null | undefined): string | null {
  const clean = (raw ?? '').trim();
  if (!clean) return null;
  if (clean.length <= 6) {
    return '••••••';
  }
  return `••••••${clean.slice(-4)}`;
}

export function getEdgeFunctionName(): string {
  const configured = process.env.SUPABASE_TWELVE_DATA_FUNCTION?.trim();
  if (!configured || configured === 'twelvedata-proxy') {
    return 'bright-responder';
  }
  return configured;
}

export function getEdgeFunctionUrl(): string {
  const explicitUrl = process.env.SUPABASE_TWELVE_DATA_FUNCTION_URL?.trim();
  if (explicitUrl && !explicitUrl.endsWith('/twelvedata-proxy')) {
    return explicitUrl.replace(/\/+$/, '');
  }

  const sbUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  if (sbUrl) {
    return `${sbUrl}/functions/v1/${getEdgeFunctionName()}`;
  }

  return DEFAULT_TWELVE_DATA_EDGE_URL;
}

export function resolveTwelveDataKeyInfo(): {
  key: string | null;
  source: IntegrationStorageSource;
  masked: string | null;
} {
  const runtimeKey = runtimeSecrets.TWELVE_DATA_API_KEY?.trim();
  if (runtimeKey) {
    return {
      key: runtimeKey,
      source: 'runtime_memory',
      masked: maskSecret(runtimeKey),
    };
  }

  const envKey = process.env.TWELVE_DATA_API_KEY?.trim();
  if (envKey) {
    return {
      key: envKey,
      source: 'server_env',
      masked: maskSecret(envKey),
    };
  }

  if (runtimeState.twelvedata.edgeSecretConfirmed) {
    return {
      key: null,
      source: 'supabase_edge_secret',
      masked: 'Supabase Edge Secret',
    };
  }

  return {
    key: null,
    source: 'none',
    masked: null,
  };
}

export function isTwelveDataConfigured(): boolean {
  const info = resolveTwelveDataKeyInfo();
  return info.source !== 'none' || Boolean(getEdgeFunctionUrl());
}

export function saveServerRuntimeSecret(envVarName: string, rawKey: string): {
  maskedKey: string;
  storageSource: IntegrationStorageSource;
} {
  const cleaned = rawKey.trim();
  if (!cleaned || cleaned.length < 8 || cleaned.length > 256 || /\s/.test(cleaned)) {
    throw new Error('Invalid API key format. Verify the key has no spaces and is at least 8 characters.');
  }

  if (envVarName !== 'TWELVE_DATA_API_KEY') {
    throw new Error(`Unsupported secret variable "${envVarName}".`);
  }

  runtimeSecrets[envVarName] = cleaned;
  // Reset connection test status until explicitly verified against provider
  runtimeState.twelvedata.lastError = null;

  return {
    maskedKey: maskSecret(cleaned) ?? '••••••',
    storageSource: 'runtime_memory',
  };
}

export function clearServerRuntimeSecret(envVarName: string): void {
  delete runtimeSecrets[envVarName];
  if (envVarName === 'TWELVE_DATA_API_KEY') {
    runtimeState.twelvedata.status = isTwelveDataConfigured()
      ? runtimeState.twelvedata.status
      : 'not_configured';
    runtimeState.twelvedata.lastError = null;
    runtimeState.twelvedata.usage = null;
  }
}

export interface EdgeProxyInvokeResult {
  available: boolean;
  edgeSecretConfigured: boolean;
  ok: boolean;
  statusCode: number;
  edgeUrl: string;
  data?: Record<string, unknown>;
  error?: string;
}

export async function invokeTwelveDataEdgeProxy(
  body: Record<string, unknown>
): Promise<EdgeProxyInvokeResult> {
  const edgeUrl = getEdgeFunctionUrl();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim() || '';
  const gatewayKey = serviceKey || anonKey;
  const isJwt = (val: string) => val.split('.').length === 3;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (gatewayKey) {
    headers.apikey = gatewayKey;
    if (isJwt(gatewayKey)) {
      headers.Authorization = `Bearer ${gatewayKey}`;
    }
  }
  if (serviceKey) {
    headers['x-jarvis-service-key'] = serviceKey;
  }

  try {
    const res = await fetch(edgeUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });

    const rawText = await res.text();
    let json: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      // Non-JSON response kept via rawText
    }

    if (res.status === 404) {
      const code = typeof json.code === 'string' ? json.code : 'NOT_FOUND';
      const detail =
        (typeof json.message === 'string' && json.message) ||
        (typeof json.error === 'string' && json.error) ||
        'Requested function was not found';
      return {
        available: false,
        edgeSecretConfigured: false,
        ok: false,
        statusCode: 404,
        edgeUrl,
        error: `Supabase Edge Function not found (HTTP 404 ${code}) at ${edgeUrl}: ${detail}`,
      };
    }

    const edgeSecretConfigured =
      typeof json.edgeSecretConfigured === 'boolean' ? json.edgeSecretConfigured : res.ok;

    if (res.status === 503 && json.code === 'MISSING_EDGE_SECRET') {
      return {
        available: true,
        edgeSecretConfigured: false,
        ok: false,
        statusCode: 503,
        edgeUrl,
        error: String(json.error ?? 'TWELVE_DATA_API_KEY missing in Supabase Edge Secrets.'),
      };
    }

    if (!res.ok || json.ok === false || json.success === false || json.status === 'error') {
      const detail =
        (typeof json.error === 'string' && json.error) ||
        (typeof json.message === 'string' && json.message) ||
        (rawText.trim().slice(0, 240) || `Edge Function returned HTTP ${res.status}`);
      return {
        available: true,
        edgeSecretConfigured,
        ok: false,
        statusCode: res.status,
        edgeUrl,
        error: `Supabase Edge Function error (HTTP ${res.status}): ${detail}`,
      };
    }

    return {
      available: true,
      edgeSecretConfigured,
      ok: true,
      statusCode: res.status,
      edgeUrl,
      data: json,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Network error reaching Edge Function.';
    return {
      available: false,
      edgeSecretConfigured: false,
      ok: false,
      statusCode: 0,
      edgeUrl,
      error: `Failed to reach Supabase Edge Function (${edgeUrl}): ${errMsg}`,
    };
  }
}

export async function testTwelveDataConnection(candidateKey?: string): Promise<{
  connected: boolean;
  status: IntegrationConnectionStatus;
  storageSource: IntegrationStorageSource;
  edgeFunctionReady: boolean;
  edgeFunctionUrl: string;
  usage: TwelveDataUsageReport | null;
  error: string | null;
}> {
  const nowIso = new Date().toISOString();
  const trimmedCandidate = candidateKey?.trim() || undefined;
  const keyInfo = resolveTwelveDataKeyInfo();
  const edgeUrl = getEdgeFunctionUrl();

  // Strictly invoke the bound Supabase Edge Function URL first
  let edgeRes = await invokeTwelveDataEdgeProxy({
    action: 'usage',
    ...(trimmedCandidate ? { overrideApiKey: trimmedCandidate } : {}),
  });

  // Compatibility: if custom user-deployed twelvedata-proxy only supports time_series (returns 400 on action=usage)
  if (edgeRes.available && !edgeRes.ok && edgeRes.statusCode === 400) {
    edgeRes = await invokeTwelveDataEdgeProxy({
      action: 'time_series',
      symbol: 'XAU/USD',
      interval: '1h',
      outputsize: 5,
      ...(trimmedCandidate ? { overrideApiKey: trimmedCandidate } : {}),
    });
  }

  runtimeState.twelvedata.edgeFunctionReachable = edgeRes.available;
  runtimeState.twelvedata.edgeSecretConfirmed = edgeRes.edgeSecretConfigured;
  runtimeState.twelvedata.edgeFunctionError = edgeRes.ok ? null : (edgeRes.error ?? null);

  if (edgeRes.ok && edgeRes.data) {
    const rawUsage = (edgeRes.data.usage ?? edgeRes.data) as Record<string, unknown>;
    const hasUsageMetrics =
      typeof rawUsage.plan === 'string' ||
      typeof rawUsage.dailyUsage === 'number' ||
      typeof rawUsage.daily_usage === 'number';

    const usage: TwelveDataUsageReport | null = hasUsageMetrics
      ? {
          plan: typeof rawUsage.plan === 'string' ? rawUsage.plan : null,
          dailyUsage:
            typeof rawUsage.dailyUsage === 'number'
              ? rawUsage.dailyUsage
              : typeof rawUsage.daily_usage === 'number'
                ? rawUsage.daily_usage
                : null,
          planDailyLimit:
            typeof rawUsage.planDailyLimit === 'number'
              ? rawUsage.planDailyLimit
              : typeof rawUsage.plan_daily_limit === 'number'
                ? rawUsage.plan_daily_limit
                : null,
          minutelyUsage:
            typeof rawUsage.minutelyUsage === 'number'
              ? rawUsage.minutelyUsage
              : typeof rawUsage.minutely_usage === 'number'
                ? rawUsage.minutely_usage
                : null,
          planMinutelyLimit:
            typeof rawUsage.planMinutelyLimit === 'number'
              ? rawUsage.planMinutelyLimit
              : typeof rawUsage.plan_minutely_limit === 'number'
                ? rawUsage.plan_minutely_limit
                : null,
        }
      : null;

    runtimeState.twelvedata.status = 'connected';
    runtimeState.twelvedata.lastTestedAt = nowIso;
    runtimeState.twelvedata.lastError = null;
    runtimeState.twelvedata.usage = usage;

    return {
      connected: true,
      status: 'connected',
      storageSource: edgeRes.edgeSecretConfigured
        ? 'supabase_edge_secret'
        : trimmedCandidate
          ? 'runtime_memory'
          : keyInfo.source === 'none'
            ? 'supabase_edge_secret'
            : keyInfo.source,
      edgeFunctionReady: true,
      edgeFunctionUrl: edgeUrl,
      usage,
      error: null,
    };
  }

  // Strict honesty: never mask Edge Function failures (e.g., 404 NOT_FOUND, 401, 503)
  const errMsg =
    edgeRes.error ??
    `Unable to connect to Supabase Edge Function at ${edgeUrl}.`;
  runtimeState.twelvedata.status = 'failed';
  runtimeState.twelvedata.lastTestedAt = nowIso;
  runtimeState.twelvedata.lastError = errMsg;
  runtimeState.twelvedata.usage = null;

  return {
    connected: false,
    status: 'failed',
    storageSource: edgeRes.edgeSecretConfigured ? 'supabase_edge_secret' : keyInfo.source,
    edgeFunctionReady: edgeRes.available,
    edgeFunctionUrl: edgeUrl,
    usage: null,
    error: errMsg,
  };
}

function parseTwelveDataTimestampUtc(datetimeStr: string): number {
  const isoCandidate = datetimeStr.includes('T')
    ? `${datetimeStr.replace(/Z$/, '')}Z`
    : `${datetimeStr.replace(' ', 'T')}Z`;
  const parsed = Date.parse(isoCandidate);
  return Number.isFinite(parsed) ? parsed : 0;
}

function extractCandleRowsFromEdgeResponse(
  data: Record<string, unknown>,
  interval: '1h' | '4h'
): unknown[] {
  const tfLower = interval === '4h' ? 'h4' : 'h1';
  const tfUpper = interval === '4h' ? 'H4' : 'H1';

  if (Array.isArray(data[tfUpper])) return data[tfUpper] as unknown[];
  if (Array.isArray(data[tfLower])) return data[tfLower] as unknown[];
  if (Array.isArray(data[interval])) return data[interval] as unknown[];
  if (Array.isArray(data.values)) return data.values;
  if (Array.isArray(data.candles)) return data.candles;

  if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) {
    const nested = data.data as Record<string, unknown>;
    if (Array.isArray(nested[tfUpper])) return nested[tfUpper] as unknown[];
    if (Array.isArray(nested[tfLower])) return nested[tfLower] as unknown[];
    if (Array.isArray(nested.values)) return nested.values;
    if (Array.isArray(nested.candles)) return nested.candles;
  }

  return [];
}

function extractLivePriceFromEdgeResponse(data: Record<string, unknown>): number | null {
  const rawPrice = data.price;
  if (typeof rawPrice === 'number' && Number.isFinite(rawPrice)) return rawPrice;
  if (typeof rawPrice === 'string' && Number.isFinite(Number(rawPrice))) return Number(rawPrice);
  if (rawPrice && typeof rawPrice === 'object' && !Array.isArray(rawPrice)) {
    const nested = Number((rawPrice as Record<string, unknown>).price);
    if (Number.isFinite(nested)) return nested;
  }
  return null;
}

function parseTwelveDataCandleRows(rawValues: unknown[]): TwelveDataCandle[] {
  const parsed: TwelveDataCandle[] = [];
  for (const item of rawValues) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const dt =
      typeof row.datetime === 'string'
        ? row.datetime
        : typeof row.timestamp === 'string'
          ? row.timestamp
          : '';
    const open = Number(row.open);
    const high = Number(row.high);
    const low = Number(row.low);
    const close = Number(row.close);
    const timestampMs = parseTwelveDataTimestampUtc(dt);
    if (
      dt &&
      timestampMs > 0 &&
      Number.isFinite(open) &&
      Number.isFinite(high) &&
      Number.isFinite(low) &&
      Number.isFinite(close)
    ) {
      parsed.push({ datetime: dt, timestampMs, open, high, low, close });
    }
  }

  parsed.sort((a, b) => a.timestampMs - b.timestampMs);
  return parsed;
}

export async function fetchTwelveDataXauBundle(outputsize = 40): Promise<{
  h1Candles: TwelveDataCandle[];
  h4Candles: TwelveDataCandle[];
  livePrice: number | null;
  checkedAt: string | null;
  source: IntegrationStorageSource;
  edgeUrl: string;
}> {
  const nowIso = new Date().toISOString();
  const edgeRes = await invokeTwelveDataEdgeProxy({
    action: 'time_series',
    symbol: 'XAU/USD',
    interval: '1h',
    outputsize,
  });

  runtimeState.twelvedata.edgeFunctionReachable = edgeRes.available;
  runtimeState.twelvedata.edgeSecretConfirmed = edgeRes.edgeSecretConfigured;

  if (!edgeRes.ok || !edgeRes.data) {
    const errMsg = edgeRes.error ?? 'Twelve Data Edge Function request failed.';
    runtimeState.twelvedata.status = 'failed';
    runtimeState.twelvedata.lastError = errMsg;
    runtimeState.twelvedata.edgeFunctionError = errMsg;
    runtimeState.twelvedata.lastTestedAt = nowIso;
    throw new Error(errMsg);
  }

  const rawH1 = extractCandleRowsFromEdgeResponse(edgeRes.data, '1h');
  let rawH4 = extractCandleRowsFromEdgeResponse(edgeRes.data, '4h');
  const livePrice = extractLivePriceFromEdgeResponse(edgeRes.data);
  const edgeCheckedAt = typeof edgeRes.data.checked_at === 'string' ? edgeRes.data.checked_at : null;

  // If the Edge Function only serves one interval per call (e.g. legacy single-series proxy), fetch 4h cleanly
  const hasExplicitH4Key =
    Array.isArray(edgeRes.data.H4) ||
    Array.isArray(edgeRes.data.h4) ||
    Array.isArray(edgeRes.data['4h']);
  if (!hasExplicitH4Key) {
    const h4Res = await invokeTwelveDataEdgeProxy({
      action: 'time_series',
      symbol: 'XAU/USD',
      interval: '4h',
      outputsize,
    });
    if (!h4Res.ok || !h4Res.data) {
      const errMsg = h4Res.error ?? 'Twelve Data Edge Function (4h) request failed.';
      runtimeState.twelvedata.status = 'failed';
      runtimeState.twelvedata.lastError = errMsg;
      runtimeState.twelvedata.edgeFunctionError = errMsg;
      runtimeState.twelvedata.lastTestedAt = nowIso;
      throw new Error(errMsg);
    }
    rawH4 = extractCandleRowsFromEdgeResponse(h4Res.data, '4h');
  }

  const h1Candles = parseTwelveDataCandleRows(rawH1);
  const h4Candles = parseTwelveDataCandleRows(rawH4);

  if (h1Candles.length === 0 || h4Candles.length === 0) {
    const missingTf = h1Candles.length === 0 ? 'H1' : 'H4';
    const emptyErr = `Edge Function (${edgeRes.edgeUrl}) returned zero valid XAU/USD ${missingTf} candles.`;
    runtimeState.twelvedata.status = 'failed';
    runtimeState.twelvedata.lastError = emptyErr;
    runtimeState.twelvedata.edgeFunctionError = emptyErr;
    runtimeState.twelvedata.lastTestedAt = nowIso;
    throw new Error(emptyErr);
  }

  runtimeState.twelvedata.status = 'connected';
  runtimeState.twelvedata.lastError = null;
  runtimeState.twelvedata.edgeFunctionError = null;
  runtimeState.twelvedata.lastTestedAt = nowIso;

  return {
    h1Candles,
    h4Candles,
    livePrice,
    checkedAt: edgeCheckedAt,
    source: 'supabase_edge_secret',
    edgeUrl: edgeRes.edgeUrl,
  };
}

export async function fetchTwelveDataXauTimeSeries(
  interval: '1h' | '4h',
  outputsize = 40
): Promise<{
  candles: TwelveDataCandle[];
  livePrice: number | null;
  checkedAt: string | null;
  source: IntegrationStorageSource;
  edgeUrl: string;
}> {
  const nowIso = new Date().toISOString();
  const edgeRes = await invokeTwelveDataEdgeProxy({
    action: 'time_series',
    symbol: 'XAU/USD',
    interval,
    outputsize,
  });

  runtimeState.twelvedata.edgeFunctionReachable = edgeRes.available;
  runtimeState.twelvedata.edgeSecretConfirmed = edgeRes.edgeSecretConfigured;

  if (!edgeRes.ok || !edgeRes.data) {
    const errMsg = edgeRes.error ?? `Twelve Data Edge Function (${interval}) request failed.`;
    runtimeState.twelvedata.status = 'failed';
    runtimeState.twelvedata.lastError = errMsg;
    runtimeState.twelvedata.edgeFunctionError = errMsg;
    runtimeState.twelvedata.lastTestedAt = nowIso;
    throw new Error(errMsg);
  }

  const rawValues = extractCandleRowsFromEdgeResponse(edgeRes.data, interval);
  const livePrice = extractLivePriceFromEdgeResponse(edgeRes.data);
  const edgeCheckedAt = typeof edgeRes.data.checked_at === 'string' ? edgeRes.data.checked_at : null;

  const parsed = parseTwelveDataCandleRows(rawValues);
  if (parsed.length === 0) {
    const emptyErr = `Edge Function (${edgeRes.edgeUrl}) returned zero valid XAU/USD ${interval} candles.`;
    runtimeState.twelvedata.status = 'failed';
    runtimeState.twelvedata.lastError = emptyErr;
    runtimeState.twelvedata.edgeFunctionError = emptyErr;
    runtimeState.twelvedata.lastTestedAt = nowIso;
    throw new Error(emptyErr);
  }

  runtimeState.twelvedata.status = 'connected';
  runtimeState.twelvedata.lastError = null;
  runtimeState.twelvedata.edgeFunctionError = null;
  runtimeState.twelvedata.lastTestedAt = nowIso;

  return {
    candles: parsed,
    livePrice,
    checkedAt: edgeCheckedAt,
    source: 'supabase_edge_secret',
    edgeUrl: edgeRes.edgeUrl,
  };
}

export async function getGoldMarginConfig(
  db: SupabaseClient,
  ownerId: string
): Promise<GoldMarginConfig> {
  if (cachedMarginConfig) {
    return cachedMarginConfig;
  }

  const { data } = await db
    .from('execution_logs')
    .select('input_payload')
    .eq('owner_id', ownerId)
    .eq('tool_name', 'gold_monitor_config')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const payload = (data?.input_payload ?? null) as Partial<GoldMarginConfig> | null;
  if (payload && (payload.mode === 'points' || payload.mode === 'percent')) {
    const val = typeof payload.value === 'number' && Number.isFinite(payload.value) && payload.value >= 0
      ? Number(payload.value.toFixed(4))
      : 0;
    const lookback =
      typeof payload.lookbackCandles === 'number' &&
      payload.lookbackCandles >= 5 &&
      payload.lookbackCandles <= 80
        ? Math.round(payload.lookbackCandles)
        : 20;
    cachedMarginConfig = { mode: payload.mode, value: val, lookbackCandles: lookback };
    return cachedMarginConfig;
  }

  return DEFAULT_MARGIN_CONFIG;
}

export async function saveGoldMarginConfig(
  db: SupabaseClient,
  ownerId: string,
  input: Partial<GoldMarginConfig>
): Promise<GoldMarginConfig> {
  const mode = input.mode === 'percent' ? 'percent' : 'points';
  const rawVal = Number(input.value ?? 0);
  if (!Number.isFinite(rawVal) || rawVal < 0 || rawVal > (mode === 'percent' ? 5 : 250)) {
    throw new Error(
      mode === 'percent'
        ? 'Percentage confirmation margin must be between 0 and 5%.'
        : 'Point confirmation margin must be between $0 and $250.'
    );
  }
  const rawLookback = Number(input.lookbackCandles ?? 20);
  const lookbackCandles = Number.isFinite(rawLookback)
    ? Math.min(Math.max(Math.round(rawLookback), 5), 80)
    : 20;

  const normalized: GoldMarginConfig = {
    mode,
    value: Number(rawVal.toFixed(4)),
    lookbackCandles,
  };

  cachedMarginConfig = normalized;

  await db.from('execution_logs').insert({
    owner_id: ownerId,
    tool_name: 'gold_monitor_config',
    action_summary: `Updated XAU/USD confirmation margin (${normalized.value} ${normalized.mode}, lookback ${normalized.lookbackCandles})`,
    status: 'success',
    input_payload: normalized,
    output_payload: { programmatic: true },
  });

  return normalized;
}

export async function getApiIntegrationsOverview(
  db: SupabaseClient,
  ownerId: string
): Promise<ApiIntegrationsOverview> {
  const tdKeyInfo = resolveTwelveDataKeyInfo();
  const tdState = runtimeState.twelvedata;
  const edgeUrl = getEdgeFunctionUrl();

  const tdConfigured = tdKeyInfo.source !== 'none' || Boolean(edgeUrl);
  const tdStatus: IntegrationConnectionStatus =
    tdState.status === 'connected'
      ? 'connected'
      : tdState.status === 'failed'
        ? 'failed'
        : tdConfigured
          ? 'not_configured'
          : 'not_configured';

  const swiftActionUrl = getSwiftActionUrl();
  const swiftState = getSwiftActionRuntimeState();
  const geminiCooldown = getLegacyCooldownState();

  const providers: IntegrationProviderInfo[] = [
    {
      id: 'swift_action',
      name: 'swift-action AI Brain',
      serviceLabel: 'Supabase Edge Function · OpenRouter (verify_jwt=true)',
      category: 'ai_model',
      envVarName: 'OPENROUTER_API_KEY',
      supportsKeyEntry: false,
      supportsConnectionTest: true,
      configured: Boolean(swiftActionUrl),
      storageSource: 'supabase_edge_secret',
      maskedKey: 'Supabase Edge Secret (OPENROUTER_API_KEY)',
      status: swiftState.status === 'failed' ? 'failed' : swiftState.ready ? 'connected' : 'connected',
      lastTestedAt: swiftState.lastTestedAt,
      lastError: swiftState.lastError,
      usage: null,
      descriptionAr:
        'المحرك الحصري للذكاء الاصطناعي في J.A.R.V.I.S. (chat / vision / coding) عبر مصادقة Supabase Auth JWT دون كشف OPENROUTER_API_KEY.',
      descriptionEn:
        'Exclusive J.A.R.V.I.S. AI engine (chat / vision / coding) authenticated via Supabase Auth JWT with OPENROUTER_API_KEY secured in Supabase Secrets.',
    },
    {
      id: 'twelvedata',
      name: 'Twelve Data',
      serviceLabel: 'Twelve Data · XAU/USD via Supabase Edge Function',
      category: 'market_data',
      envVarName: 'TWELVE_DATA_API_KEY',
      supportsKeyEntry: true,
      supportsConnectionTest: true,
      configured: tdConfigured,
      storageSource: tdState.edgeSecretConfirmed ? 'supabase_edge_secret' : tdKeyInfo.source,
      maskedKey: tdKeyInfo.masked ?? (edgeUrl ? 'Supabase Edge Proxy Bound' : null),
      status: tdStatus,
      lastTestedAt: tdState.lastTestedAt,
      lastError: tdState.lastError,
      usage: tdState.usage,
      descriptionAr:
        'مصدر بيانات XAU/USD عبر دالة Supabase Edge Function (bright-responder) لفريمي H1 وH4 لتأكيد كسر القمم والقيعان ورصد Liquidity Sweep برمجياً.',
      descriptionEn:
        'XAU/USD market feed routed through Supabase Edge Function (bright-responder) for H1 and H4 closed-candle breakout & Liquidity Sweep analysis.',
    },
  ];

  const goldMarginConfig = await getGoldMarginConfig(db, ownerId);

  return {
    providers,
    edgeFunctionName: getEdgeFunctionName(),
    edgeFunctionReady: tdState.edgeFunctionReachable,
    edgeFunctionUrl: edgeUrl,
    edgeFunctionError: tdState.edgeFunctionError,
    swiftActionUrl,
    swiftActionReady: swiftState.ready,
    swiftActionError: swiftState.lastError,
    goldMarginConfig,
    geminiCooldown,
  };
}
