import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppLanguage, GeminiUsageSummary, ToolEventSummary } from '../types.ts';
import { runProgrammaticGoldMonitor } from '../monitors/goldMonitor.ts';
import { getDailyTokenAlertLimit } from './swiftActionEngine.ts';
import { getTodayDateKey, normalizeTimezone } from '../scheduler/cronUtils.ts';

export interface FastPathResult {
  handled: true;
  commandType: 'help' | 'gold' | 'tasks' | 'projects' | 'jobs' | 'health';
  replyText: string;
  toolEvents: ToolEventSummary[];
  usage: GeminiUsageSummary;
}

const ZERO_USAGE: GeminiUsageSummary = {
  model: 'programmatic-engine',
  promptTokens: 0,
  outputTokens: 0,
  thinkingTokens: 0,
  totalTokens: 0,
  estimatedCostUsd: 0,
};

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((rx) => rx.test(text));
}

export function classifyFastPathCommand(
  rawMessage: string
): FastPathResult['commandType'] | null {
  const normalized = rawMessage.trim().toLowerCase();
  if (!normalized || normalized.length > 160) {
    return null;
  }

  // Only intercept direct status/lookup commands; let complex multi-step requests go to Gemini
  if (
    matchesAny(normalized, [
      /^\/(start|help|menu)$/,
      /^(مرحبا|مرحباً|أهلا|أهلاً|السلام عليكم|هلا|hi|hello|help|commands|الأوامر|مساعدة)[!؟?.]*$/,
    ])
  ) {
    return 'help';
  }

  if (
    matchesAny(normalized, [
      /^\/gold$/,
      /^(سعر الذهب|اسعار الذهب|أسعار الذهب|فحص الذهب|مراقبة الذهب|الذهب|xauusd|xau\/usd|gold|gold price|check gold|xau)[؟?!.]*$/,
      /^(ما\s*هو\s*سعر\s*الذهب|كم\s*سعر\s*الذهب|افحص\s*الذهب|تحقق\s*من\s*الذهب|فحص\s*قمم\s*وقيعان\s*الذهب|فحص\s*h1|فحص\s*h4)[؟?!.]*$/,
    ])
  ) {
    return 'gold';
  }

  if (
    matchesAny(normalized, [
      /^\/tasks$/,
      /^(مهامي|المهام|اعرض المهام|عرض المهام|ما هي مهامي|tasks|list tasks|my tasks|open tasks)[؟?!.]*$/,
    ])
  ) {
    return 'tasks';
  }

  if (
    matchesAny(normalized, [
      /^\/projects$/,
      /^(مشاريعي|المشاريع|اعرض المشاريع|عرض المشاريع|projects|list projects|my projects)[؟?!.]*$/,
    ])
  ) {
    return 'projects';
  }

  if (
    matchesAny(normalized, [
      /^\/jobs$/,
      /^(المهام المجدولة|الجدولة|جدول المهام|jobs|scheduled jobs)[؟?!.]*$/,
    ])
  ) {
    return 'jobs';
  }

  if (
    matchesAny(normalized, [
      /^\/(health|status|usage)$/,
      /^(صحة النظام|حالة النظام|الاستهلاك|استهلاك gemini|حالة جارف[ي]?س|health|status|usage)[؟?!.]*$/,
    ])
  ) {
    return 'health';
  }

  return null;
}

export async function tryFastPathCommand(params: {
  db: SupabaseClient;
  ownerId: string;
  userMessage: string;
  uiLanguage: AppLanguage;
}): Promise<FastPathResult | null> {
  const { db, ownerId, userMessage, uiLanguage } = params;
  const cmd = classifyFastPathCommand(userMessage);
  if (!cmd) {
    return null;
  }

  const startedAt = Date.now();

  if (cmd === 'help') {
    const replyText =
      uiLanguage === 'ar'
        ? [
            'أهلاً بك في J.A.R.V.I.S. — أوامر سريعة برمجية (0 توكن AI):',
            '• /gold أو "سعر الذهب": فحص XAU/USD على فريمي H1 وH4 عبر Twelve Data.',
            '• /tasks أو "مهامي": عرض المهام النشطة والمعلقة.',
            '• /projects أو "مشاريعي": عرض المشاريع الحالية.',
            '• /jobs أو "المهام المجدولة": عرض حالة الأتمتة المجدولة.',
            '• /health أو "الاستهلاك": تقرير صحة النظام واستهلاك AI اليومي.',
            '',
            'وللأوامر التحليلية أو الكود أو الرؤية اكتب طلبك ليتم توجيهه إلى محرك swift-action.',
          ].join('\n')
        : [
            'J.A.R.V.I.S. Zero-Token Quick Commands:',
            '• /gold or "gold price": Programmatic XAU/USD H1 & H4 monitor via Twelve Data.',
            '• /tasks or "my tasks": List active and pending tasks.',
            '• /projects or "my projects": List active projects.',
            '• /jobs or "scheduled jobs": View 24/7 scheduled jobs status.',
            '• /health or "usage": System health and daily AI token usage.',
            '',
            'For reasoning, coding, or vision analysis, send your request normally to swift-action.',
          ].join('\n');

    return {
      handled: true,
      commandType: 'help',
      replyText,
      toolEvents: [
        {
          toolName: 'fast_path_help',
          summary: 'Served zero-token command guide',
          status: 'success',
          durationMs: Date.now() - startedAt,
        },
      ],
      usage: ZERO_USAGE,
    };
  }

  if (cmd === 'gold') {
    const { data: prefs } = await db
      .from('owner_preferences')
      .select('timezone')
      .eq('owner_id', ownerId)
      .maybeSingle();

    const timezone = normalizeTimezone((prefs?.timezone as string | undefined) ?? 'Asia/Riyadh');
    try {
      const goldRes = await runProgrammaticGoldMonitor({
        db,
        ownerId,
        uiLanguage,
        timezone,
        promptInstruction: userMessage,
        notifyOnBreakout: false,
        notifyOnNoBreakout: false,
      });
      const s = goldRes.snapshot;

      const formatTf = (tf: typeof s.h1) => {
        if (!tf) return '';
        if (uiLanguage === 'ar') {
          const st =
            tf.status === 'confirmed_breakout'
              ? tf.direction === 'bullish_breakout'
                ? 'كسر قمة مؤكد (إغلاق شمعة)'
                : 'كسر قاع مؤكد (إغلاق شمعة)'
              : tf.status === 'liquidity_sweep'
                ? 'Liquidity Sweep (اختراق ذيل دون إغلاق)'
                : 'داخل النطاق';
          return `• [${tf.timeframe}] ${st} · القمة $${tf.referenceSwingHigh?.toFixed(2) ?? '—'} · القاع $${tf.referenceSwingLow?.toFixed(2) ?? '—'} · الإغلاق $${tf.closedCandleClose?.toFixed(2) ?? '—'} · الهامش $${tf.appliedMarginUsd.toFixed(2)}`;
        }
        return `• [${tf.timeframe}] ${tf.status} (${tf.direction}) · High $${tf.referenceSwingHigh?.toFixed(2) ?? '—'} · Low $${tf.referenceSwingLow?.toFixed(2) ?? '—'} · Close $${tf.closedCandleClose?.toFixed(2) ?? '—'} · Margin $${tf.appliedMarginUsd.toFixed(2)}`;
      };

      const replyText =
        uiLanguage === 'ar'
          ? [
              `فحص XAU/USD البرمجي (Twelve Data · 0 توكن AI):`,
              `• السعر الحالي: $${s.currentPrice.toFixed(2)}`,
              formatTf(s.h1),
              formatTf(s.h4),
              `• ملاحظة: مراقبة هيكلية فقط دون إشارة دخول صفقة تلقائية.`,
            ]
              .filter(Boolean)
              .join('\n')
          : [
              `Programmatic XAU/USD Check (Twelve Data · 0 AI tokens):`,
              `• Current Price: $${s.currentPrice.toFixed(2)}`,
              formatTf(s.h1),
              formatTf(s.h4),
              `• Note: Structural monitoring only (no auto entry signal).`,
            ]
              .filter(Boolean)
              .join('\n');

      return {
        handled: true,
        commandType: 'gold',
        replyText,
        toolEvents: [
          {
            toolName: 'programmatic_gold_check',
            summary: `Fetched XAU/USD $${s.currentPrice.toFixed(2)} (H1 & H4) via Twelve Data`,
            status: 'success',
            durationMs: Date.now() - startedAt,
          },
        ],
        usage: ZERO_USAGE,
      };
    } catch (goldErr) {
      const errMsg =
        goldErr instanceof Error ? goldErr.message : 'Unable to fetch Twelve Data XAU/USD.';
      return {
        handled: true,
        commandType: 'gold',
        replyText:
          uiLanguage === 'ar'
            ? `تعذر فحص XAU/USD عبر Twelve Data (0 توكن AI):\n${errMsg}\nتحقق من TWELVE_DATA_API_KEY في صفحة API Integrations.`
            : `Twelve Data XAU/USD check failed (0 AI tokens):\n${errMsg}\nVerify TWELVE_DATA_API_KEY in API Integrations.`,
        toolEvents: [
          {
            toolName: 'programmatic_gold_check',
            summary: 'Twelve Data XAU/USD check failed',
            status: 'failed',
            error: errMsg,
            durationMs: Date.now() - startedAt,
          },
        ],
        usage: ZERO_USAGE,
      };
    }
  }

  if (cmd === 'tasks') {
    const { data: tasks } = await db
      .from('tasks')
      .select('title, status, priority')
      .eq('owner_id', ownerId)
      .in('status', ['pending', 'in_progress', 'awaiting_approval'])
      .order('created_at', { ascending: false })
      .limit(20);

    const list = tasks ?? [];
    const replyText =
      list.length === 0
        ? uiLanguage === 'ar'
          ? 'لا توجد مهام مفتوحة حالياً (0 توكن Gemini).'
          : 'No open tasks right now (0 Gemini tokens).'
        : [
            uiLanguage === 'ar'
              ? `المهام المفتوحة (${list.length}) — فحص مباشر بدون Gemini:`
              : `Open Tasks (${list.length}) — direct query:`,
            ...list.map(
              (t, i) => `${i + 1}. ${t.title} [${t.status} · ${t.priority}]`
            ),
          ].join('\n');

    return {
      handled: true,
      commandType: 'tasks',
      replyText,
      toolEvents: [
        {
          toolName: 'fast_path_tasks',
          summary: `Listed ${list.length} open task(s) from PostgreSQL`,
          status: 'success',
          durationMs: Date.now() - startedAt,
        },
      ],
      usage: ZERO_USAGE,
    };
  }

  if (cmd === 'projects') {
    const { data: projects } = await db
      .from('projects')
      .select('name, status, priority')
      .eq('owner_id', ownerId)
      .in('status', ['active', 'paused'])
      .order('updated_at', { ascending: false })
      .limit(15);

    const list = projects ?? [];
    const replyText =
      list.length === 0
        ? uiLanguage === 'ar'
          ? 'لا توجد مشاريع نشطة حالياً (0 توكن Gemini).'
          : 'No active projects right now (0 Gemini tokens).'
        : [
            uiLanguage === 'ar'
              ? `المشاريع الحالية (${list.length}) — فحص مباشر بدون Gemini:`
              : `Active Projects (${list.length}) — direct query:`,
            ...list.map(
              (p, i) => `${i + 1}. ${p.name} [${p.status} · ${p.priority}]`
            ),
          ].join('\n');

    return {
      handled: true,
      commandType: 'projects',
      replyText,
      toolEvents: [
        {
          toolName: 'fast_path_projects',
          summary: `Listed ${list.length} active project(s) from PostgreSQL`,
          status: 'success',
          durationMs: Date.now() - startedAt,
        },
      ],
      usage: ZERO_USAGE,
    };
  }

  if (cmd === 'jobs') {
    const { data: jobs } = await db
      .from('scheduled_jobs')
      .select('name, cron_expression, enabled, last_status, next_run_at')
      .eq('owner_id', ownerId)
      .order('created_at', { ascending: false })
      .limit(20);

    const list = jobs ?? [];
    const replyText =
      list.length === 0
        ? uiLanguage === 'ar'
          ? 'لا توجد مهام مجدولة محفوظة حالياً.'
          : 'No scheduled jobs found.'
        : [
            uiLanguage === 'ar'
              ? `المهام المجدولة (${list.length}) — فحص مباشر بدون Gemini:`
              : `Scheduled Jobs (${list.length}) — direct query:`,
            ...list.map(
              (j, i) =>
                `${i + 1}. ${j.name} (${j.cron_expression}) · ${j.enabled ? 'مفعّل' : 'متوقف'} · ${j.last_status ?? 'staged'}`
            ),
          ].join('\n');

    return {
      handled: true,
      commandType: 'jobs',
      replyText,
      toolEvents: [
        {
          toolName: 'fast_path_jobs',
          summary: `Listed ${list.length} scheduled job(s)`,
          status: 'success',
          durationMs: Date.now() - startedAt,
        },
      ],
      usage: ZERO_USAGE,
    };
  }

  // cmd === 'health'
  const [{ data: prefs }, { data: logs }, { data: approvals }] = await Promise.all([
    db.from('owner_preferences').select('timezone').eq('owner_id', ownerId).maybeSingle(),
    db
      .from('execution_logs')
      .select('tool_name, status, output_payload, created_at')
      .eq('owner_id', ownerId)
      .gte('created_at', new Date(Date.now() - 48 * 3600_000).toISOString())
      .limit(400),
    db
      .from('tool_approvals')
      .select('id')
      .eq('owner_id', ownerId)
      .eq('status', 'pending'),
  ]);

  const timezone = normalizeTimezone((prefs?.timezone as string | undefined) ?? 'Asia/Riyadh');
  const todayKey = getTodayDateKey(timezone);
  const limit = getDailyTokenAlertLimit();
  let todayTokens = 0;
  let todayCostUsd = 0;
  let failed429Count = 0;

  for (const row of logs ?? []) {
    const tool = String(row.tool_name ?? '');
    if (
      row.status === 'failed' &&
      (tool === 'swift_action_turn' || tool === 'gemini_agent_turn')
    ) {
      failed429Count++;
    }
    if (
      tool === 'swift_action_turn' ||
      tool === 'gemini_agent_turn' ||
      tool === 'telegram_webhook_reply' ||
      tool === 'scheduled_job_run'
    ) {
      if (getTodayDateKey(timezone, new Date(String(row.created_at))) === todayKey) {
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
  }

  const pendingCount = (approvals ?? []).length;
  const replyText =
    uiLanguage === 'ar'
      ? [
          `حالة النظام والاستهلاك اليوم (${todayKey}) — 0 توكن AI:`,
          `• استهلاك التوكن اليوم: ${todayTokens.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')}`,
          `• طلبات الموافقة المعلقة: ${pendingCount}`,
          `• إخفاقات المحرك آخر 48 ساعة: ${failed429Count}`,
        ].join('\n')
      : [
          `System & Usage Status (${todayKey}) — 0 AI tokens:`,
          `• AI Tokens Today: ${todayTokens.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')}`,
          `• Pending Approvals: ${pendingCount}`,
          `• Engine Failures (48h): ${failed429Count}`,
        ].join('\n');

  return {
    handled: true,
    commandType: 'health',
    replyText,
    toolEvents: [
      {
        toolName: 'fast_path_health',
        summary: 'Generated health & AI token digest programmatically',
        status: 'success',
        durationMs: Date.now() - startedAt,
      },
    ],
    usage: ZERO_USAGE,
  };
}
