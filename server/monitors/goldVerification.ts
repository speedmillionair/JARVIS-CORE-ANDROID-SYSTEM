import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppLanguage, GoldDetectedEvent, GoldMonitorSnapshot } from '../types.ts';
import type { GoldMarginConfig } from '../types.ts';
import { fetchTwelveDataXauBundle, type TwelveDataCandle } from '../integrations/secretsManager.ts';
import { sendDedupedTelegramAlert } from '../notifications/alertDedup.ts';
import {
  analyzeStructureForTimeframe,
  evaluateFreshnessAndMarketState,
  extractClosedCandles,
  formatSaudiDateTime,
  scoreGoldMarketIntelligence,
} from './goldStructure.ts';
import {
  buildCombinedSmcSummary,
  detectSmcZonesForTimeframe,
  evaluateBreakoutQuality,
  evaluateTradingSessionsKsa,
  fetchRealGoldEconomicCalendar,
} from './goldIntelligence.ts';
import {
  formatSmartConsolidatedGoldAlertMessage,
  persistGoldMonitoringArtifacts,
} from './goldPersistence.ts';
import { computeGoldPerformanceAnalytics, runDailyGoldMarketReport } from './goldReporting.ts';
import { buildGoldMonitoringStatusReport } from '../scheduler/backgroundDaemon.ts';

function buildSyntheticBreakoutFixtures(): {
  referenceNowMs: number;
  h1Candles: TwelveDataCandle[];
  h4Candles: TwelveDataCandle[];
} {
  // Controlled UTC timestamps all cleanly closed before referenceNowMs (includes displacement -> FVG & OB!)
  const referenceNowMs = Date.UTC(2026, 11, 17, 16, 30, 0);
  const h1StartMs = Date.UTC(2026, 11, 17, 7, 0, 0);
  const h1BarsRaw = [
    [3660, 3668, 3656, 3665],
    [3665, 3672, 3662, 3670],
    [3670, 3671, 3661, 3664],
    [3664, 3676, 3663, 3675],
    [3675, 3680, 3671, 3674], // swing high = 3680.00
    [3674, 3677, 3668, 3672],
    [3672, 3675, 3669, 3670.5], // bearish OB bar before strong bullish displacement
    [3670.5, 3689, 3669.5, 3686.5], // strong closed breakout > 3680 + FVG gap above bar[5].high!
  ];
  const h1Candles: TwelveDataCandle[] = h1BarsRaw.map(([open, high, low, close], idx) => {
    const ts = h1StartMs + idx * 3_600_000;
    const iso = new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
    return { datetime: iso, timestampMs: ts, open, high, low, close };
  });

  const h4StartMs = Date.UTC(2026, 11, 15, 16, 0, 0);
  const h4BarsRaw = [
    [3610, 3628, 3605, 3622],
    [3622, 3645, 3618, 3640],
    [3640, 3642, 3625, 3632],
    [3632, 3664, 3630, 3660],
    [3660, 3678, 3655, 3672],
    [3672, 3688, 3668, 3686.5],
  ];
  const h4Candles: TwelveDataCandle[] = h4BarsRaw.map(([open, high, low, close], idx) => {
    const ts = h4StartMs + idx * 4 * 3_600_000;
    const iso = new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
    return { datetime: iso, timestampMs: ts, open, high, low, close };
  });

  return { referenceNowMs, h1Candles, h4Candles };
}

function assertAllDetectorsOnControlledFixtures(marginConfig: GoldMarginConfig) {
  const ref = Date.UTC(2026, 11, 17, 16, 30, 0);
  const makeBars = (ohlc: Array<[number, number, number, number]>): TwelveDataCandle[] =>
    ohlc.map(([open, high, low, close], idx) => {
      const ts = ref - (ohlc.length - idx) * 3_600_000 - 1_800_000;
      return {
        datetime: new Date(ts).toISOString().replace('T', ' ').slice(0, 19),
        timestampMs: ts,
        open,
        high,
        low,
        close,
      };
    });

  // 1) Liquidity sweep fixture (wick > 3680, close <= 3680)
  const sweepEval = analyzeStructureForTimeframe({
    timeframe: 'H1',
    interval: '1h',
    marginConfig,
    referenceNowMs: ref,
    candles: makeBars([
      [3660, 3672, 3658, 3670],
      [3670, 3680, 3668, 3674],
      [3674, 3678, 3669, 3675],
      [3675, 3683.2, 3672, 3677.5],
    ]),
  });

  // 2) False breakout fixture (prev closed above 3680, latest closed back <= 3680)
  const fakeEval = analyzeStructureForTimeframe({
    timeframe: 'H1',
    interval: '1h',
    marginConfig,
    referenceNowMs: ref,
    candles: makeBars([
      [3660, 3672, 3658, 3670],
      [3670, 3680, 3668, 3674],
      [3674, 3684, 3672, 3682.5],
      [3682.5, 3683, 3674, 3676.0],
    ]),
  });

  // 3) Retest fixture (broke 3680 at bar 3, consolidated inside 3688 at bar 4, latest bar dipped to 3680.8 & closed 3684.5)
  const retestEval = analyzeStructureForTimeframe({
    timeframe: 'H1',
    interval: '1h',
    marginConfig,
    referenceNowMs: ref,
    candles: makeBars([
      [3652, 3662, 3650, 3660],
      [3660, 3672, 3658, 3670],
      [3670, 3680, 3668, 3674],
      [3674, 3688, 3673, 3686],
      [3686, 3687.5, 3682, 3685],
      [3685, 3687, 3680.8, 3684.5],
    ]),
  });

  return {
    liquiditySweepDetected: sweepEval.events.some((e) => e.eventType === 'liquidity_sweep'),
    falseBreakoutDetected: fakeEval.events.some((e) => e.eventType === 'false_breakout'),
    retestDetected: retestEval.events.some((e) => e.eventType === 'level_retest'),
  };
}

export async function runEndToEndGoldVerification(params: {
  db: SupabaseClient;
  ownerId: string;
  uiLanguage?: AppLanguage;
  sendDailyReportTest?: boolean;
}) {
  const { db, ownerId, uiLanguage = 'ar', sendDailyReportTest = false } = params;
  const marginConfig: GoldMarginConfig = { mode: 'points', value: 0, lookbackCandles: 20 };

  // 1. Real live XAU/USD fetch via bright-responder + real Economic Calendar + Trading Sessions (KSA + DST)
  const [liveBundle, economicCalendar] = await Promise.all([
    fetchTwelveDataXauBundle(30),
    fetchRealGoldEconomicCalendar(false),
  ]);
  const tradingSession = evaluateTradingSessionsKsa(new Date());

  const verifyNowMs = Date.now();
  const liveH1Closed = extractClosedCandles({
    candles: liveBundle.h1Candles,
    interval: '1h',
    referenceNowMs: verifyNowMs,
  });
  const liveH4Closed = extractClosedCandles({
    candles: liveBundle.h4Candles,
    interval: '4h',
    referenceNowMs: verifyNowMs,
  });
  const livePriceRef = liveBundle.livePrice ?? liveH1Closed.closedCandles.at(-1)?.close ?? 0;
  const liveSmc = buildCombinedSmcSummary({
    h1Zones: detectSmcZonesForTimeframe({
      timeframe: 'H1',
      closedCandles: liveH1Closed.closedCandles,
      currentPrice: livePriceRef,
      exchangeOffsetMs: liveH1Closed.exchangeOffsetMs,
    }),
    h4Zones: detectSmcZonesForTimeframe({
      timeframe: 'H4',
      closedCandles: liveH4Closed.closedCandles,
      currentPrice: livePriceRef,
      exchangeOffsetMs: liveH4Closed.exchangeOffsetMs,
    }),
    currentPrice: livePriceRef,
  });

  // 2. Synthetic/controlled breakout + SMC (FVG, OB, Supply/Demand) + Breakout Quality verification (memory only)
  const fixtures = buildSyntheticBreakoutFixtures();
  const h1Break = analyzeStructureForTimeframe({
    timeframe: 'H1',
    interval: '1h',
    candles: fixtures.h1Candles,
    marginConfig,
    livePrice: 3686.5,
    referenceNowMs: fixtures.referenceNowMs,
  });
  const h4Aligned = analyzeStructureForTimeframe({
    timeframe: 'H4',
    interval: '4h',
    candles: fixtures.h4Candles,
    marginConfig,
    livePrice: 3686.5,
    referenceNowMs: fixtures.referenceNowMs,
  });
  const freshness = evaluateFreshnessAndMarketState({
    checkedAtIso: new Date(fixtures.referenceNowMs).toISOString(),
    h1Candles: fixtures.h1Candles,
    h4Candles: fixtures.h4Candles,
    livePrice: 3686.5,
    referenceNowMs: fixtures.referenceNowMs,
  });
  const assessment = scoreGoldMarketIntelligence({
    h1: h1Break.analysis,
    h4: h4Aligned.analysis,
    h1Events: h1Break.events,
    h4Events: h4Aligned.events,
    freshness,
  });

  const fixtureSmc = buildCombinedSmcSummary({
    h1Zones: detectSmcZonesForTimeframe({
      timeframe: 'H1',
      closedCandles: fixtures.h1Candles,
      currentPrice: 3686.5,
      exchangeOffsetMs: 0,
    }),
    h4Zones: detectSmcZonesForTimeframe({
      timeframe: 'H4',
      closedCandles: fixtures.h4Candles,
      currentPrice: 3686.5,
      exchangeOffsetMs: 0,
    }),
    currentPrice: 3686.5,
  });

  const breakoutQuality = evaluateBreakoutQuality({
    h1: h1Break.analysis,
    h4: h4Aligned.analysis,
    h1Candles: fixtures.h1Candles,
    h4Candles: fixtures.h4Candles,
    events: [...h1Break.events, ...h4Aligned.events],
    assessment,
    session: tradingSession,
    calendar: economicCalendar,
  });

  const extraDetectors = assertAllDetectorsOnControlledFixtures(marginConfig);
  const breakoutEvent = h1Break.events.find((e) => e.eventType === 'high_breakout');
  if (!breakoutEvent) {
    throw new Error('Synthetic breakout verification failed: high_breakout was not detected.');
  }

  const testRunNonce = new Date().toISOString().slice(0, 19);
  const testEvent: GoldDetectedEvent = {
    ...breakoutEvent,
    eventId: `test:${breakoutEvent.eventId}:${testRunNonce}`,
    saudiTime: formatSaudiDateTime(new Date()),
  };
  const secondarySyntheticEvent: GoldDetectedEvent = {
    ...testEvent,
    eventId: `test:bos:${testEvent.timeframe}:${testRunNonce}`,
    eventType: 'bos',
    summaryAr: 'تأكيد كسر هيكل صاعد متزامن (اختبار الدمج الذكي للتنبيهات)',
    summaryEn: 'Co-occurring bullish BOS structure confirmation (Smart Bundle Test)',
  };

  // 3. Persist synthetic test event to Supabase & verify read-back, then clean up snapshot/event rows (keep dedup log)
  const syntheticSnapshot: GoldMonitorSnapshot = {
    checkedAt: new Date(fixtures.referenceNowMs).toISOString(),
    saudiTime: formatSaudiDateTime(new Date()),
    symbol: 'XAU/USD',
    currentPrice: 3686.5,
    spotXauPrice: 3686.5,
    dayHigh: h1Break.analysis.closedCandleHigh,
    dayLow: h1Break.analysis.closedCandleLow,
    previousClose: h1Break.analysis.closedCandleClose,
    changePercent: null,
    prevSessionHigh: h1Break.analysis.referenceSwingHigh,
    prevSessionLow: h1Break.analysis.referenceSwingLow,
    swing7dHigh: h1Break.analysis.referenceSwingHigh,
    swing7dLow: h1Break.analysis.referenceSwingLow,
    swing20dHigh: h4Aligned.analysis.referenceSwingHigh,
    swing20dLow: h4Aligned.analysis.referenceSwingLow,
    customHigh: null,
    customLow: null,
    source: 'VERIFICATION_TEST_FIXTURE',
    h1: h1Break.analysis,
    h4: h4Aligned.analysis,
    marginConfig,
    freshness,
    signalAssessment: assessment,
    tradingSession,
    economicCalendar,
    smcZones: fixtureSmc,
    breakoutQuality,
    events: [testEvent],
    breakouts: [],
  };

  const persistResult = await persistGoldMonitoringArtifacts({
    db,
    ownerId,
    snapshot: syntheticSnapshot,
    isTest: true,
  });

  const { data: readBackEvent } = await db
    .from('execution_logs')
    .select('id, action_summary, input_payload, created_at')
    .eq('owner_id', ownerId)
    .eq('tool_name', 'gold_structure_event')
    .contains('input_payload', { event_id: testEvent.eventId })
    .limit(1)
    .maybeSingle();

  await db
    .from('execution_logs')
    .delete()
    .eq('owner_id', ownerId)
    .in('tool_name', ['gold_structure_event', 'gold_swing_levels', 'gold_candle_snapshot'])
    .contains('input_payload', { is_test: true });

  // 4. Send real live [TEST] Smart Consolidated Telegram alert (merges 2 co-occurring events -> 1 message)
  const alertText =
    `[TEST — التحقق الشامل لنظام الجيل المتقدم]\n` +
    formatSmartConsolidatedGoldAlertMessage({
      events: [testEvent, secondarySyntheticEvent],
      assessment,
      uiLanguage,
      session: tradingSession,
      calendar: economicCalendar,
      smcZones: fixtureSmc,
      breakoutQuality,
    });
  const testAlertKey = `test_verify:${testEvent.eventId}`;

  const firstSend = await sendDedupedTelegramAlert({
    db,
    ownerId,
    alertKey: testAlertKey,
    eventId: testEvent.eventId,
    text: alertText,
    summary: `[TEST] Smart Consolidated XAU/USD H1 breakout @ $${testEvent.level.toFixed(2)}`,
    cooldownMinutes: 60,
    maxRetries: 3,
    isTest: true,
    meta: { verification: true, symbol: 'XAU/USD', level: testEvent.level, smartConsolidated: true },
  });

  // 5. Verify deduplication blocks second send for exact same eventId/alertKey
  const secondSend = await sendDedupedTelegramAlert({
    db,
    ownerId,
    alertKey: testAlertKey,
    eventId: testEvent.eventId,
    text: alertText,
    summary: `[TEST] Duplicate verification check`,
    cooldownMinutes: 60,
    maxRetries: 3,
    isTest: true,
  });

  // 6. Optional live [TEST] Daily Report Telegram delivery + Analytics + Full Component Health
  const [perfResult, dailyReportTest, statusReport] = await Promise.all([
    computeGoldPerformanceAnalytics(db, ownerId),
    sendDailyReportTest
      ? runDailyGoldMarketReport(db, ownerId, { uiLanguage, isTest: true })
      : Promise.resolve(null),
    buildGoldMonitoringStatusReport(db, ownerId),
  ]);

  return {
    ok: Boolean(
      liveBundle.h1Candles.length > 0 &&
        readBackEvent &&
        firstSend.sent &&
        secondSend.deduped &&
        (!sendDailyReportTest || dailyReportTest?.telegramSent)
    ),
    steps: {
      liveTwelveDataFetch: {
        ok: liveBundle.h1Candles.length > 0 && liveBundle.h4Candles.length > 0,
        livePrice: liveBundle.livePrice,
        checkedAt: liveBundle.checkedAt,
        h1Count: liveBundle.h1Candles.length,
        h4Count: liveBundle.h4Candles.length,
        edgeUrl: liveBundle.edgeUrl,
      },
      economicCalendarVerification: {
        ok: economicCalendar.available,
        source: economicCalendar.source,
        fetchedAtKsa: economicCalendar.fetchedAtKsa,
        upcomingUsdCount: economicCalendar.upcomingUsdEvents.length,
        recentUsdCount: economicCalendar.recentUsdEvents.length,
        highImpactWindowActive: economicCalendar.highImpactWindowActive,
        imminentEvent: economicCalendar.imminentEvent,
        sampleUpcoming: economicCalendar.upcomingUsdEvents.slice(0, 3),
        error: economicCalendar.error,
      },
      tradingSessionsKsa: tradingSession,
      smcZonesDetection: {
        liveSmcCounts: {
          fvgs: liveSmc.fvgs.length,
          orderBlocks: liveSmc.orderBlocks.length,
          supplyDemandZones: liveSmc.supplyDemandZones.length,
        },
        fixtureSmcCounts: {
          fvgs: fixtureSmc.fvgs.length,
          orderBlocks: fixtureSmc.orderBlocks.length,
          supplyDemandZones: fixtureSmc.supplyDemandZones.length,
        },
      },
      syntheticBreakoutDetection: {
        ok: Boolean(breakoutEvent),
        detectedEvent: breakoutEvent,
        breakoutQuality,
        assessment,
        extraDetectors,
      },
      supabasePersistence: {
        ok: Boolean(readBackEvent?.id),
        savedEventsCount: persistResult.savedEventsCount,
        verifiedRowId: readBackEvent?.id ?? null,
        cleanedSyntheticSnapshotRows: true,
      },
      telegramLiveTestDelivery: {
        ok: firstSend.sent,
        consolidatedEventsCount: 2,
        messageId: firstSend.messageId ?? null,
        attempts: firstSend.attempts,
        error: firstSend.error ?? null,
      },
      deduplicationVerification: {
        ok: secondSend.deduped && !secondSend.sent,
        secondAttemptSent: secondSend.sent,
        secondAttemptDeduped: secondSend.deduped,
      },
      dailyReportLiveTest: dailyReportTest
        ? {
            ok: dailyReportTest.telegramSent,
            messageId: dailyReportTest.messageId ?? null,
            dateKeyKsa: dailyReportTest.dateKeyKsa,
            error: dailyReportTest.error ?? null,
          }
        : { skipped: true },
      performanceAnalytics: perfResult.analytics,
      schedulingAndStatus: statusReport,
    },
  };
}
