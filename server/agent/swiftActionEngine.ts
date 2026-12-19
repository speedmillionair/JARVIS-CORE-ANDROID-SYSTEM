import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AiModelOption,
  AiTaskType,
  AppLanguage,
  GeminiUsageSummary,
  IntegrationConnectionStatus,
  SystemAiConfig,
  ToolEventSummary,
} from '../types.ts';
import { containsSensitiveSecret, redactSecrets } from '../security/guards.ts';
import { createAnonClient } from '../supabase.ts';
import {
  executeGetGoldMarketData,
  GET_GOLD_MARKET_DATA_TOOL_DEFINITION,
} from '../tools/goldMarketTool.ts';

export const DEFAULT_SWIFT_ACTION_URL =
  'https://jxglwfrjpgnwsknnpdbf.supabase.co/functions/v1/swift-action';

export const DEFAULT_AVAILABLE_MODELS: AiModelOption[] = [
  { id: '', label: 'Default (swift-action OpenRouter Auto)', tasks: ['chat', 'vision', 'coding'] },
  { id: 'openai/gpt-4o-mini', label: 'OpenAI GPT-4o Mini', tasks: ['chat', 'vision', 'coding'] },
  { id: 'openai/gpt-4o', label: 'OpenAI GPT-4o', tasks: ['chat', 'vision', 'coding'] },
  { id: 'anthropic/claude-3.5-sonnet', label: 'Claude 3.5 Sonnet', tasks: ['chat', 'vision', 'coding'] },
  { id: 'google/gemini-2.0-flash-001', label: 'Gemini 2.0 Flash (via OpenRouter)', tasks: ['chat', 'vision', 'coding'] },
  { id: 'deepseek/deepseek-chat', label: 'DeepSeek Chat', tasks: ['chat', 'coding'] },
];

export function getDailyTokenAlertLimit(): number {
  const parsed = Number(process.env.GEMINI_DAILY_TOKEN_ALERT_LIMIT ?? '100000');
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 100_000;
}

export function getLegacyCooldownState() {
  return {
    active: false,
    untilIso: null,
    remainingSec: 0,
    dimension: null,
    model: null,
    isDailyExhausted: false,
    retryDelaySec: null,
    reason: null,
  };
}

let cachedBgJwt: { token: string; expiresAtMs: number; ownerId: string } | null = null;

export async function mintBackgroundOwnerJwt(
  serviceClient: SupabaseClient
): Promise<{ ownerId: string; ownerEmail: string; jwt: string } | null> {
  const { data: lockRow } = await serviceClient
    .from('system_owner_lock')
    .select('owner_user_id, owner_email')
    .eq('id', 1)
    .maybeSingle();

  if (!lockRow?.owner_user_id || !lockRow?.owner_email) {
    return null;
  }

  const ownerId = String(lockRow.owner_user_id);
  const ownerEmail = String(lockRow.owner_email);

  if (
    cachedBgJwt &&
    cachedBgJwt.ownerId === ownerId &&
    cachedBgJwt.expiresAtMs - Date.now() > 60_000
  ) {
    return { ownerId, ownerEmail, jwt: cachedBgJwt.token };
  }

  const { data: linkData, error: linkErr } = await serviceClient.auth.admin.generateLink({
    type: 'magiclink',
    email: ownerEmail,
  });

  const tokenHash = linkData?.properties?.hashed_token;
  if (linkErr || !tokenHash) {
    return null;
  }

  const anon = createAnonClient();
  const { data: verified, error: verifyErr } = await anon.auth.verifyOtp({
    token_hash: tokenHash,
    type: 'magiclink',
  });

  const jwt = verified?.session?.access_token;
  const expiresInSec = verified?.session?.expires_in ?? 3600;
  if (verifyErr || !jwt) {
    return null;
  }

  cachedBgJwt = {
    ownerId,
    token: jwt,
    expiresAtMs: Date.now() + expiresInSec * 1000,
  };

  return { ownerId, ownerEmail, jwt };
}

export interface SwiftActionMessagePartText {
  type: 'text';
  text: string;
}

export interface SwiftActionMessagePartImage {
  type: 'image_url';
  image_url: { url: string };
}

export interface SwiftActionMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<SwiftActionMessagePartText | SwiftActionMessagePartImage>;
}

interface SwiftActionRuntimeState {
  status: IntegrationConnectionStatus;
  ready: boolean;
  lastTestedAt: string | null;
  lastError: string | null;
  lastModel: string | null;
}

const swiftActionRuntimeState: SwiftActionRuntimeState = {
  status: 'not_configured',
  ready: false,
  lastTestedAt: null,
  lastError: null,
  lastModel: null,
};

let cachedAiConfig: SystemAiConfig | null = null;

export function getSwiftActionUrl(): string {
  const configured = process.env.SUPABASE_SWIFT_ACTION_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  const sbUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  if (sbUrl && sbUrl.includes('jxglwfrjpgnwsknnpdbf')) {
    return `${sbUrl}/functions/v1/swift-action`;
  }
  return DEFAULT_SWIFT_ACTION_URL;
}

export function getSwiftActionRuntimeState(): SwiftActionRuntimeState {
  return { ...swiftActionRuntimeState };
}

export function formatSwiftActionHttpError(
  statusCode: number,
  rawDetail: string,
  uiLanguage: AppLanguage
): string {
  const cleanDetail = redactSecrets(rawDetail).trim().slice(0, 320);

  if (statusCode === 401) {
    return uiLanguage === 'ar'
      ? `رفضت دالة swift-action المصادقة (401 Unauthorized): رمز Supabase Auth JWT غير صالح أو منتهي الصلاحية.${cleanDetail ? ` (${cleanDetail})` : ''}`
      : `swift-action rejected authentication (401 Unauthorized): Supabase Auth JWT is invalid or expired.${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }
  if (statusCode === 400) {
    return uiLanguage === 'ar'
      ? `طلب غير صالح لـ swift-action (400 Bad Request): تحقق من نوع المهمة أو الرسائل أو النموذج المختار.${cleanDetail ? ` (${cleanDetail})` : ''}`
      : `Invalid request to swift-action (400 Bad Request): check task, messages, or selected model.${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }
  if (statusCode === 429) {
    return uiLanguage === 'ar'
      ? `تم تجاوز حد الطلبات في OpenRouter / swift-action (429 Rate Limit). تم إيقاف المحاولة فوراً دون تكرار لحفظ الحصة.${cleanDetail ? ` (${cleanDetail})` : ''}`
      : `OpenRouter / swift-action rate limit reached (429). Stopped immediately without retrying to preserve quota.${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }
  if (statusCode >= 500) {
    return uiLanguage === 'ar'
      ? `خطأ خادم من swift-action / OpenRouter (HTTP ${statusCode}). لم يتم تكرار الطلب.${cleanDetail ? ` (${cleanDetail})` : ''}`
      : `Upstream server error from swift-action / OpenRouter (HTTP ${statusCode}). Request was not retried.${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }

  return uiLanguage === 'ar'
    ? `فشل الاتصال بدالة swift-action (HTTP ${statusCode || 'Network'}): ${cleanDetail || 'تعذر الوصول للخدمة.'}`
    : `swift-action request failed (HTTP ${statusCode || 'Network'}): ${cleanDetail || 'Service unreachable.'}`;
}

function extractReplyTextFromResponse(json: Record<string, unknown>): string {
  const candidates: unknown[] = [
    json.reply,
    json.response,
    json.text,
    json.content,
    json.output_text,
    json.answer,
    json.result,
  ];

  for (const cand of candidates) {
    if (typeof cand === 'string' && cand.trim()) {
      return cand.trim();
    }
    if (cand && typeof cand === 'object' && !Array.isArray(cand)) {
      const nested = cand as Record<string, unknown>;
      if (typeof nested.content === 'string' && nested.content.trim()) {
        return nested.content.trim();
      }
      if (typeof nested.text === 'string' && nested.text.trim()) {
        return nested.text.trim();
      }
    }
  }

  if (json.message && typeof json.message === 'object' && !Array.isArray(json.message)) {
    const msgObj = json.message as Record<string, unknown>;
    if (typeof msgObj.content === 'string' && msgObj.content.trim()) {
      return msgObj.content.trim();
    }
  } else if (typeof json.message === 'string' && json.message.trim() && json.ok !== false && json.success !== false) {
    // Only treat top-level string message as reply if there is no error indicator
    if (!json.error && !json.code) {
      return json.message.trim();
    }
  }

  if (Array.isArray(json.choices) && json.choices.length > 0) {
    const first = json.choices[0] as Record<string, unknown> | undefined;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (typeof msg?.content === 'string' && msg.content.trim()) {
      return msg.content.trim();
    }
    if (Array.isArray(msg?.content)) {
      const joined = (msg.content as Array<Record<string, unknown>>)
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .join('')
        .trim();
      if (joined) return joined;
    }
    if (typeof first?.text === 'string' && first.text.trim()) {
      return first.text.trim();
    }
  }

  if (json.data && typeof json.data === 'object' && !Array.isArray(json.data)) {
    return extractReplyTextFromResponse(json.data as Record<string, unknown>);
  }

  return '';
}

function extractUsageFromResponse(
  json: Record<string, unknown>,
  fallbackModel: string
): GeminiUsageSummary {
  const usageObj =
    (json.usage as Record<string, unknown> | undefined) ??
    ((json.data as Record<string, unknown> | undefined)?.usage as Record<string, unknown> | undefined) ??
    {};

  const promptTokens = Number(usageObj.prompt_tokens ?? usageObj.promptTokens ?? 0) || 0;
  const outputTokens = Number(usageObj.completion_tokens ?? usageObj.outputTokens ?? 0) || 0;
  const totalTokens =
    Number(usageObj.total_tokens ?? usageObj.totalTokens ?? promptTokens + outputTokens) ||
    promptTokens + outputTokens;

  const model =
    (typeof json.model === 'string' && json.model.trim()) ||
    (typeof (json.data as Record<string, unknown> | undefined)?.model === 'string' &&
      String((json.data as Record<string, unknown>).model).trim()) ||
    fallbackModel;

  return {
    model,
    promptTokens,
    outputTokens,
    thinkingTokens: 0,
    totalTokens,
    estimatedCostUsd: 0,
  };
}

export async function invokeSwiftAction(params: {
  userJwt: string;
  task: AiTaskType;
  messages: SwiftActionMessage[];
  model?: string | null;
  uiLanguage?: AppLanguage;
}): Promise<{
  ok: boolean;
  statusCode: number;
  replyText: string;
  usage: GeminiUsageSummary;
  raw?: Record<string, unknown>;
  error?: string;
}> {
  const url = getSwiftActionUrl();
  const uiLanguage = params.uiLanguage ?? 'ar';
  const cleanJwt = (params.userJwt ?? '').trim();
  if (!cleanJwt) {
    const errMsg = formatSwiftActionHttpError(401, 'Missing Supabase Auth JWT.', uiLanguage);
    swiftActionRuntimeState.status = 'failed';
    swiftActionRuntimeState.ready = false;
    swiftActionRuntimeState.lastTestedAt = new Date().toISOString();
    swiftActionRuntimeState.lastError = errMsg;
    return {
      ok: false,
      statusCode: 401,
      replyText: '',
      usage: {
        model: params.model || 'swift-action',
        promptTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      },
      error: errMsg,
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cleanJwt}`,
  };
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (anonKey) {
    headers.apikey = anonKey;
  }

  const payload: Record<string, unknown> = {
    task: params.task,
    messages: params.messages,
  };
  if (params.model && params.model.trim()) {
    payload.model = params.model.trim();
  }

  // Strictly single request — NO automatic retries on error to avoid wasting OpenRouter quota
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45_000),
    });

    const rawText = await res.text();
    let json: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      // Plain text fallback preserved in rawText
    }

    const upstreamErr =
      (typeof json.error === 'string' && json.error) ||
      (typeof json.message === 'string' && (res.status >= 400 || json.ok === false || json.success === false)
        ? json.message
        : '') ||
      (json.error && typeof json.error === 'object' && typeof (json.error as Record<string, unknown>).message === 'string'
        ? String((json.error as Record<string, unknown>).message)
        : '') ||
      rawText;

    if (!res.ok || json.ok === false || json.success === false) {
      const errMsg = formatSwiftActionHttpError(res.status, upstreamErr, uiLanguage);
      swiftActionRuntimeState.status = 'failed';
      swiftActionRuntimeState.ready = false;
      swiftActionRuntimeState.lastTestedAt = new Date().toISOString();
      swiftActionRuntimeState.lastError = errMsg;
      return {
        ok: false,
        statusCode: res.status,
        replyText: '',
        usage: {
          model: params.model || 'swift-action',
          promptTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        },
        raw: json,
        error: errMsg,
      };
    }

    const replyText = extractReplyTextFromResponse(json) || (!json.error && rawText.trim() && !rawText.trim().startsWith('{') ? rawText.trim() : '');
    if (!replyText) {
      const emptyErr =
        uiLanguage === 'ar'
          ? 'استجابت دالة swift-action بنجاح ولكن بدون نص رد صالح.'
          : 'swift-action responded without a readable reply text.';
      swiftActionRuntimeState.status = 'failed';
      swiftActionRuntimeState.ready = false;
      swiftActionRuntimeState.lastTestedAt = new Date().toISOString();
      swiftActionRuntimeState.lastError = emptyErr;
      return {
        ok: false,
        statusCode: res.status,
        replyText: '',
        usage: {
          model: params.model || 'swift-action',
          promptTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        },
        raw: json,
        error: emptyErr,
      };
    }

    const usage = extractUsageFromResponse(json, params.model?.trim() || 'swift-action/openrouter');
    swiftActionRuntimeState.status = 'connected';
    swiftActionRuntimeState.ready = true;
    swiftActionRuntimeState.lastTestedAt = new Date().toISOString();
    swiftActionRuntimeState.lastError = null;
    swiftActionRuntimeState.lastModel = usage.model;

    return {
      ok: true,
      statusCode: res.status,
      replyText,
      usage,
      raw: json,
    };
  } catch (err) {
    const errText = err instanceof Error ? err.message : 'Network error connecting to swift-action.';
    const formatted = formatSwiftActionHttpError(0, errText, uiLanguage);
    swiftActionRuntimeState.status = 'failed';
    swiftActionRuntimeState.ready = false;
    swiftActionRuntimeState.lastTestedAt = new Date().toISOString();
    swiftActionRuntimeState.lastError = formatted;
    return {
      ok: false,
      statusCode: 0,
      replyText: '',
      usage: {
        model: params.model || 'swift-action',
        promptTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      },
      error: formatted,
    };
  }
}

export async function testSwiftActionConnection(
  userJwt: string,
  preferredModel?: string | null,
  uiLanguage: AppLanguage = 'ar'
): Promise<{
  connected: boolean;
  statusCode: number;
  endpointUrl: string;
  model: string | null;
  replyPreview: string | null;
  error: string | null;
}> {
  const endpointUrl = getSwiftActionUrl();
  const result = await invokeSwiftAction({
    userJwt,
    task: 'chat',
    messages: [{ role: 'user', content: 'Respond concisely with: JARVIS swift-action connection OK.' }],
    model: preferredModel ?? undefined,
    uiLanguage,
  });

  if (!result.ok) {
    return {
      connected: false,
      statusCode: result.statusCode,
      endpointUrl,
      model: null,
      replyPreview: null,
      error: result.error ?? 'swift-action connection test failed.',
    };
  }

  return {
    connected: true,
    statusCode: result.statusCode,
    endpointUrl,
    model: result.usage.model,
    replyPreview: result.replyText.slice(0, 140),
    error: null,
  };
}

export async function getSystemAiConfig(
  db: SupabaseClient,
  ownerId: string
): Promise<SystemAiConfig> {
  if (cachedAiConfig) {
    return {
      ...cachedAiConfig,
      endpointUrl: getSwiftActionUrl(),
    };
  }

  const { data } = await db
    .from('execution_logs')
    .select('input_payload')
    .eq('owner_id', ownerId)
    .eq('tool_name', 'system_ai_config')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const payload = (data?.input_payload ?? null) as { preferredModel?: unknown } | null;
  const preferredModel =
    typeof payload?.preferredModel === 'string' && payload.preferredModel.trim()
      ? payload.preferredModel.trim().slice(0, 120)
      : null;

  cachedAiConfig = {
    activeProvider: 'swift_action',
    preferredModel,
    supportedTasks: ['chat', 'vision', 'coding'],
    availableModels: DEFAULT_AVAILABLE_MODELS,
    endpointUrl: getSwiftActionUrl(),
    authMode: 'supabase_user_jwt',
  };

  return cachedAiConfig;
}

export async function saveSystemAiConfig(
  db: SupabaseClient,
  ownerId: string,
  input: { preferredModel?: string | null }
): Promise<SystemAiConfig> {
  const preferredModel =
    typeof input.preferredModel === 'string' && input.preferredModel.trim()
      ? input.preferredModel.trim().slice(0, 120)
      : null;

  if (preferredModel && !/^[A-Za-z0-9._:/-]{2,120}$/.test(preferredModel)) {
    throw new Error('Invalid model identifier format.');
  }

  const nextConfig: SystemAiConfig = {
    activeProvider: 'swift_action',
    preferredModel,
    supportedTasks: ['chat', 'vision', 'coding'],
    availableModels: DEFAULT_AVAILABLE_MODELS,
    endpointUrl: getSwiftActionUrl(),
    authMode: 'supabase_user_jwt',
  };

  cachedAiConfig = nextConfig;

  await db.from('execution_logs').insert({
    owner_id: ownerId,
    tool_name: 'system_ai_config',
    action_summary: `Updated AI engine model preference (${preferredModel ?? 'swift-action default'})`,
    status: 'success',
    input_payload: {
      activeProvider: 'swift_action',
      preferredModel,
    },
    output_payload: { updated: true },
  });

  return nextConfig;
}

export function isGoldAnalysisIntent(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (!lower) return false;
  return /xau\s*\/?\s*usd|xauusd|الذهب|\bذهب\b|\bgold\b|سبائك|أونصة|اونصة/.test(lower);
}

interface ParsedToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

function parseGoldToolCall(
  replyText: string,
  raw?: Record<string, unknown>
): ParsedToolCall | null {
  const tryParseJson = (candidate: string): ParsedToolCall | null => {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const nested =
        parsed.tool_call && typeof parsed.tool_call === 'object'
          ? (parsed.tool_call as Record<string, unknown>)
          : parsed;
      const name = typeof nested.name === 'string' ? nested.name.trim() : '';
      if (name === 'get_gold_market_data') {
        const rawArgs = nested.arguments ?? nested.args ?? {};
        const argsObj =
          typeof rawArgs === 'string'
            ? (JSON.parse(rawArgs) as Record<string, unknown>)
            : rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
              ? (rawArgs as Record<string, unknown>)
              : {};
        return { name, arguments: argsObj };
      }
    } catch {
      // Not valid JSON tool call
    }
    return null;
  };

  if (raw) {
    const choices = Array.isArray(raw.choices) ? raw.choices : [];
    const firstMsg = (choices[0] as Record<string, unknown> | undefined)?.message as
      | Record<string, unknown>
      | undefined;
    const rawToolCalls =
      (Array.isArray(raw.tool_calls) ? raw.tool_calls : null) ??
      (Array.isArray(firstMsg?.tool_calls) ? firstMsg.tool_calls : null) ??
      [];
    for (const tc of rawToolCalls) {
      if (!tc || typeof tc !== 'object') continue;
      const fn = ((tc as Record<string, unknown>).function ?? tc) as Record<string, unknown>;
      if (fn.name === 'get_gold_market_data') {
        const parsed = tryParseJson(
          JSON.stringify({ name: fn.name, arguments: fn.arguments ?? {} })
        );
        if (parsed) return parsed;
      }
    }
  }

  const tagMatch = replyText.match(/<<<TOOL_CALL>>>([\s\S]*?)<<<END_TOOL_CALL>>>/i);
  if (tagMatch) {
    const parsed = tryParseJson(tagMatch[1].trim());
    if (parsed) return parsed;
  }

  const trimmed = replyText.trim();
  if (trimmed.startsWith('{') && trimmed.includes('get_gold_market_data')) {
    const parsed = tryParseJson(trimmed);
    if (parsed) return parsed;
  }

  const fenceMatch = replyText.match(/```(?:json)?\s*([\s\S]*?get_gold_market_data[\s\S]*?)```/i);
  if (fenceMatch) {
    const parsed = tryParseJson(fenceMatch[1].trim());
    if (parsed) return parsed;
  }

  return null;
}

function summarizeGoldToolOutcome(
  result: Awaited<ReturnType<typeof executeGetGoldMarketData>>
): string {
  if (!result.ok) {
    return `get_gold_market_data failed (${result.errorCode} · HTTP ${result.httpStatus})`;
  }
  return `get_gold_market_data: XAU/USD $${result.currentPrice.toFixed(2)} · H1 [${result.h1.lastLow ?? '—'}..${result.h1.lastHigh ?? '—'}] (${result.h1.recentCandles.length} bars) · H4 [${result.h4.lastLow ?? '—'}..${result.h4.lastHigh ?? '—'}] (${result.h4.recentCandles.length} bars)`;
}

export async function runSwiftActionAgent(params: {
  db: SupabaseClient;
  ownerId: string;
  userJwt: string;
  conversationId: string;
  userMessage: string;
  task: AiTaskType;
  imageDataUrl?: string | null;
  uiLanguage: AppLanguage;
  preferredModel?: string | null;
  onProgress?: (event: {
    type: 'status' | 'tool_event';
    status?: 'thinking' | 'executing';
    toolEvent?: ToolEventSummary;
  }) => void;
}): Promise<{
  replyText: string;
  usage: GeminiUsageSummary;
  toolEvents: ToolEventSummary[];
  task: AiTaskType;
}> {
  const {
    db,
    ownerId,
    userJwt,
    conversationId,
    userMessage,
    task,
    imageDataUrl,
    uiLanguage,
    preferredModel,
    onProgress,
  } = params;

  onProgress?.({ type: 'status', status: 'thinking' });

  const [prefsRes, memRes, projRes, taskRes, historyRes, aiConfig] = await Promise.all([
    db.from('owner_preferences').select('*').eq('owner_id', ownerId).maybeSingle(),
    db
      .from('memories')
      .select('category, memory_key, content, importance')
      .eq('active', true)
      .order('importance', { ascending: false })
      .limit(12),
    db
      .from('projects')
      .select('name, status, priority')
      .in('status', ['active', 'paused'])
      .order('updated_at', { ascending: false })
      .limit(8),
    db
      .from('tasks')
      .select('title, status, priority')
      .in('status', ['pending', 'in_progress', 'awaiting_approval', 'failed'])
      .order('created_at', { ascending: false })
      .limit(12),
    conversationId
      ? db
          .from('messages')
          .select('role, content')
          .eq('conversation_id', conversationId)
          .order('created_at', { ascending: false })
          .limit(12)
      : Promise.resolve({ data: [] }),
    getSystemAiConfig(db, ownerId),
  ]);

  const prefs = prefsRes.data;
  const safeMemories = (memRes.data ?? []).filter(
    (m) =>
      !containsSensitiveSecret(String(m.memory_key ?? '')).hasSecret &&
      !containsSensitiveSecret(String(m.content ?? '')).hasSecret
  );
  const projects = projRes.data ?? [];
  const tasks = taskRes.data ?? [];
  const historyRows = [...(historyRes.data ?? [])].reverse();

  const taskDirective =
    task === 'coding'
      ? 'Active Mode: CODING. Provide clean, accurate, production-ready code and clear technical explanations.'
      : task === 'vision'
        ? 'Active Mode: VISION. Analyze any attached image accurately along with the user prompt.'
        : 'Active Mode: CHAT. Respond clearly and helpfully in the user language (Arabic/English).';

  const goldIntent = isGoldAnalysisIntent(userMessage);

  const toolSection = [
    'Server Tool Calling Protocol:',
    `Available server tool: ${JSON.stringify(GET_GOLD_MARKET_DATA_TOOL_DEFINITION)}`,
    'When the user asks for XAU/USD gold price, H1/H4 candles, highs/lows, breakouts, or market analysis, call `get_gold_market_data` FIRST by responding ONLY with:',
    '<<<TOOL_CALL>>>{"name":"get_gold_market_data","arguments":{"lookbackCandles":20,"candleLimit":10}}<<<END_TOOL_CALL>>>',
    'Strict Market Data & Safety Rules:',
    '- NEVER invent, estimate, or display demo/mock prices or candles as real.',
    '- NEVER execute trades or send external alerts (Telegram/etc.) without explicit owner approval.',
    '- If `get_gold_market_data` returns `ok: false`, explain the real error honestly and stop.',
  ].join('\n');

  const systemPrompt = [
    `You are ${prefs?.assistant_name ?? 'J.A.R.V.I.S.'}, an intelligent personal assistant OS.`,
    `UI Language: ${uiLanguage === 'ar' ? 'Arabic (العربية)' : 'English'}. Timezone: ${prefs?.timezone ?? 'Asia/Riyadh'}.`,
    taskDirective,
    'Strict Integrity Rules:',
    '1. Do NOT claim to have executed external actions, created tasks, modified memories, or run trades unless explicitly confirmed by the user UI.',
    '2. Memories and Tasks are managed manually by the owner from their dedicated pages; if the user wants to store a memory or add a task, guide them clearly or provide structured text they can copy.',
    '3. Never request or store passwords, passcodes, or API keys.',
    '',
    toolSection,
    '',
    'Owner Long-Term Memories (Safe Non-Secret Context):',
    safeMemories.length > 0
      ? safeMemories
          .map((m) => `- [${m.category}] ${m.memory_key}: ${String(m.content).slice(0, 220)}`)
          .join('\n')
      : '- None.',
    '',
    'Active Projects:',
    projects.length > 0
      ? projects.map((p) => `- ${p.name} [${p.status} · ${p.priority}]`).join('\n')
      : '- None.',
    '',
    'Current Tasks:',
    tasks.length > 0
      ? tasks.map((t) => `- ${t.title} [${t.status} · ${t.priority}]`).join('\n')
      : '- None.',
  ].join('\n');

  const messages: SwiftActionMessage[] = [{ role: 'system', content: systemPrompt }];

  for (const row of historyRows) {
    if (row.role !== 'user' && row.role !== 'assistant') continue;
    const text = String(row.content ?? '').trim().slice(0, 3000);
    if (!text) continue;
    messages.push({ role: row.role, content: text });
  }

  const cleanUserContent = userMessage.trim();
  const tailMsg = messages[messages.length - 1];
  const alreadyHasCurrentUserMsg =
    tailMsg &&
    tailMsg.role === 'user' &&
    typeof tailMsg.content === 'string' &&
    tailMsg.content === cleanUserContent;

  if (task === 'vision' && imageDataUrl) {
    if (alreadyHasCurrentUserMsg) {
      messages.pop();
    }
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: cleanUserContent },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ],
    });
  } else if (!alreadyHasCurrentUserMsg) {
    messages.push({
      role: 'user',
      content: cleanUserContent,
    });
  }

  const modelToUse =
    preferredModel !== undefined ? preferredModel : aiConfig.preferredModel;

  const toolEvents: ToolEventSummary[] = [];
  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let finalModel = modelToUse?.trim() || 'swift-action';
  let finalReplyText = '';

  const round1Start = Date.now();
  const round1 = await invokeSwiftAction({
    userJwt,
    task,
    messages,
    model: modelToUse,
    uiLanguage,
  });

  if (!round1.ok) {
    throw new Error(round1.error ?? 'swift-action request failed.');
  }

  totalPromptTokens += round1.usage.promptTokens;
  totalOutputTokens += round1.usage.outputTokens;
  totalTokens += round1.usage.totalTokens;
  finalModel = round1.usage.model;

  const parsedCall = parseGoldToolCall(round1.replyText, round1.raw);
  const shouldInvokeGoldTool = parsedCall !== null || goldIntent;

  if (shouldInvokeGoldTool) {
    onProgress?.({ type: 'status', status: 'executing' });
    const toolStartedAt = Date.now();
    const toolArgs = parsedCall?.arguments ?? { lookbackCandles: 20, candleLimit: 10 };
    const goldResult = await executeGetGoldMarketData(toolArgs);
    const toolDurationMs = Date.now() - toolStartedAt;

    const toolSummary = summarizeGoldToolOutcome(goldResult);
    const goldToolEvent: ToolEventSummary = {
      toolName: 'get_gold_market_data',
      summary: toolSummary,
      status: goldResult.ok ? 'success' : 'failed',
      durationMs: toolDurationMs,
      error: goldResult.ok ? undefined : goldResult.message,
    };
    toolEvents.push(goldToolEvent);
    onProgress?.({ type: 'tool_event', toolEvent: goldToolEvent });

    await db.from('execution_logs').insert({
      owner_id: ownerId,
      conversation_id: conversationId || null,
      tool_name: 'get_gold_market_data',
      action_summary: toolSummary,
      status: goldResult.ok ? 'success' : 'failed',
      input_payload: toolArgs,
      output_payload: goldResult as unknown as Record<string, unknown>,
      error_message: goldResult.ok ? null : goldResult.message,
      duration_ms: toolDurationMs,
    });

    messages.push({
      role: 'assistant',
      content: parsedCall
        ? round1.replyText
        : '<<<TOOL_CALL>>>{"name":"get_gold_market_data","arguments":{"lookbackCandles":20,"candleLimit":10}}<<<END_TOOL_CALL>>>',
    });

    messages.push({
      role: 'user',
      content: [
        '<<<TOOL_RESULT name="get_gold_market_data">>>',
        JSON.stringify(goldResult),
        '<<<END_TOOL_RESULT>>>',
        '',
        goldResult.ok
          ? 'Analyze the real XAU/USD data above (current price, H1 & H4 candles, lastHigh/lastLow, structureStatus, lastUpdatedAt) concisely in the user language. Cite ONLY exact numbers from this tool result. Do NOT execute any trade or send external alerts.'
          : 'The server tool get_gold_market_data returned an error above. Report the exact error honestly without inventing or estimating any price or candle data.',
      ].join('\n'),
    });

    onProgress?.({ type: 'status', status: 'thinking' });
    const round2Start = Date.now();
    const round2 = await invokeSwiftAction({
      userJwt,
      task,
      messages,
      model: modelToUse,
      uiLanguage,
    });

    if (!round2.ok) {
      throw new Error(round2.error ?? 'swift-action analysis after get_gold_market_data failed.');
    }

    totalPromptTokens += round2.usage.promptTokens;
    totalOutputTokens += round2.usage.outputTokens;
    totalTokens += round2.usage.totalTokens;
    finalModel = round2.usage.model;
    finalReplyText = round2.replyText;

    const swiftEvent: ToolEventSummary = {
      toolName: `swift_action_${task}`,
      summary: `swift-action (${task}) analyzed get_gold_market_data · ${finalModel}`,
      status: 'success',
      durationMs: Date.now() - round2Start,
    };
    toolEvents.push(swiftEvent);
    onProgress?.({ type: 'tool_event', toolEvent: swiftEvent });
  } else {
    finalReplyText = round1.replyText;
    const swiftEvent: ToolEventSummary = {
      toolName: `swift_action_${task}`,
      summary: `swift-action (${task}) · ${finalModel}`,
      status: 'success',
      durationMs: Date.now() - round1Start,
    };
    toolEvents.push(swiftEvent);
    onProgress?.({ type: 'tool_event', toolEvent: swiftEvent });
  }

  return {
    replyText: finalReplyText,
    usage: {
      model: finalModel,
      promptTokens: totalPromptTokens,
      outputTokens: totalOutputTokens,
      thinkingTokens: 0,
      totalTokens,
      estimatedCostUsd: 0,
    },
    toolEvents,
    task,
  };
}
