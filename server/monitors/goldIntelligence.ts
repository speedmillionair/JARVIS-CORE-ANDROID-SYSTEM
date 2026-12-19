import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  EconomicCalendarEvent,
  GoldBreakoutQualityEvaluation,
  GoldDetectedEvent,
  GoldEconomicCalendarSnapshot,
  GoldFairValueGap,
  GoldOrderBlock,
  GoldSignalAssessment,
  GoldSmcZoneSummary,
  GoldSupplyDemandZone,
  GoldTimeframeAnalysis,
  GoldTradingSessionInfo,
} from '../types.ts';
import type { TwelveDataCandle } from '../integrations/secretsManager.ts';
import { formatSaudiDateTime, roundGoldPrice } from './goldStructure.ts';

const FF_CALENDAR_FEED_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const CALENDAR_CACHE_TTL_MS = 30 * 60_000;
const CALENDAR_STALE_FALLBACK_MAX_MS = 4 * 3600_000;
const CALENDAR_DISK_CACHE_PATH = path.join(os.tmpdir(), 'jarvis-ff-calendar-cache.json');

let cachedCalendar: {
  fetchedAtMs: number;
  snapshot: GoldEconomicCalendarSnapshot;
} | null = null;

function loadDiskCalendarCache(): {
  fetchedAtMs: number;
  snapshot: GoldEconomicCalendarSnapshot;
} | null {
  try {
    if (!fs.existsSync(CALENDAR_DISK_CACHE_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(CALENDAR_DISK_CACHE_PATH, 'utf8')) as {
      fetchedAtMs?: number;
      snapshot?: GoldEconomicCalendarSnapshot;
    };
    if (
      typeof raw.fetchedAtMs === 'number' &&
      raw.snapshot &&
      raw.snapshot.available &&
      Array.isArray(raw.snapshot.upcomingUsdEvents)
    ) {
      return { fetchedAtMs: raw.fetchedAtMs, snapshot: raw.snapshot };
    }
  } catch {
    // Ignore corrupt disk cache
  }
  return null;
}

function saveDiskCalendarCache(entry: {
  fetchedAtMs: number;
  snapshot: GoldEconomicCalendarSnapshot;
}): void {
  try {
    fs.writeFileSync(CALENDAR_DISK_CACHE_PATH, JSON.stringify(entry), 'utf8');
  } catch {
    // Non-fatal if /tmp is read-only
  }
}

function getTimeZoneOffsetMinutes(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'shortOffset',
    year: 'numeric',
  }).formatToParts(date);
  const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  if (tzPart === 'GMT' || tzPart === 'UTC') return 0;
  const match = tzPart.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  if (!match) return 0;
  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]);
  const mins = Number(match[3] ?? '0');
  return sign * (hours * 60 + mins);
}

function getLocalHourDecimal(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const h = hRaw === 24 ? 0 : hRaw;
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return h + m / 60;
}

function formatUtcMinuteAsKsa(utcDecimalHour: number): string {
  const ksaHour = ((utcDecimalHour + 3) % 24 + 24) % 24;
  const h = Math.floor(ksaHour);
  const m = Math.round((ksaHour - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(m === 60 ? 0 : m).padStart(2, '0')} KSA`;
}

/**
 * Evaluates active Trading Sessions (Asia / London / New York) in Saudi Arabia time (Asia/Riyadh, UTC+3)
 * with exact dynamic DST detection for Europe/London (GMT/BST) and America/New_York (EST/EDT).
 */
export function evaluateTradingSessionsKsa(nowInput: Date = new Date()): GoldTradingSessionInfo {
  const londonOffsetMin = getTimeZoneOffsetMinutes(nowInput, 'Europe/London');
  const nyOffsetMin = getTimeZoneOffsetMinutes(nowInput, 'America/New_York');

  const londonTzLabel: 'GMT' | 'BST' = londonOffsetMin >= 60 ? 'BST' : 'GMT';
  const newYorkTzLabel: 'EST' | 'EDT' = nyOffsetMin >= -240 ? 'EDT' : 'EST';

  const tokyoHour = getLocalHourDecimal(nowInput, 'Asia/Tokyo');
  const londonHour = getLocalHourDecimal(nowInput, 'Europe/London');
  const nyHour = getLocalHourDecimal(nowInput, 'America/New_York');

  // Market session windows in local city hours:
  // Asia/Tokyo: 09:00 - 18:00 JST (00:00 - 09:00 UTC -> 03:00 - 12:00 KSA)
  // London: 08:00 - 16:30 Europe/London
  // New York: 08:00 - 17:00 America/New_York
  const asiaActive = tokyoHour >= 9 && tokyoHour < 18;
  const londonActive = londonHour >= 8 && londonHour < 16.5;
  const nyActive = nyHour >= 8 && nyHour < 17;

  const activeSessions: Array<'Asia' | 'London' | 'New York'> = [];
  if (asiaActive) activeSessions.push('Asia');
  if (londonActive) activeSessions.push('London');
  if (nyActive) activeSessions.push('New York');

  const isLondonNyOverlap = londonActive && nyActive;

  let primarySessionLabelAr = 'خارج الجلسات الرئيسية (سيولة هادئة)';
  let primarySessionLabelEn = 'Off-Hours (Low Liquidity)';
  if (isLondonNyOverlap) {
    primarySessionLabelAr = 'تداخل لندن ونيويورك (ذروة السيولة)';
    primarySessionLabelEn = 'London-NY Overlap (Peak Liquidity)';
  } else if (activeSessions.length > 0) {
    const arMap: Record<'Asia' | 'London' | 'New York', string> = {
      Asia: 'آسيا',
      London: 'لندن',
      'New York': 'نيويورك',
    };
    primarySessionLabelAr = `جلسة ${activeSessions.map((s) => arMap[s]).join(' + ')}`;
    primarySessionLabelEn = `${activeSessions.join(' + ')} Session`;
  }

  const londonOpenUtc = 8 - londonOffsetMin / 60;
  const londonCloseUtc = 16.5 - londonOffsetMin / 60;
  const nyOpenUtc = 8 - nyOffsetMin / 60;
  const nyCloseUtc = 17 - nyOffsetMin / 60;

  return {
    currentSaudiTime: formatSaudiDateTime(nowInput),
    activeSessions,
    isLondonNyOverlap,
    primarySessionLabelAr,
    primarySessionLabelEn,
    dstInfo: {
      londonTzLabel,
      newYorkTzLabel,
      riyadhOffsetHours: 3,
    },
    sessionWindowsKsa: [
      {
        name: 'Asia',
        nameAr: 'آسيا (طوكيو)',
        openKsa: '03:00 KSA',
        closeKsa: '12:00 KSA',
        active: asiaActive,
      },
      {
        name: 'London',
        nameAr: `لندن (${londonTzLabel})`,
        openKsa: formatUtcMinuteAsKsa(londonOpenUtc),
        closeKsa: formatUtcMinuteAsKsa(londonCloseUtc),
        active: londonActive,
      },
      {
        name: 'New York',
        nameAr: `نيويورك (${newYorkTzLabel})`,
        openKsa: formatUtcMinuteAsKsa(nyOpenUtc),
        closeKsa: formatUtcMinuteAsKsa(nyCloseUtc),
        active: nyActive,
      },
    ],
  };
}

const GOLD_USD_KEYWORDS =
  /\b(fomc|fed|powell|cpi|pce|nfp|non-farm|payroll|unemployment|jobless|gdp|ppi|retail sales|interest rate|federal funds|rate|ism|pmi|treasury|inflation)\b/i;

/**
 * Fetches real USD / Gold-impacting events from Forex Factory's official public JSON calendar feed.
 * Never fabricates or invents events when offline or unreachable.
 */
export async function fetchRealGoldEconomicCalendar(
  forceRefresh = false,
  nowMs: number = Date.now()
): Promise<GoldEconomicCalendarSnapshot> {
  if (!cachedCalendar) {
    cachedCalendar = loadDiskCalendarCache();
  }

  if (!forceRefresh && cachedCalendar && nowMs - cachedCalendar.fetchedAtMs < CALENDAR_CACHE_TTL_MS) {
    return recomputeCalendarTimings(cachedCalendar.snapshot, nowMs);
  }

  try {
    const res = await fetch(FF_CALENDAR_FEED_URL, {
      method: 'GET',
      headers: {
        'User-Agent': 'JARVIS-XAU-Monitor/1.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      throw new Error(`Economic calendar feed returned HTTP ${res.status}`);
    }

    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw)) {
      throw new Error('Economic calendar feed returned unexpected JSON shape.');
    }

    const parsedEvents: EconomicCalendarEvent[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const currency = String(row.country ?? '').trim().toUpperCase();
      const title = String(row.title ?? '').trim();
      const impactRaw = String(row.impact ?? '').trim();
      const dateStr = String(row.date ?? '').trim();

      if (currency !== 'USD' || !title || !dateStr) continue;
      const impact: 'High' | 'Medium' | 'Low' =
        impactRaw === 'High' ? 'High' : impactRaw === 'Medium' ? 'Medium' : 'Low';
      if (impact === 'Low' && !GOLD_USD_KEYWORDS.test(title)) continue;

      const eventMs = Date.parse(dateStr);
      if (!Number.isFinite(eventMs)) continue;

      const minutesFromNow = Math.round((eventMs - nowMs) / 60_000);
      const status: EconomicCalendarEvent['status'] =
        minutesFromNow >= -15 && minutesFromNow <= 60
          ? 'imminent'
          : minutesFromNow > 60
            ? 'upcoming'
            : minutesFromNow >= -240
              ? 'recent_release'
              : 'past';

      parsedEvents.push({
        id: `ff:${currency}:${eventMs}:${title.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40)}`,
        title,
        currency,
        impact,
        eventTimeIso: new Date(eventMs).toISOString(),
        eventTimeKsa: formatSaudiDateTime(eventMs),
        forecast: typeof row.forecast === 'string' && row.forecast.trim() ? row.forecast.trim() : null,
        previous: typeof row.previous === 'string' && row.previous.trim() ? row.previous.trim() : null,
        source: 'Forex Factory Public Calendar (nfs.faireconomy.media)',
        minutesFromNow,
        status,
      });
    }

    parsedEvents.sort((a, b) => Date.parse(a.eventTimeIso) - Date.parse(b.eventTimeIso));

    const snapshot: GoldEconomicCalendarSnapshot = buildCalendarSnapshot(parsedEvents, nowMs, null);
    cachedCalendar = { fetchedAtMs: nowMs, snapshot };
    saveDiskCalendarCache(cachedCalendar);
    return snapshot;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unable to fetch live economic calendar.';
    if (cachedCalendar && nowMs - cachedCalendar.fetchedAtMs < CALENDAR_STALE_FALLBACK_MAX_MS) {
      return {
        ...recomputeCalendarTimings(cachedCalendar.snapshot, nowMs),
        error: `Using verified cache from ${cachedCalendar.snapshot.fetchedAtKsa} (${errMsg})`,
      };
    }
    return {
      available: false,
      source: 'Forex Factory Public Calendar (nfs.faireconomy.media)',
      fetchedAtIso: new Date(nowMs).toISOString(),
      fetchedAtKsa: formatSaudiDateTime(nowMs),
      error: errMsg,
      highImpactWindowActive: false,
      imminentEvent: null,
      upcomingUsdEvents: [],
      recentUsdEvents: [],
    };
  }
}

function buildCalendarSnapshot(
  allUsdEvents: EconomicCalendarEvent[],
  nowMs: number,
  error: string | null
): GoldEconomicCalendarSnapshot {
  const upcomingUsdEvents = allUsdEvents.filter(
    (e) => e.minutesFromNow >= -15 && e.minutesFromNow <= 36 * 60
  );
  const recentUsdEvents = allUsdEvents.filter(
    (e) => e.minutesFromNow < -15 && e.minutesFromNow >= -6 * 60
  );
  const imminentHigh =
    allUsdEvents.find(
      (e) => e.impact === 'High' && e.minutesFromNow >= -20 && e.minutesFromNow <= 60
    ) ?? null;

  return {
    available: true,
    source: 'Forex Factory Public Calendar (nfs.faireconomy.media)',
    fetchedAtIso: new Date(nowMs).toISOString(),
    fetchedAtKsa: formatSaudiDateTime(nowMs),
    error,
    highImpactWindowActive: Boolean(imminentHigh),
    imminentEvent: imminentHigh,
    upcomingUsdEvents: upcomingUsdEvents.slice(0, 12),
    recentUsdEvents: recentUsdEvents.slice(-6),
  };
}

function recomputeCalendarTimings(
  snapshot: GoldEconomicCalendarSnapshot,
  nowMs: number
): GoldEconomicCalendarSnapshot {
  const combined = [...snapshot.recentUsdEvents, ...snapshot.upcomingUsdEvents];
  const refreshed = combined.map((ev) => {
    const evMs = Date.parse(ev.eventTimeIso);
    const minutesFromNow = Math.round((evMs - nowMs) / 60_000);
    const status: EconomicCalendarEvent['status'] =
      minutesFromNow >= -15 && minutesFromNow <= 60
        ? 'imminent'
        : minutesFromNow > 60
          ? 'upcoming'
          : minutesFromNow >= -240
            ? 'recent_release'
            : 'past';
    return { ...ev, minutesFromNow, status };
  });
  return {
    ...buildCalendarSnapshot(refreshed, nowMs, snapshot.error),
    fetchedAtIso: snapshot.fetchedAtIso,
    fetchedAtKsa: snapshot.fetchedAtKsa,
  };
}

/**
 * Deterministic ICT/SMC detection on closed candles only:
 * 1) Fair Value Gaps (FVG)
 * 2) Order Blocks (OB)
 * 3) Supply & Demand Zones
 */
export function detectSmcZonesForTimeframe(params: {
  timeframe: 'H1' | 'H4';
  closedCandles: TwelveDataCandle[];
  currentPrice: number;
  exchangeOffsetMs: number;
}): {
  fvgs: GoldFairValueGap[];
  orderBlocks: GoldOrderBlock[];
  supplyDemandZones: GoldSupplyDemandZone[];
} {
  const { timeframe, closedCandles, currentPrice, exchangeOffsetMs } = params;
  const fvgs: GoldFairValueGap[] = [];
  const orderBlocks: GoldOrderBlock[] = [];
  const supplyDemandZones: GoldSupplyDemandZone[] = [];

  if (closedCandles.length < 4) {
    return { fvgs, orderBlocks, supplyDemandZones };
  }

  const avgRange =
    closedCandles.reduce((acc, c) => acc + Math.max(c.high - c.low, 0.01), 0) /
    closedCandles.length;

  // 1. Fair Value Gaps (3-candle imbalance: [i-2, i-1, i])
  for (let i = 2; i < closedCandles.length; i++) {
    const cPrev2 = closedCandles[i - 2];
    const cMid = closedCandles[i - 1];
    const cCurr = closedCandles[i];

    // Bullish FVG: gap between candle[i-2].high and candle[i].low
    if (cCurr.low > cPrev2.high + 0.15) {
      const zoneLow = roundGoldPrice(cPrev2.high);
      const zoneHigh = roundGoldPrice(cCurr.low);
      const subsequent = closedCandles.slice(i + 1);
      const mitigated = subsequent.some((b) => b.low <= zoneLow);
      fvgs.push({
        id: `fvg:${timeframe}:bull:${cMid.datetime}`,
        timeframe,
        direction: 'bullish',
        zoneLow,
        zoneHigh,
        candleTimestamp: cMid.datetime,
        saudiTime: formatSaudiDateTime(cMid.timestampMs - exchangeOffsetMs),
        mitigated,
        priceInsideZone: currentPrice >= zoneLow && currentPrice <= zoneHigh,
      });
    }

    // Bearish FVG: gap between candle[i].high and candle[i-2].low
    if (cCurr.high < cPrev2.low - 0.15) {
      const zoneLow = roundGoldPrice(cCurr.high);
      const zoneHigh = roundGoldPrice(cPrev2.low);
      const subsequent = closedCandles.slice(i + 1);
      const mitigated = subsequent.some((b) => b.high >= zoneHigh);
      fvgs.push({
        id: `fvg:${timeframe}:bear:${cMid.datetime}`,
        timeframe,
        direction: 'bearish',
        zoneLow,
        zoneHigh,
        candleTimestamp: cMid.datetime,
        saudiTime: formatSaudiDateTime(cMid.timestampMs - exchangeOffsetMs),
        mitigated,
        priceInsideZone: currentPrice >= zoneLow && currentPrice <= zoneHigh,
      });
    }
  }

  // 2. Order Blocks & Supply/Demand Zones (opposing candle before displacement > 1.25x avgRange)
  for (let i = 1; i < closedCandles.length; i++) {
    const obCandle = closedCandles[i - 1];
    const dispCandle = closedCandles[i];
    const dispRange = dispCandle.high - dispCandle.low;
    const dispBody = Math.abs(dispCandle.close - dispCandle.open);
    const subsequent = closedCandles.slice(i + 1);

    const isBullishImpulse =
      dispCandle.close > dispCandle.open &&
      dispBody >= avgRange * 0.85 &&
      dispCandle.close > obCandle.high;
    const isBearishImpulse =
      dispCandle.close < dispCandle.open &&
      dispBody >= avgRange * 0.85 &&
      dispCandle.close < obCandle.low;

    // Bullish Order Block: last bearish candle before strong bullish impulse
    if (obCandle.close < obCandle.open && isBullishImpulse) {
      const zoneLow = roundGoldPrice(obCandle.low);
      const zoneHigh = roundGoldPrice(obCandle.high);
      const mitigated = subsequent.some((b) => b.close < zoneLow);
      const tested = subsequent.some((b) => b.low <= zoneHigh && b.close >= zoneLow);

      orderBlocks.push({
        id: `ob:${timeframe}:bull:${obCandle.datetime}`,
        timeframe,
        direction: 'bullish',
        zoneLow,
        zoneHigh,
        candleTimestamp: obCandle.datetime,
        saudiTime: formatSaudiDateTime(obCandle.timestampMs - exchangeOffsetMs),
        mitigated,
        priceInsideZone: currentPrice >= zoneLow && currentPrice <= zoneHigh,
      });

      supplyDemandZones.push({
        id: `sd:${timeframe}:demand:${obCandle.datetime}`,
        timeframe,
        type: 'demand',
        zoneLow,
        zoneHigh: roundGoldPrice(Math.max(obCandle.open, obCandle.close)),
        candleTimestamp: obCandle.datetime,
        saudiTime: formatSaudiDateTime(obCandle.timestampMs - exchangeOffsetMs),
        tested,
        strength: dispRange >= avgRange * 1.4 ? 'strong' : 'moderate',
      });
    }

    // Bearish Order Block: last bullish candle before strong bearish impulse
    if (obCandle.close > obCandle.open && isBearishImpulse) {
      const zoneLow = roundGoldPrice(obCandle.low);
      const zoneHigh = roundGoldPrice(obCandle.high);
      const mitigated = subsequent.some((b) => b.close > zoneHigh);
      const tested = subsequent.some((b) => b.high >= zoneLow && b.close <= zoneHigh);

      orderBlocks.push({
        id: `ob:${timeframe}:bear:${obCandle.datetime}`,
        timeframe,
        direction: 'bearish',
        zoneLow,
        zoneHigh,
        candleTimestamp: obCandle.datetime,
        saudiTime: formatSaudiDateTime(obCandle.timestampMs - exchangeOffsetMs),
        mitigated,
        priceInsideZone: currentPrice >= zoneLow && currentPrice <= zoneHigh,
      });

      supplyDemandZones.push({
        id: `sd:${timeframe}:supply:${obCandle.datetime}`,
        timeframe,
        type: 'supply',
        zoneLow: roundGoldPrice(Math.min(obCandle.open, obCandle.close)),
        zoneHigh,
        candleTimestamp: obCandle.datetime,
        saudiTime: formatSaudiDateTime(obCandle.timestampMs - exchangeOffsetMs),
        tested,
        strength: dispRange >= avgRange * 1.4 ? 'strong' : 'moderate',
      });
    }
  }

  return {
    fvgs: fvgs.filter((z) => !z.mitigated).slice(-4),
    orderBlocks: orderBlocks.filter((z) => !z.mitigated).slice(-4),
    supplyDemandZones: supplyDemandZones.slice(-4),
  };
}

export function buildCombinedSmcSummary(params: {
  h1Zones: { fvgs: GoldFairValueGap[]; orderBlocks: GoldOrderBlock[]; supplyDemandZones: GoldSupplyDemandZone[] };
  h4Zones: { fvgs: GoldFairValueGap[]; orderBlocks: GoldOrderBlock[]; supplyDemandZones: GoldSupplyDemandZone[] };
  currentPrice: number;
}): GoldSmcZoneSummary {
  const fvgs = [...params.h4Zones.fvgs, ...params.h1Zones.fvgs];
  const orderBlocks = [...params.h4Zones.orderBlocks, ...params.h1Zones.orderBlocks];
  const supplyDemandZones = [...params.h4Zones.supplyDemandZones, ...params.h1Zones.supplyDemandZones];

  const activePriceConfluencesAr: string[] = [];
  const activePriceConfluencesEn: string[] = [];

  for (const fvg of fvgs) {
    if (fvg.priceInsideZone) {
      activePriceConfluencesAr.push(
        `السعر داخل فجوة سعرية (${fvg.direction === 'bullish' ? 'FVG صاعدة' : 'FVG هابطة'}) على ${fvg.timeframe} [$${fvg.zoneLow.toFixed(2)}–$${fvg.zoneHigh.toFixed(2)}].`
      );
      activePriceConfluencesEn.push(
        `Price inside ${fvg.timeframe} ${fvg.direction} FVG [$${fvg.zoneLow.toFixed(2)}–$${fvg.zoneHigh.toFixed(2)}].`
      );
    }
  }

  for (const ob of orderBlocks) {
    if (ob.priceInsideZone) {
      activePriceConfluencesAr.push(
        `السعر يلامس كتلة أوامر (${ob.direction === 'bullish' ? 'Order Block شرائي' : 'Order Block بيعي'}) على ${ob.timeframe} [$${ob.zoneLow.toFixed(2)}–$${ob.zoneHigh.toFixed(2)}].`
      );
      activePriceConfluencesEn.push(
        `Price testing ${ob.timeframe} ${ob.direction} Order Block [$${ob.zoneLow.toFixed(2)}–$${ob.zoneHigh.toFixed(2)}].`
      );
    }
  }

  for (const sd of supplyDemandZones) {
    if (params.currentPrice >= sd.zoneLow && params.currentPrice <= sd.zoneHigh) {
      activePriceConfluencesAr.push(
        `السعر داخل منطقة ${sd.type === 'demand' ? 'طلب' : 'عرض'} (${sd.timeframe}) [$${sd.zoneLow.toFixed(2)}–$${sd.zoneHigh.toFixed(2)}].`
      );
      activePriceConfluencesEn.push(
        `Price inside ${sd.timeframe} ${sd.type} zone [$${sd.zoneLow.toFixed(2)}–$${sd.zoneHigh.toFixed(2)}].`
      );
    }
  }

  return {
    fvgs,
    orderBlocks,
    supplyDemandZones,
    activePriceConfluencesAr,
    activePriceConfluencesEn,
  };
}

/**
 * Evaluates Breakout Quality strictly from real available fields:
 * candle close strength, move expansion vs average range, data depth (transparent about missing spot volume),
 * H1/H4 alignment, and retest state.
 */
export function evaluateBreakoutQuality(params: {
  h1: GoldTimeframeAnalysis;
  h4: GoldTimeframeAnalysis;
  h1Candles: TwelveDataCandle[];
  h4Candles: TwelveDataCandle[];
  events: GoldDetectedEvent[];
  assessment: GoldSignalAssessment;
  session: GoldTradingSessionInfo;
  calendar: GoldEconomicCalendarSnapshot;
}): GoldBreakoutQualityEvaluation {
  const { h1, h4, h1Candles, h4Candles, events, assessment, session, calendar } = params;

  const factorsAr: string[] = [];
  const factorsEn: string[] = [];

  const breakoutEv =
    events.find((e) => e.timeframe === 'H1' && (e.eventType === 'high_breakout' || e.eventType === 'low_breakdown')) ??
    events.find((e) => e.timeframe === 'H4' && (e.eventType === 'high_breakout' || e.eventType === 'low_breakdown')) ??
    null;

  const hasRetest = events.some((e) => e.eventType === 'level_retest');
  const h1H4Aligned = !assessment.timeframeConflict && assessment.h4MacroTrend === assessment.h1StructureTrend && assessment.h4MacroTrend !== 'ranging';

  const dataAvailabilityNoteAr = `البيانات المتاحة فعلياً: H1 (${h1Candles.length} شمعة)، H4 (${h4Candles.length} شمعة) · حقل الحجم (Volume) غير متوفر في تغذية XAU/USD الفورية ولا يُفترض.`;
  const dataAvailabilityNoteEn = `Available live feed: H1 (${h1Candles.length} bars), H4 (${h4Candles.length} bars) · Tick/Volume not provided by spot XAU/USD feed (never fabricated).`;

  if (!breakoutEv) {
    return {
      score: 0,
      grade: 'NO_BREAKOUT',
      candleCloseScore: 0,
      momentumScore: 0,
      dataAvailabilityNoteAr,
      dataAvailabilityNoteEn,
      candleVolumeAvailable: false,
      h1H4Aligned,
      retestStatus: hasRetest ? 'confirmed' : 'none',
      factorsAr: [
        'لا يوجد اختراق أو كسر مؤكد بإغلاق شمعة H1/H4 حالياً.',
        dataAvailabilityNoteAr,
      ],
      factorsEn: [
        'No confirmed H1/H4 candle-close breakout detected currently.',
        dataAvailabilityNoteEn,
      ],
    };
  }

  const tfAnalysis = breakoutEv.timeframe === 'H1' ? h1 : h4;
  const open = tfAnalysis.closedCandleOpen ?? breakoutEv.closePrice;
  const high = tfAnalysis.closedCandleHigh ?? breakoutEv.closePrice;
  const low = tfAnalysis.closedCandleLow ?? breakoutEv.closePrice;
  const close = breakoutEv.closePrice;
  const range = Math.max(high - low, 0.01);
  const bodyRatio = Math.abs(close - open) / range;

  // 1. Candle Close Conviction (0..35)
  let candleCloseScore = 15;
  if (bodyRatio >= 0.65) {
    candleCloseScore = 35;
    factorsAr.push(`إغلاق شمعة قوية (نسبة الجسم ${Math.round(bodyRatio * 100)}%).`);
    factorsEn.push(`Strong breakout candle close (${Math.round(bodyRatio * 100)}% body).`);
  } else if (bodyRatio >= 0.45) {
    candleCloseScore = 25;
    factorsAr.push(`إغلاق متوسط الثبات (نسبة الجسم ${Math.round(bodyRatio * 100)}%).`);
    factorsEn.push(`Moderate candle close conviction (${Math.round(bodyRatio * 100)}% body).`);
  } else {
    factorsAr.push(`إغلاق ضعيف نسبياً مع ذيل طويل (نسبة الجسم ${Math.round(bodyRatio * 100)}%).`);
    factorsEn.push(`Weak close with rejection wick (${Math.round(bodyRatio * 100)}% body).`);
  }

  // 2. Move Strength vs recent closed bar average range (0..25)
  const bars = breakoutEv.timeframe === 'H1' ? h1Candles : h4Candles;
  const priorAvgRange =
    bars.length > 2
      ? bars.slice(0, -1).reduce((acc, b) => acc + Math.max(b.high - b.low, 0.01), 0) /
        (bars.length - 1)
      : range;
  const expansionRatio = range / Math.max(priorAvgRange, 0.01);
  let momentumScore = 10;
  if (expansionRatio >= 1.35) {
    momentumScore = 25;
    factorsAr.push(`اندفاع سعري قوي (${expansionRatio.toFixed(2)}x متوسط مدى الشموع).`);
    factorsEn.push(`Strong range expansion (${expansionRatio.toFixed(2)}x average bar range).`);
  } else if (expansionRatio >= 0.95) {
    momentumScore = 18;
    factorsAr.push(`زخم حركة متوازن (${expansionRatio.toFixed(2)}x متوسط المدى).`);
    factorsEn.push(`Balanced move strength (${expansionRatio.toFixed(2)}x average range).`);
  } else {
    factorsAr.push(`مدى حركة محدود (${expansionRatio.toFixed(2)}x متوسط المدى).`);
    factorsEn.push(`Compact move range (${expansionRatio.toFixed(2)}x average range).`);
  }

  // 3. Timeframe Alignment (0..20)
  let alignScore = 8;
  if (h1H4Aligned) {
    alignScore = 20;
    factorsAr.push(`توافق كامل بين H1 وH4 (${assessment.h4MacroTrend}).`);
    factorsEn.push(`H1 & H4 fully aligned (${assessment.h4MacroTrend}).`);
  } else if (assessment.timeframeConflict) {
    alignScore = 0;
    factorsAr.push('تعارض بين H1 والاتجاه العام H4 يخفض موثوقية الاختراق.');
    factorsEn.push('H1 vs H4 conflict lowers breakout conviction.');
  }

  // 4. Retest & Session/Macro adjustments (-10..+20)
  let contextScore = hasRetest ? 15 : 5;
  if (hasRetest) {
    factorsAr.push('تأكيد إعادة اختبار للمستوى المكسور.');
    factorsEn.push('Confirmed retest of broken level.');
  } else {
    factorsAr.push('بانتظار إعادة اختبار المستوى المكسور.');
    factorsEn.push('Retest of broken level still pending.');
  }

  if (session.activeSessions.includes('London') || session.activeSessions.includes('New York')) {
    contextScore += 5;
    factorsAr.push(`توقيت سيولة نشط (${session.primarySessionLabelAr}).`);
    factorsEn.push(`Active liquidity window (${session.primarySessionLabelEn}).`);
  }

  if (calendar.highImpactWindowActive && calendar.imminentEvent) {
    contextScore -= 10;
    factorsAr.push(`تحذير تقلبات خبر عالي التأثير (${calendar.imminentEvent.title}).`);
    factorsEn.push(`High-impact USD news window (${calendar.imminentEvent.title}).`);
  }

  factorsAr.push(dataAvailabilityNoteAr);
  factorsEn.push(dataAvailabilityNoteEn);

  const totalScore = Math.max(
    0,
    Math.min(100, Math.round(candleCloseScore + momentumScore + alignScore + contextScore))
  );
  const grade: GoldBreakoutQualityEvaluation['grade'] =
    totalScore >= 75 ? 'A' : totalScore >= 55 ? 'B' : 'C';

  return {
    score: totalScore,
    grade,
    candleCloseScore,
    momentumScore,
    dataAvailabilityNoteAr,
    dataAvailabilityNoteEn,
    candleVolumeAvailable: false,
    h1H4Aligned,
    retestStatus: hasRetest ? 'confirmed' : 'pending',
    factorsAr,
    factorsEn,
  };
}
