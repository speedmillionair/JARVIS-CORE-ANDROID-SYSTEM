import type { SupabaseClient } from '@supabase/supabase-js';
import { isTelegramConfigured, sendTelegramMessage } from '../integrations/telegram.ts';

export interface DedupedAlertParams {
  db: SupabaseClient;
  ownerId: string;
  alertKey: string;
  eventId?: string;
  text: string;
  summary: string;
  cooldownMinutes?: number;
  maxRetries?: number;
  isTest?: boolean;
  meta?: Record<string, unknown>;
}

export interface DedupedAlertResult {
  sent: boolean;
  deduped: boolean;
  attempts: number;
  messageId?: number;
  error?: string;
  eventId?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendDedupedTelegramAlert(
  params: DedupedAlertParams
): Promise<DedupedAlertResult> {
  const {
    db,
    ownerId,
    alertKey,
    eventId,
    text,
    summary,
    cooldownMinutes = 60,
    maxRetries = 3,
    isTest = false,
    meta = {},
  } = params;

  const sinceIso = new Date(Date.now() - cooldownMinutes * 60_000).toISOString();

  // Only treat an event as already sent if a PRIOR log has status === 'success' (confirmed Telegram HTTP ok:true)
  try {
    if (eventId) {
      const { data: existingByEventId } = await db
        .from('execution_logs')
        .select('id, output_payload')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'telegram_alert_dedup')
        .eq('status', 'success')
        .contains('input_payload', { event_id: eventId })
        .limit(1)
        .maybeSingle();

      if (existingByEventId) {
        return { sent: false, deduped: true, attempts: 0, eventId };
      }
    }

    const { data: existingByKey } = await db
      .from('execution_logs')
      .select('id')
      .eq('owner_id', ownerId)
      .eq('tool_name', 'telegram_alert_dedup')
      .eq('status', 'success')
      .contains('input_payload', { alert_key: alertKey })
      .gte('created_at', sinceIso)
      .limit(1)
      .maybeSingle();

    if (existingByKey) {
      return { sent: false, deduped: true, attempts: 0, eventId };
    }
  } catch {
    // Non-blocking lookup fallback; proceed safely if transient read fails
  }

  if (!isTelegramConfigured()) {
    return {
      sent: false,
      deduped: false,
      attempts: 0,
      eventId,
      error: 'Telegram credentials are not configured.',
    };
  }

  const boundedAttempts = Math.min(Math.max(Math.round(maxRetries), 1), 3);
  const backoffsMs = [0, 600, 1500];
  let delivery: Awaited<ReturnType<typeof sendTelegramMessage>> = {
    ok: false,
    error: 'Telegram send not attempted.',
  };
  let attempts = 0;

  for (let i = 0; i < boundedAttempts; i++) {
    if (backoffsMs[i] > 0) {
      await sleep(backoffsMs[i]);
    }
    attempts = i + 1;
    delivery = await sendTelegramMessage(text);
    if (delivery.ok) {
      break;
    }
  }

  // Persist audit record; status is ONLY 'success' when Telegram returned HTTP 200 & ok:true
  try {
    await db.from('execution_logs').insert({
      owner_id: ownerId,
      tool_name: 'telegram_alert_dedup',
      action_summary: summary,
      status: delivery.ok ? 'success' : 'failed',
      input_payload: {
        alert_key: alertKey,
        ...(eventId ? { event_id: eventId } : {}),
        cooldown_minutes: cooldownMinutes,
        is_test: isTest,
        ...meta,
      },
      output_payload: {
        telegram_ok: delivery.ok,
        message_id: delivery.messageId ?? null,
        attempts,
        confirmed_sent_at: delivery.ok ? new Date().toISOString() : null,
      },
      error_message: delivery.ok ? null : (delivery.error ?? 'Telegram delivery failed.'),
    });
  } catch {
    // Never throw from audit logging
  }

  return {
    sent: delivery.ok,
    deduped: false,
    attempts,
    messageId: delivery.messageId,
    error: delivery.error,
    eventId,
  };
}
