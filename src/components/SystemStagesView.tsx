import { useEffect, useState } from 'react';
import { BarChart3, CalendarClock, Check, Clock, Cpu, Globe, Layers, Pause, PhoneCall, Play, Plus, RefreshCw, Send, Shield, Sparkles, Trash2, TrendingUp } from 'lucide-react';
import type {
  AppLanguage,
  CallSessionRecord,
  GoldMonitorSnapshot,
  GoldMonitoringStatusReport,
  GoldTimeframeAnalysis,
  OwnerPreferencesRecord,
  ScheduledJobRecord,
  SystemAiConfig,
  SystemHealthStatus,
} from '../../server/types.ts';
import type { TranslationCopy } from '../i18n.ts';

interface SystemStagesViewProps {
  language: AppLanguage;
  copy: TranslationCopy;
  userEmail: string;
  health: SystemHealthStatus | null;
  preferences: OwnerPreferencesRecord | null;
  aiConfig: SystemAiConfig | null;
  calls: CallSessionRecord[];
  scheduledJobs: ScheduledJobRecord[];
  goldSnapshot: GoldMonitorSnapshot | null;
  goldStatus?: GoldMonitoringStatusReport | null;
  goldError: string | null;
  onSavePreferences: (payload: Partial<OwnerPreferencesRecord>) => Promise<void>;
  onUpdateAiConfig: (preferredModel: string | null) => Promise<void>;
  onCreateScheduledJob: (payload: {
    name: string;
    cron_expression: string;
    prompt_instruction: string;
    risk_tier: 'low_risk' | 'approval_required';
    enabled: boolean;
  }) => Promise<void>;
  onToggleScheduledJob: (id: string, enabled: boolean) => Promise<void>;
  onRunScheduledJobNow: (id: string) => Promise<void>;
  onDeleteScheduledJob: (id: string) => Promise<void>;
  onCheckGoldNow: () => Promise<void>;
  onTriggerGoldDailyReport?: () => Promise<{
    ok: boolean;
    telegramSent: boolean;
    skippedDuplicate: boolean;
    error?: string;
  }>;
}

export function SystemStagesView({
  language,
  copy,
  userEmail,
  health,
  preferences,
  aiConfig,
  calls,
  scheduledJobs,
  goldSnapshot,
  goldStatus,
  goldError,
  onSavePreferences,
  onUpdateAiConfig,
  onCreateScheduledJob,
  onToggleScheduledJob,
  onRunScheduledJobNow,
  onDeleteScheduledJob,
  onCheckGoldNow,
  onTriggerGoldDailyReport,
}: SystemStagesViewProps) {
  const [assistantName, setAssistantName] = useState(preferences?.assistant_name ?? 'J.A.R.V.I.S.');
  const [timezone, setTimezone] = useState(preferences?.timezone ?? 'Asia/Riyadh');
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);

  const [showJobForm, setShowJobForm] = useState(false);
  const [jobName, setJobName] = useState('');
  const [jobCron, setJobCron] = useState('0 8 * * *');
  const [jobPrompt, setJobPrompt] = useState('');
  const [jobRiskTier, setJobRiskTier] = useState<'low_risk' | 'approval_required'>('low_risk');
  const [jobEnabled, setJobEnabled] = useState(true);
  const [savingJob, setSavingJob] = useState(false);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [checkingGold, setCheckingGold] = useState(false);
  const [sendingDailyReport, setSendingDailyReport] = useState(false);
  const [dailyReportNotice, setDailyReportNotice] = useState<string | null>(null);

  const [selectedModel, setSelectedModel] = useState<string>(aiConfig?.preferredModel ?? '');
  const [customModel, setCustomModel] = useState('');
  const [savingAiConfig, setSavingAiConfig] = useState(false);
  const [savedAiFlag, setSavedAiFlag] = useState(false);

  useEffect(() => {
    const current = aiConfig?.preferredModel ?? '';
    const presetIds = new Set((aiConfig?.availableModels ?? []).map((m) => m.id));
    if (!current || presetIds.has(current)) {
      setSelectedModel(current);
      setCustomModel('');
    } else {
      setSelectedModel('__custom__');
      setCustomModel(current);
    }
  }, [aiConfig]);

  const handleAiConfigSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAiConfig(true);
    try {
      const nextModel =
        selectedModel === '__custom__'
          ? customModel.trim() || null
          : selectedModel.trim() || null;
      await onUpdateAiConfig(nextModel);
      setSavedAiFlag(true);
      setTimeout(() => setSavedAiFlag(false), 2000);
    } finally {
      setSavingAiConfig(false);
    }
  };

  const handlePrefsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPrefs(true);
    try {
      await onSavePreferences({ assistant_name: assistantName, timezone });
      setSavedFlag(true);
      setTimeout(() => setSavedFlag(false), 2000);
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleJobSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!jobName.trim() || !jobCron.trim() || !jobPrompt.trim()) return;
    setSavingJob(true);
    try {
      await onCreateScheduledJob({
        name: jobName,
        cron_expression: jobCron,
        prompt_instruction: jobPrompt,
        risk_tier: jobRiskTier,
        enabled: jobEnabled,
      });
      setJobName('');
      setJobPrompt('');
      setShowJobForm(false);
    } finally {
      setSavingJob(false);
    }
  };

  const cronPresets =
    language === 'ar'
      ? [
          { label: 'كل 15 دقيقة', expr: '*/15 * * * *' },
          { label: 'كل ساعة', expr: '0 * * * *' },
          { label: 'يومياً 8:00 ص', expr: '0 8 * * *' },
          { label: 'يومياً 9:00 م', expr: '0 21 * * *' },
        ]
      : [
          { label: 'Every 15m', expr: '*/15 * * * *' },
          { label: 'Hourly', expr: '0 * * * *' },
          { label: 'Daily 8:00', expr: '0 8 * * *' },
          { label: 'Daily 21:00', expr: '0 21 * * *' },
        ];

  const stages =
    language === 'ar'
      ? [
          { num: '1', name: 'واجهة القيادة ومحرك swift-action (chat / vision / coding)', state: 'مفعّل' },
          { num: '2', name: 'المصادقة والذاكرة الدائمة عبر Supabase + RLS', state: 'مفعّل' },
          { num: '3', name: 'واجهة المحادثة الصوتية المباشرة', state: 'مخطط لاحقاً' },
          { num: '4', name: 'أدوات التنفيذ وTelegram Webhook والنسخ الاحتياطي', state: 'مفعّل' },
          { num: '5', name: 'نظام الهاتف وWebhooks لـ SIP (متوافق +966)', state: 'معمارية جاهزة' },
          {
            num: '6',
            name: 'المهام الخلفية المجدولة ومراقبة الذهب 24/7',
            state: health?.cronWebhookConfigured ? 'مفعّل (24/7)' : 'بانتظار CRON_WEBHOOK_SECRET',
          },
        ]
      : [
          { num: '1', name: 'Command Interface & swift-action Engine (chat / vision / coding)', state: 'Active' },
          { num: '2', name: 'External Supabase Auth & PostgreSQL RLS Memory', state: 'Active' },
          { num: '3', name: 'Real-Time Voice Streaming Interface', state: 'Planned' },
          { num: '4', name: 'Operational Tools, Telegram Webhook & Verified Backups', state: 'Active' },
          { num: '5', name: 'Provider-Independent SIP Telephony (+966 Ready)', state: 'Schema & Webhooks Ready' },
          {
            num: '6',
            name: '24/7 Scheduled Background Automation & Gold Monitor',
            state: health?.cronWebhookConfigured ? 'Active (24/7)' : 'Awaiting CRON_WEBHOOK_SECRET',
          },
        ];

  return (
    <div className="flex-1 min-h-0 min-w-0 w-full max-w-full overflow-y-auto overflow-x-hidden px-3 sm:px-6 lg:px-8 py-5 sm:py-6">
      <div className="max-w-5xl mx-auto space-y-8 min-w-0">
        <h1 className="text-xl font-semibold text-[#E6EDF7] flex items-center gap-2">
          <Cpu className="w-5 h-5 text-cyan-400 shrink-0" />
          <span className="break-words">{copy.systemTitle}</span>
        </h1>

        {/* Owner Preferences & Single-Owner Status */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">
          <form
            onSubmit={handlePrefsSubmit}
            className="rounded-2xl jarvis-card border border-sky-400/15 p-4 sm:p-5 space-y-4 min-w-0"
          >
            <h2 className="text-base font-semibold text-[#E6EDF7]">{copy.preferencesTitle}</h2>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-[#8B9BB4] mb-1">
                  {copy.assistantNameLabel}
                </label>
                <input
                  type="text"
                  dir="auto"
                  value={assistantName}
                  onChange={(e) => setAssistantName(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#8B9BB4] mb-1">{copy.timezoneLabel}</label>
                <input
                  type="text"
                  dir="ltr"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingPrefs}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-[#04101A] text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              {savedFlag && <Check className="w-4 h-4" />}
              <span>{savedFlag ? copy.savedNotice : copy.savePreferencesBtn}</span>
            </button>
          </form>

          <div className="rounded-2xl jarvis-card border border-sky-400/15 p-4 sm:p-5 space-y-3 min-w-0">
            <h2 className="text-base font-semibold text-[#E6EDF7] flex items-center gap-2">
              <Shield className="w-4 h-4 text-cyan-400 shrink-0" />
              <span className="break-words">{copy.roadmapTitle}</span>
            </h2>
            <div className="text-xs text-[#8B9BB4] pb-2 border-b border-sky-400/10 break-all" dir="ltr">
              {userEmail} · RLS Active · swift-action {health?.swiftActionConfigured ? 'Ready' : 'Pending'}
            </div>
            <div className="divide-y divide-sky-400/10 min-w-0">
              {stages.map((st) => (
                <div key={st.num} className="py-2 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-xs min-w-0">
                  <span className="text-[#DCE6F5] break-words min-w-0 flex-1">
                    <span className="font-mono-tabular text-cyan-400 me-2">0{st.num}.</span>
                    {st.name}
                  </span>
                  <span className="text-[#8B9BB4] whitespace-nowrap shrink-0">{st.state}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* AI Engine & Model Selection (swift-action + Extensible Provider Structure) */}
        <section className="rounded-2xl jarvis-card border border-cyan-400/20 p-4 sm:p-5 space-y-4 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0">
            <h2 className="text-base font-semibold text-[#E6EDF7] flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 text-cyan-400 shrink-0" />
              <span className="break-words">{copy.aiEngineTitle}</span>
            </h2>
            <span className="text-xs font-mono-tabular text-[#8B9BB4] shrink-0" dir="ltr">
              {aiConfig?.supportedTasks.join(' · ') ?? 'chat · vision · coding'}
            </span>
          </div>

          <form onSubmit={handleAiConfigSubmit} className="space-y-4 min-w-0">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 min-w-0">
              <div className="min-w-0">
                <label className="block text-xs text-[#8B9BB4] mb-1">
                  {copy.aiModelSelectLabel}
                </label>
                <select
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
                >
                  {(aiConfig?.availableModels ?? []).map((m) => (
                    <option key={m.id || 'auto'} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  <option value="__custom__">
                    {language === 'ar' ? 'نموذج مخصص (Custom Slug)...' : 'Custom Model Slug...'}
                  </option>
                </select>
              </div>

              {selectedModel === '__custom__' && (
                <div className="min-w-0">
                  <label className="block text-xs text-[#8B9BB4] mb-1">
                    {language === 'ar' ? 'معرّف النموذج المخصص' : 'Custom OpenRouter Slug'}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value)}
                    placeholder={copy.customModelPlaceholder}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm font-mono-tabular text-[#E6EDF7] placeholder-[#64748B]"
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 min-w-0">
              <div className="text-[11px] font-mono-tabular text-[#7C8FA9] break-all min-w-0 flex-1" dir="ltr">
                {aiConfig?.endpointUrl ?? 'https://jxglwfrjpgnwsknnpdbf.supabase.co/functions/v1/swift-action'} · {aiConfig?.authMode ?? 'supabase_user_jwt'}
              </div>
              <button
                type="submit"
                disabled={savingAiConfig}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-[#04101A] text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                {savedAiFlag && <Check className="w-4 h-4" />}
                <span>{savedAiFlag ? copy.savedNotice : copy.saveAiConfigBtn}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Stage 6: 24/7 Scheduled Automation Runner */}
        <section className="rounded-2xl jarvis-card border border-sky-400/15 p-4 sm:p-5 space-y-4 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
            <div className="space-y-1 min-w-0 flex-1">
              <h2 className="text-base font-semibold text-[#E6EDF7] flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-cyan-400 shrink-0" />
                <span className="break-words">{copy.scheduledJobsTitle}</span>
              </h2>
              <p className="text-sm text-[#8B9BB4] break-words">{copy.scheduledJobsDesc}</p>
              <p
                className={`text-xs break-words ${
                  health?.cronWebhookConfigured ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {health?.cronWebhookConfigured ? copy.cronStatusReady : copy.cronStatusMissing}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowJobForm((v) => !v)}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-[#141D2B] border border-cyan-400/25 text-cyan-200 text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>{copy.addJobBtn}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono-tabular text-[#9CB0C9] min-w-0" dir="ltr">
            <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/10 break-all min-w-0">
              POST /api/cron/run-due-jobs (X-Cron-Secret)
            </div>
            <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/10 break-all min-w-0">
              POST /api/cron/daily-health (X-Cron-Secret)
            </div>
          </div>

          {showJobForm && (
            <form onSubmit={handleJobSubmit} className="space-y-3 pt-3 border-t border-sky-400/10">
              <div className="flex flex-wrap gap-2">
                {cronPresets.map((p) => (
                  <button
                    key={p.expr}
                    type="button"
                    onClick={() => setJobCron(p.expr)}
                    className="min-h-[36px] px-3 py-1 rounded-lg bg-[#080B10] border border-sky-400/20 text-xs text-cyan-200 hover:border-cyan-400/50 whitespace-nowrap shrink-0"
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  dir="auto"
                  value={jobName}
                  onChange={(e) => setJobName(e.target.value)}
                  placeholder={copy.jobNamePlaceholder}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
                />
                <input
                  type="text"
                  required
                  dir="ltr"
                  value={jobCron}
                  onChange={(e) => setJobCron(e.target.value)}
                  placeholder={copy.jobCronPlaceholder}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm font-mono-tabular text-[#E6EDF7]"
                />
              </div>

              <textarea
                rows={2}
                required
                dir="auto"
                value={jobPrompt}
                onChange={(e) => setJobPrompt(e.target.value)}
                placeholder={copy.jobPromptPlaceholder}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <select
                  value={jobRiskTier}
                  onChange={(e) =>
                    setJobRiskTier(
                      e.target.value === 'approval_required' ? 'approval_required' : 'low_risk'
                    )
                  }
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
                >
                  <option value="low_risk">{copy.riskLowAuto}</option>
                  <option value="approval_required">{copy.riskApprovalRequired}</option>
                </select>

                <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer min-h-[44px]">
                  <input
                    type="checkbox"
                    checked={jobEnabled}
                    onChange={(e) => setJobEnabled(e.target.checked)}
                    className="w-4 h-4 accent-cyan-400"
                  />
                  <span>{copy.enableImmediatelyLabel}</span>
                </label>
              </div>

              <button
                type="submit"
                disabled={savingJob}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-sky-500 text-[#04101A] text-sm font-semibold whitespace-nowrap shrink-0"
              >
                {copy.createBtn}
              </button>
            </form>
          )}

          {scheduledJobs.length === 0 ? (
            <p className="text-xs text-[#7C8FA9]">{copy.noJobsYet}</p>
          ) : (
            <div className="divide-y divide-sky-400/10">
              {scheduledJobs.map((job) => {
                const isBusy = busyJobId === job.id;
                return (
                  <div
                    key={job.id}
                    className="py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-[#E6EDF7]">
                        <span className="bidi-plaintext">{job.name}</span>
                        <span aria-hidden="true" className="text-[#64748B]">
                          ·
                        </span>
                        <span
                          className={`text-xs ${
                            job.enabled ? 'text-emerald-400' : 'text-[#8B9BB4]'
                          }`}
                        >
                          {job.enabled ? copy.enableJobBtn : copy.pauseJobBtn}
                        </span>
                        <span aria-hidden="true" className="text-[#64748B]">
                          ·
                        </span>
                        <span className="text-xs text-cyan-300">
                          {job.risk_tier === 'approval_required'
                            ? copy.riskApprovalRequired
                            : copy.riskLowAuto}
                        </span>
                      </div>
                      <div className="text-xs text-[#8B9BB4] bidi-plaintext">
                        {job.prompt_instruction}
                      </div>
                      <div className="text-[11px] font-mono-tabular text-[#7C8FA9] flex flex-wrap gap-2" dir="ltr">
                        <span>{job.cron_expression}</span>
                        <span aria-hidden="true">·</span>
                        <span>{job.last_status ?? 'staged'}</span>
                        {job.next_run_at && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {copy.nextRunLabel}: {new Date(job.next_run_at).toLocaleString()}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={async () => {
                          setBusyJobId(job.id);
                          try {
                            await onToggleScheduledJob(job.id, !job.enabled);
                          } finally {
                            setBusyJobId(null);
                          }
                        }}
                        className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#141D2B] border border-sky-400/20 text-xs text-[#E6EDF7] hover:border-cyan-400/50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        {job.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        <span>{job.enabled ? copy.pauseJobBtn : copy.enableJobBtn}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={async () => {
                          setBusyJobId(job.id);
                          try {
                            await onRunScheduledJobNow(job.id);
                          } finally {
                            setBusyJobId(null);
                          }
                        }}
                        className="min-h-[40px] px-3 py-1.5 rounded-xl bg-sky-500/15 border border-cyan-400/30 text-xs text-cyan-200 hover:bg-sky-500/25 whitespace-nowrap shrink-0"
                      >
                        {copy.runNowBtn}
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={copy.deleteBtn}
                        onClick={async () => {
                          setBusyJobId(job.id);
                          try {
                            await onDeleteScheduledJob(job.id);
                          } finally {
                            setBusyJobId(null);
                          }
                        }}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#8B9BB4] hover:text-rose-400 hover:bg-rose-500/10 shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Programmatic Gold & Breakout Monitor (Zero Gemini Tokens) */}
        <section className="rounded-2xl jarvis-card border border-amber-400/20 p-4 sm:p-5 space-y-4 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
            <div className="space-y-1 min-w-0 flex-1">
              <h2 className="text-base font-semibold text-[#E6EDF7] flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="break-words">{copy.goldMonitorTitle}</span>
              </h2>
              <p className="text-sm text-[#8B9BB4] break-words">{copy.goldMonitorDesc}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={checkingGold}
                onClick={async () => {
                  setCheckingGold(true);
                  try {
                    await onCheckGoldNow();
                  } finally {
                    setCheckingGold(false);
                  }
                }}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingGold ? 'animate-spin' : ''}`} />
                <span>{copy.goldCheckNowBtn}</span>
              </button>
              <button
                type="button"
                disabled={savingJob}
                onClick={async () => {
                  setSavingJob(true);
                  try {
                    await onCreateScheduledJob({
                      name: language === 'ar' ? 'مراقب الذهب البرمجي (قمم وقيعان)' : 'Programmatic Gold Breakout Monitor',
                      cron_expression: '*/15 * * * *',
                      prompt_instruction:
                        '[MODE:GOLD_MONITOR] مراقبة أسعار الذهب وكسر القمم والقيعان برمجياً بدون Gemini',
                      risk_tier: 'low_risk',
                      enabled: true,
                    });
                  } finally {
                    setSavingJob(false);
                  }
                }}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#141D2B] border border-cyan-400/25 text-cyan-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{copy.goldAddJobBtn}</span>
              </button>
              {onTriggerGoldDailyReport && (
                <button
                  type="button"
                  disabled={sendingDailyReport}
                  onClick={async () => {
                    setSendingDailyReport(true);
                    setDailyReportNotice(null);
                    try {
                      const res = await onTriggerGoldDailyReport();
                      if (res.telegramSent) {
                        setDailyReportNotice(
                          language === 'ar'
                            ? 'تم إرسال التقرير اليومي للذهب إلى Telegram بنجاح.'
                            : 'Daily gold report sent to Telegram successfully.'
                        );
                      } else if (res.error) {
                        setDailyReportNotice(res.error);
                      }
                    } finally {
                      setSendingDailyReport(false);
                    }
                  }}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-sky-500/15 border border-sky-400/30 text-sky-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Send className={`w-3.5 h-3.5 ${sendingDailyReport ? 'animate-pulse' : ''}`} />
                  <span>{language === 'ar' ? 'إرسال التقرير اليومي' : 'Send Daily Report'}</span>
                </button>
              )}
            </div>
          </div>

          {dailyReportNotice && (
            <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-400/25 text-xs text-sky-200 break-words">
              {dailyReportNotice}
            </div>
          )}

          {goldError && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 space-y-1 min-w-0">
              <div className="font-semibold">
                {language === 'ar'
                  ? 'فشل الاتصال بدالة Supabase Edge Function (لا يتم عرض بيانات وهمية)'
                  : 'Supabase Edge Function connection failed (no mock data displayed)'}
              </div>
              <div className="font-mono-tabular text-[11px] break-all" dir="ltr">
                {goldError}
              </div>
            </div>
          )}

          {!goldSnapshot ? (
            <p className="text-xs text-[#7C8FA9]">{copy.goldNoSnapshotYet}</p>
          ) : (
            <div className="space-y-4 min-w-0">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs min-w-0" dir="ltr">
                <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/10 min-w-0">
                  <div className="text-[#7C8FA9]">{goldSnapshot.symbol || 'XAU/USD'}</div>
                  <div className="text-base font-semibold font-mono-tabular text-amber-300 mt-1">
                    ${goldSnapshot.currentPrice.toFixed(2)}
                  </div>
                  <div className="text-[11px] font-mono-tabular text-[#8B9BB4] mt-0.5 break-words">
                    0 AI tokens · Monitor only
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/10 min-w-0">
                  <div className="text-[#7C8FA9]">H1 (1h Closed)</div>
                  <div className="text-xs font-mono-tabular text-[#E6EDF7] mt-1 break-words">
                    {goldSnapshot.h1
                      ? `${goldSnapshot.h1.referenceSwingHigh?.toFixed(2) ?? '—'} / ${goldSnapshot.h1.referenceSwingLow?.toFixed(2) ?? '—'}`
                      : '—'}
                  </div>
                  <div className="text-[11px] font-mono-tabular text-cyan-300 mt-0.5 break-words">
                    {goldSnapshot.h1
                      ? `Close $${goldSnapshot.h1.closedCandleClose?.toFixed(2) ?? '—'} · ${goldSnapshot.h1.status}`
                      : '—'}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/10 min-w-0">
                  <div className="text-[#7C8FA9]">H4 (4h Closed)</div>
                  <div className="text-xs font-mono-tabular text-[#E6EDF7] mt-1 break-words">
                    {goldSnapshot.h4
                      ? `${goldSnapshot.h4.referenceSwingHigh?.toFixed(2) ?? '—'} / ${goldSnapshot.h4.referenceSwingLow?.toFixed(2) ?? '—'}`
                      : '—'}
                  </div>
                  <div className="text-[11px] font-mono-tabular text-cyan-300 mt-0.5 break-words">
                    {goldSnapshot.h4
                      ? `Close $${goldSnapshot.h4.closedCandleClose?.toFixed(2) ?? '—'} · ${goldSnapshot.h4.status}`
                      : '—'}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/10 min-w-0">
                  <div className="text-[#7C8FA9]">Confirmed Breakouts</div>
                  <div
                    className={`text-xs font-medium mt-1.5 break-words ${
                      goldSnapshot.breakouts.length > 0 ? 'text-amber-300' : 'text-emerald-400'
                    }`}
                  >
                    {goldSnapshot.breakouts.length > 0
                      ? `${copy.goldBreakoutActive} (${goldSnapshot.breakouts.length})`
                      : copy.goldNoBreakout}
                  </div>
                </div>
              </div>

              {/* 24/7 Daemon, Watchdog & Intelligence Scoring Summary */}
              {goldStatus && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs min-w-0">
                  <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/15 min-w-0">
                    <div className="text-[#7C8FA9]">
                      {language === 'ar' ? 'المراقبة التلقائية 24/7' : '24/7 Monitoring'}
                    </div>
                    <div
                      className={`font-semibold mt-1 ${
                        goldStatus.monitoringActive ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {goldStatus.monitoringActive
                        ? language === 'ar'
                          ? 'نشط ويعمل تلقائياً'
                          : 'Active (Autonomous)'
                        : language === 'ar'
                          ? 'متوقف مؤقتاً'
                          : 'Paused'}
                    </div>
                    <div className="text-[11px] text-[#8B9BB4] mt-0.5 break-words">
                      {goldStatus.watchdogState === 'healthy'
                        ? language === 'ar'
                          ? 'Watchdog: سليم'
                          : 'Watchdog: Healthy'
                        : language === 'ar'
                          ? `Watchdog: تنبيه انقطاع (${goldStatus.watchdogReason ?? 'مراجعة'})`
                          : `Watchdog: Degraded (${goldStatus.watchdogReason ?? 'check'})`}
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/15 min-w-0">
                    <div className="text-[#7C8FA9]">
                      {language === 'ar' ? 'تقييم جودة الإشارة' : 'Signal Quality Score'}
                    </div>
                    <div className="font-mono-tabular text-base font-semibold text-cyan-300 mt-1" dir="ltr">
                      {goldSnapshot.signalAssessment
                        ? `${goldSnapshot.signalAssessment.qualityScore}/100`
                        : '—'}
                    </div>
                    <div className="text-[11px] text-[#CBD5E1] mt-0.5 break-words">
                      {goldSnapshot.signalAssessment
                        ? language === 'ar'
                          ? goldSnapshot.signalAssessment.verdictLabelAr
                          : goldSnapshot.signalAssessment.verdictLabelEn
                        : '—'}
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/15 min-w-0">
                    <div className="text-[#7C8FA9]">
                      {language === 'ar' ? 'اتجاه H4 العام / H1' : 'H4 Macro / H1 Structure'}
                    </div>
                    <div className="font-mono-tabular text-[#E6EDF7] mt-1 break-words" dir="ltr">
                      {goldSnapshot.signalAssessment
                        ? `H4: ${goldSnapshot.signalAssessment.h4MacroTrend} · H1: ${goldSnapshot.signalAssessment.h1StructureTrend}`
                        : '—'}
                    </div>
                    {goldSnapshot.signalAssessment?.timeframeConflict && (
                      <div className="text-[11px] text-amber-300 mt-0.5 break-words">
                        {language === 'ar'
                          ? goldSnapshot.signalAssessment.conflictReasonAr
                          : goldSnapshot.signalAssessment.conflictReasonEn}
                      </div>
                    )}
                  </div>

                  <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/15 min-w-0">
                    <div className="text-[#7C8FA9]">
                      {language === 'ar' ? 'آخر تنبيه / تشغيل' : 'Last Alert / Run'}
                    </div>
                    <div className="text-[11px] font-mono-tabular text-[#DCE6F5] mt-1 break-words" dir="ltr">
                      {goldStatus.lastSuccessfulRunAt
                        ? new Date(goldStatus.lastSuccessfulRunAt).toLocaleString('en-GB', {
                            timeZone: 'Asia/Riyadh',
                          }) + ' KSA'
                        : '—'}
                    </div>
                    <div className="text-[11px] text-[#8B9BB4] mt-0.5 break-words">
                      {language === 'ar'
                        ? `تنبيهات 24س: ${goldStatus.recentAlertsCount24h}`
                        : `24h Alerts: ${goldStatus.recentAlertsCount24h}`}
                    </div>
                  </div>
                </div>
              )}

              {/* 4-Component System Health, Trading Sessions & Breakout Quality */}
              {(goldStatus?.componentsHealth || goldSnapshot.tradingSession || goldSnapshot.breakoutQuality) && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs min-w-0">
                  {/* Trading Sessions (KSA + DST) */}
                  {goldSnapshot.tradingSession && (
                    <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-2 min-w-0">
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <span className="font-semibold text-cyan-300 inline-flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span>{language === 'ar' ? 'جلسات التداول (توقيت السعودية)' : 'Trading Sessions (KSA)'}</span>
                        </span>
                        <span className="text-[11px] font-mono-tabular text-[#8B9BB4]" dir="ltr">
                          {goldSnapshot.tradingSession.dstInfo.londonTzLabel} · {goldSnapshot.tradingSession.dstInfo.newYorkTzLabel}
                        </span>
                      </div>
                      <div className="text-[#E6EDF7] font-medium break-words">
                        {language === 'ar'
                          ? goldSnapshot.tradingSession.primarySessionLabelAr
                          : goldSnapshot.tradingSession.primarySessionLabelEn}
                      </div>
                      <div className="space-y-1 text-[11px]">
                        {goldSnapshot.tradingSession.sessionWindowsKsa.map((win) => (
                          <div key={win.name} className="flex items-center justify-between gap-2">
                            <span className={win.active ? 'text-emerald-400 font-medium' : 'text-[#8B9BB4]'}>
                              {language === 'ar' ? win.nameAr : win.name} {win.active ? '●' : ''}
                            </span>
                            <span className="font-mono-tabular text-[#9CB0C9]" dir="ltr">
                              {win.openKsa.replace(' KSA', '')} – {win.closeKsa}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Breakout Quality */}
                  {goldSnapshot.breakoutQuality && (
                    <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-2 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-amber-300">
                          {language === 'ar' ? 'جودة الاختراق' : 'Breakout Quality'}
                        </span>
                        <span className="font-mono-tabular text-cyan-300 font-semibold" dir="ltr">
                          {goldSnapshot.breakoutQuality.score}/100 ({goldSnapshot.breakoutQuality.grade})
                        </span>
                      </div>
                      <div className="text-[11px] text-[#CBD5E1] space-y-1">
                        {(language === 'ar'
                          ? goldSnapshot.breakoutQuality.factorsAr
                          : goldSnapshot.breakoutQuality.factorsEn
                        )
                          .slice(0, 3)
                          .map((factor, idx) => (
                            <div key={idx} className="break-words">
                              • {factor}
                            </div>
                          ))}
                      </div>
                    </div>
                  )}

                  {/* 4-Component System Health */}
                  {goldStatus?.componentsHealth && (
                    <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-2 min-w-0">
                      <div className="font-semibold text-[#E6EDF7]">
                        {language === 'ar' ? 'صحة مكونات المراقبة' : 'System Health (4 Services)'}
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[11px]" dir="ltr">
                        {(
                          [
                            ['Twelve Data', goldStatus.componentsHealth.twelveData.status],
                            ['Supabase', goldStatus.componentsHealth.supabase.status],
                            ['Telegram', goldStatus.componentsHealth.telegram.status],
                            ['Cron / 24-7', goldStatus.componentsHealth.cron.status],
                          ] as Array<[string, string]>
                        ).map(([label, st]) => {
                          const ok = st === 'connected' || st === 'ready';
                          return (
                            <div
                              key={label}
                              className="p-2 rounded-lg bg-[#0F141C] border border-sky-400/10 flex items-center justify-between gap-1 min-w-0"
                            >
                              <span className="text-[#CBD5E1] truncate">{label}</span>
                              <span className={ok ? 'text-emerald-400 font-medium' : 'text-amber-300 font-medium'}>
                                {st}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      {goldStatus.lastDailyReportAt && (
                        <div className="text-[11px] text-[#8B9BB4] break-words">
                          {language === 'ar' ? 'آخر تقرير يومي: ' : 'Last Daily Report: '}
                          <span className="font-mono-tabular" dir="ltr">
                            {new Date(goldStatus.lastDailyReportAt).toLocaleString('en-GB', {
                              timeZone: 'Asia/Riyadh',
                            })}{' '}
                            KSA
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Economic Calendar (USD / Gold) & SMC Zones (FVG / Order Blocks / Supply & Demand) */}
              {(goldSnapshot.economicCalendar || goldSnapshot.smcZones) && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs min-w-0">
                  {goldSnapshot.economicCalendar && (
                    <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-2 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                        <span className="font-semibold text-cyan-300 inline-flex items-center gap-1.5">
                          <Globe className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {language === 'ar'
                              ? 'التقويم الاقتصادي (أخبار الدولار والذهب)'
                              : 'Economic Calendar (USD / Gold)'}
                          </span>
                        </span>
                        <span
                          className={`text-[11px] font-medium ${
                            goldSnapshot.economicCalendar.highImpactWindowActive
                              ? 'text-amber-300'
                              : goldSnapshot.economicCalendar.available
                                ? 'text-emerald-400'
                                : 'text-rose-300'
                          }`}
                        >
                          {goldSnapshot.economicCalendar.available
                            ? goldSnapshot.economicCalendar.highImpactWindowActive
                              ? language === 'ar'
                                ? 'نافذة خبر عالي التأثير'
                                : 'High-Impact News Window'
                              : language === 'ar'
                                ? 'متصل (بيانات حقيقية)'
                                : 'Live Feed Active'
                            : language === 'ar'
                              ? 'تعذر الجلب (بدون افتراض)'
                              : 'Offline (No Mock Data)'}
                        </span>
                      </div>

                      {!goldSnapshot.economicCalendar.available ? (
                        <div className="text-[11px] text-rose-300 break-words">
                          {goldSnapshot.economicCalendar.error ?? 'Calendar feed unreachable'}
                        </div>
                      ) : goldSnapshot.economicCalendar.upcomingUsdEvents.length === 0 ? (
                        <div className="text-[11px] text-[#8B9BB4]">
                          {language === 'ar'
                            ? 'لا توجد أحداث USD مهمة قادمة خلال 36 ساعة.'
                            : 'No major USD events in the next 36 hours.'}
                        </div>
                      ) : (
                        <div className="divide-y divide-sky-400/10">
                          {goldSnapshot.economicCalendar.upcomingUsdEvents.slice(0, 4).map((ev) => (
                            <div key={ev.id} className="py-1.5 flex items-center justify-between gap-2 min-w-0">
                              <div className="min-w-0">
                                <div className="text-[#E6EDF7] font-medium break-words">
                                  <span
                                    className={`me-1.5 text-[10px] font-mono-tabular ${
                                      ev.impact === 'High' ? 'text-rose-300' : 'text-amber-300'
                                    }`}
                                  >
                                    [{ev.impact}]
                                  </span>
                                  {ev.title}
                                </div>
                                <div className="text-[10px] text-[#8B9BB4]" dir="ltr">
                                  {ev.eventTimeKsa}
                                  {ev.forecast ? ` · Fcst: ${ev.forecast}` : ''}
                                  {ev.previous ? ` · Prev: ${ev.previous}` : ''}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="text-[10px] text-[#64748B] break-words" dir="ltr">
                        Source: {goldSnapshot.economicCalendar.source}
                      </div>
                    </div>
                  )}

                  {goldSnapshot.smcZones && (
                    <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-2 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-cyan-300 inline-flex items-center gap-1.5">
                          <Layers className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {language === 'ar'
                              ? 'مناطق الهيكل الذكي (FVG · OB · العرض والطلب)'
                              : 'SMC Zones (FVG · Order Blocks · Supply/Demand)'}
                          </span>
                        </span>
                        <span className="text-[11px] font-mono-tabular text-[#9CB0C9]" dir="ltr">
                          FVG {goldSnapshot.smcZones.fvgs.length} · OB {goldSnapshot.smcZones.orderBlocks.length} · S/D{' '}
                          {goldSnapshot.smcZones.supplyDemandZones.length}
                        </span>
                      </div>

                      {goldSnapshot.smcZones.activePriceConfluencesAr.length > 0 && (
                        <div className="p-2 rounded-lg bg-cyan-500/10 border border-cyan-400/20 text-[11px] text-cyan-200 space-y-0.5">
                          {(language === 'ar'
                            ? goldSnapshot.smcZones.activePriceConfluencesAr
                            : goldSnapshot.smcZones.activePriceConfluencesEn
                          ).map((msg, idx) => (
                            <div key={idx} className="break-words">
                              • {msg}
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono-tabular" dir="ltr">
                        {goldSnapshot.smcZones.fvgs.slice(-2).map((fvg) => (
                          <div key={fvg.id} className="p-2 rounded-lg bg-[#0F141C] border border-sky-400/10">
                            <div className="text-cyan-300">
                              [{fvg.timeframe}] {fvg.direction.toUpperCase()} FVG
                            </div>
                            <div className="text-[#DCE6F5]">
                              ${fvg.zoneLow.toFixed(2)} – ${fvg.zoneHigh.toFixed(2)}
                            </div>
                          </div>
                        ))}
                        {goldSnapshot.smcZones.orderBlocks.slice(-2).map((ob) => (
                          <div key={ob.id} className="p-2 rounded-lg bg-[#0F141C] border border-sky-400/10">
                            <div className="text-amber-300">
                              [{ob.timeframe}] {ob.direction.toUpperCase()} OB
                            </div>
                            <div className="text-[#DCE6F5]">
                              ${ob.zoneLow.toFixed(2)} – ${ob.zoneHigh.toFixed(2)}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Performance Analytics & Breakout Follow-up History */}
              {goldStatus?.performanceAnalytics && (
                <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-3 text-xs min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                    <span className="font-semibold text-cyan-300 inline-flex items-center gap-1.5">
                      <BarChart3 className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {language === 'ar'
                          ? 'تحليلات الأداء التاريخي ومتابعة الاختراقات'
                          : 'Historical Performance Analytics & Follow-up Tracking'}
                      </span>
                    </span>
                    <span className="text-[11px] font-mono-tabular text-[#8B9BB4]" dir="ltr">
                      {goldStatus.performanceAnalytics.measurementPeriodLabelKsa}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="p-2.5 rounded-lg bg-[#0F141C] border border-sky-400/10">
                      <div className="text-[11px] text-[#7C8FA9]">
                        {language === 'ar' ? 'نسبة نجاح الاختراقات' : 'Breakout Success Rate'}
                      </div>
                      <div className="font-mono-tabular text-sm font-semibold text-emerald-400 mt-0.5" dir="ltr">
                        {goldStatus.performanceAnalytics.breakoutSuccessRatePct !== null
                          ? `${goldStatus.performanceAnalytics.breakoutSuccessRatePct}%`
                          : '—'}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#0F141C] border border-sky-400/10">
                      <div className="text-[11px] text-[#7C8FA9]">
                        {language === 'ar' ? 'العينات المقاسة / المعلقة' : 'Evaluated / Pending'}
                      </div>
                      <div className="font-mono-tabular text-sm font-semibold text-[#E6EDF7] mt-0.5" dir="ltr">
                        {goldStatus.performanceAnalytics.evaluatedBreakoutsCount} /{' '}
                        {goldStatus.performanceAnalytics.pendingEvaluationCount}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#0F141C] border border-sky-400/10">
                      <div className="text-[11px] text-[#7C8FA9]">
                        {language === 'ar' ? 'نجاح / فشل (H1 · H4)' : 'Held / Reversed (H1·H4)'}
                      </div>
                      <div className="font-mono-tabular text-sm font-semibold text-cyan-300 mt-0.5" dir="ltr">
                        {goldStatus.performanceAnalytics.breakoutSuccessCount} /{' '}
                        {goldStatus.performanceAnalytics.breakoutFailureCount}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#0F141C] border border-sky-400/10">
                      <div className="text-[11px] text-[#7C8FA9]">
                        {language === 'ar' ? 'إجمالي التنبيهات المرسلة' : 'Real Alerts Delivered'}
                      </div>
                      <div className="font-mono-tabular text-sm font-semibold text-amber-300 mt-0.5" dir="ltr">
                        {goldStatus.performanceAnalytics.totalAlertsDelivered}
                      </div>
                    </div>
                  </div>

                  {goldStatus.recentFollowUps && goldStatus.recentFollowUps.length > 0 && (
                    <div className="divide-y divide-sky-400/10 pt-1">
                      {goldStatus.recentFollowUps.slice(0, 4).map((fu) => (
                        <div
                          key={fu.sourceEventId}
                          className="py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                        >
                          <span className="text-[#DCE6F5]">
                            [{fu.timeframe}] {fu.eventType} @ ${fu.level.toFixed(2)} →{' '}
                            <span
                              className={
                                fu.outcome === 'reversed_inside_range' ? 'text-rose-300' : 'text-emerald-400'
                              }
                            >
                              {fu.outcome}
                            </span>
                          </span>
                          <span className="font-mono-tabular text-[#8B9BB4]" dir="ltr">
                            Close ${fu.evaluatedAtPrice.toFixed(2)} ({fu.deltaUsd >= 0 ? '+' : ''}$
                            {fu.deltaUsd.toFixed(2)}) · {fu.evaluatedAtSaudi}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {goldSnapshot.events && goldSnapshot.events.length > 0 && (
                <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-2 min-w-0">
                  <div className="text-xs font-semibold text-cyan-300">
                    {language === 'ar'
                      ? `أحداث الهيكل المكتشفة (${goldSnapshot.events.length})`
                      : `Detected Structure Events (${goldSnapshot.events.length})`}
                  </div>
                  <div className="divide-y divide-sky-400/10">
                    {goldSnapshot.events.slice(0, 8).map((ev) => (
                      <div
                        key={ev.eventId}
                        className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs min-w-0"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="text-[#E6EDF7] font-medium break-words">
                            [{ev.timeframe}] {language === 'ar' ? ev.summaryAr : ev.summaryEn}
                          </div>
                          <div className="text-[11px] text-[#8B9BB4] break-words">
                            {language === 'ar' ? ev.confirmationLabelAr : ev.confirmationLabelEn} · {ev.saudiTime}
                          </div>
                        </div>
                        <div className="font-mono-tabular text-[11px] text-amber-300 whitespace-nowrap shrink-0" dir="ltr">
                          Lvl ${ev.level.toFixed(2)} · Close ${ev.closePrice.toFixed(2)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Independent H1 and H4 Closed Candles Breakdown */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">
                {([goldSnapshot.h1, goldSnapshot.h4] as Array<GoldTimeframeAnalysis | undefined>)
                  .filter((tf): tf is GoldTimeframeAnalysis => Boolean(tf))
                  .map((tf) => (
                    <div
                      key={tf.timeframe}
                      className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-2.5 min-w-0 w-full max-w-full overflow-hidden"
                    >
                      <div className="flex items-center justify-between text-xs font-mono-tabular" dir="ltr">
                        <span className="text-cyan-300 font-semibold">
                          {tf.timeframe} ({tf.interval}){tf.trend ? ` · ${tf.trend}` : ''}
                        </span>
                        <span className="text-[#9CB0C9]">{tf.status}</span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono-tabular" dir="ltr">
                        <div>
                          <span className="text-[#7C8FA9]">O: </span>
                          <span className="text-[#DCE6F5]">{tf.closedCandleOpen?.toFixed(2) ?? '—'}</span>
                        </div>
                        <div>
                          <span className="text-[#7C8FA9]">H: </span>
                          <span className="text-emerald-300">{tf.closedCandleHigh?.toFixed(2) ?? '—'}</span>
                        </div>
                        <div>
                          <span className="text-[#7C8FA9]">L: </span>
                          <span className="text-rose-300">{tf.closedCandleLow?.toFixed(2) ?? '—'}</span>
                        </div>
                        <div>
                          <span className="text-[#7C8FA9]">C: </span>
                          <span className="text-amber-300">{tf.closedCandleClose?.toFixed(2) ?? '—'}</span>
                        </div>
                      </div>
                      {tf.recentCandles && tf.recentCandles.length > 0 && (
                        <div className="w-full max-w-full min-w-0 overflow-x-auto rounded-lg border border-sky-400/10">
                          <table className="w-full text-[11px] font-mono-tabular text-left" dir="ltr">
                            <thead className="bg-[#0F141C] text-[#7C8FA9]">
                              <tr>
                                <th className="px-2 py-1 font-medium">Time</th>
                                <th className="px-2 py-1 font-medium">O</th>
                                <th className="px-2 py-1 font-medium">H</th>
                                <th className="px-2 py-1 font-medium">L</th>
                                <th className="px-2 py-1 font-medium">C</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-sky-400/10 text-[#DCE6F5]">
                              {tf.recentCandles.map((c) => (
                                <tr key={c.datetime}>
                                  <td className="px-2 py-1 whitespace-nowrap text-[#9CB0C9]">{c.datetime}</td>
                                  <td className="px-2 py-1 whitespace-nowrap">{c.open.toFixed(2)}</td>
                                  <td className="px-2 py-1 whitespace-nowrap text-emerald-300">{c.high.toFixed(2)}</td>
                                  <td className="px-2 py-1 whitespace-nowrap text-rose-300">{c.low.toFixed(2)}</td>
                                  <td className="px-2 py-1 whitespace-nowrap text-amber-300">{c.close.toFixed(2)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  ))}
              </div>

              <div className="text-[11px] font-mono-tabular text-[#7C8FA9] break-words flex flex-wrap items-center justify-between gap-2" dir="ltr">
                <span>
                  {goldSnapshot.source} · {goldSnapshot.saudiTime ?? new Date(goldSnapshot.checkedAt).toLocaleString()}
                </span>
                {goldSnapshot.signalAssessment && (
                  <span>{goldSnapshot.signalAssessment.disclaimerEn}</span>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Stage 5: Provider-Independent SIP Telephony Architecture */}
        <section className="rounded-2xl jarvis-card border border-sky-400/15 p-4 sm:p-5 space-y-4 min-w-0">
          <div className="space-y-1 min-w-0">
            <h2 className="text-base font-semibold text-[#E6EDF7] flex items-center gap-2">
              <PhoneCall className="w-4 h-4 text-cyan-400 shrink-0" />
              <span className="break-words">{copy.sipArchitectureTitle}</span>
            </h2>
            <p className="text-sm text-[#8B9BB4] break-words">{copy.sipArchitectureDesc}</p>
            <p className="text-xs text-amber-300 pt-1 break-words">{copy.sipNoLiveNotice}</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono-tabular text-[#9CB0C9] min-w-0" dir="ltr">
            <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/10 break-all min-w-0">
              POST /api/telephony/sip/inbound
            </div>
            <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/10 break-all min-w-0">
              POST /api/telephony/sip/outbound
            </div>
            <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/10 break-all min-w-0">
              POST /api/telephony/sip/events
            </div>
          </div>

          {calls.length === 0 ? (
            <p className="text-xs text-[#7C8FA9]">{copy.noCallsYet}</p>
          ) : (
            <div className="divide-y divide-sky-400/10">
              {calls.map((c) => (
                <div key={c.id} className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-mono-tabular text-[#E6EDF7]" dir="ltr">
                    {c.direction} · {c.from_number} → {c.to_number}
                  </div>
                  <div className="text-[#8B9BB4]">
                    {c.provider} · {c.status}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

