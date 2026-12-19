import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AppLanguage,
  GoldBreakoutFollowUpRecord,
  GoldComponentHealth,
  GoldMonitorSnapshot,
  GoldPerformanceAnalytics,
  ScheduledJobRecord,
} from '../types.ts';
import { isTelegramConfigured } from '../integrations/telegram.ts';
import { sendDedupedTelegramAlert } from '../notifications/alertDedup.ts';
import { getTodayDateKey } from '../scheduler/cronUtils.ts';
import { formatSaudiDateTime } from './goldStructure.ts';
import { evaluateTradingSessionsKsa, fetchRealGoldEconomicCalendar } from './goldIntelligence.ts';

export async function computeGoldPerformanceAnalytics(
  db: SupabaseClient,
  ownerId: string
): Promise<{
  analytics: GoldPerformanceAnalytics;
  recentFollowUps: GoldBreakoutFollowUpRecord[];
}> {
  const [{ data: eventsRows }, { data: outcomesRows }, { data: alertsRows }] = await Promise.all([
    db
      .from('execution_logs')
      .select('input_payload, created_at')
      .eq('owner_id', ownerId)
      .eq('tool_name', 'gold_structure_event')
      .order('created_at', { ascending: false })
      .limit(200),
    db
      .from('execution_logs')
      .select('input_payload, output_payload, created_at')
      .eq('owner_id', ownerId)
      .eq('tool_name', 'gold_signal_outcome')
      .order('created_at', { ascending: false })
      .limit(200),
    db
      .from('execution_logs')
      .select('input_payload, created_at')
      .eq('owner_id', ownerId)
      .eq('tool_name', 'telegram_alert_dedup')
      .eq('status', 'success')
      .order('created_at', { ascending: false })
      .limit(200),
  ]);

  const realEvents = (eventsRows ?? []).filter(
    (r) => (r.input_payload as Record<string, unknown> | null)?.is_test !== true
  );
  const realAlerts = (alertsRows ?? []).filter(
    (r) => (r.input_payload as Record<string, unknown> | null)?.is_test !== true
  );

  const byEventType: Record<string, number> = {};
  const timestamps: number[] = [];

  for (const row of realEvents) {
    const inp = (row.input_payload ?? {}) as Record<string, unknown>;
    const evType = String(inp.event_type ?? 'unknown');
    byEventType[evType] = (byEventType[evType] ?? 0) + 1;
    const ts = Date.parse(String(row.created_at ?? ''));
    if (Number.isFinite(ts)) timestamps.push(ts);
  }

  for (const row of outcomesRows ?? []) {
    const ts = Date.parse(String(row.created_at ?? ''));
    if (Number.isFinite(ts)) timestamps.push(ts);
  }

  const periodStartIso =
    timestamps.length > 0 ? new Date(Math.min(...timestamps)).toISOString() : null;
  const periodEndIso =
    timestamps.length > 0 ? new Date(Math.max(...timestamps)).toISOString() : null;

  const measurementPeriodLabelKsa =
    periodStartIso && periodEndIso
      ? `${formatSaudiDateTime(periodStartIso)} → ${formatSaudiDateTime(periodEndIso)}`
      : 'لا توجد عينات مسجلة بعد / No recorded samples yet';

  const recentFollowUps: GoldBreakoutFollowUpRecord[] = [];
  let breakoutSuccessCount = 0;
  let breakoutFailureCount = 0;
  let deltaSum = 0;
  let deltaCount = 0;

  const byTimeframe = {
    H1: { total: 0, success: 0, failed: 0, ratePct: null as number | null },
    H4: { total: 0, success: 0, failed: 0, ratePct: null as number | null },
  };

  for (const row of outcomesRows ?? []) {
    const inp = (row.input_payload ?? {}) as Record<string, unknown>;
    const out = (row.output_payload ?? {}) as Record<string, unknown>;
    const tf: 'H1' | 'H4' = inp.timeframe === 'H4' ? 'H4' : 'H1';
    const outcome = String(out.outcome ?? '') as GoldBreakoutFollowUpRecord['outcome'];
    const level = Number(inp.level ?? 0);
    const evalPrice = Number(out.evaluatedAtPrice ?? 0);
    const deltaUsd = Number(out.deltaUsd ?? 0);
    const direction = inp.direction === 'bullish' ? 'bullish' : 'bearish';
    const isSuccess = outcome === 'held_continuation' || outcome === 'retested_holding';

    byTimeframe[tf].total += 1;
    if (isSuccess) {
      breakoutSuccessCount += 1;
      byTimeframe[tf].success += 1;
    } else {
      breakoutFailureCount += 1;
      byTimeframe[tf].failed += 1;
    }

    if (Number.isFinite(deltaUsd)) {
      const signedFavDelta = direction === 'bullish' ? deltaUsd : -deltaUsd;
      deltaSum += signedFavDelta;
      deltaCount += 1;
    }

    if (recentFollowUps.length < 10) {
      recentFollowUps.push({
        sourceEventId: String(inp.source_event_id ?? ''),
        timeframe: tf,
        eventType: String(inp.event_type ?? ''),
        direction,
        level,
        outcome:
          outcome === 'held_continuation' || outcome === 'retested_holding'
            ? outcome
            : 'reversed_inside_range',
        evaluatedAtPrice: evalPrice,
        deltaUsd,
        evaluatedAtSaudi: String(out.evaluatedAtSaudi ?? formatSaudiDateTime(String(row.created_at ?? ''))),
      });
    }
  }

  byTimeframe.H1.ratePct =
    byTimeframe.H1.total > 0
      ? Math.round((byTimeframe.H1.success / byTimeframe.H1.total) * 100)
      : null;
  byTimeframe.H4.ratePct =
    byTimeframe.H4.total > 0
      ? Math.round((byTimeframe.H4.success / byTimeframe.H4.total) * 100)
      : null;

  const evaluatedBreakoutsCount = breakoutSuccessCount + breakoutFailureCount;
  const confirmedBreakoutsTotal =
    (byEventType.high_breakout ?? 0) +
    (byEventType.low_breakdown ?? 0) +
    (byEventType.level_retest ?? 0);
  const pendingEvaluationCount = Math.max(0, confirmedBreakoutsTotal - evaluatedBreakoutsCount);

  return {
    analytics: {
      measurementPeriodStartIso: periodStartIso,
      measurementPeriodEndIso: periodEndIso,
      measurementPeriodLabelKsa,
      totalStructureEvents: realEvents.length,
      totalAlertsDelivered: realAlerts.length,
      evaluatedBreakoutsCount,
      pendingEvaluationCount,
      breakoutSuccessCount,
      breakoutFailureCount,
      breakoutSuccessRatePct:
        evaluatedBreakoutsCount > 0
          ? Math.round((breakoutSuccessCount / evaluatedBreakoutsCount) * 100)
          : null,
      averageDeltaUsd: deltaCount > 0 ? Number((deltaSum / deltaCount).toFixed(2)) : null,
      byTimeframe,
      byEventType,
    },
    recentFollowUps,
  };
}

export function evaluateFullComponentsHealth(params: {
  latestSnapshot: GoldMonitorSnapshot | null;
  supabaseOk: boolean;
  supabaseError?: string | null;
  cronConfigured: boolean;
  daemonRunning: boolean;
  activeGoldJob: ScheduledJobRecord | null;
}): GoldComponentHealth {
  const { latestSnapshot, supabaseOk, supabaseError, cronConfigured, daemonRunning, activeGoldJob } =
    params;

  const twelveDataStatus = latestSnapshot
    ? latestSnapshot.freshness?.isFresh === false
      ? 'failed'
      : 'connected'
    : 'not_configured';

  const twelveDataDetail = latestSnapshot
    ? latestSnapshot.freshness?.isFresh === false
      ? latestSnapshot.freshness.staleReason ?? 'Stale candle feed'
      : `Fresh · ${latestSnapshot.saudiTime ?? latestSnapshot.checkedAt}`
    : 'Awaiting snapshot';

  let cronStatus: GoldComponentHealth['cron']['status'] = cronConfigured ? 'ready' : 'not_configured';
  let cronDetail = cronConfigured
    ? daemonRunning
      ? '24/7 daemon + CRON_WEBHOOK_SECRET active'
      : 'CRON_WEBHOOK_SECRET configured (daemon inactive)'
    : 'CRON_WEBHOOK_SECRET missing';

  if (cronConfigured && activeGoldJob?.enabled && activeGoldJob.last_status === 'failed') {
    cronStatus = 'degraded';
    cronDetail = 'Latest scheduled gold job failed — retry active';
  }

  return {
    twelveData: { status: twelveDataStatus, detail: twelveDataDetail },
    supabase: { status: supabaseOk ? 'ready' : 'error', detail: supabaseError ?? 'Connected' },
    telegram: {
      status: isTelegramConfigured() ? 'ready' : 'not_configured',
      detail: isTelegramConfigured() ? 'Bot & Chat ID ready' : 'Telegram credentials missing',
    },
    cron: { status: cronStatus, detail: cronDetail },
  };
}

export async function runDailyGoldMarketReport(
  db: SupabaseClient,
  ownerId: string,
  options: {
    uiLanguage?: AppLanguage;
    force?: boolean;
    isTest?: boolean;
    latestSnapshot?: GoldMonitorSnapshot | null;
  } = {}
): Promise<{
  ok: boolean;
  skippedDuplicate: boolean;
  telegramSent: boolean;
  messageId?: number;
  dateKeyKsa: string;
  reportText: string;
  error?: string;
}> {
  const uiLanguage = options.uiLanguage ?? 'ar';
  const todayKsa = getTodayDateKey('Asia/Riyadh');
  const dedupKey = options.isTest
    ? `daily_gold_report_test:${todayKsa}:${Date.now()}`
    : `daily_gold_report:${todayKsa}`;

  if (!options.force && !options.isTest) {
    const { data: alreadySent } = await db
      .from('execution_logs')
      .select('id')
      .eq('owner_id', ownerId)
      .eq('tool_name', 'daily_gold_report')
      .eq('status', 'success')
      .contains('input_payload', { date_key: todayKsa, is_test: false })
      .limit(1)
      .maybeSingle();

    if (alreadySent) {
      return {
        ok: true,
        skippedDuplicate: true,
        telegramSent: false,
        dateKeyKsa: todayKsa,
        reportText: '',
      };
    }
  }

  // Resolve latest real snapshot if not provided
  let snapshot = options.latestSnapshot ?? null;
  if (!snapshot) {
    const { data: logs } = await db
      .from('execution_logs')
      .select('output_payload')
      .eq('owner_id', ownerId)
      .in('tool_name', ['programmatic_gold_check', 'scheduled_job_run'])
      .order('created_at', { ascending: false })
      .limit(30);

    for (const row of logs ?? []) {
      const out = (row.output_payload ?? {}) as Record<string, unknown>;
      if (out.programmatic === true && out.is_test !== true && out.snapshot) {
        snapshot = out.snapshot as GoldMonitorSnapshot;
        break;
      }
    }
  }

  const since24h = new Date(Date.now() - 24 * 3600_000).toISOString();
  const [{ analytics }, calendar, { data: recentAlerts }] = await Promise.all([
    computeGoldPerformanceAnalytics(db, ownerId),
    snapshot?.economicCalendar
      ? Promise.resolve(snapshot.economicCalendar)
      : fetchRealGoldEconomicCalendar(false),
    db
      .from('execution_logs')
      .select('action_summary, input_payload, created_at')
      .eq('owner_id', ownerId)
      .eq('tool_name', 'telegram_alert_dedup')
      .eq('status', 'success')
      .gte('created_at', since24h)
      .order('created_at', { ascending: false })
      .limit(50),
  ]);

  const realAlerts24h = (recentAlerts ?? []).filter(
    (r) => (r.input_payload as Record<string, unknown> | null)?.is_test !== true
  );
  const session = snapshot?.tradingSession ?? evaluateTradingSessionsKsa(new Date());
  const nowKsa = formatSaudiDateTime(new Date());

  const h4Trend = snapshot?.signalAssessment?.h4MacroTrend ?? snapshot?.h4?.trend ?? '—';
  const h1Trend = snapshot?.signalAssessment?.h1StructureTrend ?? snapshot?.h1?.trend ?? '—';
  const priceLine = snapshot ? `$${snapshot.currentPrice.toFixed(2)}` : 'غير متاح حالياً';

  const liquidityLevels = snapshot
    ? [
        `H1 [$${snapshot.h1?.referenceSwingLow?.toFixed(2) ?? '—'} .. $${snapshot.h1?.referenceSwingHigh?.toFixed(2) ?? '—'}]`,
        `H4 [$${snapshot.h4?.referenceSwingLow?.toFixed(2) ?? '—'} .. $${snapshot.h4?.referenceSwingHigh?.toFixed(2) ?? '—'}]`,
        `FVG نشطة: ${snapshot.smcZones?.fvgs.length ?? 0} | OB نشطة: ${snapshot.smcZones?.orderBlocks.length ?? 0}`,
      ].join(' · ')
    : 'بانتظار أول لقطة حية';

  const upcomingNewsLines = calendar.available
    ? calendar.upcomingUsdEvents.slice(0, 3).map((e) => `${e.title} (${e.impact} · ${e.eventTimeKsa})`)
    : [`تعذر جلب التقويم (${calendar.error ?? 'غير متصل'})`];

  const perfSummaryAr =
    analytics.evaluatedBreakoutsCount > 0
      ? `نسبة نجاح الاختراقات: ${analytics.breakoutSuccessRatePct}% (${analytics.breakoutSuccessCount} نجاح / ${analytics.breakoutFailureCount} ارتداد من أصل ${analytics.evaluatedBreakoutsCount} عينة مقاسة)`
      : `العينات المقاسة حتى الآن: 0 (معلق للتقييم: ${analytics.pendingEvaluationCount})`;

  const perfSummaryEn =
    analytics.evaluatedBreakoutsCount > 0
      ? `Breakout Success Rate: ${analytics.breakoutSuccessRatePct}% (${analytics.breakoutSuccessCount} held / ${analytics.breakoutFailureCount} failed across ${analytics.evaluatedBreakoutsCount} samples)`
      : `Evaluated samples: 0 (pending: ${analytics.pendingEvaluationCount})`;

  const reportText =
    uiLanguage === 'ar'
      ? [
          options.isTest
            ? `[TEST] 📊 التقرير اليومي لمراقبة الذهب — XAU/USD (${todayKsa})`
            : `📊 التقرير اليومي لمراقبة الذهب — XAU/USD (${todayKsa})`,
          `• السعر الحالي: ${priceLine} (${nowKsa})`,
          `• الاتجاه: H4 (${h4Trend}) · H1 (${h1Trend}) · الجلسة: ${session.primarySessionLabelAr}`,
          `• مستويات السيولة وSMC: ${liquidityLevels}`,
          `• أهم الأخبار الاقتصادية (USD): ${upcomingNewsLines.length > 0 ? upcomingNewsLines.join(' | ') : 'لا توجد أحداث USD مهمة قادمة خلال 36 ساعة'}`,
          `• ملخص التنبيهات (24 ساعة): ${realAlerts24h.length} تنبيه حقيقي مُرسل`,
          `• أداء الاختراقات التاريخي: ${perfSummaryAr}`,
          `• فترة القياس: ${analytics.measurementPeriodLabelKsa}`,
          `• تنبيه: التقرير معلوماتي للهيكل فقط ولا ينفذ صفقات ولا يضمن ربحاً.`,
        ].join('\n')
      : [
          options.isTest
            ? `[TEST] 📊 Daily Gold Monitor Report — XAU/USD (${todayKsa})`
            : `📊 Daily Gold Monitor Report — XAU/USD (${todayKsa})`,
          `• Current Price: ${priceLine} (${nowKsa})`,
          `• Trends: H4 (${h4Trend}) · H1 (${h1Trend}) · Session: ${session.primarySessionLabelEn}`,
          `• Liquidity & SMC: ${liquidityLevels}`,
          `• Upcoming USD News: ${upcomingNewsLines.length > 0 ? upcomingNewsLines.join(' | ') : 'No major USD events in next 36h'}`,
          `• 24h Alerts Delivered: ${realAlerts24h.length}`,
          `• Historical Performance: ${perfSummaryEn}`,
          `• Measurement Period: ${analytics.measurementPeriodLabelKsa}`,
          `• Note: Read-only structural digest; no trade execution or profit guarantee.`,
        ].join('\n');

  const delivery = await sendDedupedTelegramAlert({
    db,
    ownerId,
    alertKey: dedupKey,
    eventId: dedupKey,
    text: reportText,
    summary: `${options.isTest ? '[TEST] ' : ''}Daily XAU/USD Report (${todayKsa})`,
    cooldownMinutes: options.isTest ? 0 : 1200,
    maxRetries: 3,
    isTest: Boolean(options.isTest),
    meta: { dateKeyKsa: todayKsa, realAlerts24h: realAlerts24h.length },
  });

  if (!options.isTest) {
    await db.from('execution_logs').insert({
      owner_id: ownerId,
      tool_name: 'daily_gold_report',
      action_summary: `Daily XAU/USD Telegram report (${todayKsa}): ${delivery.sent ? 'Sent' : delivery.deduped ? 'Deduped' : 'Failed'}`,
      status: delivery.sent || delivery.deduped ? 'success' : 'failed',
      input_payload: { date_key: todayKsa, is_test: false },
      output_payload: {
        sent: delivery.sent,
        deduped: delivery.deduped,
        messageId: delivery.messageId ?? null,
        analytics,
      },
      error_message: delivery.error ?? null,
    });
  }

  return {
    ok: delivery.sent || delivery.deduped,
    skippedDuplicate: delivery.deduped,
    telegramSent: delivery.sent,
    messageId: delivery.messageId,
    dateKeyKsa: todayKsa,
    reportText,
    error: delivery.error,
  };
}
