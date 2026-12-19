import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AppLanguage,
  GoldBreakoutEvent,
  GoldComponentHealth,
  GoldDetectedEvent,
  GoldMarginConfig,
  GoldMonitorSnapshot,
  GoldTimeframeAnalysis,
} from '../types.ts';
import {
  fetchTwelveDataXauBundle,
  getGoldMarginConfig,
  type TwelveDataCandle,
} from '../integrations/secretsManager.ts';
import { isTelegramConfigured } from '../integrations/telegram.ts';
import { sendDedupedTelegramAlert } from '../notifications/alertDedup.ts';
import {
  analyzeStructureForTimeframe,
  evaluateFreshnessAndMarketState,
  extractClosedCandles,
  formatSaudiDateTime,
  roundGoldPrice,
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
  recordWatchdogHealth,
} from './goldPersistence.ts';

export interface GoldMonitorRunResult {
  snapshot: GoldMonitorSnapshot;
  breakouts: Array<{
    direction: 'high_breakout' | 'low_breakdown';
    eventType: GoldDetectedEvent['eventType'];
    timeframe: 'H1' | 'H4';
    level: number;
    currentPrice: number;
    closedPrice: number;
    marginUsed: number;
    alertKey: string;
    eventId: string;
    telegramSent: boolean;
    deduped: boolean;
  }>;
  alertDeliveries: Array<{
    eventId: string;
    eventType: GoldDetectedEvent['eventType'];
    timeframe: 'H1' | 'H4';
    level: number;
    sent: boolean;
    deduped: boolean;
    attempts: number;
    messageId?: number;
    error?: string;
  }>;
  persisted: {
    savedEventsCount: number;
    evaluatedOutcomesCount: number;
    followUpAlertsSent: number;
  };
}

export function isGoldMonitorJob(job: { name?: string; prompt_instruction?: string }): boolean {
  const prompt = (job.prompt_instruction ?? '').trim();
  if (prompt.includes('[MODE:GOLD_MONITOR]')) {
    return true;
  }

  const combined = `${job.name ?? ''} ${prompt}`.toLowerCase();
  const hasGoldKeyword =
    combined.includes('الذهب') ||
    combined.includes('ذهب') ||
    combined.includes('xau') ||
    /\bgold\b/.test(combined);

  const hasMonitorKeyword =
    combined.includes('سعر') ||
    combined.includes('أسعار') ||
    combined.includes('اسعار') ||
    combined.includes('قمم') ||
    combined.includes('قيعان') ||
    combined.includes('قمة') ||
    combined.includes('قاع') ||
    combined.includes('كسر') ||
    combined.includes('اختراق') ||
    combined.includes('مراقبة') ||
    combined.includes('مستويات') ||
    combined.includes('h1') ||
    combined.includes('h4') ||
    combined.includes('breakout') ||
    combined.includes('sweep') ||
    combined.includes('support') ||
    combined.includes('resistance') ||
    combined.includes('high') ||
    combined.includes('low') ||
    combined.includes('monitor');

  return hasGoldKeyword && hasMonitorKeyword;
}

export function parseCustomGoldLevels(promptInstruction: string): {
  customHigh: number | null;
  customLow: number | null;
} {
  let customHigh: number | null = null;
  let customLow: number | null = null;

  const highMatch = promptInstruction.match(
    /(?:resistance|high|max|target_high|قمة|مقاومة|اختراق)\s*[:=]\s*(\d{3,5}(?:\.\d+)?)/i
  );
  if (highMatch) {
    const val = Number(highMatch[1]);
    if (Number.isFinite(val) && val > 500 && val < 25000) {
      customHigh = val;
    }
  }

  const lowMatch = promptInstruction.match(
    /(?:support|low|min|target_low|قاع|دعم|كسر)\s*[:=]\s*(\d{3,5}(?:\.\d+)?)/i
  );
  if (lowMatch) {
    const val = Number(lowMatch[1]);
    if (Number.isFinite(val) && val > 500 && val < 25000) {
      customLow = val;
    }
  }

  return { customHigh, customLow };
}

export function analyzeGoldTimeframeCandles(params: {
  timeframe: 'H1' | 'H4';
  interval: '1h' | '4h';
  candles: TwelveDataCandle[];
  marginConfig: GoldMarginConfig;
  livePrice?: number | null;
  referenceNowMs?: number;
}): {
  analysis: GoldTimeframeAnalysis;
  latestPrice: number;
} {
  const { analysis, latestPrice } = analyzeStructureForTimeframe(params);
  return { analysis, latestPrice };
}

function formatTimeframeLine(tf: GoldTimeframeAnalysis, uiLanguage: AppLanguage): string {
  const statusAr =
    tf.status === 'confirmed_breakout'
      ? tf.direction === 'bullish_breakout'
        ? 'كسر قمة مؤكد (إغلاق شمعة)'
        : 'كسر قاع مؤكد (إغلاق شمعة)'
      : tf.status === 'liquidity_sweep'
        ? tf.direction === 'bullish_sweep'
          ? 'Liquidity Sweep أعلى القمة (اختراق ذيل دون إغلاق)'
          : 'Liquidity Sweep أدنى القاع (اختراق ذيل دون إغلاق)'
        : 'داخل النطاق (لا يوجد كسر مؤكد)';

  const statusEn =
    tf.status === 'confirmed_breakout'
      ? tf.direction === 'bullish_breakout'
        ? 'Confirmed High Breakout (Candle Close)'
        : 'Confirmed Low Breakdown (Candle Close)'
      : tf.status === 'liquidity_sweep'
        ? tf.direction === 'bullish_sweep'
          ? 'Liquidity Sweep Above High (Wick only)'
          : 'Liquidity Sweep Below Low (Wick only)'
        : 'Inside Range (No Confirmed Breakout)';

  if (uiLanguage === 'ar') {
    return [
      `• [${tf.timeframe}] الحالة: ${statusAr} · الاتجاه: ${tf.trend ?? '—'}`,
      `  القمة المرجعية: $${tf.referenceSwingHigh?.toFixed(2) ?? '—'} · القاع المرجعي: $${tf.referenceSwingLow?.toFixed(2) ?? '—'}`,
      `  سعر الإغلاق (${tf.closedCandleSaudiTime ?? tf.closedCandleTimestamp ?? 'KSA'}): $${tf.closedCandleClose?.toFixed(2) ?? '—'}`,
    ].join('\n');
  }

  return [
    `• [${tf.timeframe}] Status: ${statusEn} · Trend: ${tf.trend ?? '—'}`,
    `  Swing High: $${tf.referenceSwingHigh?.toFixed(2) ?? '—'} · Swing Low: $${tf.referenceSwingLow?.toFixed(2) ?? '—'}`,
    `  Close (${tf.closedCandleSaudiTime ?? tf.closedCandleTimestamp ?? 'KSA'}): $${tf.closedCandleClose?.toFixed(2) ?? '—'}`,
  ].join('\n');
}

function buildComponentsHealth(params: {
  twelveDataOk: boolean;
  twelveDataDetail: string | null;
  cronConfigured: boolean;
}): GoldComponentHealth {
  return {
    twelveData: {
      status: params.twelveDataOk ? 'connected' : 'failed',
      detail: params.twelveDataDetail,
    },
    supabase: { status: 'ready', detail: 'Connected' },
    telegram: {
      status: isTelegramConfigured() ? 'ready' : 'not_configured',
      detail: isTelegramConfigured() ? 'Configured' : 'Missing token/chat_id',
    },
    cron: {
      status: params.cronConfigured ? 'ready' : 'not_configured',
      detail: params.cronConfigured ? 'CRON_WEBHOOK_SECRET active' : 'CRON_WEBHOOK_SECRET missing',
    },
  };
}

export async function runProgrammaticGoldMonitor(params: {
  db: SupabaseClient;
  ownerId: string;
  uiLanguage: AppLanguage;
  timezone: string;
  promptInstruction?: string;
  notifyOnBreakout?: boolean;
  notifyOnNoBreakout?: boolean;
}): Promise<GoldMonitorRunResult> {
  const {
    db,
    ownerId,
    uiLanguage,
    promptInstruction = '',
    notifyOnBreakout = true,
    notifyOnNoBreakout = false,
  } = params;

  const { customHigh, customLow } = parseCustomGoldLevels(promptInstruction);
  const marginConfig = await getGoldMarginConfig(db, ownerId);
  const outputSize = Math.max(marginConfig.lookbackCandles + 6, 30);
  const cronConfigured = Boolean(process.env.CRON_WEBHOOK_SECRET?.trim());

  let bundle: Awaited<ReturnType<typeof fetchTwelveDataXauBundle>>;
  try {
    bundle = await fetchTwelveDataXauBundle(outputSize);
  } catch (fetchErr) {
    const errMsg = fetchErr instanceof Error ? fetchErr.message : 'Twelve Data feed unreachable.';
    await recordWatchdogHealth({
      db,
      ownerId,
      uiLanguage,
      healthy: false,
      issueCode: 'twelvedata_fetch_failed',
      reason: errMsg,
      componentsHealth: buildComponentsHealth({
        twelveDataOk: false,
        twelveDataDetail: errMsg,
        cronConfigured,
      }),
    });
    throw fetchErr;
  }

  const nowIso = bundle.checkedAt ?? new Date().toISOString();
  const nowDate = new Date();

  // Parallel read: prior H1 timestamp check + real Economic Calendar feed
  let lastObservedH1Timestamp: string | null = null;
  let lastObservedH1AtMs: number | null = null;
  const [, economicCalendar] = await Promise.all([
    Promise.resolve(
      db
        .from('execution_logs')
        .select('output_payload, created_at')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'gold_candle_snapshot')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data: prevSnap }) => {
          const prevFresh = (prevSnap?.output_payload as Record<string, unknown> | undefined)?.freshness as
            | { latestH1ClosedUtc?: string | null }
            | undefined;
          if (prevFresh?.latestH1ClosedUtc) {
            lastObservedH1Timestamp = prevFresh.latestH1ClosedUtc;
            lastObservedH1AtMs = Date.parse(String(prevSnap?.created_at ?? ''));
          }
        })
    ).catch(() => undefined),
    fetchRealGoldEconomicCalendar(false, nowDate.getTime()),
  ]);

  const h1Eval = analyzeStructureForTimeframe({
    timeframe: 'H1',
    interval: '1h',
    candles: bundle.h1Candles,
    marginConfig,
    livePrice: bundle.livePrice,
  });
  const h4Eval = analyzeStructureForTimeframe({
    timeframe: 'H4',
    interval: '4h',
    candles: bundle.h4Candles,
    marginConfig,
    livePrice: bundle.livePrice,
  });

  const freshness = evaluateFreshnessAndMarketState({
    checkedAtIso: nowIso,
    h1Candles: bundle.h1Candles,
    h4Candles: bundle.h4Candles,
    livePrice: bundle.livePrice,
    lastObservedH1Timestamp,
    lastObservedH1AtMs,
  });

  const currentPrice =
    bundle.livePrice !== null
      ? roundGoldPrice(bundle.livePrice)
      : h1Eval.latestPrice || h4Eval.latestPrice;

  // SMC Zones (FVG, Order Blocks, Supply & Demand) on Closed Candles Only
  const h1ClosedExtract = extractClosedCandles({
    candles: bundle.h1Candles,
    interval: '1h',
    referenceNowMs: nowDate.getTime(),
  });
  const h4ClosedExtract = extractClosedCandles({
    candles: bundle.h4Candles,
    interval: '4h',
    referenceNowMs: nowDate.getTime(),
  });
  const h1Smc = detectSmcZonesForTimeframe({
    timeframe: 'H1',
    closedCandles: h1ClosedExtract.closedCandles,
    currentPrice,
    exchangeOffsetMs: h1ClosedExtract.exchangeOffsetMs,
  });
  const h4Smc = detectSmcZonesForTimeframe({
    timeframe: 'H4',
    closedCandles: h4ClosedExtract.closedCandles,
    currentPrice,
    exchangeOffsetMs: h4ClosedExtract.exchangeOffsetMs,
  });
  const smcZones = buildCombinedSmcSummary({ h1Zones: h1Smc, h4Zones: h4Smc, currentPrice });

  const h1: GoldTimeframeAnalysis = {
    ...h1Eval.analysis,
    fvgs: h1Smc.fvgs,
    orderBlocks: h1Smc.orderBlocks,
    supplyDemandZones: h1Smc.supplyDemandZones,
  };
  const h4: GoldTimeframeAnalysis = {
    ...h4Eval.analysis,
    fvgs: h4Smc.fvgs,
    orderBlocks: h4Smc.orderBlocks,
    supplyDemandZones: h4Smc.supplyDemandZones,
  };

  const allEvents = [...h1Eval.events, ...h4Eval.events];
  const tradingSession = evaluateTradingSessionsKsa(nowDate);

  const signalAssessment = scoreGoldMarketIntelligence({
    h1,
    h4,
    h1Events: h1Eval.events,
    h4Events: h4Eval.events,
    freshness,
  });

  const breakoutQuality = evaluateBreakoutQuality({
    h1,
    h4,
    h1Candles: h1ClosedExtract.closedCandles,
    h4Candles: h4ClosedExtract.closedCandles,
    events: allEvents,
    assessment: signalAssessment,
    session: tradingSession,
    calendar: economicCalendar,
  });

  // Watchdog outage & recovery check (Twelve Data + Supabase + Telegram + Cron)
  await recordWatchdogHealth({
    db,
    ownerId,
    uiLanguage,
    healthy: freshness.isFresh,
    issueCode: freshness.isFresh ? null : 'stale_candle_data',
    reason: freshness.staleReason,
    componentsHealth: buildComponentsHealth({
      twelveDataOk: freshness.isFresh,
      twelveDataDetail: freshness.staleReason ?? 'Fresh H1/H4 feed',
      cronConfigured,
    }),
  });

  const snapshotBreakouts: GoldBreakoutEvent[] = [];
  const breakoutResults: GoldMonitorRunResult['breakouts'] = [];
  const alertDeliveries: GoldMonitorRunResult['alertDeliveries'] = [];

  for (const ev of allEvents) {
    if (ev.eventType === 'high_breakout' || ev.eventType === 'low_breakdown') {
      snapshotBreakouts.push({
        direction: ev.eventType,
        eventType: 'confirmed_breakout',
        timeframe: ev.timeframe,
        level: ev.level,
        currentPrice,
        closedPrice: ev.closePrice,
        marginUsed: ev.timeframe === 'H1' ? h1.appliedMarginUsd : h4.appliedMarginUsd,
      });
    }
  }

  // Smart Alerts: filter to authorized, non-previously-sent events and consolidate per timeframe/cycle
  // so co-occurring signals (e.g., Sweep + False Breakout on the same bar) merge into ONE clean Telegram alert!
  if (freshness.isFresh && notifyOnBreakout) {
    const authorizedEvents = allEvents.filter((ev) => ev.alertAuthorized);
    const unsentEvents: GoldDetectedEvent[] = [];

    for (const ev of authorizedEvents) {
      const alertKey = `xau:${ev.timeframe}:${ev.eventType}:${ev.level.toFixed(2)}:${ev.candleTimestamp}`;
      const { data: priorSent } = await db
        .from('execution_logs')
        .select('id')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'telegram_alert_dedup')
        .eq('status', 'success')
        .or(`input_payload->>event_id.eq.${ev.eventId},input_payload->>alert_key.eq.${alertKey}`)
        .limit(1)
        .maybeSingle();

      if (!priorSent) {
        unsentEvents.push(ev);
      } else {
        alertDeliveries.push({
          eventId: ev.eventId,
          eventType: ev.eventType,
          timeframe: ev.timeframe,
          level: ev.level,
          sent: false,
          deduped: true,
          attempts: 0,
        });
      }
    }

    if (unsentEvents.length > 0) {
      const bundleMsg = formatSmartConsolidatedGoldAlertMessage({
        events: unsentEvents,
        assessment: signalAssessment,
        uiLanguage,
        session: tradingSession,
        calendar: economicCalendar,
        smcZones,
        breakoutQuality,
      });

      const primaryEv = unsentEvents[0];
      const bundleAlertKey =
        unsentEvents.length === 1
          ? `xau:${primaryEv.timeframe}:${primaryEv.eventType}:${primaryEv.level.toFixed(2)}:${primaryEv.candleTimestamp}`
          : `xau:bundle:${unsentEvents.map((e) => e.eventId.split(':').slice(-1)[0]).join('+')}`;

      const delivery = await sendDedupedTelegramAlert({
        db,
        ownerId,
        alertKey: bundleAlertKey,
        eventId: primaryEv.eventId,
        text: bundleMsg,
        summary:
          unsentEvents.length === 1
            ? `XAU/USD [${primaryEv.timeframe}] ${primaryEv.eventType} @ $${primaryEv.level.toFixed(2)} (Close $${primaryEv.closePrice.toFixed(2)})`
            : `Smart Bundle (${unsentEvents.length} events): ${unsentEvents.map((e) => `[${e.timeframe}] ${e.eventType}`).join(' + ')}`,
        cooldownMinutes: unsentEvents.every((e) => e.eventType === 'approaching_level') ? 120 : 43_200,
        maxRetries: 3,
        meta: {
          consolidatedCount: unsentEvents.length,
          bundledEventIds: unsentEvents.map((e) => e.eventId),
          symbol: 'XAU/USD',
          currentPrice,
          qualityScore: signalAssessment.qualityScore,
          breakoutQualityScore: breakoutQuality.score,
          session: tradingSession.primarySessionLabelEn,
        },
      });

      // Record individual dedup markers for secondary bundled events when delivery succeeded
      // so none of them can fire individually on subsequent ticks
      if (delivery.sent && unsentEvents.length > 1) {
        for (const extraEv of unsentEvents.slice(1)) {
          const extraKey = `xau:${extraEv.timeframe}:${extraEv.eventType}:${extraEv.level.toFixed(2)}:${extraEv.candleTimestamp}`;
          await db.from('execution_logs').insert({
            owner_id: ownerId,
            tool_name: 'telegram_alert_dedup',
            action_summary: `[Bundled in Smart Alert] [${extraEv.timeframe}] ${extraEv.eventType} @ $${extraEv.level.toFixed(2)}`,
            status: 'success',
            input_payload: {
              alert_key: extraKey,
              event_id: extraEv.eventId,
              bundled_with: primaryEv.eventId,
              is_test: false,
            },
            output_payload: {
              telegram_ok: true,
              message_id: delivery.messageId ?? null,
              bundled: true,
            },
          });
        }
      }

      for (const ev of unsentEvents) {
        const alertKey = `xau:${ev.timeframe}:${ev.eventType}:${ev.level.toFixed(2)}:${ev.candleTimestamp}`;
        alertDeliveries.push({
          eventId: ev.eventId,
          eventType: ev.eventType,
          timeframe: ev.timeframe,
          level: ev.level,
          sent: delivery.sent,
          deduped: delivery.deduped,
          attempts: delivery.attempts,
          messageId: delivery.messageId,
          error: delivery.error,
        });

        if (ev.eventType === 'high_breakout' || ev.eventType === 'low_breakdown') {
          breakoutResults.push({
            direction: ev.eventType,
            eventType: ev.eventType,
            timeframe: ev.timeframe,
            level: ev.level,
            currentPrice,
            closedPrice: ev.closePrice,
            marginUsed: ev.timeframe === 'H1' ? h1.appliedMarginUsd : h4.appliedMarginUsd,
            alertKey,
            eventId: ev.eventId,
            telegramSent: delivery.sent,
            deduped: delivery.deduped,
          });
        }
      }
    }

    // Pre-news USD High-Impact alert (15–60 min before release, deduped per event)
    if (
      economicCalendar.highImpactWindowActive &&
      economicCalendar.imminentEvent &&
      economicCalendar.imminentEvent.minutesFromNow > 0 &&
      economicCalendar.imminentEvent.minutesFromNow <= 60
    ) {
      const evNews = economicCalendar.imminentEvent;
      const newsMsg =
        uiLanguage === 'ar'
          ? [
              `📰 تنبيه خبر اقتصادي مهم (USD / الذهب)`,
              `• الحدث: ${evNews.title} (${evNews.impact})`,
              `• المتبقي: ${evNews.minutesFromNow} دقيقة (${evNews.eventTimeKsa})`,
              `• التوقعات: ${evNews.forecast ?? '—'} | السابق: ${evNews.previous ?? '—'}`,
              `• المصدر: ${evNews.source}`,
              `• ملاحظة: يُنصح بالحذر من تقلبات XAU/USD وقت صدور الخبر.`,
            ].join('\n')
          : [
              `📰 High-Impact USD Economic News Alert`,
              `• Event: ${evNews.title} (${evNews.impact})`,
              `• In: ${evNews.minutesFromNow}m (${evNews.eventTimeKsa})`,
              `• Forecast: ${evNews.forecast ?? '—'} | Previous: ${evNews.previous ?? '—'}`,
              `• Source: ${evNews.source}`,
            ].join('\n');

      await sendDedupedTelegramAlert({
        db,
        ownerId,
        alertKey: `econ_news:${evNews.id}`,
        eventId: `econ_news:${evNews.id}`,
        text: newsMsg,
        summary: `USD High-Impact News: ${evNews.title} (${evNews.eventTimeKsa})`,
        cooldownMinutes: 720,
        maxRetries: 3,
      });
    }
  }

  const snapshot: GoldMonitorSnapshot = {
    checkedAt: nowIso,
    saudiTime: formatSaudiDateTime(nowIso),
    symbol: 'XAU/USD',
    currentPrice,
    spotXauPrice: currentPrice,
    dayHigh: h1.closedCandleHigh,
    dayLow: h1.closedCandleLow,
    previousClose: h1.closedCandleClose,
    changePercent: null,
    prevSessionHigh: h1.referenceSwingHigh,
    prevSessionLow: h1.referenceSwingLow,
    swing7dHigh: h1.referenceSwingHigh,
    swing7dLow: h1.referenceSwingLow,
    swing20dHigh: h4.referenceSwingHigh,
    swing20dLow: h4.referenceSwingLow,
    customHigh,
    customLow,
    source: `Supabase Edge Function (bright-responder · XAU/USD · H1 & H4)`,
    dataMode: 'twelvedata_strict',
    h1,
    h4,
    marginConfig,
    freshness,
    signalAssessment,
    tradingSession,
    economicCalendar,
    smcZones,
    breakoutQuality,
    events: allEvents,
    errorMessage: freshness.isFresh ? null : freshness.staleReason,
    breakouts: snapshotBreakouts,
  };

  const persisted = await persistGoldMonitoringArtifacts({
    db,
    ownerId,
    snapshot,
    uiLanguage,
    notifyFollowUps: notifyOnBreakout && freshness.isFresh,
  });

  if (alertDeliveries.filter((d) => d.sent).length === 0 && notifyOnNoBreakout && freshness.isFresh) {
    const summaryText =
      uiLanguage === 'ar'
        ? [
            `فحص XAU/USD الذكي — توقيت السعودية: ${snapshot.saudiTime}`,
            `• السعر الحالي: $${currentPrice.toFixed(2)} · الجلسة: ${tradingSession.primarySessionLabelAr}`,
            formatTimeframeLine(h1, 'ar'),
            formatTimeframeLine(h4, 'ar'),
            `• التقييم: ${signalAssessment.qualityScore}/100 (${signalAssessment.verdict === 'NO_TRADE' ? 'NO TRADE' : signalAssessment.verdictLabelAr})`,
            `• تنبيه: مراقبة هيكلية فقط دون ضمان ربح أو تنفيذ صفقات.`,
          ].join('\n\n')
        : [
            `Smart XAU/USD Check — KSA: ${snapshot.saudiTime}`,
            `• Current Price: $${currentPrice.toFixed(2)} · Session: ${tradingSession.primarySessionLabelEn}`,
            formatTimeframeLine(h1, 'en'),
            formatTimeframeLine(h4, 'en'),
            `• Quality Score: ${signalAssessment.qualityScore}/100 (${signalAssessment.verdict})`,
            `• Note: Structural monitoring only (no auto entry signal or profit guarantee).`,
          ].join('\n\n');

    await sendDedupedTelegramAlert({
      db,
      ownerId,
      alertKey: `gold_manual_check:${Date.now()}`,
      text: summaryText,
      summary: `Manual XAU/USD H1/H4 snapshot ($${currentPrice.toFixed(2)})`,
      cooldownMinutes: 1,
    });
  }

  return {
    snapshot,
    breakouts: breakoutResults,
    alertDeliveries,
    persisted,
  };
}
