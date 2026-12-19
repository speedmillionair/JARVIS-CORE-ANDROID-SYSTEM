import type {
  GoldBreakoutQualityEvaluation,
  GoldDataFreshness,
  GoldEconomicCalendarSnapshot,
  GoldMarginConfig,
  GoldSignalAssessment,
  GoldSmcZoneSummary,
  GoldTimeframeAnalysis,
  GoldTradingSessionInfo,
} from '../types.ts';
import {
  fetchTwelveDataXauBundle,
  getEdgeFunctionUrl,
  type TwelveDataCandle,
} from '../integrations/secretsManager.ts';
import { analyzeGoldTimeframeCandles } from '../monitors/goldMonitor.ts';
import {
  evaluateFreshnessAndMarketState,
  extractClosedCandles,
  formatSaudiDateTime,
  scoreGoldMarketIntelligence,
} from '../monitors/goldStructure.ts';
import {
  buildCombinedSmcSummary,
  detectSmcZonesForTimeframe,
  evaluateBreakoutQuality,
  evaluateTradingSessionsKsa,
  fetchRealGoldEconomicCalendar,
} from '../monitors/goldIntelligence.ts';

export type GoldMarketErrorCode =
  | 'EDGE_CONNECTION_ERROR'
  | 'EDGE_AUTH_ERROR'
  | 'EDGE_NOT_CONFIGURED'
  | 'MISSING_EDGE_SECRET'
  | 'API_RATE_LIMIT'
  | 'INCOMPLETE_MARKET_DATA'
  | 'UPSTREAM_ERROR';

export interface GoldCandleSample {
  datetime: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface GoldTimeframeToolPayload {
  timeframe: 'H1' | 'H4';
  interval: '1h' | '4h';
  trend: string;
  totalCandlesReceived: number;
  recentCandles: GoldCandleSample[];
  latestClosedCandle: GoldCandleSample | null;
  latestClosedSaudiTime: string | null;
  lastHigh: number | null;
  lastLow: number | null;
  structureStatus: GoldTimeframeAnalysis['status'];
  direction: GoldTimeframeAnalysis['direction'];
  brokenLevel: number | null;
  lookbackCandles: number;
  structureEvents: GoldTimeframeAnalysis['structureEvents'];
}

export interface GetGoldMarketDataSuccess {
  ok: true;
  tool: 'get_gold_market_data';
  httpStatus: 200;
  source: string;
  edgeFunctionUrl: string;
  symbol: 'XAU/USD';
  currentPrice: number;
  priceSource: 'live_quote' | 'latest_h1_close';
  lastUpdatedAt: string;
  saudiTime: string;
  freshness: GoldDataFreshness;
  signalAssessment: GoldSignalAssessment;
  tradingSession: GoldTradingSessionInfo;
  economicCalendar: GoldEconomicCalendarSnapshot;
  smcZones: GoldSmcZoneSummary;
  breakoutQuality: GoldBreakoutQualityEvaluation;
  h1: GoldTimeframeToolPayload;
  h4: GoldTimeframeToolPayload;
  safety: {
    liveDataOnly: true;
    noTradeExecuted: true;
    noExternalAlertSent: true;
  };
}

export interface GetGoldMarketDataError {
  ok: false;
  tool: 'get_gold_market_data';
  httpStatus: number;
  errorCode: GoldMarketErrorCode;
  edgeFunctionUrl: string;
  message: string;
  missingFields?: string[];
  safety: {
    liveDataOnly: true;
    noMockFallback: true;
    noTradeExecuted: true;
    noExternalAlertSent: true;
  };
}

export type GetGoldMarketDataResult = GetGoldMarketDataSuccess | GetGoldMarketDataError;

export const GET_GOLD_MARKET_DATA_TOOL_DEFINITION = {
  name: 'get_gold_market_data',
  description:
    'Fetch real-time XAU/USD gold market data from the server via the Supabase bright-responder Edge Function (current XAU/USD price, H1 candles, H4 candles, recent swing high & low for each timeframe, and last update timestamp). Read-only: never executes trades or sends external alerts.',
  parameters: {
    type: 'object',
    properties: {
      lookbackCandles: {
        type: 'integer',
        description: 'Number of prior closed candles used to compute swing high/low (5 to 80, default 20).',
      },
      candleLimit: {
        type: 'integer',
        description: 'Number of recent OHLC candles to include per timeframe in the tool output (3 to 24, default 10).',
      },
    },
    required: [],
  },
} as const;

function classifyEdgeError(rawMessage: string): {
  errorCode: GoldMarketErrorCode;
  httpStatus: number;
} {
  const lower = rawMessage.toLowerCase();
  const statusMatch = rawMessage.match(/HTTP\s+(\d{3})/i);
  const parsedStatus = statusMatch ? Number(statusMatch[1]) : 0;

  if (parsedStatus === 429 || lower.includes('rate limit') || lower.includes('credits') || lower.includes('too many requests')) {
    return { errorCode: 'API_RATE_LIMIT', httpStatus: 429 };
  }
  if (parsedStatus === 401 || parsedStatus === 403 || lower.includes('unauthorized')) {
    return { errorCode: 'EDGE_AUTH_ERROR', httpStatus: parsedStatus || 401 };
  }
  if (parsedStatus === 503 || lower.includes('missing_edge_secret') || lower.includes('twelve_data_api_key')) {
    return { errorCode: 'MISSING_EDGE_SECRET', httpStatus: 503 };
  }
  if (parsedStatus === 404 || lower.includes('not found')) {
    return { errorCode: 'EDGE_NOT_CONFIGURED', httpStatus: 404 };
  }
  if (lower.includes('zero valid') || lower.includes('missing') || lower.includes('incomplete')) {
    return { errorCode: 'INCOMPLETE_MARKET_DATA', httpStatus: parsedStatus || 502 };
  }
  if (
    parsedStatus === 0 ||
    lower.includes('failed to reach') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('aborted') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound')
  ) {
    return { errorCode: 'EDGE_CONNECTION_ERROR', httpStatus: 0 };
  }

  return { errorCode: 'UPSTREAM_ERROR', httpStatus: parsedStatus || 502 };
}

function roundPrice(val: number): number {
  return Number(val.toFixed(2));
}

function toCandleSamples(candles: TwelveDataCandle[], limit: number): GoldCandleSample[] {
  return candles.slice(-limit).map((c) => ({
    datetime: c.datetime,
    open: roundPrice(c.open),
    high: roundPrice(c.high),
    low: roundPrice(c.low),
    close: roundPrice(c.close),
  }));
}

function buildTimeframePayload(params: {
  timeframe: 'H1' | 'H4';
  interval: '1h' | '4h';
  rawCandles: TwelveDataCandle[];
  analysis: GoldTimeframeAnalysis;
  candleLimit: number;
}): GoldTimeframeToolPayload {
  const { timeframe, interval, rawCandles, analysis, candleLimit } = params;
  const recentCandles = toCandleSamples(rawCandles, candleLimit);
  const latestClosedCandle =
    analysis.closedCandleTimestamp &&
    analysis.closedCandleOpen !== null &&
    analysis.closedCandleHigh !== null &&
    analysis.closedCandleLow !== null &&
    analysis.closedCandleClose !== null
      ? {
          datetime: analysis.closedCandleTimestamp,
          open: analysis.closedCandleOpen,
          high: analysis.closedCandleHigh,
          low: analysis.closedCandleLow,
          close: analysis.closedCandleClose,
        }
      : null;

  return {
    timeframe,
    interval,
    trend: analysis.trend ?? 'ranging',
    totalCandlesReceived: rawCandles.length,
    recentCandles,
    latestClosedCandle,
    latestClosedSaudiTime: analysis.closedCandleSaudiTime ?? null,
    lastHigh: analysis.referenceSwingHigh,
    lastLow: analysis.referenceSwingLow,
    structureStatus: analysis.status,
    direction: analysis.direction,
    brokenLevel: analysis.brokenLevel,
    lookbackCandles: analysis.lookbackCandles,
    structureEvents: analysis.structureEvents ?? [],
  };
}

/**
 * Server-only tool: invokes the Supabase Edge Function (bright-responder) to obtain real
 * XAU/USD price, H1 & H4 candles, swing highs/lows, and timestamp.
 * Strictly read-only: sends NO Telegram alerts and executes NO trades.
 */
export async function executeGetGoldMarketData(params?: {
  lookbackCandles?: unknown;
  candleLimit?: unknown;
}): Promise<GetGoldMarketDataResult> {
  const edgeFunctionUrl = getEdgeFunctionUrl();

  const rawLookback = Number(params?.lookbackCandles ?? 20);
  const lookbackCandles = Number.isFinite(rawLookback)
    ? Math.min(Math.max(Math.round(rawLookback), 5), 80)
    : 20;

  const rawCandleLimit = Number(params?.candleLimit ?? 10);
  const candleLimit = Number.isFinite(rawCandleLimit)
    ? Math.min(Math.max(Math.round(rawCandleLimit), 3), 24)
    : 10;

  const outputSize = Math.max(lookbackCandles + 6, candleLimit + 6, 30);
  const marginConfig: GoldMarginConfig = {
    mode: 'points',
    value: 0,
    lookbackCandles,
  };

  try {
    const bundle = await fetchTwelveDataXauBundle(outputSize);

    const missingFields: string[] = [];
    if (!Array.isArray(bundle.h1Candles) || bundle.h1Candles.length === 0) {
      missingFields.push('h1Candles');
    }
    if (!Array.isArray(bundle.h4Candles) || bundle.h4Candles.length === 0) {
      missingFields.push('h4Candles');
    }
    if (missingFields.length > 0) {
      return {
        ok: false,
        tool: 'get_gold_market_data',
        httpStatus: 502,
        errorCode: 'INCOMPLETE_MARKET_DATA',
        edgeFunctionUrl: bundle.edgeUrl,
        message: `Incomplete market data from bright-responder: missing ${missingFields.join(', ')}.`,
        missingFields,
        safety: {
          liveDataOnly: true,
          noMockFallback: true,
          noTradeExecuted: true,
          noExternalAlertSent: true,
        },
      };
    }

    const h1Eval = analyzeGoldTimeframeCandles({
      timeframe: 'H1',
      interval: '1h',
      candles: bundle.h1Candles,
      marginConfig,
    });
    const h4Eval = analyzeGoldTimeframeCandles({
      timeframe: 'H4',
      interval: '4h',
      candles: bundle.h4Candles,
      marginConfig,
    });

    const missingAnalysis: string[] = [];
    if (h1Eval.analysis.status === 'error' || h1Eval.analysis.referenceSwingHigh === null || h1Eval.analysis.referenceSwingLow === null) {
      missingAnalysis.push('h1_swing_high_low');
    }
    if (h4Eval.analysis.status === 'error' || h4Eval.analysis.referenceSwingHigh === null || h4Eval.analysis.referenceSwingLow === null) {
      missingAnalysis.push('h4_swing_high_low');
    }

    const hasLiveQuote = typeof bundle.livePrice === 'number' && Number.isFinite(bundle.livePrice) && bundle.livePrice > 0;
    const currentPrice = hasLiveQuote
      ? roundPrice(bundle.livePrice!)
      : h1Eval.latestPrice;

    if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
      missingAnalysis.push('currentPrice');
    }

    if (missingAnalysis.length > 0) {
      return {
        ok: false,
        tool: 'get_gold_market_data',
        httpStatus: 502,
        errorCode: 'INCOMPLETE_MARKET_DATA',
        edgeFunctionUrl: bundle.edgeUrl,
        message: `Received candles from bright-responder but required fields are incomplete (${missingAnalysis.join(', ')}).`,
        missingFields: missingAnalysis,
        safety: {
          liveDataOnly: true,
          noMockFallback: true,
          noTradeExecuted: true,
          noExternalAlertSent: true,
        },
      };
    }

    const lastUpdatedAt = bundle.checkedAt ?? new Date().toISOString();
    const freshness = evaluateFreshnessAndMarketState({
      checkedAtIso: lastUpdatedAt,
      h1Candles: bundle.h1Candles,
      h4Candles: bundle.h4Candles,
      livePrice: bundle.livePrice,
    });
    const signalAssessment = scoreGoldMarketIntelligence({
      h1: h1Eval.analysis,
      h4: h4Eval.analysis,
      h1Events: h1Eval.analysis.structureEvents ?? [],
      h4Events: h4Eval.analysis.structureEvents ?? [],
      freshness,
    });

    const nowMs = Date.now();
    const h1Closed = extractClosedCandles({ candles: bundle.h1Candles, interval: '1h', referenceNowMs: nowMs });
    const h4Closed = extractClosedCandles({ candles: bundle.h4Candles, interval: '4h', referenceNowMs: nowMs });
    const h1Smc = detectSmcZonesForTimeframe({
      timeframe: 'H1',
      closedCandles: h1Closed.closedCandles,
      currentPrice,
      exchangeOffsetMs: h1Closed.exchangeOffsetMs,
    });
    const h4Smc = detectSmcZonesForTimeframe({
      timeframe: 'H4',
      closedCandles: h4Closed.closedCandles,
      currentPrice,
      exchangeOffsetMs: h4Closed.exchangeOffsetMs,
    });
    const smcZones = buildCombinedSmcSummary({ h1Zones: h1Smc, h4Zones: h4Smc, currentPrice });
    const tradingSession = evaluateTradingSessionsKsa(new Date(nowMs));
    const economicCalendar = await fetchRealGoldEconomicCalendar(false, nowMs);
    const allEvents = [
      ...(h1Eval.analysis.structureEvents ?? []),
      ...(h4Eval.analysis.structureEvents ?? []),
    ];
    const breakoutQuality = evaluateBreakoutQuality({
      h1: h1Eval.analysis,
      h4: h4Eval.analysis,
      h1Candles: h1Closed.closedCandles,
      h4Candles: h4Closed.closedCandles,
      events: allEvents,
      assessment: signalAssessment,
      session: tradingSession,
      calendar: economicCalendar,
    });

    return {
      ok: true,
      tool: 'get_gold_market_data',
      httpStatus: 200,
      source: 'Supabase Edge Function (bright-responder · Twelve Data)',
      edgeFunctionUrl: bundle.edgeUrl,
      symbol: 'XAU/USD',
      currentPrice,
      priceSource: hasLiveQuote ? 'live_quote' : 'latest_h1_close',
      lastUpdatedAt,
      saudiTime: formatSaudiDateTime(lastUpdatedAt),
      freshness,
      signalAssessment,
      tradingSession,
      economicCalendar,
      smcZones,
      breakoutQuality,
      h1: buildTimeframePayload({
        timeframe: 'H1',
        interval: '1h',
        rawCandles: bundle.h1Candles,
        analysis: h1Eval.analysis,
        candleLimit,
      }),
      h4: buildTimeframePayload({
        timeframe: 'H4',
        interval: '4h',
        rawCandles: bundle.h4Candles,
        analysis: h4Eval.analysis,
        candleLimit,
      }),
      safety: {
        liveDataOnly: true,
        noTradeExecuted: true,
        noExternalAlertSent: true,
      },
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Failed to fetch gold market data from Supabase Edge Function.';
    const classified = classifyEdgeError(rawMsg);
    return {
      ok: false,
      tool: 'get_gold_market_data',
      httpStatus: classified.httpStatus,
      errorCode: classified.errorCode,
      edgeFunctionUrl,
      message: rawMsg,
      safety: {
        liveDataOnly: true,
        noMockFallback: true,
        noTradeExecuted: true,
        noExternalAlertSent: true,
      },
    };
  }
}

export interface VerifiedGoldCandle {
  rawProviderDatetime: string;
  utcOpenTime: string;
  utcCloseTime: string;
  saudiOpenTime: string;
  saudiCloseTime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  isClosed: boolean;
}

export interface GoldDailyAndRawResult {
  ok: boolean;
  symbol: 'XAU/USD';
  timeframe: 'D1' | 'H1' | 'H4' | 'ALL';
  serverUtcNow: string;
  serverSaudiNow: string;
  currentPrice: number | null;
  priceSource: string | null;
  edgeFunctionUrl: string;
  sources: {
    priceAndIntraday: string;
    dailyD1: string;
  };
  timezoneNotes: {
    brightResponderOffsetHours: number;
    brightResponderRawNote: string;
    directTwelveDataTimezone: 'UTC';
  };
  d1?: {
    latestCompletedDailyCandle: VerifiedGoldCandle | null;
    currentFormingDailyCandle: VerifiedGoldCandle | null;
    recentDailyCandles: VerifiedGoldCandle[];
    lastDailyHigh: number | null;
    lastDailyLow: number | null;
    periodHighLow: {
      lookbackDays: number;
      highestHigh: number | null;
      lowestLow: number | null;
    };
  };
  h1?: {
    latestClosedCandle: VerifiedGoldCandle | null;
    recentCandles: VerifiedGoldCandle[];
    lastSwingHigh: number | null;
    lastSwingLow: number | null;
  };
  h4?: {
    latestClosedCandle: VerifiedGoldCandle | null;
    recentCandles: VerifiedGoldCandle[];
    lastSwingHigh: number | null;
    lastSwingLow: number | null;
  };
  errors?: string[];
  safety: {
    liveDataOnly: true;
    noMockFallback: true;
    noTradeExecuted: true;
    noExternalAlertSent: true;
  };
}

function parseUtcDateString(raw: string): number {
  const clean = raw.trim();
  // Daily date-only format: YYYY-MM-DD -> 00:00:00 UTC
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return Date.parse(`${clean}T00:00:00Z`);
  }
  const isoLike = clean.replace(' ', 'T');
  return Date.parse(isoLike.endsWith('Z') ? isoLike : `${isoLike}Z`);
}

function formatUtcIsoNoMs(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

function buildVerifiedCandlesFromTwelveDataUtc(
  rawValues: Array<{ datetime: string; open: string; high: string; low: string; close: string }>,
  intervalMs: number,
  serverNowMs: number
): VerifiedGoldCandle[] {
  return rawValues
    .map((v) => {
      const openMs = parseUtcDateString(v.datetime);
      if (!Number.isFinite(openMs)) return null;
      const closeMs = openMs + intervalMs;
      const isClosed = closeMs <= serverNowMs;
      return {
        rawProviderDatetime: v.datetime,
        utcOpenTime: formatUtcIsoNoMs(openMs),
        utcCloseTime: formatUtcIsoNoMs(closeMs),
        saudiOpenTime: formatSaudiDateTime(openMs),
        saudiCloseTime: formatSaudiDateTime(closeMs),
        open: roundPrice(Number(v.open)),
        high: roundPrice(Number(v.high)),
        low: roundPrice(Number(v.low)),
        close: roundPrice(Number(v.close)),
        isClosed,
      };
    })
    .filter((c): c is VerifiedGoldCandle => c !== null)
    .sort((a, b) => Date.parse(b.utcOpenTime) - Date.parse(a.utcOpenTime)); // newest first
}

async function fetchDirectTwelveDataSeries(params: {
  interval: '1day' | '1h' | '4h';
  outputsize: number;
}): Promise<{
  ok: boolean;
  values: Array<{ datetime: string; open: string; high: string; low: string; close: string }>;
  error?: string;
}> {
  const apiKey = process.env.TWELVE_DATA_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, values: [], error: 'TWELVE_DATA_API_KEY is not configured on the server.' };
  }
  const url = new URL('https://api.twelvedata.com/time_series');
  url.searchParams.set('symbol', 'XAU/USD');
  url.searchParams.set('interval', params.interval);
  url.searchParams.set('outputsize', String(Math.min(Math.max(params.outputsize, 3), 30)));
  url.searchParams.set('timezone', 'UTC');
  url.searchParams.set('apikey', apiKey);

  try {
    const res = await fetch(url.toString(), { signal: AbortSignal.timeout(12_000) });
    const data = (await res.json().catch(() => ({}))) as {
      status?: string;
      message?: string;
      values?: Array<{ datetime: string; open: string; high: string; low: string; close: string }>;
    };
    if (!res.ok || data.status === 'error' || !Array.isArray(data.values)) {
      return {
        ok: false,
        values: [],
        error: data.message ?? `Twelve Data HTTP ${res.status} for interval=${params.interval}`,
      };
    }
    return { ok: true, values: data.values };
  } catch (err) {
    return {
      ok: false,
      values: [],
      error: err instanceof Error ? err.message : `Network error calling Twelve Data (${params.interval}).`,
    };
  }
}

/**
 * Fetches live XAU/USD data with exact UTC & Asia/Riyadh timestamp verification,
 * combining the Supabase Edge Function (bright-responder) for live quote/H1/H4
 * and Twelve Data direct UTC time_series API for D1 (1day) candles.
 */
export async function executeGetGoldDailyAndRawData(params?: {
  timeframe?: 'D1' | 'H1' | 'H4' | 'ALL';
  outputsize?: number;
}): Promise<GoldDailyAndRawResult> {
  const timeframe = params?.timeframe ?? 'ALL';
  const outputsize = Math.min(Math.max(Math.round(Number(params?.outputsize ?? 10)), 3), 30);
  const serverNowMs = Date.now();
  const serverUtcNow = new Date(serverNowMs).toISOString();
  const serverSaudiNow = formatSaudiDateTime(serverNowMs);
  const edgeFunctionUrl = getEdgeFunctionUrl();
  const errors: string[] = [];

  const needD1 = timeframe === 'D1' || timeframe === 'ALL';
  const needH1 = timeframe === 'H1' || timeframe === 'ALL';
  const needH4 = timeframe === 'H4' || timeframe === 'ALL';

  const [edgeBundleRes, d1DirectRes, h1DirectRes, h4DirectRes] = await Promise.all([
    fetchTwelveDataXauBundle(Math.max(outputsize, 24)).catch((err) => {
      errors.push(`Edge Function (bright-responder): ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }),
    needD1 ? fetchDirectTwelveDataSeries({ interval: '1day', outputsize }) : Promise.resolve(null),
    needH1 ? fetchDirectTwelveDataSeries({ interval: '1h', outputsize: Math.min(outputsize, 12) }) : Promise.resolve(null),
    needH4 ? fetchDirectTwelveDataSeries({ interval: '4h', outputsize: Math.min(outputsize, 12) }) : Promise.resolve(null),
  ]);

  // Detect bright-responder exchange offset (e.g. +11h AEDT) honestly for transparency
  let brightOffsetHours = 0;
  if (edgeBundleRes?.h1Candles?.length) {
    const latestEdgeRaw = edgeBundleRes.h1Candles[edgeBundleRes.h1Candles.length - 1];
    const diffHours = Math.round((latestEdgeRaw.timestampMs - serverNowMs) / 3_600_000);
    if (Math.abs(diffHours) >= 2 && Math.abs(diffHours) <= 14) {
      brightOffsetHours = diffHours;
    }
  }

  let currentPrice: number | null = null;
  let priceSource: string | null = null;
  if (edgeBundleRes?.livePrice && Number.isFinite(edgeBundleRes.livePrice)) {
    currentPrice = roundPrice(edgeBundleRes.livePrice);
    priceSource = 'Supabase Edge Function (bright-responder · Twelve Data live quote)';
  }

  let d1Payload: GoldDailyAndRawResult['d1'];
  if (needD1) {
    if (d1DirectRes && d1DirectRes.ok && d1DirectRes.values.length > 0) {
      const dailyCandles = buildVerifiedCandlesFromTwelveDataUtc(d1DirectRes.values, 24 * 60 * 60_000, serverNowMs);
      const completed = dailyCandles.filter((c) => c.isClosed);
      const forming = dailyCandles.find((c) => !c.isClosed) ?? null;
      const latestCompleted = completed[0] ?? null;
      const completedWindow = completed.slice(0, outputsize);
      const highestHigh = completedWindow.length > 0 ? Math.max(...completedWindow.map((c) => c.high)) : null;
      const lowestLow = completedWindow.length > 0 ? Math.min(...completedWindow.map((c) => c.low)) : null;

      if (currentPrice === null && dailyCandles[0]) {
        currentPrice = dailyCandles[0].close;
        priceSource = 'Twelve Data direct API (latest 1day close)';
      }

      d1Payload = {
        latestCompletedDailyCandle: latestCompleted,
        currentFormingDailyCandle: forming,
        recentDailyCandles: dailyCandles.slice(0, 10),
        lastDailyHigh: latestCompleted?.high ?? null,
        lastDailyLow: latestCompleted?.low ?? null,
        periodHighLow: {
          lookbackDays: completedWindow.length,
          highestHigh: highestHigh !== null ? roundPrice(highestHigh) : null,
          lowestLow: lowestLow !== null ? roundPrice(lowestLow) : null,
        },
      };
    } else if (d1DirectRes?.error) {
      errors.push(`Twelve Data D1 (1day): ${d1DirectRes.error}`);
    }
  }

  let h1Payload: GoldDailyAndRawResult['h1'];
  if (needH1 && h1DirectRes && h1DirectRes.ok && h1DirectRes.values.length > 0) {
    const h1Candles = buildVerifiedCandlesFromTwelveDataUtc(h1DirectRes.values, 60 * 60_000, serverNowMs);
    const closed = h1Candles.filter((c) => c.isClosed);
    h1Payload = {
      latestClosedCandle: closed[0] ?? null,
      recentCandles: h1Candles.slice(0, 6),
      lastSwingHigh: closed.length > 0 ? roundPrice(Math.max(...closed.map((c) => c.high))) : null,
      lastSwingLow: closed.length > 0 ? roundPrice(Math.min(...closed.map((c) => c.low))) : null,
    };
  } else if (needH1 && h1DirectRes?.error) {
    errors.push(`Twelve Data H1 (1h): ${h1DirectRes.error}`);
  }

  let h4Payload: GoldDailyAndRawResult['h4'];
  if (needH4 && h4DirectRes && h4DirectRes.ok && h4DirectRes.values.length > 0) {
    const h4Candles = buildVerifiedCandlesFromTwelveDataUtc(h4DirectRes.values, 4 * 60 * 60_000, serverNowMs);
    const closed = h4Candles.filter((c) => c.isClosed);
    h4Payload = {
      latestClosedCandle: closed[0] ?? null,
      recentCandles: h4Candles.slice(0, 6),
      lastSwingHigh: closed.length > 0 ? roundPrice(Math.max(...closed.map((c) => c.high))) : null,
      lastSwingLow: closed.length > 0 ? roundPrice(Math.min(...closed.map((c) => c.low))) : null,
    };
  } else if (needH4 && h4DirectRes?.error) {
    errors.push(`Twelve Data H4 (4h): ${h4DirectRes.error}`);
  }

  const ok = Boolean(d1Payload || h1Payload || h4Payload || currentPrice !== null);

  return {
    ok,
    symbol: 'XAU/USD',
    timeframe,
    serverUtcNow,
    serverSaudiNow,
    currentPrice,
    priceSource,
    edgeFunctionUrl,
    sources: {
      priceAndIntraday: edgeBundleRes
        ? `Supabase Edge Function (bright-responder · ${edgeBundleRes.edgeUrl})`
        : 'Unavailable',
      dailyD1: d1DirectRes?.ok
        ? 'Twelve Data API direct (/time_series?symbol=XAU/USD&interval=1day&timezone=UTC)'
        : 'Unavailable',
    },
    timezoneNotes: {
      brightResponderOffsetHours: brightOffsetHours,
      brightResponderRawNote:
        brightOffsetHours !== 0
          ? `Supabase Edge Function bright-responder forwards Twelve Data exchange timestamps shifted by UTC${brightOffsetHours >= 0 ? '+' : ''}${brightOffsetHours} (e.g. AEDT); direct time_series queries pass timezone=UTC explicitly.`
          : 'Aligned with UTC.',
      directTwelveDataTimezone: 'UTC',
    },
    ...(d1Payload ? { d1: d1Payload } : {}),
    ...(h1Payload ? { h1: h1Payload } : {}),
    ...(h4Payload ? { h4: h4Payload } : {}),
    ...(errors.length > 0 ? { errors } : {}),
    safety: {
      liveDataOnly: true,
      noMockFallback: true,
      noTradeExecuted: true,
      noExternalAlertSent: true,
    },
  };
}

