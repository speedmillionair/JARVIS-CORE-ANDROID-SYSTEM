import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppLanguage, GeminiUsageSummary, ScheduledJobRecord } from '../types.ts';
import {
  getDailyTokenAlertLimit,
  getSwiftActionUrl,
  mintBackgroundOwnerJwt,
  runSwiftActionAgent,
} from '../agent/swiftActionEngine.ts';
import {
  isTelegramConfigured,
  isTelegramWebhookSecretConfigured,
  sendTelegramMessage,
} from '../integrations/telegram.ts';
import { isGoldMonitorJob, runProgrammaticGoldMonitor } from '../monitors/goldMonitor.ts';
import { sendDedupedTelegramAlert } from '../notifications/alertDedup.ts';
import { redactSecrets, sanitizePayloadForLog } from '../security/guards.ts';
import {
  computeNextRunDate,
  getScheduledWindowKey,
  getTodayDateKey,
  normalizeTimezone,
} from './cronUtils.ts';

const MAX_RETRY_ATTEMPTS = 3;
const MAX_OUTAGE_HOLD_MS = 6 * 60 * 60_000;
const LOCK_TTL_MS = 5 * 60_000;

export function isCronSecretConfigured(): boolean {
  return Boolean(process.env.CRON_WEBHOOK_SECRET?.trim());
}

export function verifyCronSecret(
  cronHeader: string | undefined,
  authHeader: string | undefined
): { configured: boolean; valid: boolean } {
  const expected = process.env.CRON_WEBHOOK_SECRET?.trim() ?? '';
  if (!expected) {
    return { configured: false, valid: false };
  }

  let provided = (cronHeader ?? '').trim();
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

function parseRetryState(
  lastStatus: string | null,
  jobId: string,
  anchorDate: Date
): { attempt: number; windowKey: string } {
  if (lastStatus && lastStatus.startsWith('retry_pending:')) {
    const firstColon = lastStatus.indexOf(':');
    const secondColon = lastStatus.indexOf(':', firstColon + 1);
    if (firstColon !== -1 && secondColon !== -1) {
      const prevAttempt = Number(lastStatus.slice(firstColon + 1, secondColon));
      const existingWindow = lastStatus.slice(secondColon + 1);
      if (Number.isFinite(prevAttempt) && prevAttempt >= 1 && existingWindow) {
        return { attempt: prevAttempt + 1, windowKey: existingWindow };
      }
    }
  }
  return {
    attempt: 1,
    windowKey: getScheduledWindowKey(jobId, anchorDate),
  };
}

function isActivelyLocked(lastStatus: string | null, nowMs: number): boolean {
  if (!lastStatus || !lastStatus.startsWith('running:')) {
    return false;
  }
  const parts = lastStatus.split(':');
  // Format: running:<lockId>:<expiresMs>
  const expiresMs = Number(parts[2] ?? '0');
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

async function resolveOwnerContext(db: SupabaseClient): Promise<{
  ownerId: string;
  uiLanguage: AppLanguage;
  timezone: string;
} | null> {
  const { data: lockRow } = await db
    .from('system_owner_lock')
    .select('owner_user_id')
    .eq('id', 1)
    .maybeSingle();

  if (!lockRow?.owner_user_id) {
    return null;
  }

  const ownerId = String(lockRow.owner_user_id);
  const { data: prefs } = await db
    .from('owner_preferences')
    .select('language, timezone')
    .eq('owner_id', ownerId)
    .maybeSingle();

  const uiLanguage: AppLanguage = prefs?.language === 'en' ? 'en' : 'ar';
  const timezone = normalizeTimezone(prefs?.timezone as string | undefined);
  return { ownerId, uiLanguage, timezone };
}

async function ensureAutomationThread(
  db: SupabaseClient,
  ownerId: string,
  uiLanguage: AppLanguage
): Promise<string> {
  const title = 'Scheduled Automation (24/7)';
  const { data: existing } = await db
    .from('conversations')
    .select('id')
    .eq('owner_id', ownerId)
    .eq('title', title)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existing?.id) {
    await db
      .from('conversations')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', existing.id);
    return String(existing.id);
  }

  const { data: created, error } = await db
    .from('conversations')
    .insert({ owner_id: ownerId, title, language: uiLanguage })
    .select('id')
    .single();

  if (error || !created?.id) {
    throw new Error(error?.message ?? 'Failed to initialize automation conversation thread.');
  }
  return String(created.id);
}

export interface JobRunOutcome {
  jobId: string;
  jobName: string;
  outcome: 'success' | 'awaiting_approval' | 'retry_scheduled' | 'failed' | 'skipped_duplicate' | 'skipped_locked';
  attempt?: number;
  error?: string;
}

async function executeClaimedJob(params: {
  db: SupabaseClient;
  job: ScheduledJobRecord;
  ownerId: string;
  uiLanguage: AppLanguage;
  timezone: string;
  windowKey: string;
  attempt: number;
  forceImmediate?: boolean;
}): Promise<JobRunOutcome> {
  const { db, job, ownerId, uiLanguage, timezone, windowKey, attempt, forceImmediate } = params;
  const now = new Date();
  const nowIso = now.toISOString();
  const nextCronDate = computeNextRunDate(job.cron_expression, now, timezone);
  const nextCronIso = nextCronDate ? nextCronDate.toISOString() : new Date(now.getTime() + 3600_000).toISOString();

  // Idempotency guard: skip if this exact scheduled window already succeeded in execution_logs
  if (!forceImmediate) {
    const { data: priorSuccess } = await db
      .from('execution_logs')
      .select('id')
      .eq('owner_id', ownerId)
      .eq('tool_name', 'scheduled_job_run')
      .eq('status', 'success')
      .contains('input_payload', { idempotency_key: windowKey })
      .limit(1)
      .maybeSingle();

    if (priorSuccess) {
      await db
        .from('scheduled_jobs')
        .update({ last_status: 'success', next_run_at: nextCronIso })
        .eq('id', job.id);
      return { jobId: job.id, jobName: job.name, outcome: 'skipped_duplicate' };
    }
  }

  // Respect existing approval gate for approval_required jobs
  if (job.risk_tier === 'approval_required' && !forceImmediate) {
    const { data: existingApproval } = await db
      .from('tool_approvals')
      .select('id')
      .eq('owner_id', ownerId)
      .eq('action_type', 'run_scheduled_job')
      .eq('status', 'pending')
      .contains('payload', { job_id: job.id })
      .limit(1)
      .maybeSingle();

    if (!existingApproval) {
      await db.from('tool_approvals').insert({
        owner_id: ownerId,
        action_type: 'run_scheduled_job',
        risk_level: 'sensitive_comm',
        title:
          uiLanguage === 'ar'
            ? `مهمة مجدولة تتطلب موافقة: ${job.name}`
            : `Scheduled job requires approval: ${job.name}`,
        summary: job.prompt_instruction,
        payload: {
          job_id: job.id,
          job_name: job.name,
          prompt_instruction: job.prompt_instruction,
          window_key: windowKey,
        },
        status: 'pending',
      });

      if (isTelegramConfigured()) {
        const msg =
          uiLanguage === 'ar'
            ? `تنبيه موافقة — J.A.R.V.I.S.\nالمهمة المجدولة "${job.name}" تتطلب موافقتك الصريحة قبل التنفيذ.\nيرجى المراجعة من تبويب السجلات والموافقات داخل التطبيق.`
            : `Approval Required — J.A.R.V.I.S.\nScheduled job "${job.name}" requires your explicit approval before running.\nPlease review it in the Approvals & Logs view.`;
        await sendTelegramMessage(msg);
      }
    }

    await db
      .from('scheduled_jobs')
      .update({
        last_run_at: nowIso,
        next_run_at: nextCronIso,
        last_status: 'awaiting_approval',
      })
      .eq('id', job.id);

    await db.from('execution_logs').insert({
      owner_id: ownerId,
      tool_name: 'scheduled_job_run',
      action_summary: `Scheduled job queued for approval: ${job.name}`,
      status: 'awaiting_approval',
      input_payload: {
        job_id: job.id,
        job_name: job.name,
        idempotency_key: windowKey,
        attempt,
      },
      output_payload: { approvalRequired: true },
    });

    return { jobId: job.id, jobName: job.name, outcome: 'awaiting_approval', attempt };
  }

  // Programmatic Gold Price & Breakout Monitor (zero Gemini calls on every check; Twelve Data strict)
  if (isGoldMonitorJob(job)) {
    const startedAt = Date.now();
    try {
      const goldResult = await runProgrammaticGoldMonitor({
        db,
        ownerId,
        uiLanguage,
        timezone,
        promptInstruction: job.prompt_instruction,
        notifyOnBreakout: true,
        notifyOnNoBreakout: Boolean(forceImmediate),
      });

      const durationMs = Date.now() - startedAt;
      const zeroUsage: GeminiUsageSummary = {
        model: 'programmatic-engine',
        promptTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      };

      const h1Label = goldResult.snapshot.h1 ? `H1:${goldResult.snapshot.h1.status}` : '';
      const h4Label = goldResult.snapshot.h4 ? `H4:${goldResult.snapshot.h4.status}` : '';

      await db
        .from('scheduled_jobs')
        .update({
          last_run_at: nowIso,
          next_run_at: nextCronIso,
          last_status: 'success',
        })
        .eq('id', job.id);

      await db.from('execution_logs').insert({
        owner_id: ownerId,
        tool_name: 'scheduled_job_run',
        action_summary: `Programmatic XAU/USD check: $${goldResult.snapshot.currentPrice.toFixed(2)} (${h1Label} · ${h4Label} · Score ${goldResult.snapshot.signalAssessment?.qualityScore ?? 0}/100)`,
        status: 'success',
        input_payload: {
          job_id: job.id,
          job_name: job.name,
          idempotency_key: windowKey,
          attempt,
          mode: 'programmatic_gold_monitor',
        },
        output_payload: {
          programmatic: true,
          usage: zeroUsage,
          snapshot: goldResult.snapshot,
          breakouts: goldResult.breakouts,
          alertDeliveries: goldResult.alertDeliveries,
          persisted: goldResult.persisted,
        },
        duration_ms: durationMs,
      });

      return { jobId: job.id, jobName: job.name, outcome: 'success', attempt };
    } catch (goldErr) {
      const durationMs = Date.now() - startedAt;
      const errorMsg =
        goldErr instanceof Error ? goldErr.message : 'Programmatic Twelve Data gold check failed.';

      await db
        .from('scheduled_jobs')
        .update({
          last_run_at: nowIso,
          next_run_at: nextCronIso,
          last_status: 'failed',
        })
        .eq('id', job.id);

      await db.from('execution_logs').insert({
        owner_id: ownerId,
        tool_name: 'scheduled_job_run',
        action_summary: `Programmatic XAU/USD monitor failed: ${job.name}`,
        status: 'failed',
        input_payload: {
          job_id: job.id,
          job_name: job.name,
          idempotency_key: windowKey,
          attempt,
          mode: 'programmatic_gold_monitor',
        },
        output_payload: { programmatic: true, provider: 'twelvedata' },
        error_message: errorMsg,
        duration_ms: durationMs,
      });

      await sendDedupedTelegramAlert({
        db,
        ownerId,
        alertKey: `job_err:${windowKey}`,
        cooldownMinutes: 180,
        summary: `Twelve Data XAU/USD monitor alert (${job.name})`,
        text:
          uiLanguage === 'ar'
            ? `تنبيه مراقب الذهب (Twelve Data) — "${job.name}": تعذر جلب بيانات XAU/USD.\nالسبب: ${errorMsg}\nيرجى التحقق من مفتاح TWELVE_DATA_API_KEY في صفحة API Integrations.`
            : `XAU/USD Gold Monitor Alert "${job.name}": Unable to fetch Twelve Data candles.\nReason: ${errorMsg}\nCheck TWELVE_DATA_API_KEY in API Integrations.`,
      });

      return {
        jobId: job.id,
        jobName: job.name,
        outcome: 'failed',
        attempt,
        error: errorMsg,
      };
    }
  }

  const startedAt = Date.now();
  try {
    const conversationId = await ensureAutomationThread(db, ownerId, uiLanguage);
    await db.from('messages').insert({
      owner_id: ownerId,
      conversation_id: conversationId,
      role: 'user',
      content: `[Scheduled: ${job.name}] ${job.prompt_instruction}`,
      sources: [],
      tool_events: [],
    });

    const bgSession = await mintBackgroundOwnerJwt(db);
    if (!bgSession) {
      throw new Error(
        uiLanguage === 'ar'
          ? 'تعذر إنشاء جلسة Supabase Auth JWT للمهمة المجدولة (تأكد من SUPABASE_SERVICE_ROLE_KEY).'
          : 'Unable to mint Supabase Auth JWT for background scheduled job.'
      );
    }

    const agentResult = await runSwiftActionAgent({
      db,
      ownerId,
      userJwt: bgSession.jwt,
      conversationId,
      userMessage: job.prompt_instruction,
      task: 'chat',
      uiLanguage,
    });

    const durationMs = Date.now() - startedAt;

    await db.from('messages').insert({
      owner_id: ownerId,
      conversation_id: conversationId,
      role: 'assistant',
      content: agentResult.replyText,
      sources: [],
      tool_events: agentResult.toolEvents,
    });

    await db
      .from('scheduled_jobs')
      .update({
        last_run_at: nowIso,
        next_run_at: nextCronIso,
        last_status: 'success',
      })
      .eq('id', job.id);

    await db.from('execution_logs').insert({
      owner_id: ownerId,
      conversation_id: conversationId,
      tool_name: 'scheduled_job_run',
      action_summary: `Executed scheduled job via swift-action: ${job.name}`,
      status: 'success',
      input_payload: sanitizePayloadForLog({
        job_id: job.id,
        job_name: job.name,
        idempotency_key: windowKey,
      }),
      output_payload: sanitizePayloadForLog({
        usage: agentResult.usage,
        replyPreview: agentResult.replyText.slice(0, 500),
      }),
      duration_ms: durationMs,
    });

    if (isTelegramConfigured()) {
      const tgText =
        uiLanguage === 'ar'
          ? `مهمة مجدولة مكتملة: ${job.name}\n\n${agentResult.replyText.slice(0, 3200)}\n\nالاستهلاك: ${agentResult.usage.totalTokens.toLocaleString('en-US')} توكن · ${agentResult.usage.model}`
          : `Scheduled Job Completed: ${job.name}\n\n${agentResult.replyText.slice(0, 3200)}\n\nUsage: ${agentResult.usage.totalTokens.toLocaleString('en-US')} tokens · ${agentResult.usage.model}`;

      await sendTelegramMessage(tgText);
    }

    return {
      jobId: job.id,
      jobName: job.name,
      outcome: 'success',
      attempt,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const rawError = err instanceof Error ? err.message : 'Scheduled job execution failed.';
    const errorMsg = redactSecrets(rawError);

    // Do NOT schedule rapid automatic retries so OpenRouter/swift-action quota is never wasted
    await db
      .from('scheduled_jobs')
      .update({
        last_run_at: nowIso,
        next_run_at: nextCronIso,
        last_status: 'failed',
      })
      .eq('id', job.id);

    await db.from('execution_logs').insert({
      owner_id: ownerId,
      tool_name: 'scheduled_job_run',
      action_summary: `Scheduled job failed (no blind retry): ${job.name}`,
      status: 'failed',
      input_payload: sanitizePayloadForLog({
        job_id: job.id,
        job_name: job.name,
        idempotency_key: windowKey,
      }),
      output_payload: { noBlindRetry: true },
      error_message: errorMsg,
      duration_ms: durationMs,
    });

    await sendDedupedTelegramAlert({
      db,
      ownerId,
      alertKey: `job_perm_fail:${windowKey}`,
      cooldownMinutes: 360,
      summary: `Scheduled job failure alert (${job.name})`,
      text:
        uiLanguage === 'ar'
          ? `تعذر تنفيذ المهمة المجدولة عبر swift-action: "${job.name}".\nالسبب: ${errorMsg}`
          : `Scheduled Job Failed via swift-action: "${job.name}".\nError: ${errorMsg}`,
      meta: { job_id: job.id, window_key: windowKey },
    });

    return {
      jobId: job.id,
      jobName: job.name,
      outcome: 'failed',
      attempt,
      error: errorMsg,
    };
  }
}

export async function runDueScheduledJobs(db: SupabaseClient): Promise<{
  checked: number;
  results: JobRunOutcome[];
}> {
  const ownerCtx = await resolveOwnerContext(db);
  if (!ownerCtx) {
    return { checked: 0, results: [] };
  }

  const { ownerId, uiLanguage, timezone } = ownerCtx;
  const { data: jobs, error } = await db
    .from('scheduled_jobs')
    .select('*')
    .eq('owner_id', ownerId)
    .eq('enabled', true)
    .order('created_at', { ascending: true });

  if (error || !jobs) {
    throw new Error(error?.message ?? 'Failed to query scheduled jobs.');
  }

  const now = new Date();
  const nowMs = now.getTime();
  const results: JobRunOutcome[] = [];

  for (const rawJob of jobs) {
    const job = rawJob as ScheduledJobRecord;

    if (isActivelyLocked(job.last_status, nowMs)) {
      results.push({ jobId: job.id, jobName: job.name, outcome: 'skipped_locked' });
      continue;
    }

    const dueAtMs = job.next_run_at ? new Date(job.next_run_at).getTime() : 0;
    if (job.next_run_at && dueAtMs > nowMs) {
      continue;
    }

    const anchorDate = job.next_run_at ? new Date(job.next_run_at) : now;
    const { attempt, windowKey } = parseRetryState(job.last_status, job.id, anchorDate);
    const lockToken = `running:${crypto.randomUUID().slice(0, 8)}:${nowMs + LOCK_TTL_MS}`;

    let claimQuery = db
      .from('scheduled_jobs')
      .update({ last_status: lockToken })
      .eq('id', job.id)
      .eq('enabled', true);

    claimQuery =
      job.last_status === null
        ? claimQuery.is('last_status', null)
        : claimQuery.eq('last_status', job.last_status);

    const { data: claimed } = await claimQuery.select('*').maybeSingle();
    if (!claimed) {
      results.push({ jobId: job.id, jobName: job.name, outcome: 'skipped_locked' });
      continue;
    }

    const outcome = await executeClaimedJob({
      db,
      job: claimed as ScheduledJobRecord,
      ownerId,
      uiLanguage,
      timezone,
      windowKey,
      attempt,
    });
    results.push(outcome);
  }

  return { checked: jobs.length, results };
}

export async function runSingleScheduledJobNow(
  db: SupabaseClient,
  ownerId: string,
  jobId: string
): Promise<JobRunOutcome> {
  const { data: job, error } = await db
    .from('scheduled_jobs')
    .select('*')
    .eq('id', jobId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error || !job) {
    throw new Error(error?.message ?? 'Scheduled job not found.');
  }

  const { data: prefs } = await db
    .from('owner_preferences')
    .select('language, timezone')
    .eq('owner_id', ownerId)
    .maybeSingle();

  const uiLanguage: AppLanguage = prefs?.language === 'en' ? 'en' : 'ar';
  const timezone = normalizeTimezone(prefs?.timezone as string | undefined);
  const typedJob = job as ScheduledJobRecord;
  const nowMs = Date.now();

  if (isActivelyLocked(typedJob.last_status, nowMs)) {
    return { jobId: typedJob.id, jobName: typedJob.name, outcome: 'skipped_locked' };
  }

  const lockToken = `running:${crypto.randomUUID().slice(0, 8)}:${nowMs + LOCK_TTL_MS}`;
  await db
    .from('scheduled_jobs')
    .update({ last_status: lockToken })
    .eq('id', typedJob.id)
    .eq('owner_id', ownerId);

  return executeClaimedJob({
    db,
    job: typedJob,
    ownerId,
    uiLanguage,
    timezone,
    windowKey: `manual:${typedJob.id}:${nowMs}`,
    attempt: 1,
    forceImmediate: true,
  });
}

export async function runDailyHealthCheck(
  db: SupabaseClient,
  options: { force?: boolean; targetOwnerId?: string } = {}
): Promise<{
  ok: boolean;
  skippedDuplicate?: boolean;
  telegramSent: boolean;
  summary: Record<string, unknown>;
}> {
  let ownerId = options.targetOwnerId;
  let uiLanguage: AppLanguage = 'ar';
  let timezone = 'Asia/Riyadh';

  if (!ownerId) {
    const ctx = await resolveOwnerContext(db);
    if (!ctx) {
      throw new Error('Owner account is not initialized yet.');
    }
    ownerId = ctx.ownerId;
    uiLanguage = ctx.uiLanguage;
    timezone = ctx.timezone;
  } else {
    const { data: prefs } = await db
      .from('owner_preferences')
      .select('language, timezone')
      .eq('owner_id', ownerId)
      .maybeSingle();
    uiLanguage = prefs?.language === 'en' ? 'en' : 'ar';
    timezone = normalizeTimezone(prefs?.timezone as string | undefined);
  }

  const todayKey = getTodayDateKey(timezone);
  const lookback24h = new Date(Date.now() - 24 * 60 * 60_000).toISOString();

  if (!options.force) {
    const { data: existingToday } = await db
      .from('execution_logs')
      .select('id')
      .eq('owner_id', ownerId)
      .eq('tool_name', 'daily_health_check')
      .eq('status', 'success')
      .contains('input_payload', { date_key: todayKey })
      .limit(1)
      .maybeSingle();

    if (existingToday) {
      return {
        ok: true,
        skippedDuplicate: true,
        telegramSent: false,
        summary: { dateKey: todayKey, note: 'Already reported today' },
      };
    }
  }

  // Check Supabase + Gemini + Telegram Webhook + 24h logs & pending approvals
  const [{ error: sbErr }, { data: logs24h }, { data: pendingApprovals }] = await Promise.all([
    db.from('system_owner_lock').select('id').eq('id', 1).maybeSingle(),
    db
      .from('execution_logs')
      .select('tool_name, status, output_payload, created_at')
      .eq('owner_id', ownerId)
      .gte('created_at', lookback24h)
      .limit(500),
    db
      .from('tool_approvals')
      .select('id')
      .eq('owner_id', ownerId)
      .eq('status', 'pending'),
  ]);

  let webhookHealthy = false;
  let webhookUrl = '';
  let webhookError: string | null = null;
  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '';

  if (tgToken) {
    try {
      const whRes = await fetch(
        `https://api.telegram.org/bot${encodeURIComponent(tgToken)}/getWebhookInfo`
      );
      const whJson = (await whRes.json()) as {
        ok?: boolean;
        result?: { url?: string; last_error_message?: string };
      };
      if (whRes.ok && whJson.ok) {
        webhookUrl = whJson.result?.url ?? '';
        webhookError = whJson.result?.last_error_message ?? null;
        webhookHealthy = Boolean(webhookUrl) && !webhookError;
      }
    } catch {
      webhookError = 'Network error checking Telegram getWebhookInfo';
    }
  }

  let jobsSuccess = 0;
  let jobsFailed = 0;
  let jobsAwaiting = 0;
  let todayTokens = 0;
  let todayCostUsd = 0;

  for (const row of logs24h ?? []) {
    const tool = String(row.tool_name ?? '');
    const status = String(row.status ?? '');
    if (tool === 'scheduled_job_run') {
      if (status === 'success') jobsSuccess++;
      else if (status === 'failed') jobsFailed++;
      else if (status === 'awaiting_approval') jobsAwaiting++;
    }

    const rowKey = getTodayDateKey(timezone, new Date(String(row.created_at)));
    if (
      rowKey === todayKey &&
      (tool === 'swift_action_turn' ||
        tool === 'gemini_agent_turn' ||
        tool === 'telegram_webhook_reply' ||
        tool === 'scheduled_job_run')
    ) {
      const out = (row.output_payload ?? {}) as Record<string, unknown>;
      const usage = (out.usage ?? null) as Partial<GeminiUsageSummary> | null;
      if (usage && typeof usage.totalTokens === 'number') {
        todayTokens += usage.totalTokens;
      }
      if (usage && typeof usage.estimatedCostUsd === 'number') {
        todayCostUsd += usage.estimatedCostUsd;
      }
    }
  }

  todayCostUsd = Number(todayCostUsd.toFixed(6));
  const dailyLimit = getDailyTokenAlertLimit();
  const pendingCount = (pendingApprovals ?? []).length;
  const supabaseOk = !sbErr;
  const swiftActionOk = Boolean(getSwiftActionUrl());
  const overallOk = supabaseOk && swiftActionOk && (isTelegramConfigured() ? webhookHealthy : true);

  const reportText =
    uiLanguage === 'ar'
      ? [
          `تقرير الصحة اليومي — J.A.R.V.I.S. (${todayKey})`,
          `• قاعدة البيانات (Supabase): ${supabaseOk ? 'متصلة وسليمة' : 'يوجد خطأ اتصال'}`,
          `• محرك الذكاء (swift-action): ${swiftActionOk ? 'مهيأ' : 'غير مهيأ'}`,
          `• Telegram Webhook: ${webhookHealthy ? 'نشط' : webhookError ? `تحذير (${webhookError})` : 'غير مسجّل'}`,
          `• المهام المجدولة (24 ساعة): نجح ${jobsSuccess} · فشل ${jobsFailed} · بانتظار موافقة ${jobsAwaiting}`,
          `• طلبات الموافقة المعلقة: ${pendingCount}`,
          `• استهلاك التوكن اليوم: ${todayTokens.toLocaleString('en-US')} / ${dailyLimit.toLocaleString('en-US')}`,
        ].join('\n')
      : [
          `Daily Health Report — J.A.R.V.I.S. (${todayKey})`,
          `• Supabase DB: ${supabaseOk ? 'Healthy' : 'Connection error'}`,
          `• AI Engine (swift-action): ${swiftActionOk ? 'Configured' : 'Missing'}`,
          `• Telegram Webhook: ${webhookHealthy ? 'Active' : webhookError ? `Warning (${webhookError})` : 'Not set'}`,
          `• Scheduled Jobs (24h): ${jobsSuccess} success · ${jobsFailed} failed · ${jobsAwaiting} awaiting approval`,
          `• Pending Approvals: ${pendingCount}`,
          `• AI Tokens Today: ${todayTokens.toLocaleString('en-US')} / ${dailyLimit.toLocaleString('en-US')}`,
        ].join('\n');

  let telegramSent = false;
  if (isTelegramConfigured()) {
    const sent = await sendTelegramMessage(reportText);
    telegramSent = sent.ok;
  }

  const summary = {
    dateKey: todayKey,
    supabaseOk,
    swiftActionOk,
    webhookHealthy,
    webhookSecretConfigured: isTelegramWebhookSecretConfigured(),
    jobsSuccess,
    jobsFailed,
    jobsAwaiting,
    pendingCount,
    todayTokens,
    todayCostUsd,
    dailyLimit,
    telegramSent,
  };

  await db.from('execution_logs').insert({
    owner_id: ownerId,
    tool_name: 'daily_health_check',
    action_summary: `Daily health digest (${todayKey}): ${overallOk ? 'Healthy' : 'Attention needed'}`,
    status: overallOk ? 'success' : 'failed',
    input_payload: { date_key: todayKey, forced: Boolean(options.force) },
    output_payload: summary,
  });

  return { ok: overallOk, telegramSent, summary };
}
