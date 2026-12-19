import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AiTaskType, AppLanguage } from '../../server/types.ts';

export interface BrowserSupabaseSessionPayload {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  supabaseSession?: {
    access_token: string;
    refresh_token: string;
  };
}

export interface SwiftActionClientMessagePartText {
  type: 'text';
  text: string;
}

export interface SwiftActionClientMessagePartImage {
  type: 'image_url';
  image_url: { url: string };
}

export interface SwiftActionClientMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<SwiftActionClientMessagePartText | SwiftActionClientMessagePartImage>;
}

let browserSupabase: SupabaseClient | null = null;
let activeUrl = '';
let activeAnonKey = '';
let activeAccessToken = '';

const CLIENT_REDACT_PATTERN =
  /(\bsk-(?:or-v1-|proj-|live-|test-)?[a-zA-Z0-9_-]{16,}\b|\bAIza[0-9A-Za-z_-]{25,}\b|\bghp_[a-zA-Z0-9]{20,}\b|\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b)/g;

export function redactClientSecrets(text: string): string {
  return text.replace(CLIENT_REDACT_PATTERN, '[REDACTED]');
}

export async function syncBrowserSupabaseSession(
  payload: BrowserSupabaseSessionPayload
): Promise<SupabaseClient | null> {
  const url = payload.supabaseUrl?.trim() ?? '';
  const anonKey = payload.supabaseAnonKey?.trim() ?? '';
  const accessToken = payload.supabaseSession?.access_token?.trim() ?? '';
  const refreshToken = payload.supabaseSession?.refresh_token?.trim() ?? '';

  if (!url || !anonKey || !accessToken) {
    return browserSupabase;
  }

  if (
    !browserSupabase ||
    activeUrl !== url ||
    activeAnonKey !== anonKey ||
    activeAccessToken !== accessToken
  ) {
    browserSupabase = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
    });
    activeUrl = url;
    activeAnonKey = anonKey;
    activeAccessToken = accessToken;
  }

  browserSupabase.functions.setAuth(accessToken);

  if (refreshToken) {
    await browserSupabase.auth
      .setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      })
      .catch(() => {
        // Bearer header and functions.setAuth remain active even if refresh token is rotated
      });
  }

  return browserSupabase;
}

export function getBrowserSupabaseClient(): SupabaseClient | null {
  return browserSupabase;
}

export async function clearBrowserSupabaseSession(): Promise<void> {
  if (browserSupabase) {
    await browserSupabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
  browserSupabase = null;
  activeUrl = '';
  activeAnonKey = '';
  activeAccessToken = '';
}

function formatInvokeError(statusCode: number, detail: string, language: AppLanguage): string {
  const cleanDetail = redactClientSecrets(detail).trim().slice(0, 320);

  if (statusCode === 401) {
    return language === 'ar'
      ? `رفضت دالة swift-action المصادقة (401): جلسة Supabase غير صالحة أو منتهية.${cleanDetail ? ` (${cleanDetail})` : ''}`
      : `swift-action rejected auth (401): Supabase session invalid or expired.${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }
  if (statusCode === 400) {
    return language === 'ar'
      ? `طلب غير صالح لـ swift-action (400): تحقق من صيغة الرسائل أو نوع المهمة.${cleanDetail ? ` (${cleanDetail})` : ''}`
      : `Invalid swift-action request (400): check messages or task payload.${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }
  if (statusCode === 429) {
    return language === 'ar'
      ? `تم تجاوز حد الطلبات (429 Rate Limit). تم إيقاف الطلب فوراً دون تكرار لحفظ الحصة.${cleanDetail ? ` (${cleanDetail})` : ''}`
      : `Rate limit exceeded (429). Request stopped immediately without retries.${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }
  if (statusCode >= 500) {
    return language === 'ar'
      ? `خطأ من خادم swift-action / OpenRouter (${statusCode}).${cleanDetail ? ` (${cleanDetail})` : ''}`
      : `swift-action / OpenRouter server error (${statusCode}).${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }

  return cleanDetail
    ? cleanDetail
    : language === 'ar'
      ? 'فشل الاتصال بدالة swift-action.'
      : 'Failed to invoke swift-action Edge Function.';
}

function extractReplyFromData(data: unknown): string {
  if (typeof data === 'string' && data.trim()) {
    return data.trim();
  }
  if (!data || typeof data !== 'object') {
    return '';
  }

  const obj = data as Record<string, unknown>;

  if (typeof obj.reply === 'string' && obj.reply.trim()) {
    return obj.reply.trim();
  }

  const fallbackKeys = ['response', 'output', 'content', 'text', 'answer'];
  for (const key of fallbackKeys) {
    if (typeof obj[key] === 'string' && String(obj[key]).trim()) {
      return String(obj[key]).trim();
    }
  }

  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown> | undefined;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (typeof msg?.content === 'string' && msg.content.trim()) {
      return msg.content.trim();
    }
  }

  if (obj.data && typeof obj.data === 'object') {
    return extractReplyFromData(obj.data);
  }

  return '';
}

export async function invokeSwiftActionViaSupabase(params: {
  supabase: SupabaseClient;
  task: AiTaskType;
  messages: SwiftActionClientMessage[];
  model?: string | null;
  language: AppLanguage;
}): Promise<{
  reply: string;
  model: string;
  totalTokens: number;
}> {
  const { supabase, task, messages, model, language } = params;

  const body: {
    task: AiTaskType;
    messages: SwiftActionClientMessage[];
    model?: string;
  } = {
    task,
    messages,
  };

  if (model && model.trim()) {
    body.model = model.trim();
  }

  const { data, error } = await supabase.functions.invoke('swift-action', {
    body,
  });

  if (error) {
    let statusCode = 0;
    let detail = error.message ?? 'Edge function error';
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.status === 'number') {
      statusCode = ctx.status;
      try {
        const textBody = await ctx.clone().text();
        if (textBody) {
          try {
            const parsed = JSON.parse(textBody) as Record<string, unknown>;
            detail =
              (typeof parsed.error === 'string' && parsed.error) ||
              (typeof parsed.message === 'string' && parsed.message) ||
              textBody;
          } catch {
            detail = textBody;
          }
        }
      } catch {
        // Keep original error.message
      }
    }
    throw new Error(formatInvokeError(statusCode, detail, language));
  }

  const obj = (data && typeof data === 'object' ? data : null) as Record<string, unknown> | null;
  if (obj && (obj.ok === false || obj.success === false || typeof obj.error === 'string')) {
    const errText =
      (typeof obj.error === 'string' && obj.error) ||
      (typeof obj.message === 'string' && obj.message) ||
      'swift-action returned an error.';
    throw new Error(formatInvokeError(400, errText, language));
  }

  const reply = extractReplyFromData(data);
  if (!reply) {
    throw new Error(
      language === 'ar'
        ? 'استجابت دالة swift-action ولكن بدون حقل data.reply صالح.'
        : 'swift-action responded without a valid data.reply field.'
    );
  }

  const usageObj = (obj?.usage ?? {}) as Record<string, unknown>;
  const promptTok = Number(usageObj.prompt_tokens ?? usageObj.promptTokens ?? 0) || 0;
  const outputTok = Number(usageObj.completion_tokens ?? usageObj.outputTokens ?? 0) || 0;
  const totalTokens =
    Number(usageObj.total_tokens ?? usageObj.totalTokens ?? promptTok + outputTok) ||
    promptTok + outputTok;

  const resolvedModel =
    (typeof obj?.model === 'string' && obj.model.trim()) ||
    model?.trim() ||
    'swift-action';

  return {
    reply,
    model: resolvedModel,
    totalTokens,
  };
}
