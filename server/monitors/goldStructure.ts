import crypto from 'crypto';
import type {
  GoldDataFreshness,
  GoldDetectedEvent,
  GoldEventType,
  GoldMacroTrend,
  GoldMarginConfig,
  GoldSignalAssessment,
  GoldSwingPoint,
  GoldTimeframeAnalysis,
} from '../types.ts';
import type { TwelveDataCandle } from '../integrations/secretsManager.ts';

export function roundGoldPrice(val: number): number {
  return Number(val.toFixed(2));
}

export function formatSaudiDateTime(dateInput: Date | number | string): string {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (!Number.isFinite(date.getTime())) {
    return '—';
  }
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}:${get('second')} KSA`;
}

export function buildDeterministicEventId(params: {
  timeframe: 'H1' | 'H4';
  eventType: GoldEventType;
  level: number;
  candleTimestamp: string;
}): string {
  const raw = `XAU/USD|${params.timeframe}|${params.eventType}|${params.level.toFixed(2)}|${params.candleTimestamp}`;
  const hash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 12);
  return `xau:${params.timeframe}:${params.eventType}:${params.level.toFixed(2)}:${params.candleTimestamp}:${hash}`;
}

export function isForexGoldMarketOpen(utcNowMs: number = Date.now()): boolean {
  const d = new Date(utcNowMs);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const hour = d.getUTCHours();
  // Spot XAU/USD typically closes Friday ~22:00 UTC and reopens Sunday ~22:00-23:00 UTC
  if (day === 6) return false;
  if (day === 5 && hour >= 22) return false;
  if (day === 0 && hour < 22) return false;
  return true;
}

/**
 * Some Edge proxies forward Twelve Data in exchange-local time (e.g., AEDT UTC+11)
 * instead of UTC. This detects a fixed timezone shift relative to referenceUtcMs
 * so closed candles and Asia/Riyadh timestamps remain exact.
 */
export function inferExchangeOffsetMs(
  candles: TwelveDataCandle[],
  intervalMs: number,
  referenceUtcMs: number
): number {
  if (candles.length === 0) return 0;
  const latestRaw = candles[candles.length - 1];
  const effectiveIntervalMs = intervalMs > 0 ? intervalMs : 3_600_000;
  const utcPeriodFloorMs = Math.floor(referenceUtcMs / effectiveIntervalMs) * effectiveIntervalMs;
  const rawDiffMs = latestRaw.timestampMs - utcPeriodFloorMs;
  // Normal UTC difference for an active/latest bar is within [-intervalMs, +10m]
  if (rawDiffMs <= 15 * 60_000 && rawDiffMs >= -intervalMs * 2) {
    return 0;
  }
  // Plausible exchange timezone shift (-12h to +14h)
  if (Math.abs(rawDiffMs) >= 2 * 60 * 60_000 && Math.abs(rawDiffMs) <= 14 * 60 * 60_000) {
    return Math.round(rawDiffMs / 1_800_000) * 1_800_000;
  }
  return 0;
}

export function extractClosedCandles(params: {
  candles: TwelveDataCandle[];
  interval: '1h' | '4h';
  referenceNowMs: number;
}): {
  closedCandles: TwelveDataCandle[];
  exchangeOffsetMs: number;
  latestTrueCloseMs: number | null;
} {
  const { candles, interval, referenceNowMs } = params;
  const intervalMs = interval === '4h' ? 4 * 60 * 60_000 : 60 * 60_000;
  if (candles.length === 0) {
    return { closedCandles: [], exchangeOffsetMs: 0, latestTrueCloseMs: null };
  }

  const exchangeOffsetMs = inferExchangeOffsetMs(candles, intervalMs, referenceNowMs);
  const closedCandles = candles.filter((c) => {
    const trueOpenMs = c.timestampMs - exchangeOffsetMs;
    return trueOpenMs + intervalMs <= referenceNowMs;
  });

  // Safety fallback if offset still left the last forming candle included when raw > ref
  const finalClosed =
    closedCandles.length > 0
      ? closedCandles
      : candles.length > 1 && candles[candles.length - 1].timestampMs > referenceNowMs
        ? candles.slice(0, -1)
        : [];

  const lastClosed = finalClosed[finalClosed.length - 1];
  const latestTrueCloseMs = lastClosed
    ? lastClosed.timestampMs - exchangeOffsetMs + intervalMs
    : null;

  return {
    closedCandles: finalClosed,
    exchangeOffsetMs,
    latestTrueCloseMs,
  };
}

export function detectConfirmedSwings(
  closedCandles: TwelveDataCandle[],
  exchangeOffsetMs: number,
  maxLookback: number
): {
  swingHighs: GoldSwingPoint[];
  swingLows: GoldSwingPoint[];
  referenceSwingHigh: number;
  referenceSwingLow: number;
  priorWindowStart: number;
} {
  const endExclusive = Math.max(0, closedCandles.length - 1);
  const start = Math.max(0, endExclusive - maxLookback);
  const priorWindow = closedCandles.slice(start, endExclusive);

  const swingHighs: GoldSwingPoint[] = [];
  const swingLows: GoldSwingPoint[] = [];

  // Confirmed fractal pivots inside the closed window [start .. endExclusive - 1]
  // Using left=1, right=1 so even a 10-bar feed yields multiple confirmed swing highs & lows.
  for (let i = start + 1; i <= endExclusive - 2; i++) {
    const prev = closedCandles[i - 1];
    const curr = closedCandles[i];
    const next = closedCandles[i + 1];
    if (!prev || !curr || !next) continue;

    if (curr.high >= prev.high && curr.high > next.high) {
      swingHighs.push({
        type: 'high',
        price: roundGoldPrice(curr.high),
        datetime: curr.datetime,
        saudiTime: formatSaudiDateTime(curr.timestampMs - exchangeOffsetMs),
        index: i,
      });
    }
    if (curr.low <= prev.low && curr.low < next.low) {
      swingLows.push({
        type: 'low',
        price: roundGoldPrice(curr.low),
        datetime: curr.datetime,
        saudiTime: formatSaudiDateTime(curr.timestampMs - exchangeOffsetMs),
        index: i,
      });
    }
  }

  const windowHigh =
    priorWindow.length > 0 ? roundGoldPrice(Math.max(...priorWindow.map((c) => c.high))) : 0;
  const windowLow =
    priorWindow.length > 0 ? roundGoldPrice(Math.min(...priorWindow.map((c) => c.low))) : 0;

  // Use the latest confirmed fractal swing when available and recent, else window extreme
  const latestFractalHigh = swingHighs[swingHighs.length - 1];
  const latestFractalLow = swingLows[swingLows.length - 1];

  // Ensure reference swing high/low cover the authoritative prior structural boundary
  const referenceSwingHigh =
    priorWindow.length > 0 ? windowHigh : (latestFractalHigh?.price ?? 0);
  const referenceSwingLow =
    priorWindow.length > 0 ? windowLow : (latestFractalLow?.price ?? 0);

  return {
    swingHighs: swingHighs.slice(-4),
    swingLows: swingLows.slice(-4),
    referenceSwingHigh,
    referenceSwingLow,
    priorWindowStart: start,
  };
}

export function classifyTrendFromSwings(
  closedCandles: TwelveDataCandle[],
  swingHighs: GoldSwingPoint[],
  swingLows: GoldSwingPoint[]
): GoldMacroTrend {
  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const hPrev = swingHighs[swingHighs.length - 2].price;
    const hCurr = swingHighs[swingHighs.length - 1].price;
    const lPrev = swingLows[swingLows.length - 2].price;
    const lCurr = swingLows[swingLows.length - 1].price;

    if (hCurr > hPrev && lCurr > lPrev) return 'bullish';
    if (hCurr < hPrev && lCurr < lPrev) return 'bearish';
  }

  if (closedCandles.length >= 4) {
    const first = closedCandles[Math.max(0, closedCandles.length - 6)];
    const last = closedCandles[closedCandles.length - 1];
    const pctChange = ((last.close - first.close) / Math.max(first.close, 1)) * 100;
    if (pctChange >= 0.18) return 'bullish';
    if (pctChange <= -0.18) return 'bearish';
  }

  return 'ranging';
}

export function evaluateFreshnessAndMarketState(params: {
  checkedAtIso: string;
  h1Candles: TwelveDataCandle[];
  h4Candles: TwelveDataCandle[];
  livePrice: number | null;
  referenceNowMs?: number;
  lastObservedH1Timestamp?: string | null;
  lastObservedH1AtMs?: number | null;
}): GoldDataFreshness {
  const {
    checkedAtIso,
    h1Candles,
    h4Candles,
    livePrice,
    referenceNowMs = Date.now(),
    lastObservedH1Timestamp = null,
    lastObservedH1AtMs = null,
  } = params;

  const h1Extract = extractClosedCandles({
    candles: h1Candles,
    interval: '1h',
    referenceNowMs,
  });
  const h4Extract = extractClosedCandles({
    candles: h4Candles,
    interval: '4h',
    referenceNowMs,
  });

  const marketOpen = isForexGoldMarketOpen(referenceNowMs);
  const checkedMs = Date.parse(checkedAtIso);
  const checkedAgeMs = Number.isFinite(checkedMs) ? Math.abs(referenceNowMs - checkedMs) : 0;

  let staleReason: string | null = null;
  if (h1Extract.closedCandles.length < 3 || h4Extract.closedCandles.length < 3) {
    staleReason = 'Insufficient closed H1 or H4 candles from data provider.';
  } else if (Number.isFinite(checkedMs) && checkedAgeMs > 10 * 60_000) {
    staleReason = `Market feed snapshot timestamp is stale (${Math.round(checkedAgeMs / 60_000)}m old).`;
  } else if (livePrice !== null && (!Number.isFinite(livePrice) || livePrice <= 0)) {
    staleReason = 'Invalid live quote returned from Twelve Data proxy.';
  } else if (marketOpen && h1Extract.latestTrueCloseMs !== null) {
    const gapSinceLastH1CloseMs = referenceNowMs - h1Extract.latestTrueCloseMs;
    // Allow up to 2h30m before flagging H1 candle freeze during open weekday sessions
    if (gapSinceLastH1CloseMs > 150 * 60_000) {
      staleReason = `H1 closed candle feed appears frozen (${Math.round(gapSinceLastH1CloseMs / 60_000)}m since last closed bar).`;
    }
  }

  const latestH1 = h1Extract.closedCandles[h1Extract.closedCandles.length - 1];
  const latestH4 = h4Extract.closedCandles[h4Extract.closedCandles.length - 1];
  const latestH1ClosedUtc =
    h1Extract.latestTrueCloseMs !== null
      ? new Date(h1Extract.latestTrueCloseMs).toISOString()
      : null;
  const latestH4ClosedUtc =
    h4Extract.latestTrueCloseMs !== null
      ? new Date(h4Extract.latestTrueCloseMs).toISOString()
      : null;

  const h1TimestampUnchanged = Boolean(
    lastObservedH1Timestamp &&
      ((latestH1ClosedUtc !== null && latestH1ClosedUtc === lastObservedH1Timestamp) ||
        (latestH1 && latestH1.datetime === lastObservedH1Timestamp))
  );

  if (
    !staleReason &&
    marketOpen &&
    lastObservedH1Timestamp &&
    lastObservedH1AtMs &&
    h1TimestampUnchanged &&
    referenceNowMs - lastObservedH1AtMs > 130 * 60_000
  ) {
    staleReason = 'H1 candle timestamp has not progressed for over 2 hours while market is open.';
  }

  return {
    isFresh: staleReason === null,
    staleReason,
    checkedAtIso,
    checkedAtSaudi: formatSaudiDateTime(checkedAtIso),
    latestH1ClosedUtc,
    latestH1ClosedSaudi:
      h1Extract.latestTrueCloseMs !== null
        ? formatSaudiDateTime(h1Extract.latestTrueCloseMs)
        : null,
    latestH4ClosedUtc,
    latestH4ClosedSaudi:
      h4Extract.latestTrueCloseMs !== null
        ? formatSaudiDateTime(h4Extract.latestTrueCloseMs)
        : null,
    exchangeOffsetHours: Number((h1Extract.exchangeOffsetMs / 3_600_000).toFixed(1)),
    marketExpectedOpen: marketOpen,
  };
}

export function analyzeStructureForTimeframe(params: {
  timeframe: 'H1' | 'H4';
  interval: '1h' | '4h';
  candles: TwelveDataCandle[];
  marginConfig: GoldMarginConfig;
  livePrice?: number | null;
  referenceNowMs?: number;
}): {
  analysis: GoldTimeframeAnalysis;
  events: GoldDetectedEvent[];
  latestPrice: number;
  exchangeOffsetMs: number;
} {
  const {
    timeframe,
    interval,
    candles,
    marginConfig,
    livePrice = null,
    referenceNowMs = Date.now(),
  } = params;

  if (candles.length === 0) {
    throw new Error(`No XAU/USD ${timeframe} candles available.`);
  }

  const intervalMs = interval === '4h' ? 4 * 60 * 60_000 : 60 * 60_000;
  const latestRaw = candles[candles.length - 1];
  const latestCandlePrice = roundGoldPrice(latestRaw.close);
  const currentPrice =
    typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0
      ? roundGoldPrice(livePrice)
      : latestCandlePrice;

  const { closedCandles, exchangeOffsetMs, latestTrueCloseMs } = extractClosedCandles({
    candles,
    interval,
    referenceNowMs,
  });

  if (closedCandles.length < 3) {
    return {
      latestPrice: latestCandlePrice,
      exchangeOffsetMs,
      events: [],
      analysis: {
        timeframe,
        interval,
        status: 'error',
        direction: 'neutral',
        trend: 'ranging',
        closedCandleTimestamp: null,
        closedCandleSaudiTime: null,
        closedCandleOpen: null,
        closedCandleHigh: null,
        closedCandleLow: null,
        closedCandleClose: null,
        referenceSwingHigh: null,
        referenceSwingLow: null,
        confirmedSwingHighs: [],
        confirmedSwingLows: [],
        structureEvents: [],
        brokenLevel: null,
        marginMode: marginConfig.mode,
        marginValue: marginConfig.value,
        appliedMarginUsd: 0,
        lookbackCandles: marginConfig.lookbackCandles,
        noAutoEntrySignal: true,
        error: `Insufficient closed ${timeframe} candles for swing analysis.`,
      },
    };
  }

  const closedCandle = closedCandles[closedCandles.length - 1];
  const prevClosedCandle = closedCandles[closedCandles.length - 2];

  const { swingHighs, swingLows, referenceSwingHigh, referenceSwingLow, priorWindowStart } =
    detectConfirmedSwings(closedCandles, exchangeOffsetMs, marginConfig.lookbackCandles);

  // Trend BEFORE the latest closed bar so we can distinguish BOS vs CHoCH cleanly
  const priorClosedSlice = closedCandles.slice(0, -1);
  const priorSwings = detectConfirmedSwings(
    priorClosedSlice,
    exchangeOffsetMs,
    marginConfig.lookbackCandles
  );
  const priorTrend = classifyTrendFromSwings(
    priorClosedSlice,
    priorSwings.swingHighs,
    priorSwings.swingLows
  );

  // Updated swings including the bar before latest
  const currentTrend = classifyTrendFromSwings(closedCandles, swingHighs, swingLows);

  const highMarginUsd =
    marginConfig.mode === 'percent'
      ? roundGoldPrice(referenceSwingHigh * (marginConfig.value / 100))
      : roundGoldPrice(marginConfig.value);
  const lowMarginUsd =
    marginConfig.mode === 'percent'
      ? roundGoldPrice(referenceSwingLow * (marginConfig.value / 100))
      : roundGoldPrice(marginConfig.value);

  const confirmedHighBreakPrice = referenceSwingHigh + highMarginUsd;
  const confirmedLowBreakPrice = referenceSwingLow - lowMarginUsd;

  const cOpen = roundGoldPrice(closedCandle.open);
  const cHigh = roundGoldPrice(closedCandle.high);
  const cLow = roundGoldPrice(closedCandle.low);
  const cClose = roundGoldPrice(closedCandle.close);
  const saudiCloseTime =
    latestTrueCloseMs !== null
      ? formatSaudiDateTime(latestTrueCloseMs)
      : formatSaudiDateTime(closedCandle.timestampMs - exchangeOffsetMs + intervalMs);

  const isBullishBreakout = cClose > confirmedHighBreakPrice;
  const isBearishBreakdown = cClose < confirmedLowBreakPrice;

  const isBullishLiquiditySweep =
    !isBullishBreakout && cHigh > referenceSwingHigh && cClose <= confirmedHighBreakPrice;
  const isBearishLiquiditySweep =
    !isBearishBreakdown && cLow < referenceSwingLow && cClose >= confirmedLowBreakPrice;

  let status: GoldTimeframeAnalysis['status'] = 'inside_range';
  let direction: GoldTimeframeAnalysis['direction'] = 'neutral';
  let brokenLevel: number | null = null;
  let appliedMarginUsd = highMarginUsd;

  if (isBullishBreakout) {
    status = 'confirmed_breakout';
    direction = 'bullish_breakout';
    brokenLevel = referenceSwingHigh;
    appliedMarginUsd = highMarginUsd;
  } else if (isBearishBreakdown) {
    status = 'confirmed_breakout';
    direction = 'bearish_breakdown';
    brokenLevel = referenceSwingLow;
    appliedMarginUsd = lowMarginUsd;
  } else if (isBullishLiquiditySweep && isBearishLiquiditySweep) {
    status = 'liquidity_sweep';
    if (cHigh - referenceSwingHigh >= referenceSwingLow - cLow) {
      direction = 'bullish_sweep';
      brokenLevel = referenceSwingHigh;
      appliedMarginUsd = highMarginUsd;
    } else {
      direction = 'bearish_sweep';
      brokenLevel = referenceSwingLow;
      appliedMarginUsd = lowMarginUsd;
    }
  } else if (isBullishLiquiditySweep) {
    status = 'liquidity_sweep';
    direction = 'bullish_sweep';
    brokenLevel = referenceSwingHigh;
    appliedMarginUsd = highMarginUsd;
  } else if (isBearishLiquiditySweep) {
    status = 'liquidity_sweep';
    direction = 'bearish_sweep';
    brokenLevel = referenceSwingLow;
    appliedMarginUsd = lowMarginUsd;
  }

  const events: GoldDetectedEvent[] = [];

  // 1. Confirmed Breakout + BOS / CHoCH classification
  if (isBullishBreakout) {
    const structureTag: 'BOS' | 'CHoCH' = priorTrend === 'bearish' ? 'CHoCH' : 'BOS';
    events.push({
      eventId: buildDeterministicEventId({
        timeframe,
        eventType: 'high_breakout',
        level: referenceSwingHigh,
        candleTimestamp: closedCandle.datetime,
      }),
      eventType: 'high_breakout',
      timeframe,
      direction: 'bullish',
      level: referenceSwingHigh,
      closePrice: cClose,
      currentPrice,
      candleTimestamp: closedCandle.datetime,
      saudiTime: saudiCloseTime,
      confirmed: true,
      structureTag,
      confirmationLabelAr: `مؤكد بإغلاق شمعة ${timeframe} (${structureTag})`,
      confirmationLabelEn: `Confirmed on ${timeframe} candle close (${structureTag})`,
      summaryAr: `إغلاق شمعة ${timeframe} أعلى القمة $${referenceSwingHigh.toFixed(2)} عند $${cClose.toFixed(2)} (${structureTag === 'CHoCH' ? 'تغير سلوك CHoCH صاعد' : 'كسر هيكل BOS صاعد'}).`,
      summaryEn: `${timeframe} candle closed above swing high $${referenceSwingHigh.toFixed(2)} at $${cClose.toFixed(2)} (${structureTag}).`,
      alertAuthorized: true,
    });
    events.push({
      eventId: buildDeterministicEventId({
        timeframe,
        eventType: structureTag === 'CHoCH' ? 'choch' : 'bos',
        level: referenceSwingHigh,
        candleTimestamp: closedCandle.datetime,
      }),
      eventType: structureTag === 'CHoCH' ? 'choch' : 'bos',
      timeframe,
      direction: 'bullish',
      level: referenceSwingHigh,
      closePrice: cClose,
      currentPrice,
      candleTimestamp: closedCandle.datetime,
      saudiTime: saudiCloseTime,
      confirmed: true,
      structureTag,
      confirmationLabelAr: `مؤكد (${structureTag})`,
      confirmationLabelEn: `Confirmed (${structureTag})`,
      summaryAr: `تسجيل ${structureTag} صاعد أعلى $${referenceSwingHigh.toFixed(2)}.`,
      summaryEn: `Bullish ${structureTag} above $${referenceSwingHigh.toFixed(2)}.`,
      alertAuthorized: false,
    });
  } else if (isBearishBreakdown) {
    const structureTag: 'BOS' | 'CHoCH' = priorTrend === 'bullish' ? 'CHoCH' : 'BOS';
    events.push({
      eventId: buildDeterministicEventId({
        timeframe,
        eventType: 'low_breakdown',
        level: referenceSwingLow,
        candleTimestamp: closedCandle.datetime,
      }),
      eventType: 'low_breakdown',
      timeframe,
      direction: 'bearish',
      level: referenceSwingLow,
      closePrice: cClose,
      currentPrice,
      candleTimestamp: closedCandle.datetime,
      saudiTime: saudiCloseTime,
      confirmed: true,
      structureTag,
      confirmationLabelAr: `مؤكد بإغلاق شمعة ${timeframe} (${structureTag})`,
      confirmationLabelEn: `Confirmed on ${timeframe} candle close (${structureTag})`,
      summaryAr: `إغلاق شمعة ${timeframe} أدنى القاع $${referenceSwingLow.toFixed(2)} عند $${cClose.toFixed(2)} (${structureTag === 'CHoCH' ? 'تغير سلوك CHoCH هابط' : 'كسر هيكل BOS هابط'}).`,
      summaryEn: `${timeframe} candle closed below swing low $${referenceSwingLow.toFixed(2)} at $${cClose.toFixed(2)} (${structureTag}).`,
      alertAuthorized: true,
    });
    events.push({
      eventId: buildDeterministicEventId({
        timeframe,
        eventType: structureTag === 'CHoCH' ? 'choch' : 'bos',
        level: referenceSwingLow,
        candleTimestamp: closedCandle.datetime,
      }),
      eventType: structureTag === 'CHoCH' ? 'choch' : 'bos',
      timeframe,
      direction: 'bearish',
      level: referenceSwingLow,
      closePrice: cClose,
      currentPrice,
      candleTimestamp: closedCandle.datetime,
      saudiTime: saudiCloseTime,
      confirmed: true,
      structureTag,
      confirmationLabelAr: `مؤكد (${structureTag})`,
      confirmationLabelEn: `Confirmed (${structureTag})`,
      summaryAr: `تسجيل ${structureTag} هابط أدنى $${referenceSwingLow.toFixed(2)}.`,
      summaryEn: `Bearish ${structureTag} below $${referenceSwingLow.toFixed(2)}.`,
      alertAuthorized: false,
    });
  }

  // 2. False Breakout (previous closed bar closed beyond swing level, current closed bar snapped back inside)
  let detectedFalseBreakout = false;
  if (prevClosedCandle && closedCandles.length >= 4) {
    const earlierWindow = closedCandles.slice(priorWindowStart, closedCandles.length - 2);
    if (earlierWindow.length >= 2) {
      const earlierHigh = roundGoldPrice(Math.max(...earlierWindow.map((c) => c.high)));
      const earlierLow = roundGoldPrice(Math.min(...earlierWindow.map((c) => c.low)));

      if (prevClosedCandle.close > earlierHigh + highMarginUsd && cClose <= earlierHigh) {
        detectedFalseBreakout = true;
        events.push({
          eventId: buildDeterministicEventId({
            timeframe,
            eventType: 'false_breakout',
            level: earlierHigh,
            candleTimestamp: closedCandle.datetime,
          }),
          eventType: 'false_breakout',
          timeframe,
          direction: 'bearish',
          level: earlierHigh,
          closePrice: cClose,
          currentPrice,
          candleTimestamp: closedCandle.datetime,
          saudiTime: saudiCloseTime,
          confirmed: true,
          confirmationLabelAr: 'اختراق كاذب مؤكد (ارتداد داخل النطاق)',
          confirmationLabelEn: 'Confirmed False Breakout (Reclaimed inside range)',
          summaryAr: `اختراق كاذب للقمة $${earlierHigh.toFixed(2)}: أغلقت الشمعة السابقة أعلى القمة ثم عاد الإغلاق الحالي أدناها عند $${cClose.toFixed(2)}.`,
          summaryEn: `False breakout above $${earlierHigh.toFixed(2)}: prior bar closed above, latest closed back inside at $${cClose.toFixed(2)}.`,
          alertAuthorized: true,
        });
      } else if (prevClosedCandle.close < earlierLow - lowMarginUsd && cClose >= earlierLow) {
        detectedFalseBreakout = true;
        events.push({
          eventId: buildDeterministicEventId({
            timeframe,
            eventType: 'false_breakout',
            level: earlierLow,
            candleTimestamp: closedCandle.datetime,
          }),
          eventType: 'false_breakout',
          timeframe,
          direction: 'bullish',
          level: earlierLow,
          closePrice: cClose,
          currentPrice,
          candleTimestamp: closedCandle.datetime,
          saudiTime: saudiCloseTime,
          confirmed: true,
          confirmationLabelAr: 'كسر كاذب مؤكد (ارتداد داخل النطاق)',
          confirmationLabelEn: 'Confirmed False Breakdown (Reclaimed inside range)',
          summaryAr: `كسر كاذب للقاع $${earlierLow.toFixed(2)}: أغلقت الشمعة السابقة أدنى القاع ثم عاد الإغلاق الحالي أعلاه عند $${cClose.toFixed(2)}.`,
          summaryEn: `False breakdown below $${earlierLow.toFixed(2)}: prior bar closed below, latest closed back inside at $${cClose.toFixed(2)}.`,
          alertAuthorized: true,
        });
      }
    }
  }

  // 3. Liquidity Sweep (wick pierced swing level without body close outside)
  if (isBullishLiquiditySweep) {
    events.push({
      eventId: buildDeterministicEventId({
        timeframe,
        eventType: 'liquidity_sweep',
        level: referenceSwingHigh,
        candleTimestamp: closedCandle.datetime,
      }),
      eventType: 'liquidity_sweep',
      timeframe,
      direction: 'bearish', // Bearish rejection after sweeping buy-side liquidity above high
      level: referenceSwingHigh,
      closePrice: cClose,
      currentPrice,
      candleTimestamp: closedCandle.datetime,
      saudiTime: saudiCloseTime,
      confirmed: true,
      confirmationLabelAr: 'سحب سيولة بذيل شمعة مغلقة (دون اختراق إغلاق)',
      confirmationLabelEn: 'Closed-candle Liquidity Sweep above high (wick only)',
      summaryAr: `سحب سيولة أعلى القمة $${referenceSwingHigh.toFixed(2)} بذيل وصل إلى $${cHigh.toFixed(2)} وإغلاق عائد إلى $${cClose.toFixed(2)}.`,
      summaryEn: `Buy-side liquidity sweep above $${referenceSwingHigh.toFixed(2)} (wick high $${cHigh.toFixed(2)}, closed at $${cClose.toFixed(2)}).`,
      alertAuthorized: true,
    });
  } else if (isBearishLiquiditySweep) {
    events.push({
      eventId: buildDeterministicEventId({
        timeframe,
        eventType: 'liquidity_sweep',
        level: referenceSwingLow,
        candleTimestamp: closedCandle.datetime,
      }),
      eventType: 'liquidity_sweep',
      timeframe,
      direction: 'bullish', // Bullish rejection after sweeping sell-side liquidity below low
      level: referenceSwingLow,
      closePrice: cClose,
      currentPrice,
      candleTimestamp: closedCandle.datetime,
      saudiTime: saudiCloseTime,
      confirmed: true,
      confirmationLabelAr: 'سحب سيولة بذيل شمعة مغلقة (دون كسر إغلاق)',
      confirmationLabelEn: 'Closed-candle Liquidity Sweep below low (wick only)',
      summaryAr: `سحب سيولة أدنى القاع $${referenceSwingLow.toFixed(2)} بذيل وصل إلى $${cLow.toFixed(2)} وإغلاق عائد إلى $${cClose.toFixed(2)}.`,
      summaryEn: `Sell-side liquidity sweep below $${referenceSwingLow.toFixed(2)} (wick low $${cLow.toFixed(2)}, closed at $${cClose.toFixed(2)}).`,
      alertAuthorized: true,
    });
  }

  // 4. Retest of Previously Broken Level
  if (!detectedFalseBreakout && closedCandles.length >= 5) {
    const checkDepth = Math.min(6, closedCandles.length - 3);
    for (let offset = 2; offset <= checkDepth; offset++) {
      const breakIdx = closedCandles.length - offset;
      const priorSet = closedCandles.slice(Math.max(0, breakIdx - 10), breakIdx);
      if (priorSet.length < 2) continue;

      const brokenBar = closedCandles[breakIdx];
      const priorHigh = roundGoldPrice(Math.max(...priorSet.map((c) => c.high)));
      const priorLow = roundGoldPrice(Math.min(...priorSet.map((c) => c.low)));
      const retestTolHigh = Math.min(Math.max(priorHigh * 0.0008, 2.0), 4.5);
      const retestTolLow = Math.min(Math.max(priorLow * 0.0008, 2.0), 4.5);

      if (
        brokenBar.close > priorHigh + highMarginUsd &&
        cLow <= priorHigh + retestTolHigh &&
        cLow >= priorHigh - retestTolHigh * 1.5 &&
        cClose >= priorHigh - 0.5
      ) {
        events.push({
          eventId: buildDeterministicEventId({
            timeframe,
            eventType: 'level_retest',
            level: priorHigh,
            candleTimestamp: closedCandle.datetime,
          }),
          eventType: 'level_retest',
          timeframe,
          direction: 'bullish',
          level: priorHigh,
          closePrice: cClose,
          currentPrice,
          candleTimestamp: closedCandle.datetime,
          saudiTime: saudiCloseTime,
          confirmed: true,
          confirmationLabelAr: 'إعادة اختبار مؤكدة لمستوى قمة مكسورة كدعم',
          confirmationLabelEn: 'Confirmed Retest of broken resistance as support',
          summaryAr: `إعادة اختبار القمة المكسورة $${priorHigh.toFixed(2)} كدعم والثبات أعلاها عند الإغلاق $${cClose.toFixed(2)}.`,
          summaryEn: `Bullish retest of previously broken high $${priorHigh.toFixed(2)} holding on close at $${cClose.toFixed(2)}.`,
          alertAuthorized: true,
        });
        break;
      }

      if (
        brokenBar.close < priorLow - lowMarginUsd &&
        cHigh >= priorLow - retestTolLow &&
        cHigh <= priorLow + retestTolLow * 1.5 &&
        cClose <= priorLow + 0.5
      ) {
        events.push({
          eventId: buildDeterministicEventId({
            timeframe,
            eventType: 'level_retest',
            level: priorLow,
            candleTimestamp: closedCandle.datetime,
          }),
          eventType: 'level_retest',
          timeframe,
          direction: 'bearish',
          level: priorLow,
          closePrice: cClose,
          currentPrice,
          candleTimestamp: closedCandle.datetime,
          saudiTime: saudiCloseTime,
          confirmed: true,
          confirmationLabelAr: 'إعادة اختبار مؤكدة لمستوى قاع مكسور كمقاومة',
          confirmationLabelEn: 'Confirmed Retest of broken support as resistance',
          summaryAr: `إعادة اختبار القاع المكسور $${priorLow.toFixed(2)} كمقاومة والثبات أدناه عند الإغلاق $${cClose.toFixed(2)}.`,
          summaryEn: `Bearish retest of previously broken low $${priorLow.toFixed(2)} holding below on close at $${cClose.toFixed(2)}.`,
          alertAuthorized: true,
        });
        break;
      }
    }
  }

  // 5. Price Approaching Key Swing Level (live price inside range, within proximity band)
  const highApproachBand = Math.min(Math.max(referenceSwingHigh * 0.0012, 2.5), 5.5);
  const lowApproachBand = Math.min(Math.max(referenceSwingLow * 0.0012, 2.5), 5.5);

  if (
    !isBullishBreakout &&
    currentPrice < referenceSwingHigh &&
    referenceSwingHigh - currentPrice <= highApproachBand
  ) {
    const dist = roundGoldPrice(referenceSwingHigh - currentPrice);
    events.push({
      eventId: buildDeterministicEventId({
        timeframe,
        eventType: 'approaching_level',
        level: referenceSwingHigh,
        candleTimestamp: closedCandle.datetime,
      }),
      eventType: 'approaching_level',
      timeframe,
      direction: 'bullish',
      level: referenceSwingHigh,
      closePrice: cClose,
      currentPrice,
      candleTimestamp: closedCandle.datetime,
      saudiTime: formatSaudiDateTime(new Date()),
      confirmed: false,
      confirmationLabelAr: 'اقتراب من المستوى — بانتظار إغلاق الشمعة',
      confirmationLabelEn: 'Approaching level — awaiting candle close',
      summaryAr: `السعر الحالي ($${currentPrice.toFixed(2)}) يقترب من قمة ${timeframe} عند $${referenceSwingHigh.toFixed(2)} (فارق $${dist.toFixed(2)}).`,
      summaryEn: `Live price ($${currentPrice.toFixed(2)}) approaching ${timeframe} swing high $${referenceSwingHigh.toFixed(2)} ($${dist.toFixed(2)} away).`,
      alertAuthorized: true,
    });
  } else if (
    !isBearishBreakdown &&
    currentPrice > referenceSwingLow &&
    currentPrice - referenceSwingLow <= lowApproachBand
  ) {
    const dist = roundGoldPrice(currentPrice - referenceSwingLow);
    events.push({
      eventId: buildDeterministicEventId({
        timeframe,
        eventType: 'approaching_level',
        level: referenceSwingLow,
        candleTimestamp: closedCandle.datetime,
      }),
      eventType: 'approaching_level',
      timeframe,
      direction: 'bearish',
      level: referenceSwingLow,
      closePrice: cClose,
      currentPrice,
      candleTimestamp: closedCandle.datetime,
      saudiTime: formatSaudiDateTime(new Date()),
      confirmed: false,
      confirmationLabelAr: 'اقتراب من المستوى — بانتظار إغلاق الشمعة',
      confirmationLabelEn: 'Approaching level — awaiting candle close',
      summaryAr: `السعر الحالي ($${currentPrice.toFixed(2)}) يقترب من قاع ${timeframe} عند $${referenceSwingLow.toFixed(2)} (فارق $${dist.toFixed(2)}).`,
      summaryEn: `Live price ($${currentPrice.toFixed(2)}) approaching ${timeframe} swing low $${referenceSwingLow.toFixed(2)} ($${dist.toFixed(2)} away).`,
      alertAuthorized: true,
    });
  }

  const recentCandles = closedCandles
    .slice(-5)
    .reverse()
    .map((c) => ({
      datetime: c.datetime,
      open: roundGoldPrice(c.open),
      high: roundGoldPrice(c.high),
      low: roundGoldPrice(c.low),
      close: roundGoldPrice(c.close),
    }));

  const effectiveTrend: GoldMacroTrend = isBullishBreakout
    ? 'bullish'
    : isBearishBreakdown
      ? 'bearish'
      : currentTrend;

  return {
    latestPrice: latestCandlePrice,
    exchangeOffsetMs,
    events,
    analysis: {
      timeframe,
      interval,
      status,
      direction,
      trend: effectiveTrend,
      closedCandleTimestamp: closedCandle.datetime,
      closedCandleSaudiTime: saudiCloseTime,
      closedCandleOpen: cOpen,
      closedCandleHigh: cHigh,
      closedCandleLow: cLow,
      closedCandleClose: cClose,
      recentCandles,
      referenceSwingHigh,
      referenceSwingLow,
      confirmedSwingHighs: swingHighs,
      confirmedSwingLows: swingLows,
      structureEvents: events,
      brokenLevel,
      marginMode: marginConfig.mode,
      marginValue: marginConfig.value,
      appliedMarginUsd,
      lookbackCandles: Math.max(0, closedCandles.length - 1),
      noAutoEntrySignal: true,
    },
  };
}

export function scoreGoldMarketIntelligence(params: {
  h1: GoldTimeframeAnalysis;
  h4: GoldTimeframeAnalysis;
  h1Events: GoldDetectedEvent[];
  h4Events: GoldDetectedEvent[];
  freshness: GoldDataFreshness;
}): GoldSignalAssessment {
  const { h1, h4, h1Events, h4Events, freshness } = params;

  const h4MacroTrend: GoldMacroTrend = h4.trend ?? 'ranging';
  const h1StructureTrend: GoldMacroTrend = h1.trend ?? 'ranging';

  const disclaimerAr =
    'درجة الجودة (0–100) تقيس وضوح البنية الفنية وتوافق الإطارات فقط، ولا تمثل ضماناً للربح أو نجاح أي صفقة.';
  const disclaimerEn =
    'Quality score (0–100) measures technical structure & alignment only; it never guarantees profit or trade success.';

  if (!freshness.isFresh) {
    return {
      h4MacroTrend,
      h1StructureTrend,
      timeframeConflict: false,
      conflictReasonAr: null,
      conflictReasonEn: null,
      qualityScore: 0,
      verdict: 'NO_TRADE',
      verdictLabelAr: 'NO TRADE — بيانات قديمة أو منقطعة',
      verdictLabelEn: 'NO TRADE — Stale or Disconnected Data',
      reasonsAr: [
        freshness.staleReason ?? 'توقف تغذية الشموع الحية — تم حجب إشارات التداول حمايةً من البيانات القديمة.',
      ],
      reasonsEn: [
        freshness.staleReason ?? 'Market feed stale/disconnected — signals suppressed.',
      ],
      disclaimerAr,
      disclaimerEn,
    };
  }

  let score = 35;
  const reasonsAr: string[] = [];
  const reasonsEn: string[] = [];

  const allConfirmedEvents = [...h1Events, ...h4Events].filter((e) => e.confirmed);
  const hasBreakout = allConfirmedEvents.some(
    (e) => e.eventType === 'high_breakout' || e.eventType === 'low_breakdown'
  );
  const hasRetest = allConfirmedEvents.some((e) => e.eventType === 'level_retest');
  const hasSweep = allConfirmedEvents.some((e) => e.eventType === 'liquidity_sweep');
  const hasFalseBreak = allConfirmedEvents.some((e) => e.eventType === 'false_breakout');
  const hasApproaching = [...h1Events, ...h4Events].some(
    (e) => e.eventType === 'approaching_level'
  );

  // Determine dominant H1 directional bias
  const primaryH1Event =
    h1Events.find(
      (e) =>
        e.eventType === 'high_breakout' ||
        e.eventType === 'low_breakdown' ||
        e.eventType === 'level_retest' ||
        e.eventType === 'liquidity_sweep'
    ) ?? null;

  const h1Bias: GoldMacroTrend = primaryH1Event
    ? primaryH1Event.direction
    : h1StructureTrend;

  // 1. Inter-timeframe conflict detection (H4 macro vs H1 structure/trigger)
  const timeframeConflict =
    (h4MacroTrend === 'bullish' && h1Bias === 'bearish') ||
    (h4MacroTrend === 'bearish' && h1Bias === 'bullish');

  let conflictReasonAr: string | null = null;
  let conflictReasonEn: string | null = null;

  if (timeframeConflict) {
    score -= 25;
    conflictReasonAr = `تعارض بين الإطارين: الاتجاه العام H4 (${h4MacroTrend === 'bullish' ? 'صاعد' : 'هابط'}) مقابل إشارة H1 (${h1Bias === 'bullish' ? 'صاعدة' : 'هابطة'}).`;
    conflictReasonEn = `Timeframe conflict: H4 macro trend (${h4MacroTrend}) opposes H1 bias (${h1Bias}).`;
    reasonsAr.push(`(-25) ${conflictReasonAr}`);
    reasonsEn.push(`(-25) ${conflictReasonEn}`);
  } else if (h4MacroTrend !== 'ranging' && h4MacroTrend === h1Bias) {
    score += 25;
    reasonsAr.push(`(+25) توافق كامل بين الاتجاه العام H4 وحركة H1 (${h4MacroTrend === 'bullish' ? 'صاعد' : 'هابط'}).`);
    reasonsEn.push(`(+25) Full H4 macro and H1 structure alignment (${h4MacroTrend}).`);
  } else {
    score += 5;
    reasonsAr.push('(+5) اتجاه H4 عرضي/متذبذب دون انحياز كلي قوي.');
    reasonsEn.push('(+5) H4 macro structure is currently ranging.');
  }

  // 2. Confirmed structure event strength
  if (hasBreakout) {
    score += 25;
    reasonsAr.push('(+25) وجود كسر/اختراق مؤكد بإغلاق شمعة خارج النطاق المرجعي.');
    reasonsEn.push('(+25) Confirmed candle-close breakout/breakdown detected.');
  }
  if (hasRetest) {
    score += 15;
    reasonsAr.push('(+15) إعادة اختبار ناجحة لمستوى مكسور مع ثبات الإغلاق.');
    reasonsEn.push('(+15) Confirmed retest holding a previously broken level.');
  }
  if (hasSweep && !hasBreakout) {
    score += 12;
    reasonsAr.push('(+12) رصد سحب سيولة (Liquidity Sweep) بذيل شمعة مغلقة دون كسر جسم.');
    reasonsEn.push('(+12) Closed-candle Liquidity Sweep detected (wick rejection).');
  }
  if (hasFalseBreak) {
    score -= 10;
    reasonsAr.push('(-10) رصد اختراق كاذب سابق وعودة السعر داخل النطاق (زيادة احتمالية التذبذب).');
    reasonsEn.push('(-10) Recent false breakout snapped back into range.');
  }
  if (!hasBreakout && !hasRetest && !hasSweep && hasApproaching) {
    score += 5;
    reasonsAr.push('(+5) السعر يقترب من مستوى مرجعي مهم وبانتظار إغلاق الشمعة.');
    reasonsEn.push('(+5) Price approaching key level — awaiting candle close confirmation.');
  }
  if (!hasBreakout && !hasRetest && !hasSweep && !hasFalseBreak && !hasApproaching) {
    reasonsAr.push('(0) حركة السعر داخل النطاق دون حدث هيكلي مكتمل.');
    reasonsEn.push('(0) Price remains inside range without a completed trigger event.');
  }

  // 3. Closed H1 Candle Momentum Conviction
  if (
    h1.closedCandleOpen !== null &&
    h1.closedCandleHigh !== null &&
    h1.closedCandleLow !== null &&
    h1.closedCandleClose !== null
  ) {
    const range = Math.max(h1.closedCandleHigh - h1.closedCandleLow, 0.01);
    const bodyRatio = Math.abs(h1.closedCandleClose - h1.closedCandleOpen) / range;
    if (bodyRatio >= 0.55) {
      score += 10;
      reasonsAr.push(`(+10) زخم جسم شمعة H1 المغلقة قوي (${Math.round(bodyRatio * 100)}%).`);
      reasonsEn.push(`(+10) Strong H1 closed-candle body conviction (${Math.round(bodyRatio * 100)}%).`);
    } else if (bodyRatio < 0.25) {
      score -= 8;
      reasonsAr.push(`(-8) ضعف جسم شمعة H1 المغلقة مع ذيول تردد (${Math.round(bodyRatio * 100)}%).`);
      reasonsEn.push(`(-8) Weak H1 candle body with indecision wicks (${Math.round(bodyRatio * 100)}%).`);
    }
  }

  const qualityScore = Math.max(0, Math.min(100, Math.round(score)));

  let verdict: GoldSignalAssessment['verdict'] = 'NO_TRADE';
  let verdictLabelAr = 'NO TRADE — لا توجد فرصة فنية واضحة حالياً';
  let verdictLabelEn = 'NO TRADE — No clear high-conviction setup';

  if (qualityScore >= 75 && !timeframeConflict && (hasBreakout || hasRetest)) {
    verdict = 'HIGH_QUALITY_STRUCTURE';
    verdictLabelAr = 'بنية فنية متوافقة وعالية الوضوح (مراقبة بدون تنفيذ تلقائي)';
    verdictLabelEn = 'Aligned High-Clarity Structure (Read-Only Analysis)';
  } else if (qualityScore >= 55 && allConfirmedEvents.length > 0 && !timeframeConflict) {
    verdict = 'WATCH_SETUP';
    verdictLabelAr = 'منطقة مراقبة هيكلية — بانتظار تأكيد إضافي';
    verdictLabelEn = 'Watch Setup — Awaiting Additional Confirmation';
  }

  return {
    h4MacroTrend,
    h1StructureTrend,
    timeframeConflict,
    conflictReasonAr,
    conflictReasonEn,
    qualityScore,
    verdict,
    verdictLabelAr,
    verdictLabelEn,
    reasonsAr,
    reasonsEn,
    disclaimerAr,
    disclaimerEn,
  };
}
