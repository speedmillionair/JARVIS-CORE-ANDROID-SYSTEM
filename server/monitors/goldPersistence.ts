import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AppLanguage,
  GoldBreakoutFollowUpRecord,
  GoldBreakoutQualityEvaluation,
  GoldComponentHealth,
  GoldDetectedEvent,
  GoldEconomicCalendarSnapshot,
  GoldMonitorSnapshot,
  GoldSignalAssessment,
  GoldSmcZoneSummary,
  GoldTradingSessionInfo,
} from '../types.ts';
import { sendDedupedTelegramAlert } from '../notifications/alertDedup.ts';
import { formatSaudiDateTime } from './goldStructure.ts';

function eventLabelAr(ev: GoldDetectedEvent): string {
  switch (ev.eventType) {
    case 'approaching_level':
      return ev.direction === 'bullish' ? 'اقتراب السعر من قمة مهمة' : 'اقتراب السعر من قاع مهم';
    case 'high_breakout':
      return ev.structureTag === 'CHoCH'
        ? 'اختراق قمة مؤكد (CHoCH صاعد)'
        : 'اختراق قمة مؤكد (BOS صاعد)';
    case 'low_breakdown':
      return ev.structureTag === 'CHoCH'
        ? 'كسر قاع مؤكد (CHoCH هابط)'
        : 'كسر قاع مؤكد (BOS هابط)';
    case 'liquidity_sweep':
      return ev.direction === 'bearish'
        ? 'سحب سيولة أعلى القمة (Liquidity Sweep)'
        : 'سحب سيولة أدنى القاع (Liquidity Sweep)';
    case 'false_breakout':
      return 'اختراق كاذب وعودة داخل النطاق (False Breakout)';
    case 'level_retest':
      return ev.direction === 'bullish'
        ? 'إعادة اختبار قمة مكسورة كدعم (Retest)'
        : 'إعادة اختبار قاع مكسور كمقاومة (Retest)';
    case 'bos':
      return 'كسر هيكل استمراري (BOS)';
    case 'choch':
      return 'تغير سلوك الاتجاه (CHoCH)';
  }
}

function eventLabelEn(ev: GoldDetectedEvent): string {
  switch (ev.eventType) {
    case 'approaching_level':
      return ev.direction === 'bullish' ? 'Approaching Key High' : 'Approaching Key Low';
    case 'high_breakout':
      return `Confirmed High Breakout (${ev.structureTag ?? 'BOS'})`;
    case 'low_breakdown':
      return `Confirmed Low Breakdown (${ev.structureTag ?? 'BOS'})`;
    case 'liquidity_sweep':
      return 'Liquidity Sweep (Wick Rejection)';
    case 'false_breakout':
      return 'False Breakout (Reclaimed Range)';
    case 'level_retest':
      return 'Broken Level Retest';
    case 'bos':
      return 'Break of Structure (BOS)';
    case 'choch':
      return 'Change of Character (CHoCH)';
  }
}

function trendLabelAr(trend: string): string {
  if (trend === 'bullish') return 'صاعد';
  if (trend === 'bearish') return 'هابط';
  return 'عرضي';
}

export function formatGoldTelegramAlertMessage(params: {
  event: GoldDetectedEvent;
  assessment: GoldSignalAssessment;
  uiLanguage: AppLanguage;
  session?: GoldTradingSessionInfo;
  calendar?: GoldEconomicCalendarSnapshot;
  smcZones?: GoldSmcZoneSummary;
  breakoutQuality?: GoldBreakoutQualityEvaluation;
  isTest?: boolean;
}): string {
  const { event, assessment, uiLanguage, session, calendar, smcZones, breakoutQuality, isTest = false } =
    params;
  const conflictNoteAr = assessment.timeframeConflict
    ? `⚠️ تعارض بين الإطارين (${assessment.conflictReasonAr})`
    : 'توافق هيكلي دون تعارض';
  const conflictNoteEn = assessment.timeframeConflict
    ? `⚠️ Timeframe conflict (${assessment.conflictReasonEn})`
    : 'Aligned structure';

  const shortId = event.eventId.split(':').slice(-1)[0] ?? event.eventId.slice(-12);

  if (uiLanguage === 'ar') {
    const header = isTest
      ? `[TEST — اختبار نظام المراقبة] تنبيه XAU/USD`
      : `🔔 تنبيه مراقبة الذهب — XAU/USD`;
    const lines = [
      header,
      `• الأصل: XAU/USD`,
      `• نوع الحدث: ${eventLabelAr(event)}`,
      `• الإطار الزمني: ${event.timeframe}`,
      `• المستوى المستهدف / المكسور: $${event.level.toFixed(2)}`,
      `• سعر الإغلاق: $${event.closePrice.toFixed(2)} (السعر الحالي: $${event.currentPrice.toFixed(2)})`,
      `• وقت الحدث بتوقيت السعودية: ${event.saudiTime}`,
      `• اتجاه H1 وH4: H1 ${trendLabelAr(assessment.h1StructureTrend)} | H4 ${trendLabelAr(assessment.h4MacroTrend)} · ${conflictNoteAr}`,
      `• التحليل المختصر: ${event.summaryAr} | درجة الجودة: ${assessment.qualityScore}/100 (${assessment.verdict === 'NO_TRADE' ? 'NO TRADE' : assessment.verdictLabelAr})`,
      `• حالة التأكيد: ${event.confirmationLabelAr}`,
    ];
    if (session) {
      lines.push(`• الجلسة النشطة: ${session.primarySessionLabelAr}`);
    }
    if (breakoutQuality && breakoutQuality.grade !== 'NO_BREAKOUT') {
      lines.push(
        `• جودة الاختراق: ${breakoutQuality.score}/100 (الفئة ${breakoutQuality.grade} · إعادة الاختبار: ${breakoutQuality.retestStatus})`
      );
    }
    if (smcZones && smcZones.activePriceConfluencesAr.length > 0) {
      lines.push(`• مناطق SMC/FVG/OB: ${smcZones.activePriceConfluencesAr[0]}`);
    }
    if (calendar?.highImpactWindowActive && calendar.imminentEvent) {
      lines.push(
        `• ⚠️ تحذير أخبار USD: ${calendar.imminentEvent.title} (${calendar.imminentEvent.eventTimeKsa})`
      );
    }
    lines.push(`• معرّف الحدث: ${shortId}`);
    return lines.join('\n');
  }

  const header = isTest
    ? `[TEST — Gold Monitor Verification] XAU/USD Alert`
    : `🔔 Gold Monitor Alert — XAU/USD`;
  const lines = [
    header,
    `• Asset: XAU/USD`,
    `• Event Type: ${eventLabelEn(event)}`,
    `• Timeframe: ${event.timeframe}`,
    `• Target / Broken Level: $${event.level.toFixed(2)}`,
    `• Close Price: $${event.closePrice.toFixed(2)} (Live: $${event.currentPrice.toFixed(2)})`,
    `• Event Time (KSA): ${event.saudiTime}`,
    `• H1 & H4 Trends: H1 ${assessment.h1StructureTrend} | H4 ${assessment.h4MacroTrend} · ${conflictNoteEn}`,
    `• Concise Analysis: ${event.summaryEn} | Quality Score: ${assessment.qualityScore}/100 (${assessment.verdict})`,
    `• Confirmation Status: ${event.confirmationLabelEn}`,
  ];
  if (session) {
    lines.push(`• Trading Session: ${session.primarySessionLabelEn}`);
  }
  if (breakoutQuality && breakoutQuality.grade !== 'NO_BREAKOUT') {
    lines.push(
      `• Breakout Quality: ${breakoutQuality.score}/100 (Grade ${breakoutQuality.grade} · Retest: ${breakoutQuality.retestStatus})`
    );
  }
  if (smcZones && smcZones.activePriceConfluencesEn.length > 0) {
    lines.push(`• SMC Confluence: ${smcZones.activePriceConfluencesEn[0]}`);
  }
  if (calendar?.highImpactWindowActive && calendar.imminentEvent) {
    lines.push(
      `• ⚠️ USD High-Impact News: ${calendar.imminentEvent.title} (${calendar.imminentEvent.eventTimeKsa})`
    );
  }
  lines.push(`• Event ID: ${shortId}`);
  return lines.join('\n');
}

/**
 * Smart Consolidated Alert: merges multiple co-occurring events within the same monitoring cycle/timeframe
 * into a single non-spammy Telegram briefing while preserving every required field.
 */
export function formatSmartConsolidatedGoldAlertMessage(params: {
  events: GoldDetectedEvent[];
  assessment: GoldSignalAssessment;
  uiLanguage: AppLanguage;
  session?: GoldTradingSessionInfo;
  calendar?: GoldEconomicCalendarSnapshot;
  smcZones?: GoldSmcZoneSummary;
  breakoutQuality?: GoldBreakoutQualityEvaluation;
}): string {
  const { events, assessment, uiLanguage, session, calendar, smcZones, breakoutQuality } = params;
  if (events.length <= 1) {
    return formatGoldTelegramAlertMessage({
      event: events[0],
      assessment,
      uiLanguage,
      session,
      calendar,
      smcZones,
      breakoutQuality,
    });
  }

  const lead = events[0];
  const shortIds = events.map((e) => e.eventId.split(':').slice(-1)[0] ?? e.eventId.slice(-8));

  if (uiLanguage === 'ar') {
    const conflictNote = assessment.timeframeConflict
      ? `⚠️ تعارض (${assessment.conflictReasonAr})`
      : 'توافق هيكلي';
    const lines = [
      `🔔 تنبيه ذكي مدمج للذهب — XAU/USD (${events.length} أحداث متزامنة)`,
      `• الأصل: XAU/USD | الإطار الزمني: ${Array.from(new Set(events.map((e) => e.timeframe))).join(' + ')}`,
      `• السعر الحالي: $${lead.currentPrice.toFixed(2)} | سعر الإغلاق: $${lead.closePrice.toFixed(2)}`,
      `• وقت الحدث بتوقيت السعودية: ${lead.saudiTime}`,
      `• اتجاه H1 وH4: H1 ${trendLabelAr(assessment.h1StructureTrend)} | H4 ${trendLabelAr(assessment.h4MacroTrend)} · ${conflictNote}`,
      `• الأحداث المؤكدة / المرصودة:`,
      ...events.map(
        (ev, idx) =>
          `  ${idx + 1}. [${ev.timeframe}] ${eventLabelAr(ev)} عند $${ev.level.toFixed(2)} — ${ev.confirmationLabelAr}`
      ),
      `• التقييم الهيكلي: ${assessment.qualityScore}/100 (${assessment.verdict === 'NO_TRADE' ? 'NO TRADE' : assessment.verdictLabelAr})`,
    ];
    if (session) lines.push(`• الجلسة: ${session.primarySessionLabelAr}`);
    if (breakoutQuality && breakoutQuality.grade !== 'NO_BREAKOUT') {
      lines.push(`• جودة الاختراق: ${breakoutQuality.score}/100 (الفئة ${breakoutQuality.grade})`);
    }
    if (smcZones && smcZones.activePriceConfluencesAr.length > 0) {
      lines.push(`• SMC/FVG/OB: ${smcZones.activePriceConfluencesAr[0]}`);
    }
    if (calendar?.highImpactWindowActive && calendar.imminentEvent) {
      lines.push(`• ⚠️ خبر USD قريب: ${calendar.imminentEvent.title} (${calendar.imminentEvent.eventTimeKsa})`);
    }
    lines.push(`• معرّفات الأحداث: ${shortIds.join(', ')}`);
    return lines.join('\n');
  }

  const conflictNote = assessment.timeframeConflict
    ? `⚠️ Conflict (${assessment.conflictReasonEn})`
    : 'Aligned';
  const lines = [
    `🔔 Smart Consolidated Gold Alert — XAU/USD (${events.length} co-occurring events)`,
    `• Asset: XAU/USD | Timeframe: ${Array.from(new Set(events.map((e) => e.timeframe))).join(' + ')}`,
    `• Live Price: $${lead.currentPrice.toFixed(2)} | Close: $${lead.closePrice.toFixed(2)}`,
    `• Saudi Time (KSA): ${lead.saudiTime}`,
    `• H1 & H4 Trends: H1 ${assessment.h1StructureTrend} | H4 ${assessment.h4MacroTrend} · ${conflictNote}`,
    `• Events Detected:`,
    ...events.map(
      (ev, idx) =>
        `  ${idx + 1}. [${ev.timeframe}] ${eventLabelEn(ev)} @ $${ev.level.toFixed(2)} — ${ev.confirmationLabelEn}`
    ),
    `• Quality Score: ${assessment.qualityScore}/100 (${assessment.verdict})`,
  ];
  if (session) lines.push(`• Session: ${session.primarySessionLabelEn}`);
  if (breakoutQuality && breakoutQuality.grade !== 'NO_BREAKOUT') {
    lines.push(`• Breakout Quality: ${breakoutQuality.score}/100 (Grade ${breakoutQuality.grade})`);
  }
  if (smcZones && smcZones.activePriceConfluencesEn.length > 0) {
    lines.push(`• SMC Confluence: ${smcZones.activePriceConfluencesEn[0]}`);
  }
  if (calendar?.highImpactWindowActive && calendar.imminentEvent) {
    lines.push(`• ⚠️ Imminent USD News: ${calendar.imminentEvent.title} (${calendar.imminentEvent.eventTimeKsa})`);
  }
  lines.push(`• Event IDs: ${shortIds.join(', ')}`);
  return lines.join('\n');
}

export async function persistGoldMonitoringArtifacts(params: {
  db: SupabaseClient;
  ownerId: string;
  snapshot: GoldMonitorSnapshot;
  uiLanguage?: AppLanguage;
  notifyFollowUps?: boolean;
  isTest?: boolean;
}): Promise<{
  savedEventsCount: number;
  evaluatedOutcomesCount: number;
  followUpAlertsSent: number;
}> {
  const {
    db,
    ownerId,
    snapshot,
    uiLanguage = 'ar',
    notifyFollowUps = false,
    isTest = false,
  } = params;
  const events = snapshot.events ?? [];
  const assessment = snapshot.signalAssessment;

  // 1. Persist latest confirmed swing highs, lows & SMC zones (deduped by closed candle timestamps)
  if (snapshot.h1 || snapshot.h4) {
    const swingKey = `swings:${snapshot.h1?.closedCandleTimestamp ?? 'none'}:${snapshot.h4?.closedCandleTimestamp ?? 'none'}`;
    try {
      const { data: existingSwing } = await db
        .from('execution_logs')
        .select('id')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'gold_swing_levels')
        .contains('input_payload', { swing_key: swingKey })
        .limit(1)
        .maybeSingle();

      if (!existingSwing) {
        await db.from('execution_logs').insert({
          owner_id: ownerId,
          tool_name: 'gold_swing_levels',
          action_summary: `XAU/USD swings — H1 [$${snapshot.h1?.referenceSwingLow?.toFixed(2) ?? '—'}..$${snapshot.h1?.referenceSwingHigh?.toFixed(2) ?? '—'}] · H4 [$${snapshot.h4?.referenceSwingLow?.toFixed(2) ?? '—'}..$${snapshot.h4?.referenceSwingHigh?.toFixed(2) ?? '—'}]`,
          status: 'success',
          input_payload: {
            swing_key: swingKey,
            symbol: 'XAU/USD',
            is_test: isTest,
          },
          output_payload: {
            saudiTime: snapshot.saudiTime ?? formatSaudiDateTime(snapshot.checkedAt),
            h1Highs: snapshot.h1?.confirmedSwingHighs ?? [],
            h1Lows: snapshot.h1?.confirmedSwingLows ?? [],
            h4Highs: snapshot.h4?.confirmedSwingHighs ?? [],
            h4Lows: snapshot.h4?.confirmedSwingLows ?? [],
            smcZones: snapshot.smcZones ?? null,
          },
        });
      }
    } catch {
      // Non-blocking audit persistence
    }
  }

  // 2. Persist each detected structure event uniquely by event_id
  let savedEventsCount = 0;
  for (const ev of events) {
    try {
      const { data: prior } = await db
        .from('execution_logs')
        .select('id')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'gold_structure_event')
        .contains('input_payload', { event_id: ev.eventId })
        .limit(1)
        .maybeSingle();

      if (!prior) {
        await db.from('execution_logs').insert({
          owner_id: ownerId,
          tool_name: 'gold_structure_event',
          action_summary: `[${ev.timeframe}] ${ev.eventType} @ $${ev.level.toFixed(2)} (Close $${ev.closePrice.toFixed(2)} · Score ${assessment?.qualityScore ?? 0}/100)`,
          status: 'success',
          input_payload: {
            event_id: ev.eventId,
            symbol: 'XAU/USD',
            timeframe: ev.timeframe,
            event_type: ev.eventType,
            direction: ev.direction,
            level: ev.level,
            candle_timestamp: ev.candleTimestamp,
            confirmed: ev.confirmed,
            is_test: isTest,
          },
          output_payload: {
            event: ev,
            qualityScore: assessment?.qualityScore ?? null,
            breakoutQuality: snapshot.breakoutQuality ?? null,
            verdict: assessment?.verdict ?? null,
            h4MacroTrend: assessment?.h4MacroTrend ?? null,
            h1StructureTrend: assessment?.h1StructureTrend ?? null,
            saudiTime: ev.saudiTime,
          },
        });
        savedEventsCount++;
      }
    } catch {
      // Continue saving remaining events
    }
  }

  // 3. Persist candle & intelligence snapshot history
  const snapshotBucket = `${snapshot.h1?.closedCandleTimestamp ?? ''}:${Math.floor(Date.now() / (5 * 60_000))}`;
  try {
    await db.from('execution_logs').insert({
      owner_id: ownerId,
      tool_name: 'gold_candle_snapshot',
      action_summary: `XAU/USD $${snapshot.currentPrice.toFixed(2)} · H1 ${snapshot.h1?.trend ?? '—'} · H4 ${snapshot.h4?.trend ?? '—'} · Score ${assessment?.qualityScore ?? 0}/100 (${assessment?.verdict ?? 'NO_TRADE'})`,
      status: snapshot.freshness?.isFresh === false ? 'failed' : 'success',
      input_payload: {
        bucket_key: snapshotBucket,
        symbol: 'XAU/USD',
        is_test: isTest,
      },
      output_payload: {
        currentPrice: snapshot.currentPrice,
        saudiTime: snapshot.saudiTime ?? formatSaudiDateTime(snapshot.checkedAt),
        freshness: snapshot.freshness ?? null,
        assessment: assessment ?? null,
        tradingSession: snapshot.tradingSession ?? null,
        economicCalendar: snapshot.economicCalendar
          ? {
              available: snapshot.economicCalendar.available,
              highImpactWindowActive: snapshot.economicCalendar.highImpactWindowActive,
              imminentEvent: snapshot.economicCalendar.imminentEvent,
              upcomingCount: snapshot.economicCalendar.upcomingUsdEvents.length,
            }
          : null,
        smcCounts: snapshot.smcZones
          ? {
              fvgs: snapshot.smcZones.fvgs.length,
              orderBlocks: snapshot.smcZones.orderBlocks.length,
              supplyDemand: snapshot.smcZones.supplyDemandZones.length,
            }
          : null,
        h1Closed: snapshot.h1?.closedCandleClose ?? null,
        h4Closed: snapshot.h4?.closedCandleClose ?? null,
      },
    });
  } catch {
    // Non-blocking
  }

  // 4. Follow-up Tracking: evaluate outcomes of prior confirmed breakouts on subsequent market closes
  // and send concise deduped Telegram follow-ups when continuation or reversal occurs.
  let evaluatedOutcomesCount = 0;
  let followUpAlertsSent = 0;

  if (!isTest && snapshot.freshness?.isFresh !== false) {
    try {
      const since48h = new Date(Date.now() - 48 * 3600_000).toISOString();
      const [{ data: priorSignals }, { data: priorOutcomes }] = await Promise.all([
        db
          .from('execution_logs')
          .select('id, input_payload, output_payload, created_at')
          .eq('owner_id', ownerId)
          .eq('tool_name', 'gold_structure_event')
          .gte('created_at', since48h)
          .order('created_at', { ascending: false })
          .limit(25),
        db
          .from('execution_logs')
          .select('input_payload')
          .eq('owner_id', ownerId)
          .eq('tool_name', 'gold_signal_outcome')
          .gte('created_at', since48h)
          .limit(60),
      ]);

      const evaluatedIds = new Set(
        (priorOutcomes ?? []).map((r) => String((r.input_payload as Record<string, unknown>)?.source_event_id ?? ''))
      );

      const h1Close = snapshot.h1?.closedCandleClose ?? snapshot.currentPrice;
      const h4Close = snapshot.h4?.closedCandleClose ?? snapshot.currentPrice;
      const latestH1Ts = snapshot.h1?.closedCandleTimestamp ?? '';
      const latestH4Ts = snapshot.h4?.closedCandleTimestamp ?? '';

      for (const row of priorSignals ?? []) {
        const inp = (row.input_payload ?? {}) as Record<string, unknown>;
        if (inp.is_test === true) continue;
        const sourceEventId = String(inp.event_id ?? '');
        const eventType = String(inp.event_type ?? '');
        const timeframe = inp.timeframe === 'H4' ? 'H4' : 'H1';
        const candleTs = String(inp.candle_timestamp ?? '');
        const confirmed = Boolean(inp.confirmed);
        const level = Number(inp.level ?? 0);
        const direction: 'bullish' | 'bearish' = inp.direction === 'bullish' ? 'bullish' : 'bearish';
        const latestTfTs = timeframe === 'H4' ? latestH4Ts : latestH1Ts;
        const evalClose = timeframe === 'H4' ? h4Close : h1Close;

        if (
          !sourceEventId ||
          !confirmed ||
          evaluatedIds.has(sourceEventId) ||
          !latestTfTs ||
          candleTs === latestTfTs ||
          !Number.isFinite(level) ||
          level <= 0
        ) {
          continue;
        }
        if (
          eventType !== 'high_breakout' &&
          eventType !== 'low_breakdown' &&
          eventType !== 'level_retest'
        ) {
          continue;
        }

        const deltaUsd = Number((evalClose - level).toFixed(2));
        const continued = direction === 'bullish' ? evalClose > level : evalClose < level;
        const distFromLevel = Math.abs(deltaUsd);

        const outcomeLabel: GoldBreakoutFollowUpRecord['outcome'] = continued
          ? distFromLevel <= 1.2
            ? 'retested_holding'
            : 'held_continuation'
          : 'reversed_inside_range';

        const nowSaudi = formatSaudiDateTime(new Date());

        await db.from('execution_logs').insert({
          owner_id: ownerId,
          tool_name: 'gold_signal_outcome',
          action_summary: `Follow-up [${timeframe}] ${eventType} ($${level.toFixed(2)}): ${outcomeLabel} (Close $${evalClose.toFixed(2)}, Δ ${deltaUsd >= 0 ? '+' : ''}$${deltaUsd.toFixed(2)})`,
          status: 'success',
          input_payload: {
            source_event_id: sourceEventId,
            event_type: eventType,
            timeframe,
            level,
            direction,
          },
          output_payload: {
            outcome: outcomeLabel,
            evaluatedAtPrice: evalClose,
            deltaUsd,
            evaluatedAtSaudi: nowSaudi,
          },
        });
        evaluatedIds.add(sourceEventId);
        evaluatedOutcomesCount++;

        // Send concise Follow-up Telegram update on meaningful outcome (continuation move >= $2 or reversal)
        if (
          notifyFollowUps &&
          (outcomeLabel === 'reversed_inside_range' ||
            (outcomeLabel === 'held_continuation' && distFromLevel >= 2.0))
        ) {
          const isSuccessOutcome = outcomeLabel !== 'reversed_inside_range';
          const followText =
            uiLanguage === 'ar'
              ? [
                  isSuccessOutcome
                    ? `📈 تحديث متابعة الاختراق — XAU/USD (${timeframe})`
                    : `↩️ تحديث متابعة (فشل/ارتداد الاختراق) — XAU/USD (${timeframe})`,
                  `• الحدث الأصلي: ${eventType} عند $${level.toFixed(2)}`,
                  `• النتيجة على الإغلاق التالي: ${isSuccessOutcome ? 'استمرار السعر وحماية المستوى' : 'عودة السعر داخل النطاق (كسر غير مستمر)'}`,
                  `• سعر الإغلاق الحالي: $${evalClose.toFixed(2)} (الفارق: ${deltaUsd >= 0 ? '+' : ''}$${deltaUsd.toFixed(2)})`,
                  `• الوقت بتوقيت السعودية: ${nowSaudi}`,
                ].join('\n')
              : [
                  isSuccessOutcome
                    ? `📈 Breakout Follow-up — XAU/USD (${timeframe})`
                    : `↩️ Breakout Follow-up (Reversal) — XAU/USD (${timeframe})`,
                  `• Original Trigger: ${eventType} @ $${level.toFixed(2)}`,
                  `• Outcome: ${isSuccessOutcome ? 'Continuation holding beyond level' : 'Reversed back inside range'}`,
                  `• Subsequent Close: $${evalClose.toFixed(2)} (Δ ${deltaUsd >= 0 ? '+' : ''}$${deltaUsd.toFixed(2)})`,
                  `• Saudi Time: ${nowSaudi}`,
                ].join('\n');

          const followRes = await sendDedupedTelegramAlert({
            db,
            ownerId,
            alertKey: `followup:${sourceEventId}`,
            eventId: `followup:${sourceEventId}`,
            text: followText,
            summary: `Follow-up [${timeframe}] $${level.toFixed(2)} -> ${outcomeLabel}`,
            cooldownMinutes: 43_200,
            maxRetries: 3,
            meta: {
              followup: true,
              sourceEventId,
              outcome: outcomeLabel,
              level,
              evalClose,
              deltaUsd,
            },
          });
          if (followRes.sent) {
            followUpAlertsSent++;
          }
        }

        if (evaluatedOutcomesCount >= 5) break;
      }
    } catch {
      // Non-blocking outcome tracking
    }
  }

  return { savedEventsCount, evaluatedOutcomesCount, followUpAlertsSent };
}

let memoryWatchdogState: {
  state: 'healthy' | 'degraded';
  reason: string | null;
  componentsSignature?: string;
} | null = null;

export async function recordWatchdogHealth(params: {
  db: SupabaseClient;
  ownerId: string;
  uiLanguage: AppLanguage;
  healthy: boolean;
  issueCode: string | null;
  reason: string | null;
  componentsHealth?: GoldComponentHealth;
}): Promise<{ transitioned: boolean; alertSent: boolean }> {
  const { db, ownerId, uiLanguage, healthy, issueCode, reason, componentsHealth } = params;

  if (!memoryWatchdogState) {
    try {
      const { data: lastRow } = await db
        .from('execution_logs')
        .select('status, error_message, output_payload')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'gold_monitor_watchdog')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (lastRow) {
        memoryWatchdogState = {
          state: lastRow.status === 'failed' ? 'degraded' : 'healthy',
          reason: lastRow.error_message ?? null,
        };
      } else {
        memoryWatchdogState = { state: 'healthy', reason: null };
      }
    } catch {
      memoryWatchdogState = { state: 'healthy', reason: null };
    }
  }

  const nextState: 'healthy' | 'degraded' = healthy ? 'healthy' : 'degraded';
  const prevState = memoryWatchdogState.state;
  const transitioned = prevState !== nextState;
  const nowSaudi = formatSaudiDateTime(new Date());

  const componentSummaryAr = componentsHealth
    ? `Twelve Data: ${componentsHealth.twelveData.status} | Supabase: ${componentsHealth.supabase.status} | Telegram: ${componentsHealth.telegram.status} | Cron: ${componentsHealth.cron.status}`
    : '';
  const componentSummaryEn = componentSummaryAr;

  if (!healthy && transitioned) {
    memoryWatchdogState = { state: 'degraded', reason };
    await db.from('execution_logs').insert({
      owner_id: ownerId,
      tool_name: 'gold_monitor_watchdog',
      action_summary: `Gold Monitor Outage Detected (${issueCode ?? 'degraded'})`,
      status: 'failed',
      input_payload: { issue_code: issueCode ?? 'unknown' },
      output_payload: { state: 'degraded', saudiTime: nowSaudi, componentsHealth: componentsHealth ?? null },
      error_message: reason,
    });

    const outageKey = `gold_watchdog_outage:${issueCode ?? 'degraded'}:${Math.floor(Date.now() / (60 * 60_000))}`;
    const alert = await sendDedupedTelegramAlert({
      db,
      ownerId,
      alertKey: outageKey,
      cooldownMinutes: 60,
      summary: `System Health Outage (${issueCode ?? 'degraded'})`,
      text:
        uiLanguage === 'ar'
          ? [
              `⚠️ تنبيه صحة النظام — J.A.R.V.I.S.`,
              `• الحالة: تعطل أو قدم في إحدى خدمات المراقبة`,
              `• السبب: ${reason ?? 'تعذر التحقق من سلامة الخدمة'}`,
              ...(componentSummaryAr ? [`• المكونات: ${componentSummaryAr}`] : []),
              `• الوقت بتوقيت السعودية: ${nowSaudi}`,
              `• الإجراء الوقائي: تم حجب إشارات التداول لحين استعادة الخدمة بالكامل.`,
            ].join('\n')
          : [
              `⚠️ System Health Outage — J.A.R.V.I.S.`,
              `• Status: Service outage or stale data detected`,
              `• Reason: ${reason ?? 'Unable to verify feed health'}`,
              ...(componentSummaryEn ? [`• Components: ${componentSummaryEn}`] : []),
              `• Saudi Time: ${nowSaudi}`,
              `• Safeguard: Trading signals suppressed until recovery.`,
            ].join('\n'),
    });
    return { transitioned: true, alertSent: alert.sent };
  }

  if (healthy && transitioned) {
    memoryWatchdogState = { state: 'healthy', reason: null };
    await db.from('execution_logs').insert({
      owner_id: ownerId,
      tool_name: 'gold_monitor_watchdog',
      action_summary: `System Health Recovered (${nowSaudi})`,
      status: 'success',
      input_payload: { recovery: true },
      output_payload: { state: 'healthy', saudiTime: nowSaudi, componentsHealth: componentsHealth ?? null },
    });

    const recoveryKey = `gold_watchdog_recovery:${Math.floor(Date.now() / (30 * 60_000))}`;
    const alert = await sendDedupedTelegramAlert({
      db,
      ownerId,
      alertKey: recoveryKey,
      cooldownMinutes: 30,
      summary: 'System Health Recovered',
      text:
        uiLanguage === 'ar'
          ? [
              `✅ تعافي النظام — J.A.R.V.I.S.`,
              `• الحالة: جميع خدمات المراقبة عادت للعمل بشكل سليم.`,
              ...(componentSummaryAr ? [`• المكونات: ${componentSummaryAr}`] : []),
              `• الوقت بتوقيت السعودية: ${nowSaudi}`,
            ].join('\n')
          : [
              `✅ System Health Recovered — J.A.R.V.I.S.`,
              `• Status: All gold monitoring services recovered cleanly.`,
              ...(componentSummaryEn ? [`• Components: ${componentSummaryEn}`] : []),
              `• Saudi Time: ${nowSaudi}`,
            ].join('\n'),
    });
    return { transitioned: true, alertSent: alert.sent };
  }

  return { transitioned: false, alertSent: false };
}
