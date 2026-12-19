import {
  GoogleGenAI,
} from '@google/genai';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AppLanguage,
  GeminiUsageSummary,
  GroundingSource,
  ToolApprovalRecord,
  ToolEventSummary,
} from '../types.ts';
import { isTelegramConfigured, sendTelegramMessage } from '../integrations/telegram.ts';
import { getTodayDateKey } from '../scheduler/cronUtils.ts';
import { executeGetGoldMarketData } from '../tools/goldMarketTool.ts';
import {
  getAllInteractionTools,
  executeToolByName,
  registeredTools,
  type InteractionFunctionTool,
} from '../tools/toolRegistry.ts';

let sharedAiClient: GoogleGenAI | null = null;

export function getDailyTokenAlertLimit(): number {
  const raw = Number(process.env.GEMINI_DAILY_TOKEN_ALERT_LIMIT ?? '100000');
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 100000;
}

export function estimateGeminiCostUsd(
  model: string,
  promptTokens: number,
  outputTokens: number,
  thinkingTokens: number
): number {
  const isLite = model.includes('flash-lite');
  const inputRatePerMillion = isLite ? 0.1 : 0.3;
  const outputRatePerMillion = isLite ? 0.4 : 2.5;
  const cost =
    (promptTokens / 1_000_000) * inputRatePerMillion +
    ((outputTokens + thinkingTokens) / 1_000_000) * outputRatePerMillion;
  return Number(cost.toFixed(6));
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }
  if (!sharedAiClient) {
    sharedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return sharedAiClient;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface GeminiQuotaHint {
  dimension: 'RPD' | 'RPM' | 'TPM' | 'SEARCH' | 'UNKNOWN';
  isFreeTier: boolean;
  isDailyExhausted: boolean;
  retryDelaySec: number | null;
  quotaMetric: string | null;
  quotaId: string | null;
}

interface InternalCooldownState {
  untilMs: number;
  dimension: GeminiQuotaHint['dimension'] | null;
  model: string | null;
  isDailyExhausted: boolean;
  retryDelaySec: number | null;
  reason: string | null;
}

const geminiCooldown: InternalCooldownState = {
  untilMs: 0,
  dimension: null,
  model: null,
  isDailyExhausted: false,
  retryDelaySec: null,
  reason: null,
};

export function getGeminiCooldownState() {
  const now = Date.now();
  const active = geminiCooldown.untilMs > now;
  const remainingSec = active ? Math.ceil((geminiCooldown.untilMs - now) / 1000) : 0;
  return {
    active,
    untilIso: active ? new Date(geminiCooldown.untilMs).toISOString() : null,
    remainingSec,
    dimension: active ? geminiCooldown.dimension : null,
    model: active ? geminiCooldown.model : null,
    isDailyExhausted: active ? geminiCooldown.isDailyExhausted : false,
    retryDelaySec: active ? geminiCooldown.retryDelaySec : null,
    reason: active ? geminiCooldown.reason : null,
  };
}

export function clearGeminiCooldownForTest(): void {
  geminiCooldown.untilMs = 0;
  geminiCooldown.dimension = null;
  geminiCooldown.model = null;
  geminiCooldown.isDailyExhausted = false;
  geminiCooldown.retryDelaySec = null;
  geminiCooldown.reason = null;
}

function recordGeminiCooldown(params: {
  retryDelaySec: number | null;
  dimension: GeminiQuotaHint['dimension'];
  model: string | null;
  isDailyExhausted: boolean;
  reason: string;
}): number {
  const fallbackWaitSec = params.isDailyExhausted ? 3600 : 30;
  const waitSec = Math.min(
    Math.max(params.retryDelaySec ?? fallbackWaitSec, 2),
    3600
  );
  const candidateUntil = Date.now() + waitSec * 1000;
  if (candidateUntil > geminiCooldown.untilMs) {
    geminiCooldown.untilMs = candidateUntil;
    geminiCooldown.dimension = params.dimension;
    geminiCooldown.model = params.model;
    geminiCooldown.isDailyExhausted = params.isDailyExhausted;
    geminiCooldown.retryDelaySec = params.retryDelaySec ?? waitSec;
    geminiCooldown.reason = params.reason.slice(0, 300);
  }
  return waitSec;
}

export function extractGeminiQuotaHint(raw: string): GeminiQuotaHint {
  const upper = raw.toUpperCase();
  const isDailyExhausted =
    upper.includes('PERDAY') ||
    upper.includes('PER_DAY') ||
    upper.includes('REQUESTSPERDAY') ||
    upper.includes('DAILY');
  const isTpm =
    upper.includes('TOKENSPERMINUTE') ||
    upper.includes('INPUT_TOKENS') ||
    upper.includes('TPM');
  const isRpm =
    upper.includes('REQUESTSPERMINUTE') ||
    upper.includes('PERMINUTE') ||
    upper.includes('PER_MINUTE') ||
    upper.includes('RPM');
  const isSearch = upper.includes('SEARCH') || upper.includes('GROUNDING');
  const isFreeTier = upper.includes('FREETIER') || upper.includes('FREE_TIER');

  let dimension: GeminiQuotaHint['dimension'] = 'UNKNOWN';
  if (isDailyExhausted) dimension = 'RPD';
  else if (isTpm) dimension = 'TPM';
  else if (isRpm) dimension = 'RPM';
  else if (isSearch) dimension = 'SEARCH';

  let retryDelaySec: number | null = null;
  const delayMatch =
    raw.match(/retry\s+(?:in|after)\s*~?(\d+(?:\.\d+)?)\s*(?:s|ث)/i) ??
    raw.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i);
  if (delayMatch) {
    const parsed = Math.ceil(Number(delayMatch[1]));
    if (Number.isFinite(parsed) && parsed > 0) {
      retryDelaySec = parsed;
    }
  }

  const metricMatch = raw.match(/quotaMetric["']?\s*[:=]\s*["']([^"']+)["']/i);
  const idMatch = raw.match(/quotaId["']?\s*[:=]\s*["']([^"']+)["']/i);

  return {
    dimension,
    isFreeTier,
    isDailyExhausted,
    retryDelaySec,
    quotaMetric: metricMatch?.[1] ?? null,
    quotaId: idMatch?.[1] ?? null,
  };
}

export function isQuotaError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
  return msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');
}

export function isDailyQuotaError(err: unknown): boolean {
  if (!isQuotaError(err)) return false;
  const raw = err instanceof Error ? err.message : String(err);
  return extractGeminiQuotaHint(raw).isDailyExhausted;
}

export function isTransientServerError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
  return (
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ECONNRESET')
  );
}

export function isGeminiTransientOutageError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  const upper = raw.toUpperCase();
  return (
    isTransientServerError(err) ||
    isQuotaError(err) ||
    upper.includes('مزدحمة مؤقتاً') ||
    upper.includes('TEMPORARILY UNAVAILABLE') ||
    upper.includes('QUOTA EXCEEDED') ||
    upper.includes('429 RESOURCE_EXHAUSTED')
  );
}

export function formatGeminiError(err: unknown, uiLanguage: AppLanguage): string {
  const raw = err instanceof Error ? err.message : String(err);
  const upper = raw.toUpperCase();

  if (upper.includes('503') || upper.includes('UNAVAILABLE')) {
    return uiLanguage === 'ar'
      ? 'خدمة Gemini مزدحمة مؤقتاً (503 UNAVAILABLE) بعد إعادة المحاولة. تم حفظ المهمة ولن تُفقد.'
      : 'Gemini service is temporarily unavailable (503 UNAVAILABLE) after retries. Scheduled work is preserved.';
  }

  if (upper.includes('429') || upper.includes('RESOURCE_EXHAUSTED')) {
    const hint = extractGeminiQuotaHint(raw);
    const dimAr =
      hint.dimension === 'RPD'
        ? 'استنفاد الحصة اليومية (RPD)'
        : hint.dimension === 'TPM'
          ? 'تجاوز حد التوكنات في الدقيقة (TPM)'
          : hint.dimension === 'RPM'
            ? 'تجاوز حد الطلبات في الدقيقة (RPM)'
            : hint.dimension === 'SEARCH'
              ? 'حد أداة البحث Google Search'
              : 'سقف الحصة المؤقت (RPM/TPM/RPD)';
    const dimEn =
      hint.dimension === 'RPD'
        ? 'Daily quota exhausted (RPD)'
        : hint.dimension === 'TPM'
          ? 'Tokens per minute limit (TPM)'
          : hint.dimension === 'RPM'
            ? 'Requests per minute limit (RPM)'
            : hint.dimension === 'SEARCH'
              ? 'Google Search grounding quota'
              : 'Rate/quota limit (RPM/TPM/RPD)';
    const tierNoteAr = hint.isFreeTier ? ' · فئة Free Tier' : '';
    const tierNoteEn = hint.isFreeTier ? ' · Free Tier' : '';
    const metricNote = hint.quotaId ? ` [${hint.quotaId}]` : '';
    const waitNoteAr = hint.retryDelaySec ? ` (retry after ${hint.retryDelaySec}s)` : '';
    const waitNoteEn = hint.retryDelaySec ? ` (retry after ${hint.retryDelaySec}s)` : '';

    return uiLanguage === 'ar'
      ? `تم تجاوز حد Gemini (429 RESOURCE_EXHAUSTED) — السبب: ${dimAr}${tierNoteAr}${metricNote}${waitNoteAr}. تم تفعيل التبريد وحفظ الحالة دون فقدان.`
      : `Gemini quota reached (429 RESOURCE_EXHAUSTED) — Cause: ${dimEn}${tierNoteEn}${metricNote}${waitNoteEn}. Cooldown active and state preserved.`;
  }

  if (
    upper.includes('403') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('API_KEY_INVALID')
  ) {
    return uiLanguage === 'ar'
      ? 'مفتاح Gemini API غير صالح أو يفتقد الصلاحيات المطلوبة. تحقق من المفتاح في Settings > Secrets.'
      : 'Gemini API key is invalid or lacks permission. Please verify your API key in Settings > Secrets.';
  }

  return raw;
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxInRequestWaitSec?: number;
  jitterRatio?: number;
  modelName?: string;
  respectServerCooldown?: boolean;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
}

export async function callGeminiWithRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {}
): Promise<{ result: T; attempts: number; delaysMs: number[] }> {
  const maxAttempts = Math.min(Math.max(options.maxAttempts ?? 3, 1), 3);
  const baseDelayMs = options.baseDelayMs ?? 1500;
  const maxInRequestWaitSec = options.maxInRequestWaitSec ?? 25;
  const jitterRatio = options.jitterRatio ?? 0.25;
  const delayFn = options.sleepFn ?? sleep;
  const randFn = options.randomFn ?? Math.random;
  const respectServerCooldown = options.respectServerCooldown ?? true;

  if (respectServerCooldown) {
    const cd = getGeminiCooldownState();
    if (cd.active) {
      if (!cd.isDailyExhausted && cd.remainingSec <= maxInRequestWaitSec) {
        await delayFn((cd.remainingSec + 1) * 1000);
      } else {
        throw new Error(
          `429 RESOURCE_EXHAUSTED: Gemini cooldown active (${cd.dimension ?? 'RPM'}). retry after ${cd.remainingSec}s`
        );
      }
    }
  }

  const delaysMs: number[] = [];
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const result = await operation();
      return { result, attempts: attempt, delaysMs };
    } catch (err) {
      lastError = err;
      const raw = err instanceof Error ? err.message : String(err);
      const hint = extractGeminiQuotaHint(raw);

      if (isQuotaError(err)) {
        const recordedSec = recordGeminiCooldown({
          retryDelaySec: hint.retryDelaySec,
          dimension: hint.dimension,
          model: options.modelName ?? null,
          isDailyExhausted: hint.isDailyExhausted,
          reason: raw,
        });

        // Stop immediately when daily quota (RPD) is exhausted or Google requested a wait longer than in-request budget
        if (hint.isDailyExhausted || recordedSec > maxInRequestWaitSec) {
          break;
        }
      }

      const retryable = isTransientServerError(err) || isQuotaError(err);
      if (!retryable || attempt >= maxAttempts) {
        break;
      }

      const expDelay = baseDelayMs * Math.pow(2, attempt - 1);
      const hintedDelay =
        hint.retryDelaySec && hint.retryDelaySec <= maxInRequestWaitSec
          ? hint.retryDelaySec * 1000
          : 0;
      const baseWait = Math.max(expDelay, hintedDelay);
      const jitter = Math.round(baseWait * jitterRatio * randFn());
      const waitMs = baseWait + jitter;
      delaysMs.push(waitMs);
      await delayFn(waitMs);
    }
  }

  throw lastError;
}

function shouldUseGoogleSearch(userMessage: string, deepResearch?: boolean): boolean {
  if (deepResearch) return true;
  const text = userMessage.toLowerCase();
  // Never route gold/Twelve Data/Supabase/DB/task/memory/Telegram/system health queries to Google Search
  const isInternalOrGoldToolQuery =
    /xau\s*\/?\s*usd|xauusd|الذهب|\bذهب\b|\bgold\b|twelve\s*data|twelvedata|bright-responder|supabase|postgres|جدول|جداول|قاعدة البيانات|table|database|sql|مهمة|مهام|task|ذاكرة|memory|تيليجرام|telegram|صحة النظام|حالة النظام|system health|cron|فجوة|fvg|order\s*block|bos|choch|liquidity|سيولة|قمة|قاع|شمعة|يومي|d1|h1|h4/.test(
      text
    );
  if (isInternalOrGoldToolQuery) return false;
  return /ابحث|بحث|أخبار|اخبار|مقال|طقس|بورصة|بتكوين|أسهم|search|web|news|weather|forecast|find out/.test(
    text
  );
}

const createProjectTool: InteractionFunctionTool = {
  type: 'function',
  name: 'create_project',
  description: 'Create a new project in the owner Supabase workspace.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Project title.' },
      description: { type: 'string', description: 'Brief scope or objective of the project.' },
      priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
    },
    required: ['name'],
  },
};

const listWorkspaceStateTool: InteractionFunctionTool = {
  type: 'function',
  name: 'list_workspace_state',
  description:
    'Retrieve the owner current projects, tasks, and memories from Supabase PostgreSQL to verify state before answering.',
  parameters: {
    type: 'object',
    properties: {
      scope: { type: 'string', enum: ['all', 'projects', 'tasks', 'memories'] },
    },
    required: ['scope'],
  },
};

const requestHighRiskApprovalTool: InteractionFunctionTool = {
  type: 'function',
  name: 'request_high_risk_approval',
  description:
    'Queue a high-risk operation (deleting a project/task/memory, financial transaction, sensitive external communication, or publishing) for explicit owner approval. Never execute high-risk actions directly.',
  parameters: {
    type: 'object',
    properties: {
      action_type: {
        type: 'string',
        description:
          'Identifier such as delete_project, delete_task, delete_memory, financial_transfer, send_external_message, or publish_content',
      },
      risk_level: {
        type: 'string',
        enum: ['financial', 'destructive', 'sensitive_comm', 'publishing'],
      },
      title: { type: 'string', description: 'Short human-readable summary of what needs approval.' },
      summary: { type: 'string', description: 'Detailed explanation of the impact and parameters.' },
      target_id: { type: 'string', description: 'Optional UUID of the project, task, or memory affected.' },
    },
    required: ['action_type', 'risk_level', 'title', 'summary'],
  },
};

// All 17 canonical registry tools (single source of truth with FULL lowercase JSON Schema)
// plus 3 unique workspace tools (20 total, zero duplicates).
const rawInteractionTools: InteractionFunctionTool[] = [
  ...getAllInteractionTools(),
  createProjectTool,
  listWorkspaceStateTool,
  requestHighRiskApprovalTool,
];

const seenTools = new Set<string>();
export const jarvisInteractionTools: InteractionFunctionTool[] = [];
for (const tool of rawInteractionTools) {
  if (tool.name && !seenTools.has(tool.name)) {
    seenTools.add(tool.name);
    jarvisInteractionTools.push(tool);
  }
}

export interface AgentProgressCallback {
  (event: {
    type: 'status' | 'tool_event';
    status?: 'thinking' | 'researching' | 'executing' | 'awaiting_approval';
    toolEvent?: ToolEventSummary;
  }): void;
}

export interface RunAgentResult {
  replyText: string;
  sources: GroundingSource[];
  toolEvents: ToolEventSummary[];
  executionLogIds: string[];
  createdApprovals: ToolApprovalRecord[];
  usage: GeminiUsageSummary;
}

function cleanStr(val: unknown, maxLen: number): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

async function executeServerTool(params: {
  toolName: string;
  args: Record<string, unknown>;
  db: SupabaseClient;
  ownerId: string;
  conversationId: string;
  createdApprovals: ToolApprovalRecord[];
}): Promise<{
  result: Record<string, unknown>;
  summary: string;
  status: 'success' | 'failed' | 'awaiting_approval';
  error?: string;
  loggedByRegistry?: boolean;
  executionLogId?: string | null;
}> {
  const { toolName, args, db, ownerId, conversationId, createdApprovals } = params;

  // Check central Tool Registry first (logs to execution_logs inside executeToolByName)
  if (registeredTools[toolName]) {
    const outcome = await executeToolByName(toolName, args, {
      db,
      ownerId,
      conversationId,
      bypassApproval: false,
    });
    if (outcome.status === 'awaiting_approval' && outcome.result.approvalId) {
      const { data: appRow } = await db
        .from('tool_approvals')
        .select('*')
        .eq('id', outcome.result.approvalId)
        .maybeSingle();
      if (appRow) createdApprovals.push(appRow as ToolApprovalRecord);
    }
    return {
      result: outcome.result,
      summary: outcome.summary,
      status: outcome.status,
      error: outcome.error,
      loggedByRegistry: true,
      executionLogId: outcome.executionLogId ?? null,
    };
  }

  if (toolName === 'save_memory') {
    const rawCat = cleanStr(args.category, 40);
    const category =
      rawCat === 'preference' ||
      rawCat === 'fact' ||
      rawCat === 'project_context' ||
      rawCat === 'contact' ||
      rawCat === 'instruction'
        ? rawCat
        : 'fact';
    const memoryKey = cleanStr(args.memory_key, 120);
    const content = cleanStr(args.content, 2000);
    const importance =
      typeof args.importance === 'number' && args.importance >= 1 && args.importance <= 5
        ? Math.round(args.importance)
        : 3;

    if (!memoryKey || !content) {
      return {
        result: { success: false, error: 'memory_key and content are required.' },
        summary: 'Failed to save memory: missing fields',
        status: 'failed',
        error: 'memory_key and content are required.',
      };
    }

    const { data, error } = await db
      .from('memories')
      .insert({
        owner_id: ownerId,
        category,
        memory_key: memoryKey,
        content,
        importance,
        active: true,
        source_conversation_id: conversationId,
      })
      .select('id, category, memory_key, content, importance')
      .single();

    if (error) {
      return {
        result: { success: false, error: error.message },
        summary: `Failed to save memory "${memoryKey}"`,
        status: 'failed',
        error: error.message,
      };
    }
    return {
      result: { success: true, memory: data },
      summary: `Saved memory: ${memoryKey}`,
      status: 'success',
    };
  }

  if (toolName === 'create_project') {
    const name = cleanStr(args.name, 140);
    const description = cleanStr(args.description, 2000);
    const rawPri = cleanStr(args.priority, 20);
    const priority =
      rawPri === 'low' || rawPri === 'high' || rawPri === 'critical' ? rawPri : 'medium';

    if (!name) {
      return {
        result: { success: false, error: 'Project name is required.' },
        summary: 'Failed to create project: missing name',
        status: 'failed',
        error: 'Project name is required.',
      };
    }

    const { data, error } = await db
      .from('projects')
      .insert({
        owner_id: ownerId,
        name,
        description,
        priority,
        status: 'active',
      })
      .select('id, name, status, priority')
      .single();

    if (error) {
      return {
        result: { success: false, error: error.message },
        summary: `Failed to create project "${name}"`,
        status: 'failed',
        error: error.message,
      };
    }
    return {
      result: { success: true, project: data },
      summary: `Created project: ${name}`,
      status: 'success',
    };
  }

  if (toolName === 'create_task') {
    const title = cleanStr(args.title, 200);
    const notes = cleanStr(args.notes, 2000);
    const rawPri = cleanStr(args.priority, 20);
    const priority =
      rawPri === 'low' || rawPri === 'high' || rawPri === 'critical' ? rawPri : 'medium';
    const projectId = cleanStr(args.project_id, 64) || null;

    if (!title) {
      return {
        result: { success: false, error: 'Task title is required.' },
        summary: 'Failed to create task: missing title',
        status: 'failed',
        error: 'Task title is required.',
      };
    }

    const { data, error } = await db
      .from('tasks')
      .insert({
        owner_id: ownerId,
        project_id: projectId,
        title,
        notes,
        priority,
        status: 'pending',
        origin: 'autonomous',
      })
      .select('id, title, status, priority, project_id')
      .single();

    if (error) {
      return {
        result: { success: false, error: error.message },
        summary: `Failed to create task "${title}"`,
        status: 'failed',
        error: error.message,
      };
    }
    return {
      result: { success: true, task: data },
      summary: `Created task: ${title}`,
      status: 'success',
    };
  }

  if (toolName === 'update_task_status') {
    const taskId = cleanStr(args.task_id, 64);
    const status = cleanStr(args.status, 32);
    if (
      !taskId ||
      (status !== 'pending' &&
        status !== 'in_progress' &&
        status !== 'completed' &&
        status !== 'cancelled')
    ) {
      return {
        result: { success: false, error: 'Valid task_id and status are required.' },
        summary: 'Failed to update task status',
        status: 'failed',
        error: 'Valid task_id and status are required.',
      };
    }

    const { data, error } = await db
      .from('tasks')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', taskId)
      .eq('owner_id', ownerId)
      .select('id, title, status')
      .maybeSingle();

    if (error || !data) {
      return {
        result: { success: false, error: error?.message ?? 'Task not found.' },
        summary: `Failed to update task ${taskId}`,
        status: 'failed',
        error: error?.message ?? 'Task not found.',
      };
    }
    return {
      result: { success: true, task: data },
      summary: `Updated task "${data.title}" -> ${status}`,
      status: 'success',
    };
  }

  if (toolName === 'list_workspace_state') {
    const scope = cleanStr(args.scope, 32) || 'all';
    const payload: Record<string, unknown> = { success: true };

    if (scope === 'all' || scope === 'projects') {
      const { data } = await db
        .from('projects')
        .select('id, name, status, priority')
        .order('updated_at', { ascending: false })
        .limit(20);
      payload.projects = data ?? [];
    }
    if (scope === 'all' || scope === 'tasks') {
      const { data } = await db
        .from('tasks')
        .select('id, title, status, priority, project_id')
        .order('created_at', { ascending: false })
        .limit(30);
      payload.tasks = data ?? [];
    }
    if (scope === 'all' || scope === 'memories') {
      const { data } = await db
        .from('memories')
        .select('id, category, memory_key, content, importance')
        .eq('active', true)
        .order('importance', { ascending: false })
        .limit(30);
      payload.memories = data ?? [];
    }

    return {
      result: payload,
      summary: `Verified workspace state (${scope})`,
      status: 'success',
    };
  }

  if (toolName === 'request_high_risk_approval') {
    const actionType = cleanStr(args.action_type, 80) || 'sensitive_action';
    const rawRisk = cleanStr(args.risk_level, 40);
    const riskLevel =
      rawRisk === 'financial' ||
      rawRisk === 'destructive' ||
      rawRisk === 'sensitive_comm' ||
      rawRisk === 'publishing'
        ? rawRisk
        : 'destructive';
    const title = cleanStr(args.title, 180) || actionType;
    const summary = cleanStr(args.summary, 1500) || title;
    const targetId = cleanStr(args.target_id, 64);

    const payload: Record<string, unknown> = {};
    if (actionType === 'delete_project' && targetId) payload.project_id = targetId;
    if (actionType === 'delete_task' && targetId) payload.task_id = targetId;
    if (actionType === 'delete_memory' && targetId) payload.memory_id = targetId;
    if (targetId && !payload.project_id && !payload.task_id && !payload.memory_id) {
      payload.target_id = targetId;
    }

    const { data, error } = await db
      .from('tool_approvals')
      .insert({
        owner_id: ownerId,
        conversation_id: conversationId,
        action_type: actionType,
        risk_level: riskLevel,
        title,
        summary,
        payload,
        status: 'pending',
      })
      .select('*')
      .single();

    if (error || !data) {
      return {
        result: { success: false, error: error?.message ?? 'Failed to queue approval.' },
        summary: `Failed to queue approval for ${title}`,
        status: 'failed',
        error: error?.message ?? 'Failed to queue approval.',
      };
    }

    createdApprovals.push(data as ToolApprovalRecord);

    return {
      result: {
        success: true,
        queued_for_approval: true,
        approval_id: data.id,
        status: 'pending',
        note: 'Action has NOT executed yet. Owner must approve it explicitly in the interface.',
      },
      summary: `Awaiting owner approval: ${title}`,
      status: 'awaiting_approval',
    };
  }

  if (toolName === 'send_telegram_message') {
    const messageText = cleanStr(args.message, 4000);
    if (!messageText) {
      return {
        result: { success: false, error: 'Message text is required.' },
        summary: 'Failed to send Telegram message: empty content',
        status: 'failed',
        error: 'Message text is required.',
      };
    }

    const sendRes = await sendTelegramMessage(messageText);
    if (!sendRes.ok) {
      return {
        result: { success: false, error: sendRes.error ?? 'Telegram send failed.' },
        summary: 'Failed to send Telegram message',
        status: 'failed',
        error: sendRes.error ?? 'Telegram send failed.',
      };
    }

    return {
      result: {
        success: true,
        channel: 'telegram',
        message_id: sendRes.messageId ?? null,
      },
      summary: `Sent Telegram message (#${sendRes.messageId ?? 'ok'})`,
      status: 'success',
    };
  }

  if (toolName === 'get_gold_market_data') {
    const goldData = await executeGetGoldMarketData({
      lookbackCandles: args.lookbackCandles,
      candleLimit: args.candleLimit,
    });
    if (!goldData.ok) {
      return {
        result: goldData as unknown as Record<string, unknown>,
        summary: `get_gold_market_data failed (${goldData.errorCode})`,
        status: 'failed',
        error: goldData.message,
      };
    }
    return {
      result: goldData as unknown as Record<string, unknown>,
      summary: `Fetched live XAU/USD $${goldData.currentPrice.toFixed(2)} (H1 & H4) via bright-responder`,
      status: 'success',
    };
  }

  return {
    result: { success: false, error: `Unknown tool: ${toolName}` },
    summary: `Unknown tool "${toolName}"`,
    status: 'failed',
    error: `Unknown tool: ${toolName}`,
  };
}

type InteractionInputItem = Record<string, unknown>;

interface InteractionResultShape {
  output_text?: string;
  steps?: Array<Record<string, unknown>>;
  usage?: {
    total_input_tokens?: number;
    total_output_tokens?: number;
    total_thought_tokens?: number;
    total_tokens?: number;
  };
}

async function createInteractionWithFallback(params: {
  ai: GoogleGenAI;
  input: InteractionInputItem[];
  systemInstruction: string;
  tools: Array<InteractionFunctionTool | { type: 'google_search' }>;
  preferRoutine: boolean;
  uiLanguage: AppLanguage;
}): Promise<{ interaction: InteractionResultShape; modelUsed: string }> {
  const { ai, input, systemInstruction, tools, preferRoutine, uiLanguage } = params;
  const primaryModel = preferRoutine ? 'gemini-3.5-flash-lite' : 'gemini-helium';
  const fallbackModel = preferRoutine ? 'gemini-helium' : 'gemini-3.5-flash-lite';
  const modelsToTry = [primaryModel, fallbackModel];

  let lastErr: unknown;
  for (const modelName of modelsToTry) {
    try {
      const { result } = await callGeminiWithRetry(
        () =>
          ai.interactions.create({
            model: modelName,
            system_instruction: systemInstruction,
            input: input as never,
            tools: tools as never,
            store: false,
          }),
        {
          maxAttempts: 2,
          baseDelayMs: 1000,
          maxInRequestWaitSec: 12,
          jitterRatio: 0.2,
          modelName,
          respectServerCooldown: false,
        }
      );
      return {
        interaction: result as unknown as InteractionResultShape,
        modelUsed: modelName,
      };
    } catch (err) {
      lastErr = err;
      if (!isQuotaError(err) && !isTransientServerError(err)) {
        break;
      }
    }
  }

  throw new Error(formatGeminiError(lastErr, uiLanguage));
}

export async function runJarvisAgent(params: {
  db: SupabaseClient;
  ownerId: string;
  conversationId: string;
  userMessage: string;
  uiLanguage: AppLanguage;
  deepResearch?: boolean;
  imageDataUrl?: string | null;
  channel?: 'web' | 'telegram' | 'scheduled_job';
  modelTier?: 'interactive' | 'routine';
  persistToConversation?: boolean;
  onProgress?: AgentProgressCallback;
}): Promise<RunAgentResult> {
  const {
    db,
    ownerId,
    conversationId,
    userMessage,
    uiLanguage,
    deepResearch,
    imageDataUrl,
    channel = 'web',
    modelTier = 'interactive',
    onProgress,
  } = params;
  const ai = getAiClient();

  onProgress?.({ type: 'status', status: deepResearch ? 'researching' : 'thinking' });

  const isRoutineRun = modelTier === 'routine' || channel === 'scheduled_job';

  // Load bounded context from Supabase PostgreSQL
  const [prefsRes, memRes, projRes, taskRes, historyRes] = await Promise.all([
    db.from('owner_preferences').select('*').eq('owner_id', ownerId).maybeSingle(),
    db
      .from('memories')
      .select('id, category, memory_key, content, importance')
      .eq('active', true)
      .order('importance', { ascending: false })
      .limit(isRoutineRun ? 6 : 10),
    db
      .from('projects')
      .select('id, name, status, priority')
      .in('status', ['active', 'paused'])
      .order('updated_at', { ascending: false })
      .limit(isRoutineRun ? 5 : 8),
    db
      .from('tasks')
      .select('id, title, status, priority, project_id')
      .in('status', ['pending', 'in_progress', 'awaiting_approval'])
      .order('created_at', { ascending: false })
      .limit(isRoutineRun ? 8 : 12),
    conversationId
      ? db
          .from('messages')
          .select('role, content')
          .eq('conversation_id', conversationId)
          .order('created_at', { ascending: false })
          .limit(isRoutineRun ? 2 : 8)
      : Promise.resolve({ data: [] as Array<{ role: string; content: string }> }),
  ]);

  const prefs = prefsRes.data;
  const memories = memRes.data ?? [];
  const projects = projRes.data ?? [];
  const tasks = taskRes.data ?? [];
  const historyRows = [...(historyRes.data ?? [])].reverse();
  const nowIso = new Date().toISOString();
  const nowKsa = new Date().toLocaleString('en-CA', { timeZone: 'Asia/Riyadh', hour12: false });

  const systemInstruction = [
    `You are ${prefs?.assistant_name ?? 'J.A.R.V.I.S.'}, an autonomous bilingual (Arabic & English) executive AI operating system.`,
    `UI language: ${uiLanguage === 'ar' ? 'Arabic (العربية)' : 'English'}. Timezone: ${prefs?.timezone ?? 'Asia/Riyadh'}. Current server UTC: ${nowIso} | Riyadh (KSA): ${nowKsa}.`,
    '',
    'YOU HAVE REAL, LIVE SERVER TOOLS DECLARED IN THIS REQUEST. NEVER claim you lack HTTP, Twelve Data, Supabase, Edge Function, or Telegram tools.',
    'Key tools available right now:',
    '- gold_market_analysis(timeframe: "D1"|"H1"|"H4"|"ALL", outputsize): fetches live XAU/USD quote + H1/H4 via Supabase Edge Function (bright-responder) AND direct Twelve Data UTC D1 (1day) candles with exact UTC & Asia/Riyadh timestamps and sources.',
    '- gold_liquidity_monitor(timeframe): fetches SMC zones (Order Blocks, FVG), liquidity sweeps, breakout quality, and active Saudi trading session.',
    '- database_list_tables, database_table_info, database_read, database_search, database_insert, database_update, database_delete, create_table_safe: real Supabase PostgreSQL operations (no fake local/tmp tables).',
    '- task_create, task_update, task_list, memory_save, memory_search, create_project, list_workspace_state: manage owner workspace.',
    '- system_health(deepCheck: true): live end-to-end ping of Supabase, Gemini key, Telegram Bot, Twelve Data direct API, bright-responder Edge Function, and recent scheduler execution logs.',
    '- send_telegram_alert(message): pre-authorized Telegram bot notification to the owner.',
    '- request_high_risk_approval: mandatory before destructive/financial/publishing/third-party operations.',
    '',
    'Mandatory Operating Rules:',
    '1. ALWAYS call the appropriate server tool automatically when the user asks about gold (XAU/USD), daily/H1/H4 highs or lows, Twelve Data, Supabase tables, system health, tasks, memories, or Telegram. Do not ask permission for read-only tool calls.',
    '2. NEVER invent, estimate, or recall prices, candles, row counts, or timestamps from memory. Report ONLY exact tool outputs.',
    '3. For gold/Twelve Data answers: ALWAYS state (a) exact value(s), (b) exact UTC & Asia/Riyadh (KSA) timestamps including whether the candle is closed or still forming, and (c) exact data source returned by the tool. Explicitly mention any timezone offset note returned in timezoneNotes.',
    '4. For database answers: report exact physical Supabase PostgreSQL results honestly (if a table does not exist, state that plainly and include sqlMigration if returned).',
    '5. Match the user language (Arabic or English), stay crisp, structured, and mobile-friendly.',
    channel === 'telegram'
      ? '6. Channel: Owner private Telegram. Final text auto-delivers; do not call send_telegram_message/send_telegram_alert separately unless asked to send an extra alert.'
      : channel === 'scheduled_job'
        ? '6. Channel: Automated background/test job. Output a concise factual summary.'
        : '6. Channel: Web Command Center.',
    '',
    'Key Memories:',
    memories.length > 0
      ? memories.map((m) => `- [${m.category}] ${m.memory_key}: ${String(m.content).slice(0, 180)}`).join('\n')
      : '- None.',
    '',
    'Active Projects:',
    projects.length > 0
      ? projects.map((p) => `- (${p.id}) ${p.name} [${p.status}]`).join('\n')
      : '- None.',
    '',
    'Open Tasks:',
    tasks.length > 0
      ? tasks.map((t) => `- (${t.id}) ${t.title} [${t.status}]`).join('\n')
      : '- None.',
  ].join('\n');

  // Build stateless turn history for ai.interactions.create (store: false)
  const inputItems: InteractionInputItem[] = [];
  const filteredHistory = historyRows
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-8);

  // Exclude the very last persisted user row if it duplicates userMessage so we attach imageDataUrl cleanly
  if (
    filteredHistory.length > 0 &&
    filteredHistory[filteredHistory.length - 1].role === 'user' &&
    String(filteredHistory[filteredHistory.length - 1].content).startsWith(userMessage)
  ) {
    filteredHistory.pop();
  }

  for (const row of filteredHistory) {
    const text = String(row.content).slice(0, 2000);
    if (row.role === 'user') {
      inputItems.push({ type: 'user_input', content: [{ type: 'text', text }] });
    } else {
      inputItems.push({ type: 'model_output', content: [{ type: 'text', text }] });
    }
  }

  const currentUserBlocks: Array<Record<string, unknown>> = [{ type: 'text', text: userMessage }];
  if (imageDataUrl) {
    const match = imageDataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/i);
    if (match) {
      currentUserBlocks.push({
        type: 'image',
        mime_type: match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase(),
        data: match[2],
      });
    }
  }
  inputItems.push({ type: 'user_input', content: currentUserBlocks });

  const useSearch = shouldUseGoogleSearch(userMessage, deepResearch);
  const tools: Array<InteractionFunctionTool | { type: 'google_search' }> = useSearch
    ? [{ type: 'google_search' }, ...jarvisInteractionTools]
    : [...jarvisInteractionTools];

  const allSources: GroundingSource[] = [];
  const sourceSeen = new Set<string>();
  const toolEvents: ToolEventSummary[] = [];
  const executionLogIds: string[] = [];
  const createdApprovals: ToolApprovalRecord[] = [];
  let finalReplyText = '';
  let promptTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let totalTokens = 0;
  let lastModelUsed = isRoutineRun ? 'gemini-3.5-flash-lite' : 'gemini-helium';

  const maxRounds = isRoutineRun ? 4 : 6;
  for (let round = 0; round < maxRounds; round++) {
    const { interaction, modelUsed } = await createInteractionWithFallback({
      ai,
      input: inputItems,
      systemInstruction,
      tools,
      preferRoutine: modelTier === 'routine',
      uiLanguage,
    });

    lastModelUsed = modelUsed;

    if (interaction.usage) {
      const pTok = Number(interaction.usage.total_input_tokens ?? 0);
      const oTok = Number(interaction.usage.total_output_tokens ?? 0);
      const tTok = Number(interaction.usage.total_thought_tokens ?? 0);
      const totTok = Number(interaction.usage.total_tokens ?? pTok + oTok + tTok);
      promptTokens += pTok;
      outputTokens += oTok;
      thinkingTokens += tTok;
      totalTokens += totTok;
    }

    const steps = Array.isArray(interaction.steps) ? interaction.steps : [];

    // Extract url_citation grounding links if Google Search ran
    for (const step of steps) {
      if (step.type === 'model_output' && Array.isArray(step.content)) {
        for (const block of step.content as Array<Record<string, unknown>>) {
          if (block.type === 'text' && Array.isArray(block.annotations)) {
            for (const ann of block.annotations as Array<Record<string, unknown>>) {
              if (ann.type === 'url_citation' && typeof ann.url === 'string' && !sourceSeen.has(ann.url)) {
                sourceSeen.add(ann.url);
                allSources.push({
                  title: typeof ann.title === 'string' ? ann.title : ann.url,
                  uri: ann.url,
                });
              }
            }
          }
        }
      }
    }

    const functionCalls = steps.filter((s) => s.type === 'function_call');
    if (functionCalls.length === 0) {
      finalReplyText = (interaction.output_text ?? '').trim();
      break;
    }

    // Preserve all model steps (including thought signatures & function_call steps) for stateless store:false continuation
    inputItems.push(...steps);

    const resultSteps: InteractionInputItem[] = [];
    for (const call of functionCalls) {
      const callId = typeof call.id === 'string' ? call.id : '';
      const toolName = typeof call.name === 'string' ? call.name : 'unknown_tool';
      const args = (call.arguments && typeof call.arguments === 'object' ? call.arguments : {}) as Record<string, unknown>;

      onProgress?.({
        type: 'status',
        status: toolName === 'request_high_risk_approval' ? 'awaiting_approval' : 'executing',
      });

      const started = Date.now();
      const outcome = await executeServerTool({
        toolName,
        args,
        db,
        ownerId,
        conversationId,
        createdApprovals,
      });
      const durationMs = Date.now() - started;

      const eventSummary: ToolEventSummary = {
        toolName,
        summary: outcome.summary,
        status: outcome.status,
        durationMs,
        error: outcome.error,
      };
      toolEvents.push(eventSummary);
      onProgress?.({ type: 'tool_event', toolEvent: eventSummary });

      if (outcome.loggedByRegistry) {
        if (outcome.executionLogId) executionLogIds.push(outcome.executionLogId);
      } else {
        try {
          const { data: logRow } = await db
            .from('execution_logs')
            .insert({
              owner_id: ownerId,
              conversation_id: conversationId || null,
              tool_name: toolName,
              action_summary: outcome.summary,
              status: outcome.status,
              input_payload: args,
              output_payload: outcome.result,
              error_message: outcome.error ?? null,
              duration_ms: durationMs,
            })
            .select('id')
            .maybeSingle();
          if (logRow?.id) executionLogIds.push(String(logRow.id));
        } catch {
          // non-blocking
        }
      }

      resultSteps.push({
        type: 'function_result',
        call_id: callId,
        name: toolName,
        result: JSON.stringify(outcome.result),
      });
    }

    inputItems.push(...resultSteps);
  }

  if (!finalReplyText) {
    finalReplyText =
      uiLanguage === 'ar'
        ? 'تم تنفيذ الخطوات المطلوبة وتسجيل النتائج في سجل التنفيذ.'
        : 'Completed the requested steps and recorded the results in the execution log.';
  }

  const usage: GeminiUsageSummary = {
    model: lastModelUsed,
    promptTokens,
    outputTokens,
    thinkingTokens,
    totalTokens,
    estimatedCostUsd: estimateGeminiCostUsd(lastModelUsed, promptTokens, outputTokens, thinkingTokens),
  };

  return {
    replyText: finalReplyText,
    sources: allSources,
    toolEvents,
    executionLogIds,
    createdApprovals,
    usage,
  };
}

export async function checkDailyGeminiBudgetAlert(params: {
  db: SupabaseClient;
  ownerId: string;
  timezone?: string | null;
  uiLanguage: AppLanguage;
}): Promise<{ todayTokens: number; todayCostUsd: number; limit: number; alertedNow: boolean }> {
  const { db, ownerId, timezone, uiLanguage } = params;
  const limit = getDailyTokenAlertLimit();
  const todayKey = getTodayDateKey(timezone);
  const lookbackIso = new Date(Date.now() - 48 * 60 * 60_000).toISOString();

  const { data: recentLogs } = await db
    .from('execution_logs')
    .select('tool_name, input_payload, output_payload, created_at')
    .eq('owner_id', ownerId)
    .in('tool_name', [
      'gemini_agent_turn',
      'telegram_webhook_reply',
      'scheduled_job_run',
      'gemini_budget_alert',
    ])
    .gte('created_at', lookbackIso)
    .limit(500);

  let todayTokens = 0;
  let todayCostUsd = 0;
  let alreadyAlertedToday = false;

  for (const row of recentLogs ?? []) {
    const toolName = String(row.tool_name ?? '');
    if (toolName === 'gemini_budget_alert') {
      const inp = (row.input_payload ?? {}) as Record<string, unknown>;
      if (inp.date_key === todayKey) {
        alreadyAlertedToday = true;
      }
      continue;
    }

    const rowDateKey = getTodayDateKey(timezone, new Date(String(row.created_at)));
    if (rowDateKey !== todayKey) continue;

    const out = (row.output_payload ?? {}) as Record<string, unknown>;
    const usage = (out.usage ?? null) as Partial<GeminiUsageSummary> | null;
    if (usage && typeof usage.totalTokens === 'number') {
      todayTokens += usage.totalTokens;
    }
    if (usage && typeof usage.estimatedCostUsd === 'number') {
      todayCostUsd += usage.estimatedCostUsd;
    }
  }

  todayCostUsd = Number(todayCostUsd.toFixed(6));

  if (todayTokens >= limit && !alreadyAlertedToday) {
    const alertMsg =
      uiLanguage === 'ar'
        ? `تنبيه استهلاك Gemini اليومي\nوصل الاستهلاك اليوم (${todayKey}) إلى ${todayTokens.toLocaleString('en-US')} توكن (الحد التنبيهي: ${limit.toLocaleString('en-US')}) بتكلفة تقديرية $${todayCostUsd.toFixed(4)}.`
        : `Gemini Daily Usage Alert\nUsage for ${todayKey} reached ${todayTokens.toLocaleString('en-US')} tokens (alert threshold: ${limit.toLocaleString('en-US')}), est. cost $${todayCostUsd.toFixed(4)}.`;

    let sentOk = false;
    if (isTelegramConfigured()) {
      const tg = await sendTelegramMessage(alertMsg);
      sentOk = tg.ok;
    }

    await db.from('execution_logs').insert({
      owner_id: ownerId,
      tool_name: 'gemini_budget_alert',
      action_summary: `Daily Gemini token alert (${todayTokens} / ${limit} tokens)`,
      status: 'success',
      input_payload: { date_key: todayKey, limit },
      output_payload: { todayTokens, todayCostUsd, telegramSent: sentOk },
    });

    return { todayTokens, todayCostUsd, limit, alertedNow: true };
  }

  return { todayTokens, todayCostUsd, limit, alertedNow: false };
}

