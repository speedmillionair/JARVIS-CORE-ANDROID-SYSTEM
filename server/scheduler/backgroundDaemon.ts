import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  GoldMonitorSnapshot,
  GoldMonitoringStatusReport,
  ScheduledJobRecord,
} from '../types.ts';
import { createServiceClient } from '../supabase.ts';
import { isTelegramConfigured } from '../integrations/telegram.ts';
import { isGoldMonitorJob } from '../monitors/goldMonitor.ts';
import {
  computeGoldPerformanceAnalytics,
  evaluateFullComponentsHealth,
  runDailyGoldMarketReport,
} from '../monitors/goldReporting.ts';
import { computeNextRunDate, normalizeTimezone } from './cronUtils.ts';
import { isCronSecretConfigured, runDueScheduledJobs } from './jobRunner.ts';
import {
  createSupabaseDemoStore,
  evaluateOpenPositionsTick,
} from '../demo/demoTradingEngine.ts';

const DEFAULT_GOLD_JOB_CRON = '*/5 * * * *';
const DEFAULT_GOLD_JOB_NAME = 'مراقب الذهب الذكي 24/7 (XAU/USD · H1 & H4)';
const DEFAULT_GOLD_JOB_PROMPT =
  '[MODE:GOLD_MONITOR] مراقبة الذهب XAU/USD على فريمي H1 وH4، كشف القمم والقيعان، الاختراقات المؤكدة، سحب السيولة، BOS/CHoCH/FVG/OB، وإرسال تنبيهات Telegram تلقائياً.';

const daemonState: {
  running: boolean;
  tickInFlight: boolean;
  startedAt: string | null;
  lastTickAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  intervalHandle: ReturnType<typeof setInterval> | null;
} = {
  running: false,
  tickInFlight: false,
  startedAt: null,
  lastTickAt: null,
  lastSuccessAt: null,
  lastError: null,
  intervalHandle: null,
};

export function getDaemonRuntimeState() {
  return {
    running: daemonState.running,
    tickInFlight: daemonState.tickInFlight,
    startedAt: daemonState.startedAt,
    lastTickAt: daemonState.lastTickAt,
    lastSuccessAt: daemonState.lastSuccessAt,
    lastError: daemonState.lastError,
  };
}

function getCurrentKsaHour(): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  return h === 24 ? 0 : h;
}

export async function ensureActiveGoldMonitorJob(
  db: SupabaseClient
): Promise<ScheduledJobRecord | null> {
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
    .select('timezone')
    .eq('owner_id', ownerId)
    .maybeSingle();
  const timezone = normalizeTimezone((prefs?.timezone as string | undefined) ?? 'Asia/Riyadh');

  const { data: jobs, error } = await db
    .from('scheduled_jobs')
    .select('*')
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  const typedJobs = (jobs ?? []) as ScheduledJobRecord[];
  const existingGoldJob = typedJobs.find((j) => isGoldMonitorJob(j)) ?? null;

  if (!existingGoldJob) {
    const { data: created, error: createErr } = await db
      .from('scheduled_jobs')
      .insert({
        owner_id: ownerId,
        name: DEFAULT_GOLD_JOB_NAME,
        cron_expression: DEFAULT_GOLD_JOB_CRON,
        prompt_instruction: DEFAULT_GOLD_JOB_PROMPT,
        risk_tier: 'low_risk',
        enabled: true,
        next_run_at: new Date().toISOString(),
        last_status: 'scheduled',
      })
      .select('*')
      .single();

    if (createErr || !created) {
      throw new Error(createErr?.message ?? 'Failed to initialize 24/7 XAU/USD scheduled job.');
    }
    return created as ScheduledJobRecord;
  }

  const updates: Record<string, unknown> = {};
  if (!existingGoldJob.enabled) {
    updates.enabled = true;
    updates.last_status = 'scheduled';
  }
  if (!existingGoldJob.next_run_at) {
    const next = computeNextRunDate(existingGoldJob.cron_expression || DEFAULT_GOLD_JOB_CRON, new Date(), timezone);
    updates.next_run_at = (next ?? new Date()).toISOString();
  }

  if (Object.keys(updates).length > 0) {
    const { data: updated } = await db
      .from('scheduled_jobs')
      .update(updates)
      .eq('id', existingGoldJob.id)
      .eq('owner_id', ownerId)
      .select('*')
      .maybeSingle();
    if (updated) {
      return updated as ScheduledJobRecord;
    }
  }

  return existingGoldJob;
}

export async function runBackgroundSchedulerTick(): Promise<void> {
  if (daemonState.tickInFlight) {
    return;
  }

  const serviceClient = createServiceClient();
  if (!serviceClient) {
    return;
  }

  daemonState.tickInFlight = true;
  daemonState.lastTickAt = new Date().toISOString();

  try {
    const job = await ensureActiveGoldMonitorJob(serviceClient);
    await runDueScheduledJobs(serviceClient);

    // Trigger automated Daily Gold Report once per Saudi day at/after 21:00 KSA (deduped strictly by dateKeyKsa)
    if (job?.owner_id && getCurrentKsaHour() >= 21) {
      const { data: prefs } = await serviceClient
        .from('owner_preferences')
        .select('language')
        .eq('owner_id', job.owner_id)
        .maybeSingle();
      const lang = prefs?.language === 'en' ? 'en' : 'ar';
      await runDailyGoldMarketReport(serviceClient, job.owner_id, {
        uiLanguage: lang,
        force: false,
      }).catch(() => undefined);
    }

    // Isolated DRY_RUN_ONLY demo SL/TP & mark-price evaluation (never affects XAU/USD Gold monitor)
    if (job?.owner_id) {
      const demoStore = createSupabaseDemoStore(serviceClient);
      await evaluateOpenPositionsTick(demoStore, String(job.owner_id), false).catch(() => undefined);
      await evaluateOpenPositionsTick(demoStore, String(job.owner_id), true).catch(() => undefined);
    }

    daemonState.lastSuccessAt = new Date().toISOString();
    daemonState.lastError = null;
  } catch (err) {
    daemonState.lastError = err instanceof Error ? err.message : 'Background scheduler tick failed.';
  } finally {
    daemonState.tickInFlight = false;
  }
}

export function startBackgroundAutomationDaemon(intervalMs = 60_000): void {
  if (daemonState.running && daemonState.intervalHandle) {
    return;
  }

  daemonState.running = true;
  daemonState.startedAt = new Date().toISOString();

  setTimeout(() => {
    void runBackgroundSchedulerTick();
  }, 4_000);

  daemonState.intervalHandle = setInterval(() => {
    void runBackgroundSchedulerTick();
  }, intervalMs);

  if (typeof daemonState.intervalHandle.unref === 'function') {
    daemonState.intervalHandle.unref();
  }
}

export async function buildGoldMonitoringStatusReport(
  db: SupabaseClient,
  ownerId: string
): Promise<GoldMonitoringStatusReport> {
  const since24h = new Date(Date.now() - 24 * 3600_000).toISOString();

  const [jobsRes, snapRes, alertRes, watchdogRes, alerts24hRes, dailyRepRes, perfRes] =
    await Promise.all([
      db
        .from('scheduled_jobs')
        .select('*')
        .eq('owner_id', ownerId)
        .order('created_at', { ascending: true }),
      db
        .from('execution_logs')
        .select('tool_name, status, output_payload, created_at, error_message')
        .eq('owner_id', ownerId)
        .in('tool_name', ['programmatic_gold_check', 'scheduled_job_run'])
        .order('created_at', { ascending: false })
        .limit(20),
      db
        .from('execution_logs')
        .select('action_summary, status, created_at, input_payload, output_payload')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'telegram_alert_dedup')
        .eq('status', 'success')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db
        .from('execution_logs')
        .select('status, error_message, created_at')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'gold_monitor_watchdog')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db
        .from('execution_logs')
        .select('id, input_payload')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'telegram_alert_dedup')
        .eq('status', 'success')
        .gte('created_at', since24h)
        .limit(200),
      db
        .from('execution_logs')
        .select('created_at')
        .eq('owner_id', ownerId)
        .eq('tool_name', 'daily_gold_report')
        .eq('status', 'success')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      computeGoldPerformanceAnalytics(db, ownerId),
    ]);

  const jobs = (jobsRes.data ?? []) as ScheduledJobRecord[];
  const activeGoldJob = jobs.find((j) => isGoldMonitorJob(j)) ?? null;

  let latestSnapshot: GoldMonitorSnapshot | null = null;
  let lastSuccessfulRunAt: string | null = activeGoldJob?.last_run_at ?? null;
  let lastRunStatus: string | null = activeGoldJob?.last_status ?? null;

  for (const row of snapRes.data ?? []) {
    const out = (row.output_payload ?? {}) as Record<string, unknown>;
    if (out.programmatic === true && out.is_test !== true && out.snapshot && typeof out.snapshot === 'object') {
      if (!latestSnapshot) {
        latestSnapshot = out.snapshot as GoldMonitorSnapshot;
      }
      if (row.status === 'success' && !lastSuccessfulRunAt) {
        lastSuccessfulRunAt = String(row.created_at);
      }
      if (!lastRunStatus) {
        lastRunStatus = String(row.status);
      }
      break;
    }
  }

  const latestSuccessLog = (snapRes.data ?? []).find(
    (r) =>
      r.status === 'success' &&
      (r.output_payload as Record<string, unknown> | null)?.programmatic === true &&
      (r.output_payload as Record<string, unknown> | null)?.is_test !== true
  );
  if (latestSuccessLog?.created_at) {
    const logTime = String(latestSuccessLog.created_at);
    if (!lastSuccessfulRunAt || Date.parse(logTime) > Date.parse(lastSuccessfulRunAt)) {
      lastSuccessfulRunAt = logTime;
    }
  }

  const cronConfigured = isCronSecretConfigured();
  const tgConfigured = isTelegramConfigured();
  const watchdogRow = watchdogRes.data;
  const componentsHealth = evaluateFullComponentsHealth({
    latestSnapshot,
    supabaseOk: !jobsRes.error,
    supabaseError: jobsRes.error?.message ?? null,
    cronConfigured,
    daemonRunning: daemonState.running,
    activeGoldJob,
  });

  const watchdogState: 'healthy' | 'degraded' =
    watchdogRow?.status === 'failed' ||
    latestSnapshot?.freshness?.isFresh === false ||
    componentsHealth.cron.status === 'degraded'
      ? 'degraded'
      : 'healthy';

  return {
    monitoringActive: Boolean(activeGoldJob?.enabled && daemonState.running),
    schedulingActive: Boolean(activeGoldJob?.enabled) && daemonState.running,
    cronSecretConfigured: cronConfigured,
    daemonRunning: daemonState.running,
    daemonLastTickAt: daemonState.lastTickAt,
    twelveDataStatus: componentsHealth.twelveData.status,
    supabaseStatus: componentsHealth.supabase.status,
    telegramStatus: tgConfigured ? 'ready' : 'not_configured',
    componentsHealth,
    lastAlertSentAt: alertRes.data?.created_at ? String(alertRes.data.created_at) : null,
    lastAlertSummary: alertRes.data?.action_summary ? String(alertRes.data.action_summary) : null,
    lastDailyReportAt: dailyRepRes.data?.created_at ? String(dailyRepRes.data.created_at) : null,
    lastSuccessfulRunAt,
    lastRunStatus,
    watchdogState,
    watchdogReason:
      watchdogRow?.status === 'failed'
        ? (watchdogRow.error_message ?? null)
        : (latestSnapshot?.freshness?.staleReason ?? null),
    activeGoldJob,
    latestSnapshot,
    recentAlertsCount24h: (alerts24hRes.data ?? []).filter(
      (r) => (r.input_payload as Record<string, unknown> | null)?.is_test !== true
    ).length,
    recentFollowUps: perfRes.recentFollowUps,
    performanceAnalytics: perfRes.analytics,
  };
}
