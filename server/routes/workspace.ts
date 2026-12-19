import { Router, type Response } from 'express';
import { requireOwnerAuth, type AuthenticatedRequest } from '../supabase.ts';
import { isTelegramConfigured, sendTelegramMessage } from '../integrations/telegram.ts';
import {
  clearServerRuntimeSecret,
  getApiIntegrationsOverview,
  saveGoldMarginConfig,
  saveServerRuntimeSecret,
  testTwelveDataConnection,
} from '../integrations/secretsManager.ts';
import {
  getDailyTokenAlertLimit,
  getSystemAiConfig,
  saveSystemAiConfig,
  testSwiftActionConnection,
} from '../agent/swiftActionEngine.ts';
import {
  buildWorkspaceBackup,
  restoreWorkspaceBackup,
  verifyWorkspaceBackup,
} from '../backups/backupManager.ts';
import { runProgrammaticGoldMonitor } from '../monitors/goldMonitor.ts';
import { runDailyGoldMarketReport } from '../monitors/goldReporting.ts';
import { sendDedupedTelegramAlert } from '../notifications/alertDedup.ts';
import { containsSensitiveSecret, redactSecrets, sanitizePayloadForLog } from '../security/guards.ts';
import type { AppLanguage, GeminiUsageSummary, GoldMonitorSnapshot } from '../types.ts';
import {
  computeNextRunDate,
  getTodayDateKey,
  isValidCronExpression,
  normalizeTimezone,
} from '../scheduler/cronUtils.ts';
import { runDailyHealthCheck, runSingleScheduledJobNow } from '../scheduler/jobRunner.ts';
import { buildGoldMonitoringStatusReport } from '../scheduler/backgroundDaemon.ts';
import {
  executeToolByName,
  getRegisteredToolItems,
  runAutonomousE2ETestSuite,
} from '../tools/toolRegistry.ts';

export const workspaceRouter = Router();

workspaceRouter.use(requireOwnerAuth);

function cleanStr(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

// --- Preferences ---
workspaceRouter.patch('/preferences', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (body.language === 'ar' || body.language === 'en') {
    updates.language = body.language;
  }
  if (typeof body.assistant_name === 'string' && body.assistant_name.trim()) {
    updates.assistant_name = cleanStr(body.assistant_name, 60);
  }
  if (typeof body.response_style === 'string' && body.response_style.trim()) {
    updates.response_style = cleanStr(body.response_style, 60);
  }
  if (typeof body.timezone === 'string' && body.timezone.trim()) {
    updates.timezone = cleanStr(body.timezone, 64);
  }

  const { data, error } = await db
    .from('owner_preferences')
    .upsert({ owner_id: userId, ...updates })
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ preferences: data });
});

// --- Conversations & Messages ---
workspaceRouter.get('/conversations', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const { data, error } = await db
    .from('conversations')
    .select('*')
    .order('updated_at', { ascending: false })
    .limit(40);

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ conversations: data ?? [] });
});

workspaceRouter.post('/conversations', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const language = body.language === 'en' ? 'en' : 'ar';
  const title = cleanStr(body.title, 140) || (language === 'ar' ? 'جلسة أوامر جديدة' : 'New Command Thread');

  const { data, error } = await db
    .from('conversations')
    .insert({
      owner_id: userId,
      title,
      language,
    })
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.status(201).json({ conversation: data });
});

workspaceRouter.delete('/conversations/:id', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const id = cleanStr(req.params.id, 64);

  const { error } = await db.from('conversations').delete().eq('id', id).eq('owner_id', userId);
  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  await db.from('execution_logs').insert({
    owner_id: userId,
    tool_name: 'delete_conversation',
    action_summary: `Deleted conversation thread ${id}`,
    status: 'success',
    input_payload: { conversation_id: id },
    output_payload: { deleted: true },
  });
  res.json({ ok: true });
});

workspaceRouter.get('/conversations/:id/messages', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const id = cleanStr(req.params.id, 64);

  const { data, error } = await db
    .from('messages')
    .select('*')
    .eq('conversation_id', id)
    .order('created_at', { ascending: true })
    .limit(120);

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ messages: data ?? [] });
});

// --- Projects ---
workspaceRouter.get('/projects', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const { data, error } = await db
    .from('projects')
    .select('*')
    .order('updated_at', { ascending: false })
    .limit(100);

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ projects: data ?? [] });
});

workspaceRouter.post('/projects', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = cleanStr(body.name, 140);
  if (!name) {
    res.status(400).json({ error: 'Project name is required.' });
    return;
  }
  const description = cleanStr(body.description, 2000);
  const priority =
    body.priority === 'low' || body.priority === 'high' || body.priority === 'critical'
      ? body.priority
      : 'medium';

  const { data, error } = await db
    .from('projects')
    .insert({
      owner_id: userId,
      name,
      description,
      priority,
      status: 'active',
    })
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.status(201).json({ project: data });
});

workspaceRouter.patch('/projects/:id', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const id = cleanStr(req.params.id, 64);
  const body = (req.body ?? {}) as Record<string, unknown>;

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.name === 'string' && body.name.trim()) updates.name = cleanStr(body.name, 140);
  if (typeof body.description === 'string') updates.description = cleanStr(body.description, 2000);
  if (body.status === 'active' || body.status === 'paused' || body.status === 'completed' || body.status === 'archived') {
    updates.status = body.status;
  }
  if (body.priority === 'low' || body.priority === 'medium' || body.priority === 'high' || body.priority === 'critical') {
    updates.priority = body.priority;
  }

  const { data, error } = await db
    .from('projects')
    .update(updates)
    .eq('id', id)
    .eq('owner_id', userId)
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ project: data });
});

workspaceRouter.delete('/projects/:id', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const id = cleanStr(req.params.id, 64);

  const { error } = await db.from('projects').delete().eq('id', id).eq('owner_id', userId);
  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  await db.from('execution_logs').insert({
    owner_id: userId,
    tool_name: 'delete_project',
    action_summary: `Deleted project ${id}`,
    status: 'success',
    input_payload: { project_id: id },
    output_payload: { deleted: true },
  });
  res.json({ ok: true });
});

// --- Tasks ---
workspaceRouter.get('/tasks', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const { data, error } = await db
    .from('tasks')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(150);

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ tasks: data ?? [] });
});

workspaceRouter.post('/tasks', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const title = cleanStr(body.title, 200);
  if (!title) {
    res.status(400).json({ error: 'Task title is required.' });
    return;
  }
  const notes = cleanStr(body.notes, 2000);
  const projectId = typeof body.project_id === 'string' && body.project_id.trim() ? body.project_id.trim() : null;
  const priority =
    body.priority === 'low' || body.priority === 'high' || body.priority === 'critical'
      ? body.priority
      : 'medium';
  const dueAt = typeof body.due_at === 'string' && body.due_at.trim() ? body.due_at.trim() : null;

  const { data, error } = await db
    .from('tasks')
    .insert({
      owner_id: userId,
      project_id: projectId,
      title,
      notes,
      priority,
      due_at: dueAt,
      status: 'pending',
      origin: 'manual',
    })
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.status(201).json({ task: data });
});

workspaceRouter.patch('/tasks/:id', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const id = cleanStr(req.params.id, 64);
  const body = (req.body ?? {}) as Record<string, unknown>;

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.title === 'string' && body.title.trim()) updates.title = cleanStr(body.title, 200);
  if (typeof body.notes === 'string') updates.notes = cleanStr(body.notes, 2000);
  if (
    body.status === 'pending' ||
    body.status === 'in_progress' ||
    body.status === 'awaiting_approval' ||
    body.status === 'completed' ||
    body.status === 'failed' ||
    body.status === 'cancelled'
  ) {
    updates.status = body.status;
  }
  if (body.priority === 'low' || body.priority === 'medium' || body.priority === 'high' || body.priority === 'critical') {
    updates.priority = body.priority;
  }

  const { data, error } = await db
    .from('tasks')
    .update(updates)
    .eq('id', id)
    .eq('owner_id', userId)
    .select('*')
    .single();

  if (error) {
    if (error.code === '23514' && body.status === 'failed') {
      res.status(400).json({
        error:
          'Database constraint tasks_status_check does not allow "failed" yet. Run the ALTER TABLE migration from supabase/schema.sql in Supabase SQL Editor.',
      });
      return;
    }
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ task: data });
});

workspaceRouter.delete('/tasks/:id', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const id = cleanStr(req.params.id, 64);

  const { error } = await db.from('tasks').delete().eq('id', id).eq('owner_id', userId);
  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ ok: true });
});

// --- Long-Term Memories ---
workspaceRouter.get('/memories', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const { data, error } = await db
    .from('memories')
    .select('*')
    .order('importance', { ascending: false })
    .order('updated_at', { ascending: false })
    .limit(150);

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ memories: data ?? [] });
});

workspaceRouter.post('/memories', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const memoryKey = cleanStr(body.memory_key, 120);
  const content = cleanStr(body.content, 2000);
  if (!memoryKey || !content) {
    res.status(400).json({ error: 'Memory key and content are required.' });
    return;
  }

  const keyCheck = containsSensitiveSecret(memoryKey, body.language === 'en' ? 'en' : 'ar');
  const contentCheck = containsSensitiveSecret(content, body.language === 'en' ? 'en' : 'ar');
  if (keyCheck.hasSecret || contentCheck.hasSecret) {
    res.status(400).json({
      error:
        contentCheck.reason ??
        keyCheck.reason ??
        'Storing passwords, tokens, or API keys in memory is strictly blocked.',
    });
    return;
  }

  const category =
    body.category === 'preference' ||
    body.category === 'fact' ||
    body.category === 'project_context' ||
    body.category === 'contact' ||
    body.category === 'instruction'
      ? body.category
      : 'fact';
  const importance =
    typeof body.importance === 'number' && body.importance >= 1 && body.importance <= 5
      ? Math.round(body.importance)
      : 3;

  const { data, error } = await db
    .from('memories')
    .insert({
      owner_id: userId,
      category,
      memory_key: memoryKey,
      content,
      importance,
      active: true,
    })
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.status(201).json({ memory: data });
});

workspaceRouter.delete('/memories/:id', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const id = cleanStr(req.params.id, 64);

  const { error } = await db.from('memories').delete().eq('id', id).eq('owner_id', userId);
  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ ok: true });
});

// --- Approvals & Execution Logs ---
workspaceRouter.get('/approvals', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const { data, error } = await db
    .from('tool_approvals')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(60);

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ approvals: data ?? [] });
});

workspaceRouter.post('/approvals/:id/resolve', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const id = cleanStr(req.params.id, 64);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const decision = body.decision === 'approve' ? 'approve' : body.decision === 'reject' ? 'reject' : null;

  if (!decision) {
    res.status(400).json({ error: 'Decision must be approve or reject.' });
    return;
  }

  const { data: approval, error: readErr } = await db
    .from('tool_approvals')
    .select('*')
    .eq('id', id)
    .eq('owner_id', userId)
    .maybeSingle();

  if (readErr || !approval) {
    res.status(404).json({ error: 'Approval request not found.' });
    return;
  }

  if (approval.status !== 'pending') {
    res.status(409).json({ error: 'Approval request has already been resolved.' });
    return;
  }

  const nowIso = new Date().toISOString();
  if (decision === 'reject') {
    const { data: updated } = await db
      .from('tool_approvals')
      .update({ status: 'rejected', resolved_at: nowIso })
      .eq('id', id)
      .select('*')
      .single();

    await db.from('execution_logs').insert({
      owner_id: userId,
      conversation_id: approval.conversation_id,
      tool_name: approval.action_type,
      action_summary: `Rejected high-risk action: ${approval.title}`,
      status: 'rejected',
      input_payload: approval.payload,
      output_payload: { decision: 'rejected' },
    });

    res.json({ approval: updated });
    return;
  }

  // Execute verified high-risk actions explicitly approved by the owner
  const payload = (approval.payload ?? {}) as Record<string, unknown>;
  let execResult: Record<string, unknown> = {};
  let execStatus: 'executed' | 'failed' = 'executed';
  let errorMessage: string | null = null;

  try {
    if (approval.action_type === 'delete_project' && typeof payload.project_id === 'string') {
      const { error: delErr } = await db
        .from('projects')
        .delete()
        .eq('id', payload.project_id)
        .eq('owner_id', userId);
      if (delErr) throw new Error(delErr.message);
      execResult = { deleted_project_id: payload.project_id };
    } else if (approval.action_type === 'delete_task' && typeof payload.task_id === 'string') {
      const { error: delErr } = await db
        .from('tasks')
        .delete()
        .eq('id', payload.task_id)
        .eq('owner_id', userId);
      if (delErr) throw new Error(delErr.message);
      execResult = { deleted_task_id: payload.task_id };
    } else if (approval.action_type === 'delete_memory' && typeof payload.memory_id === 'string') {
      const { error: delErr } = await db
        .from('memories')
        .delete()
        .eq('id', payload.memory_id)
        .eq('owner_id', userId);
      if (delErr) throw new Error(delErr.message);
      execResult = { deleted_memory_id: payload.memory_id };
    } else if (
      (approval.action_type === 'send_external_message' ||
        approval.action_type === 'send_telegram_message') &&
      isTelegramConfigured()
    ) {
      const msgText =
        typeof payload.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : approval.summary;
      const sendRes = await sendTelegramMessage(msgText);
      if (!sendRes.ok) {
        throw new Error(sendRes.error ?? 'Telegram delivery failed.');
      }
      execResult = { channel: 'telegram', message_id: sendRes.messageId ?? null };
    } else if (
      approval.action_type === 'run_scheduled_job' &&
      typeof payload.job_id === 'string'
    ) {
      const jobOutcome = await runSingleScheduledJobNow(db, userId, payload.job_id);
      if (jobOutcome.outcome === 'failed') {
        throw new Error(jobOutcome.error ?? 'Scheduled job execution failed.');
      }
      execResult = {
        job_id: jobOutcome.jobId,
        outcome: jobOutcome.outcome,
      };
    } else {
      // External sensitive communications / financial / publishing integrations require Stage 4+ external connectors
      execStatus = 'failed';
      errorMessage = `Action "${approval.action_type}" approved by owner, but external execution connector is not configured yet. No external action was taken.`;
      execResult = { executed: false, reason: errorMessage };
    }
  } catch (err) {
    execStatus = 'failed';
    errorMessage = err instanceof Error ? err.message : 'Execution error.';
    execResult = { executed: false, error: errorMessage };
  }

  const { data: finalApproval } = await db
    .from('tool_approvals')
    .update({
      status: execStatus,
      result: execResult,
      resolved_at: nowIso,
    })
    .eq('id', id)
    .select('*')
    .single();

  await db.from('execution_logs').insert({
    owner_id: userId,
    conversation_id: approval.conversation_id,
    tool_name: approval.action_type,
    action_summary:
      execStatus === 'executed'
        ? `Executed approved action: ${approval.title}`
        : `Approved action did not execute: ${approval.title}`,
    status: execStatus === 'executed' ? 'success' : 'failed',
    input_payload: payload,
    output_payload: execResult,
    error_message: errorMessage,
  });

  res.json({ approval: finalApproval });
});

workspaceRouter.get('/logs', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const { data, error } = await db
    .from('execution_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(120);

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ logs: data ?? [] });
});

workspaceRouter.get('/usage-summary', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const monthAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString();
  const dayAgoMs = Date.now() - 24 * 60 * 60_000;

  const [{ data: prefs }, { data: recentLogs }, { data: lastHealth }] = await Promise.all([
    db.from('owner_preferences').select('timezone').eq('owner_id', userId).maybeSingle(),
    db
      .from('execution_logs')
      .select('tool_name, status, output_payload, created_at')
      .eq('owner_id', userId)
      .gte('created_at', monthAgoIso)
      .order('created_at', { ascending: false })
      .limit(1000),
    db
      .from('execution_logs')
      .select('created_at, status')
      .eq('owner_id', userId)
      .eq('tool_name', 'daily_health_check')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const timezone = normalizeTimezone((prefs?.timezone as string | undefined) ?? 'Asia/Riyadh');
  const todayKey = getTodayDateKey(timezone);

  let todayTokens = 0;
  let todayCostUsd = 0;
  let monthTokens = 0;
  let monthCostUsd = 0;
  let jobs24hTotal = 0;
  let jobs24hSuccess = 0;
  let jobs24hFailed = 0;
  let jobs24hAwaitingApproval = 0;

  for (const row of recentLogs ?? []) {
    const toolName = String(row.tool_name ?? '');
    const status = String(row.status ?? '');
    const createdAtMs = new Date(String(row.created_at)).getTime();

    if (toolName === 'scheduled_job_run' && createdAtMs >= dayAgoMs) {
      jobs24hTotal++;
      if (status === 'success') jobs24hSuccess++;
      else if (status === 'failed') jobs24hFailed++;
      else if (status === 'awaiting_approval') jobs24hAwaitingApproval++;
    }

    if (
      toolName === 'swift_action_turn' ||
      toolName === 'gemini_agent_turn' ||
      toolName === 'telegram_webhook_reply' ||
      toolName === 'scheduled_job_run'
    ) {
      const out = (row.output_payload ?? {}) as Record<string, unknown>;
      const usage = (out.usage ?? null) as Partial<GeminiUsageSummary> | null;
      const tokens = usage && typeof usage.totalTokens === 'number' ? usage.totalTokens : 0;
      const cost = usage && typeof usage.estimatedCostUsd === 'number' ? usage.estimatedCostUsd : 0;

      monthTokens += tokens;
      monthCostUsd += cost;

      if (getTodayDateKey(timezone, new Date(createdAtMs)) === todayKey) {
        todayTokens += tokens;
        todayCostUsd += cost;
      }
    }
  }

  res.json({
    usage: {
      todayTokens,
      todayCostUsd: Number(todayCostUsd.toFixed(6)),
      monthTokens,
      monthCostUsd: Number(monthCostUsd.toFixed(6)),
      dailyAlertLimit: getDailyTokenAlertLimit(),
      jobs24hTotal,
      jobs24hSuccess,
      jobs24hFailed,
      jobs24hAwaitingApproval,
      lastHealthCheckAt: lastHealth?.created_at ?? null,
      lastHealthStatus: lastHealth?.status ?? null,
    },
  });
});

workspaceRouter.post('/cron/trigger-health', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  try {
    const result = await runDailyHealthCheck(db, { force: true, targetOwnerId: userId });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Health check failed.';
    res.status(500).json({ error: message });
  }
});

// --- Programmatic Gold Price & Breakout Monitor (Zero Gemini Tokens) ---
workspaceRouter.get('/monitors/gold', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;

  const { data: recentLogs } = await db
    .from('execution_logs')
    .select('tool_name, output_payload, created_at')
    .eq('owner_id', userId)
    .in('tool_name', ['programmatic_gold_check', 'scheduled_job_run'])
    .order('created_at', { ascending: false })
    .limit(40);

  let latestSnapshot: GoldMonitorSnapshot | null = null;
  for (const row of recentLogs ?? []) {
    const out = (row.output_payload ?? {}) as Record<string, unknown>;
    if (
      out.programmatic === true &&
      out.is_test !== true &&
      out.snapshot &&
      typeof out.snapshot === 'object'
    ) {
      latestSnapshot = out.snapshot as GoldMonitorSnapshot;
      break;
    }
  }

  res.json({ snapshot: latestSnapshot });
});

workspaceRouter.get('/monitors/gold/status', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;

  try {
    const status = await buildGoldMonitoringStatusReport(db, userId);
    res.json({ status });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to load gold monitor status.';
    res.status(500).json({ error: redactSecrets(message) });
  }
});

workspaceRouter.post('/monitors/gold/daily-report', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;

  try {
    const { data: prefs } = await db
      .from('owner_preferences')
      .select('language')
      .eq('owner_id', userId)
      .maybeSingle();
    const uiLanguage: AppLanguage = prefs?.language === 'en' ? 'en' : 'ar';

    const report = await runDailyGoldMarketReport(db, userId, {
      uiLanguage,
      force: true,
      isTest: Boolean(body.isTest),
    });
    res.json(report);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to generate daily gold report.';
    res.status(500).json({ error: redactSecrets(message) });
  }
});

workspaceRouter.post('/monitors/gold/check', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;

  let uiLanguage: AppLanguage = 'ar';
  try {
    const { data: prefs } = await db
      .from('owner_preferences')
      .select('language, timezone')
      .eq('owner_id', userId)
      .maybeSingle();

    uiLanguage = prefs?.language === 'en' ? 'en' : 'ar';
    const timezone = normalizeTimezone((prefs?.timezone as string | undefined) ?? 'Asia/Riyadh');
    const customPrompt =
      typeof body.prompt_instruction === 'string' ? body.prompt_instruction.slice(0, 500) : '';

    const startedAt = Date.now();
    const result = await runProgrammaticGoldMonitor({
      db,
      ownerId: userId,
      uiLanguage,
      timezone,
      promptInstruction: customPrompt,
      notifyOnBreakout: Boolean(body.notifyTelegram),
      notifyOnNoBreakout: Boolean(body.notifyTelegram),
    });

    await db.from('execution_logs').insert({
      owner_id: userId,
      tool_name: 'programmatic_gold_check',
      action_summary: `Programmatic XAU/USD check: $${result.snapshot.currentPrice.toFixed(2)} (${result.breakouts.length} confirmed breakout(s))`,
      status: 'success',
      input_payload: { manual: true, customPrompt },
      output_payload: {
        programmatic: true,
        usage: {
          model: 'programmatic-engine',
          promptTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        },
        snapshot: result.snapshot,
        breakouts: result.breakouts,
      },
      duration_ms: Date.now() - startedAt,
    });

    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Programmatic Twelve Data check failed.';
    try {
      await db.from('execution_logs').insert({
        owner_id: userId,
        tool_name: 'programmatic_gold_check',
        action_summary: 'Twelve Data XAU/USD check failed (0 Gemini tokens)',
        status: 'failed',
        input_payload: { manual: true },
        output_payload: { programmatic: true, provider: 'twelvedata' },
        error_message: message,
      });

      if (Boolean(body.notifyTelegram)) {
        await sendDedupedTelegramAlert({
          db,
          ownerId: userId,
          alertKey: `xau_manual_err:${Math.floor(Date.now() / (15 * 60_000))}`,
          cooldownMinutes: 15,
          summary: 'Manual XAU/USD Twelve Data failure',
          text:
            uiLanguage === 'ar'
              ? `تعذر فحص XAU/USD عبر Twelve Data:\n${message}`
              : `Twelve Data XAU/USD check failed:\n${message}`,
        });
      }
    } catch {
      // Never swallow original error
    }
    res.status(502).json({ error: message });
  }
});

workspaceRouter.patch('/monitors/gold/config', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;

  try {
    const config = await saveGoldMarginConfig(db, userId, {
      mode: body.mode === 'percent' ? 'percent' : 'points',
      value: typeof body.value === 'number' ? body.value : Number(body.value ?? 0),
      lookbackCandles:
        typeof body.lookbackCandles === 'number'
          ? body.lookbackCandles
          : Number(body.lookbackCandles ?? 20),
    });
    res.json({ ok: true, goldMarginConfig: config });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid gold monitor margin config.';
    res.status(400).json({ error: message });
  }
});

// --- API & Secrets Manager (Owner-Only, Zero DB Secret Storage, Zero Browser Exposure) ---
workspaceRouter.get('/integrations', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  try {
    const overview = await getApiIntegrationsOverview(db, userId);
    res.json(overview);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to load API integrations overview.';
    res.status(500).json({ error: message });
  }
});

workspaceRouter.post('/integrations/secrets', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const envVarName = cleanStr(body.envVarName, 64) || 'TWELVE_DATA_API_KEY';
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';

  try {
    const saved = saveServerRuntimeSecret(envVarName, apiKey);

    await db.from('execution_logs').insert({
      owner_id: userId,
      tool_name: 'api_secret_updated',
      action_summary: `Updated server runtime secret for ${envVarName} (${saved.maskedKey})`,
      status: 'success',
      input_payload: { envVarName, storageSource: saved.storageSource },
      output_payload: { maskedKey: saved.maskedKey },
    });

    const overview = await getApiIntegrationsOverview(db, userId);
    res.json({ ok: true, maskedKey: saved.maskedKey, storageSource: saved.storageSource, overview });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to save API key.';
    res.status(400).json({ error: message });
  }
});

workspaceRouter.delete('/integrations/secrets/:envVarName', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const envVarName = cleanStr(req.params.envVarName, 64);
  if (envVarName !== 'TWELVE_DATA_API_KEY') {
    res.status(400).json({ error: 'Unsupported secret variable.' });
    return;
  }

  clearServerRuntimeSecret(envVarName);
  await db.from('execution_logs').insert({
    owner_id: userId,
    tool_name: 'api_secret_cleared',
    action_summary: `Cleared server runtime key override for ${envVarName}`,
    status: 'success',
    input_payload: { envVarName },
    output_payload: { cleared: true },
  });

  const overview = await getApiIntegrationsOverview(db, userId);
  res.json({ ok: true, overview });
});

workspaceRouter.post('/integrations/test', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const userJwt = req.accessToken ?? '';
  const body = (req.body ?? {}) as Record<string, unknown>;
  const providerId = cleanStr(body.providerId, 40) || 'twelvedata';
  const uiLanguage: AppLanguage = body.language === 'en' ? 'en' : 'ar';

  if (providerId === 'swift_action') {
    const aiConfig = await getSystemAiConfig(db, userId);
    const result = await testSwiftActionConnection(userJwt, aiConfig.preferredModel, uiLanguage);

    await db.from('execution_logs').insert({
      owner_id: userId,
      tool_name: 'api_connection_test',
      action_summary: result.connected
        ? `swift-action connected (${result.model ?? 'OpenRouter'})`
        : `swift-action test failed (HTTP ${result.statusCode || 'net'}): ${result.error ?? 'Unknown error'}`,
      status: result.connected ? 'success' : 'failed',
      input_payload: sanitizePayloadForLog({ providerId: 'swift_action', model: aiConfig.preferredModel }),
      output_payload: sanitizePayloadForLog({
        connected: result.connected,
        statusCode: result.statusCode,
        model: result.model,
      }),
      error_message: result.error ? redactSecrets(result.error) : null,
    });

    const overview = await getApiIntegrationsOverview(db, userId);
    res.json({ ...result, overview });
    return;
  }

  if (providerId !== 'twelvedata') {
    res.status(400).json({ error: `Connection test is not supported for provider "${providerId}".` });
    return;
  }

  const candidateKey = typeof body.candidateKey === 'string' && body.candidateKey.trim()
    ? body.candidateKey.trim()
    : undefined;

  const result = await testTwelveDataConnection(candidateKey);

  await db.from('execution_logs').insert({
    owner_id: userId,
    tool_name: 'api_connection_test',
    action_summary: result.connected
      ? `Twelve Data connected (${result.usage?.plan ?? 'API'})`
      : `Twelve Data test failed: ${result.error ?? 'Unknown error'}`,
    status: result.connected ? 'success' : 'failed',
    input_payload: sanitizePayloadForLog({ providerId, usedCandidateInput: Boolean(candidateKey) }),
    output_payload: sanitizePayloadForLog({
      connected: result.connected,
      status: result.status,
      storageSource: result.storageSource,
      usage: result.usage,
    }),
    error_message: result.error ? redactSecrets(result.error) : null,
  });

  const overview = await getApiIntegrationsOverview(db, userId);
  res.json({ ...result, overview });
});

// --- AI Engine & Model Configuration (swift-action) ---
workspaceRouter.get('/ai-config', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  try {
    const aiConfig = await getSystemAiConfig(db, userId);
    res.json({ aiConfig });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to load AI configuration.';
    res.status(500).json({ error: message });
  }
});

workspaceRouter.patch('/ai-config', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const preferredModel =
    typeof body.preferredModel === 'string' ? body.preferredModel : null;

  try {
    const aiConfig = await saveSystemAiConfig(db, userId, { preferredModel });
    res.json({ ok: true, aiConfig });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to update AI configuration.';
    res.status(400).json({ error: message });
  }
});

// --- Backups & Restore (SHA-256 Verified, Secret-Free) ---
workspaceRouter.get('/backups/export', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const ownerEmail = req.user?.email ?? '';

  try {
    const backup = await buildWorkspaceBackup(db, userId, ownerEmail);

    await db.from('execution_logs').insert({
      owner_id: userId,
      tool_name: 'backup_export',
      action_summary: `Exported verified workspace backup (${backup.counts.tasks} tasks, ${backup.counts.memories} memories, ${backup.counts.conversations} threads)`,
      status: 'success',
      input_payload: { version: backup.version },
      output_payload: { counts: backup.counts, checksumSha256: backup.checksumSha256 },
    });

    res.json({ backup });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to export backup.';
    res.status(500).json({ error: redactSecrets(message) });
  }
});

workspaceRouter.post('/backups/verify', async (req: AuthenticatedRequest, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const candidate = body.backup ?? body;
  const verification = verifyWorkspaceBackup(candidate);
  res.json({ verification });
});

workspaceRouter.post('/backups/restore', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const mode = body.mode === 'replace' ? 'replace' : 'merge';
  const rawBackup = body.backup;

  try {
    const restoreResult = await restoreWorkspaceBackup({
      db,
      ownerId: userId,
      rawBackup,
      mode,
    });

    await db.from('execution_logs').insert({
      owner_id: userId,
      tool_name: 'backup_restore',
      action_summary: `Restored workspace backup (mode: ${mode}, ${restoreResult.restoredCounts.tasks} tasks, ${restoreResult.restoredCounts.memories} memories)`,
      status: 'success',
      input_payload: { mode },
      output_payload: sanitizePayloadForLog(restoreResult),
    });

    res.json({ restore: restoreResult });
  } catch (err) {
    const message = redactSecrets(
      err instanceof Error ? err.message : 'Failed to restore workspace backup.'
    );
    try {
      await db.from('execution_logs').insert({
        owner_id: userId,
        tool_name: 'backup_restore',
        action_summary: `Workspace backup restore failed (mode: ${mode})`,
        status: 'failed',
        input_payload: { mode },
        output_payload: {},
        error_message: message,
      });
    } catch {
      // Ignore secondary log write error
    }
    res.status(400).json({ error: message });
  }
});

// --- Stage 6 Scheduled Jobs Architecture ---
workspaceRouter.get('/scheduled-jobs', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const { data, error } = await db
    .from('scheduled_jobs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ jobs: data ?? [] });
});

workspaceRouter.post('/scheduled-jobs', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = cleanStr(body.name, 120);
  const cronExpression = cleanStr(body.cron_expression, 64);
  const promptInstruction = cleanStr(body.prompt_instruction, 1500);
  if (!name || !cronExpression || !promptInstruction) {
    res.status(400).json({ error: 'Name, schedule expression, and instruction are required.' });
    return;
  }
  if (!isValidCronExpression(cronExpression)) {
    res.status(400).json({ error: 'Invalid 5-field cron expression (e.g., 0 8 * * *).' });
    return;
  }

  const { data: prefs } = await db
    .from('owner_preferences')
    .select('timezone')
    .eq('owner_id', userId)
    .maybeSingle();

  const timezone = normalizeTimezone((prefs?.timezone as string | undefined) ?? 'Asia/Riyadh');
  const nextRun = computeNextRunDate(cronExpression, new Date(), timezone);
  const enabled = Boolean(body.enabled);

  const { data, error } = await db
    .from('scheduled_jobs')
    .insert({
      owner_id: userId,
      name,
      cron_expression: cronExpression,
      prompt_instruction: promptInstruction,
      risk_tier: body.risk_tier === 'approval_required' ? 'approval_required' : 'low_risk',
      enabled,
      next_run_at: nextRun ? nextRun.toISOString() : null,
      last_status: enabled ? 'scheduled' : 'paused',
    })
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.status(201).json({ job: data });
});

workspaceRouter.patch('/scheduled-jobs/:id', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const id = cleanStr(req.params.id, 64);
  const body = (req.body ?? {}) as Record<string, unknown>;

  const { data: existing, error: readErr } = await db
    .from('scheduled_jobs')
    .select('*')
    .eq('id', id)
    .eq('owner_id', userId)
    .maybeSingle();

  if (readErr || !existing) {
    res.status(404).json({ error: 'Scheduled job not found.' });
    return;
  }

  const updates: Record<string, unknown> = {};
  if (typeof body.name === 'string' && body.name.trim()) {
    updates.name = cleanStr(body.name, 120);
  }
  if (typeof body.prompt_instruction === 'string' && body.prompt_instruction.trim()) {
    updates.prompt_instruction = cleanStr(body.prompt_instruction, 1500);
  }
  if (body.risk_tier === 'low_risk' || body.risk_tier === 'approval_required') {
    updates.risk_tier = body.risk_tier;
  }

  let effectiveCron = String(existing.cron_expression);
  if (typeof body.cron_expression === 'string' && body.cron_expression.trim()) {
    const nextCron = cleanStr(body.cron_expression, 64);
    if (!isValidCronExpression(nextCron)) {
      res.status(400).json({ error: 'Invalid 5-field cron expression.' });
      return;
    }
    updates.cron_expression = nextCron;
    effectiveCron = nextCron;
  }

  if (typeof body.enabled === 'boolean') {
    updates.enabled = body.enabled;
    updates.last_status = body.enabled ? 'scheduled' : 'paused';
  }

  if (updates.enabled === true || updates.cron_expression) {
    const { data: prefs } = await db
      .from('owner_preferences')
      .select('timezone')
      .eq('owner_id', userId)
      .maybeSingle();
    const timezone = normalizeTimezone((prefs?.timezone as string | undefined) ?? 'Asia/Riyadh');
    const nextRun = computeNextRunDate(effectiveCron, new Date(), timezone);
    if (nextRun) {
      updates.next_run_at = nextRun.toISOString();
    }
  }

  const { data, error } = await db
    .from('scheduled_jobs')
    .update(updates)
    .eq('id', id)
    .eq('owner_id', userId)
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ job: data });
});

workspaceRouter.post('/scheduled-jobs/:id/run', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const id = cleanStr(req.params.id, 64);

  try {
    const outcome = await runSingleScheduledJobNow(db, userId, id);
    res.json({ ok: true, outcome });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to run scheduled job.';
    res.status(400).json({ error: message });
  }
});

workspaceRouter.delete('/scheduled-jobs/:id', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const id = cleanStr(req.params.id, 64);

  const { error } = await db
    .from('scheduled_jobs')
    .delete()
    .eq('id', id)
    .eq('owner_id', userId);

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({ ok: true });
});

// --- Tool Registry & Autonomous Testing ---
workspaceRouter.get('/tools', async (_req: AuthenticatedRequest, res: Response) => {
  const tools = getRegisteredToolItems();
  res.json({ tools });
});

workspaceRouter.post('/tools/:name/test', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const toolName = cleanStr(req.params.name, 80);
  const body = (req.body ?? {}) as Record<string, unknown>;

  try {
    const outcome = await executeToolByName(toolName, body, {
      db,
      ownerId: userId,
      bypassApproval: true,
    });
    res.json({
      ok: outcome.ok,
      toolName,
      status: outcome.status,
      durationMs: outcome.durationMs ?? 0,
      summary: outcome.summary,
      result: outcome.result,
      error: outcome.error,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Tool test failed.';
    res.status(500).json({ ok: false, toolName, error: message });
  }
});

workspaceRouter.post('/tools/execute', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const toolName = cleanStr(body.toolName, 80);
  const args = (body.args ?? {}) as Record<string, unknown>;

  if (!toolName) {
    res.status(400).json({ error: 'toolName is required.' });
    return;
  }

  try {
    const outcome = await executeToolByName(toolName, args, {
      db,
      ownerId: userId,
      bypassApproval: false,
    });
    res.json({
      ok: outcome.ok,
      result: outcome.result,
      summary: outcome.summary,
      status: outcome.status,
      durationMs: outcome.durationMs,
      error: outcome.error,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Execution failed.';
    res.status(500).json({ error: message });
  }
});

workspaceRouter.post('/autonomous-tests/run', async (req: AuthenticatedRequest, res: Response) => {
  const db = req.db!;
  const userId = req.user!.id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const specificTestNumber = typeof body.testNumber === 'number' ? body.testNumber : undefined;

  try {
    const testSuiteResult = await runAutonomousE2ETestSuite(
      {
        db,
        ownerId: userId,
        bypassApproval: true,
      },
      specificTestNumber
    );

    res.json({
      ok: testSuiteResult.failed === 0,
      total: testSuiteResult.total,
      passed: testSuiteResult.passed,
      failed: testSuiteResult.failed,
      results: testSuiteResult.results,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Test suite failed.';
    res.status(500).json({ error: message });
  }
});

