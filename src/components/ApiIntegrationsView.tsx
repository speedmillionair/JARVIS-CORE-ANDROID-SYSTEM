import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BrainCircuit,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import type {
  ApiIntegrationsOverview,
  AppLanguage,
  GoldMarginConfig,
  GoldMarginMode,
  GoldMonitorSnapshot,
  GoldMonitoringStatusReport,
  GoldTimeframeAnalysis,
  IntegrationProviderInfo,
} from '../../server/types.ts';
import { api } from '../api/client.ts';
import { copyTextSafely } from '../lib/clipboard.ts';

interface ApiIntegrationsViewProps {
  language: AppLanguage;
  goldSnapshot: GoldMonitorSnapshot | null;
  goldStatus?: GoldMonitoringStatusReport | null;
  onGoldSnapshotUpdated: (snapshot: GoldMonitorSnapshot) => void;
  onRefreshWorkspace: () => Promise<void>;
}

const EDGE_FUNCTION_SNIPPET = `Deno.serve(async (req: Request) => {
  const apiKey = (Deno.env.get("TWELVE_DATA_API_KEY") ?? "").trim();
  if (!apiKey) return Response.json({ ok: false, error: "TWELVE_DATA_API_KEY missing" }, { status: 503 });
  // Proxy /api_usage and /time_series for XAU/USD (1h & 4h) securely on Supabase Edge
});`;

function TimeframeResultCard({
  tf,
  isAr,
}: {
  tf: GoldTimeframeAnalysis | undefined;
  isAr: boolean;
}) {
  if (!tf) {
    return (
      <div className="p-4 rounded-xl bg-[#080B10] border border-sky-400/10 text-xs text-[#7C8FA9]">
        {isAr ? 'لا توجد بيانات شموع مغلقة بعد.' : 'No closed candle snapshot loaded yet.'}
      </div>
    );
  }

  const isConfirmed = tf.status === 'confirmed_breakout';
  const isSweep = tf.status === 'liquidity_sweep';

  const statusText = isAr
    ? isConfirmed
      ? tf.direction === 'bullish_breakout'
        ? 'كسر قمة مؤكد (إغلاق شمعة)'
        : 'كسر قاع مؤكد (إغلاق شمعة)'
      : isSweep
        ? tf.direction === 'bullish_sweep'
          ? 'Liquidity Sweep أعلى القمة (ذيل فقط)'
          : 'Liquidity Sweep أدنى القاع (ذيل فقط)'
        : tf.status === 'error'
          ? 'تعذر التحليل'
          : 'داخل النطاق (دون كسر)'
    : isConfirmed
      ? tf.direction === 'bullish_breakout'
        ? 'Confirmed Breakout (Candle Close)'
        : 'Confirmed Breakdown (Candle Close)'
      : isSweep
        ? tf.direction === 'bullish_sweep'
          ? 'Liquidity Sweep Above High (Wick)'
          : 'Liquidity Sweep Below Low (Wick)'
        : tf.status === 'error'
          ? 'Analysis Error'
          : 'Inside Range';

  const statusColor = isConfirmed
    ? 'text-emerald-400'
    : isSweep
      ? 'text-amber-300'
      : tf.status === 'error'
        ? 'text-rose-400'
        : 'text-[#8B9BB4]';

  return (
    <div className="p-3.5 sm:p-4 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-3 min-w-0 w-full max-w-full overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
        <span className="font-mono-tabular text-sm font-semibold text-cyan-300">
          XAU/USD · {tf.timeframe} ({tf.interval})
        </span>
        <span className={`text-xs font-medium ${statusColor} break-words`}>{statusText}</span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs min-w-0">
        <div className="min-w-0">
          <div className="text-[#7C8FA9]">
            {isAr ? 'القمة المرجعية' : 'Swing High'}
          </div>
          <div className="font-mono-tabular text-[#E6EDF7] font-medium mt-0.5" dir="ltr">
            {tf.referenceSwingHigh !== null ? `$${tf.referenceSwingHigh.toFixed(2)}` : '—'}
          </div>
        </div>

        <div className="min-w-0">
          <div className="text-[#7C8FA9]">
            {isAr ? 'القاع المرجعي' : 'Swing Low'}
          </div>
          <div className="font-mono-tabular text-[#E6EDF7] font-medium mt-0.5" dir="ltr">
            {tf.referenceSwingLow !== null ? `$${tf.referenceSwingLow.toFixed(2)}` : '—'}
          </div>
        </div>

        <div className="col-span-2 sm:col-span-1 min-w-0">
          <div className="text-[#7C8FA9]">
            {isAr ? 'هامش التأكيد المطبق' : 'Applied Margin'}
          </div>
          <div className="font-mono-tabular text-[#DCE6F5] mt-0.5 break-words" dir="ltr">
            ${tf.appliedMarginUsd.toFixed(2)} ({tf.marginValue} {tf.marginMode})
          </div>
        </div>
      </div>

      {/* Latest Closed Candle OHLC */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 rounded-lg bg-[#0F141C] border border-sky-400/10 text-[11px] min-w-0" dir="ltr">
        <div className="min-w-0">
          <div className="text-[#7C8FA9]">Open</div>
          <div className="font-mono-tabular text-[#DCE6F5]">
            {tf.closedCandleOpen !== null ? `$${tf.closedCandleOpen.toFixed(2)}` : '—'}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[#7C8FA9]">High</div>
          <div className="font-mono-tabular text-emerald-300">
            {tf.closedCandleHigh !== null ? `$${tf.closedCandleHigh.toFixed(2)}` : '—'}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[#7C8FA9]">Low</div>
          <div className="font-mono-tabular text-rose-300">
            {tf.closedCandleLow !== null ? `$${tf.closedCandleLow.toFixed(2)}` : '—'}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-[#7C8FA9]">Close</div>
          <div className="font-mono-tabular text-amber-300 font-semibold">
            {tf.closedCandleClose !== null ? `$${tf.closedCandleClose.toFixed(2)}` : '—'}
          </div>
        </div>
      </div>

      {/* Recent Closed Candles Table */}
      {tf.recentCandles && tf.recentCandles.length > 0 && (
        <div className="space-y-1.5 pt-1 min-w-0 w-full max-w-full">
          <div className="text-[11px] text-[#7C8FA9]">
            {isAr
              ? `أحدث ${tf.recentCandles.length} شموع ${tf.timeframe} مغلقة (UTC)`
              : `Latest ${tf.recentCandles.length} Closed ${tf.timeframe} Candles (UTC)`}
          </div>
          <div className="w-full max-w-full min-w-0 overflow-x-auto rounded-lg border border-sky-400/10">
            <table className="w-full text-[11px] font-mono-tabular text-left" dir="ltr">
              <thead className="bg-[#0F141C] text-[#7C8FA9]">
                <tr>
                  <th className="px-2 py-1.5 font-medium">Time</th>
                  <th className="px-2 py-1.5 font-medium">O</th>
                  <th className="px-2 py-1.5 font-medium">H</th>
                  <th className="px-2 py-1.5 font-medium">L</th>
                  <th className="px-2 py-1.5 font-medium">C</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sky-400/10 text-[#DCE6F5]">
                {tf.recentCandles.map((c) => (
                  <tr key={c.datetime}>
                    <td className="px-2 py-1 whitespace-nowrap text-[#9CB0C9]">{c.datetime}</td>
                    <td className="px-2 py-1 whitespace-nowrap">{c.open.toFixed(2)}</td>
                    <td className="px-2 py-1 whitespace-nowrap text-emerald-300">{c.high.toFixed(2)}</td>
                    <td className="px-2 py-1 whitespace-nowrap text-rose-300">{c.low.toFixed(2)}</td>
                    <td className="px-2 py-1 whitespace-nowrap text-amber-300 font-medium">{c.close.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="pt-2 border-t border-sky-400/10 text-[11px] text-[#7C8FA9] flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono-tabular" dir="ltr">
          {tf.closedCandleTimestamp ? `${tf.closedCandleTimestamp} UTC` : '—'}
        </span>
        <span>
          {isAr
            ? 'مراقبة هيكلية فقط · لا توجد إشارة دخول صفقة'
            : 'Structure only · No auto entry signal'}
        </span>
      </div>
    </div>
  );
}

export function ApiIntegrationsView({
  language,
  goldSnapshot,
  goldStatus,
  onGoldSnapshotUpdated,
  onRefreshWorkspace,
}: ApiIntegrationsViewProps) {
  const isAr = language === 'ar';

  const [overview, setOverview] = useState<ApiIntegrationsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [keyInput, setKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [clearingKey, setClearingKey] = useState(false);

  const [guideOpen, setGuideOpen] = useState(true);
  const [copiedVar, setCopiedVar] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const [marginMode, setMarginMode] = useState<GoldMarginMode>('points');
  const [marginValue, setMarginValue] = useState<string>('0');
  const [lookbackCandles, setLookbackCandles] = useState<string>('20');
  const [savingMargin, setSavingMargin] = useState(false);
  const [checkingGold, setCheckingGold] = useState(false);
  const [goldCheckError, setGoldCheckError] = useState<string | null>(null);

  const [testingSwiftAction, setTestingSwiftAction] = useState(false);
  const [swiftActionTestResult, setSwiftActionTestResult] = useState<{
    connected: boolean;
    statusCode?: number;
    model?: string | null;
    replyPreview?: string | null;
    error: string | null;
  } | null>(null);

  const loadOverview = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await api.getIntegrations();
      setOverview(data);
      setMarginMode(data.goldMarginConfig.mode);
      setMarginValue(String(data.goldMarginConfig.value));
      setLookbackCandles(String(data.goldMarginConfig.lookbackCandles));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load API integrations.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  const handleSaveKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = keyInput.trim();
    if (!cleaned) return;
    setSavingKey(true);
    setErrorMsg(null);
    setNoticeMsg(null);

    try {
      const res = await api.saveIntegrationSecret({
        envVarName: 'TWELVE_DATA_API_KEY',
        apiKey: cleaned,
      });
      setOverview(res.overview);
      setKeyInput('');
      setNoticeMsg(
        isAr
          ? `تم حفظ TWELVE_DATA_API_KEY في ذاكرة الخادم الآمنة (${res.maskedKey}). للتثبيت الدائم عبر إعادة التشغيل أضفه في Supabase Edge Functions Secrets.`
          : `Saved TWELVE_DATA_API_KEY to secure server memory (${res.maskedKey}). Add it in Supabase Edge Functions Secrets for persistence across restarts.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save key.');
    } finally {
      setSavingKey(false);
    }
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const candidateKey = keyInput.trim() || undefined;
      const res = await api.testIntegrationConnection({
        providerId: 'twelvedata',
        ...(candidateKey ? { candidateKey } : {}),
      });
      setOverview(res.overview);
      if (res.connected) {
        setNoticeMsg(
          isAr
            ? `تم التحقق بنجاح من اتصال Twelve Data (${res.usage?.plan ?? 'API'}) عبر ${res.storageSource === 'supabase_edge_secret' ? 'Supabase Edge Secret' : 'الخادم'}.`
            : `Twelve Data connected successfully (${res.usage?.plan ?? 'API'}).`
        );
      } else {
        setErrorMsg(res.error ?? (isAr ? 'فشل الاتصال بمزود Twelve Data.' : 'Twelve Data connection failed.'));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Connection test error.');
    } finally {
      setTestingConn(false);
    }
  };

  const handleTestSwiftAction = async () => {
    setTestingSwiftAction(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await api.testIntegrationConnection({
        providerId: 'swift_action',
        language,
      });
      setOverview(res.overview);
      setSwiftActionTestResult({
        connected: res.connected,
        statusCode: res.statusCode,
        model: res.model ?? null,
        replyPreview: res.replyPreview ?? null,
        error: res.error ?? null,
      });
      if (res.connected) {
        setNoticeMsg(
          isAr
            ? `تم التحقق بنجاح من اتصال محرك swift-action (HTTP ${res.statusCode ?? 200}).`
            : `swift-action AI Brain connected successfully (HTTP ${res.statusCode ?? 200}).`
        );
      } else {
        setErrorMsg(
          res.error ??
            (isAr ? 'فشل الاتصال بدالة swift-action.' : 'swift-action connection test failed.')
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'swift-action connection test error.';
      setSwiftActionTestResult({
        connected: false,
        error: msg,
      });
      setErrorMsg(msg);
    } finally {
      setTestingSwiftAction(false);
    }
  };

  const handleClearRuntimeKey = async () => {
    setClearingKey(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await api.clearIntegrationSecret('TWELVE_DATA_API_KEY');
      setOverview(res.overview);
      setNoticeMsg(
        isAr
          ? 'تمت إزالة المفتاح المؤقت من ذاكرة الخادم.'
          : 'Cleared runtime key from server memory.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to clear runtime key.');
    } finally {
      setClearingKey(false);
    }
  };

  const handleSaveMarginConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingMargin(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const payload: GoldMarginConfig = {
        mode: marginMode,
        value: Number(marginValue || 0),
        lookbackCandles: Number(lookbackCandles || 20),
      };
      const res = await api.updateGoldMarginConfig(payload);
      setMarginMode(res.goldMarginConfig.mode);
      setMarginValue(String(res.goldMarginConfig.value));
      setLookbackCandles(String(res.goldMarginConfig.lookbackCandles));
      setNoticeMsg(
        isAr
          ? `تم تحديث هامش تأكيد XAU/USD إلى ${res.goldMarginConfig.value} (${res.goldMarginConfig.mode === 'percent' ? '%' : '$'}).`
          : `Updated XAU/USD confirmation margin to ${res.goldMarginConfig.value} (${res.goldMarginConfig.mode}).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save confirmation margin.');
    } finally {
      setSavingMargin(false);
    }
  };

  const handleRunGoldCheck = async () => {
    setCheckingGold(true);
    setErrorMsg(null);
    setGoldCheckError(null);
    setNoticeMsg(null);
    try {
      const res = await api.runGoldMonitorCheck(false);
      onGoldSnapshotUpdated(res.snapshot);
      await onRefreshWorkspace();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'XAU/USD Edge Function check failed.';
      setGoldCheckError(msg);
      setErrorMsg(msg);
    } finally {
      setCheckingGold(false);
    }
  };

  const copyText = async (text: string, which: 'var' | 'code') => {
    const ok = await copyTextSafely(text);
    if (ok) {
      if (which === 'var') {
        setCopiedVar(true);
        setTimeout(() => setCopiedVar(false), 1800);
      } else {
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 1800);
      }
    }
  };

  const renderStatus = (provider: IntegrationProviderInfo) => {
    if (provider.status === 'connected') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>Connected</span>
        </span>
      );
    }
    if (provider.status === 'failed') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-400">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>Failed</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-300">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>{isAr ? 'غير مهيأ (Not Configured)' : 'Not Configured'}</span>
      </span>
    );
  };

  const swiftActionProvider = overview?.providers.find((p) => p.id === 'swift_action');
  const twelveDataProvider = overview?.providers.find((p) => p.id === 'twelvedata');
  const otherProviders =
    overview?.providers.filter((p) => p.id !== 'twelvedata' && p.id !== 'swift_action') ?? [];

  return (
    <div className="flex-1 min-h-0 min-w-0 w-full max-w-full overflow-y-auto overflow-x-hidden px-3 sm:px-6 lg:px-8 py-5 sm:py-6">
      <div className="max-w-5xl mx-auto space-y-6 min-w-0">
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
          <div className="space-y-1 min-w-0 flex-1">
            <h1 className="text-xl font-semibold text-[#E6EDF7] flex items-center gap-2 min-w-0">
              <KeyRound className="w-5 h-5 text-cyan-400 shrink-0" />
              <span className="break-words">API Integrations · API & Secrets Manager</span>
            </h1>
            <p className="text-sm text-[#8B9BB4] break-words">
              {isAr
                ? 'إدارة مفاتيح الخدمات الخارجية على الخادم وSupabase Edge Functions Secrets دون تخزين أي سر في المتصفح أو قاعدة البيانات العامة.'
                : 'Manage external API credentials securely via Supabase Edge Functions Secrets and server memory without exposing keys to the browser.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loading}
            className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-[#141D2B] border border-sky-400/20 text-xs font-medium text-cyan-200 hover:border-cyan-400/40 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>{isAr ? 'تحديث الحالة' : 'Refresh Status'}</span>
          </button>
        </div>

        {/* Feedback Banners */}
        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2 min-w-0">
            <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span className="bidi-plaintext break-words min-w-0 flex-1">{errorMsg}</span>
          </div>
        )}
        {noticeMsg && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-start gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span className="bidi-plaintext break-words min-w-0 flex-1">{noticeMsg}</span>
          </div>
        )}

        {loading && !overview ? (
          <div className="space-y-4">
            <div className="h-52 rounded-2xl bg-[#0F141C] border border-sky-400/10 animate-pulse" />
            <div className="h-36 rounded-2xl bg-[#0F141C] border border-sky-400/10 animate-pulse" />
          </div>
        ) : (
          <>
            {/* Primary AI Brain Card: swift-action (OpenRouter via Supabase Edge Secret + Auth JWT) */}
            {swiftActionProvider && (
              <section className="rounded-2xl jarvis-card border border-cyan-400/25 p-4 sm:p-5 space-y-4 min-w-0">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 min-w-0">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <BrainCircuit className="w-4 h-4 text-cyan-400 shrink-0" />
                      <h2 className="text-base font-semibold text-[#E6EDF7] break-words">
                        {swiftActionProvider.serviceLabel}
                      </h2>
                      <span aria-hidden="true" className="text-[#64748B]">·</span>
                      <span className="font-mono-tabular text-xs text-cyan-300 break-all" dir="ltr">
                        {swiftActionProvider.envVarName}
                      </span>
                    </div>
                    <p className="text-xs text-[#8B9BB4] break-words">
                      {isAr ? swiftActionProvider.descriptionAr : swiftActionProvider.descriptionEn}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    {renderStatus(swiftActionProvider)}
                    <button
                      type="button"
                      disabled={testingSwiftAction}
                      onClick={() => void handleTestSwiftAction()}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-[#141D2B] border border-cyan-400/30 hover:border-cyan-400/60 text-cyan-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <PlugZap className="w-3.5 h-3.5" />
                      <span>
                        {testingSwiftAction
                          ? isAr ? 'جارٍ الاختبار...' : 'Testing...'
                          : isAr ? 'اختبار swift-action' : 'Test swift-action'}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs min-w-0">
                  <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/10 min-w-0">
                    <div className="text-[#7C8FA9]">
                      {isAr ? 'نقطة الاتصال (Edge Function)' : 'Edge Function Endpoint'}
                    </div>
                    <div className="font-mono-tabular text-[11px] text-cyan-300/90 mt-1 break-all" dir="ltr">
                      {overview?.swiftActionUrl ?? 'https://jxglwfrjpgnwsknnpdbf.supabase.co/functions/v1/swift-action'}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/10">
                    <div className="text-[#7C8FA9]">
                      {isAr ? 'آلية المصادقة والمفتاح' : 'Auth & Secret Security'}
                    </div>
                    <div className="font-mono-tabular text-[#E6EDF7] mt-1" dir="ltr">
                      Supabase Auth JWT (verify_jwt)
                    </div>
                    <div className="text-[11px] text-[#8B9BB4] mt-0.5">
                      {isAr
                        ? 'OPENROUTER_API_KEY محفوظ في Supabase Secrets فقط'
                        : 'OPENROUTER_API_KEY secured in Supabase Secrets'}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/10">
                    <div className="text-[#7C8FA9]">
                      {isAr ? 'آخر نتيجة اتصال' : 'Latest Connection Check'}
                    </div>
                    <div className="font-mono-tabular text-[#DCE6F5] mt-1" dir="ltr">
                      {swiftActionProvider.lastTestedAt
                        ? new Date(swiftActionProvider.lastTestedAt).toLocaleString()
                        : isAr ? 'اضغط اختبار swift-action' : 'Click Test swift-action'}
                    </div>
                    {swiftActionTestResult?.model && (
                      <div className="text-[11px] text-cyan-300 font-mono-tabular mt-0.5" dir="ltr">
                        Model: {swiftActionTestResult.model}
                      </div>
                    )}
                  </div>
                </div>

                {swiftActionTestResult && (
                  <div
                    className={`p-3 rounded-xl border text-xs ${
                      swiftActionTestResult.connected
                        ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
                        : 'bg-rose-500/10 border-rose-500/25 text-rose-200'
                    }`}
                  >
                    {swiftActionTestResult.connected ? (
                      <div className="space-y-1">
                        <div className="font-semibold">
                          {isAr
                            ? `الرد الفعلي من swift-action (HTTP ${swiftActionTestResult.statusCode ?? 200}):`
                            : `Live swift-action Reply (HTTP ${swiftActionTestResult.statusCode ?? 200}):`}
                        </div>
                        <div className="font-mono-tabular text-[11px] text-[#E6EDF7] bidi-plaintext" dir="auto">
                          {swiftActionTestResult.replyPreview || 'OK'}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="font-semibold">
                          {isAr ? 'سبب فشل الاتصال الفعلي:' : 'Real Connection Failure Reason:'}
                        </div>
                        <div className="font-mono-tabular text-[11px] break-all" dir="ltr">
                          {swiftActionTestResult.error}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* Primary Provider Card: Twelve Data (TWELVE_DATA_API_KEY) */}
            {twelveDataProvider && (
              <section className="rounded-2xl jarvis-card border border-sky-400/15 p-4 sm:p-5 space-y-5 min-w-0">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 min-w-0">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-[#E6EDF7] break-words">
                        {twelveDataProvider.serviceLabel}
                      </h2>
                      <span aria-hidden="true" className="text-[#64748B]">·</span>
                      <span className="font-mono-tabular text-xs text-cyan-300 break-all" dir="ltr">
                        {twelveDataProvider.envVarName}
                      </span>
                    </div>
                    <p className="text-xs text-[#8B9BB4] break-words">
                      {isAr ? twelveDataProvider.descriptionAr : twelveDataProvider.descriptionEn}
                    </p>
                  </div>

                  <div className="shrink-0">{renderStatus(twelveDataProvider)}</div>
                </div>

                {/* Metadata & Provider Limits Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs min-w-0">
                  <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/10 min-w-0">
                    <div className="text-[#7C8FA9]">
                      {isAr ? 'مصدر التخزين والمفتاح' : 'Key Storage & Mask'}
                    </div>
                    <div className="font-mono-tabular text-[#E6EDF7] mt-1" dir="ltr">
                      {twelveDataProvider.maskedKey ?? (isAr ? 'غير مضاف بعد' : 'Not Configured')}
                    </div>
                    <div className="text-[11px] text-[#8B9BB4] mt-0.5">
                      {twelveDataProvider.storageSource === 'supabase_edge_secret'
                        ? 'Supabase Edge Functions Secrets'
                        : twelveDataProvider.storageSource === 'server_env'
                          ? 'Server Environment Variable'
                          : twelveDataProvider.storageSource === 'runtime_memory'
                            ? isAr
                              ? 'ذاكرة الخادم النشطة (مؤقت)'
                              : 'Server Runtime Memory'
                            : isAr
                              ? 'بانتظار الإدخال'
                              : 'Awaiting Secret'}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/10">
                    <div className="text-[#7C8FA9]">
                      {isAr ? 'دالة Supabase المرتبطة' : 'Bound Edge Function'}
                    </div>
                    <div className="font-mono-tabular text-[#E6EDF7] mt-1" dir="ltr">
                      {twelveDataProvider.usage?.plan ?? overview?.edgeFunctionName ?? 'twelvedata-proxy'}
                    </div>
                    <div className="text-[11px] font-mono-tabular text-cyan-300/90 mt-0.5 break-all" dir="ltr">
                      {overview?.edgeFunctionUrl ?? '—'}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#080B10] border border-sky-400/10">
                    <div className="text-[#7C8FA9]">
                      {isAr ? 'حدود الاستخدام الحقيقية' : 'Provider Usage Limits'}
                    </div>
                    {twelveDataProvider.usage ? (
                      <>
                        <div className="font-mono-tabular text-cyan-300 mt-1" dir="ltr">
                          {twelveDataProvider.usage.minutelyUsage ?? '—'} /{' '}
                          {twelveDataProvider.usage.planMinutelyLimit ?? '—'} req/min
                        </div>
                        <div className="font-mono-tabular text-[11px] text-[#8B9BB4] mt-0.5" dir="ltr">
                          Daily: {twelveDataProvider.usage.dailyUsage ?? '—'} /{' '}
                          {twelveDataProvider.usage.planDailyLimit ?? '—'}
                        </div>
                      </>
                    ) : (
                      <div className="text-[11px] text-[#7C8FA9] mt-1">
                        {twelveDataProvider.lastError
                          ? twelveDataProvider.lastError
                          : isAr
                            ? 'تظهر عند اختبار الاتصال الفعلي'
                            : 'Shown after real connection test'}
                      </div>
                    )}
                  </div>
                </div>

                {/* Key Entry Form (Save & Test Connection) */}
                <form onSubmit={handleSaveKey} className="space-y-3 pt-2 border-t border-sky-400/10">
                  <div className="flex flex-col sm:flex-row gap-3">
                    <input
                      type="password"
                      dir="ltr"
                      autoComplete="off"
                      spellCheck={false}
                      value={keyInput}
                      onChange={(e) => setKeyInput(e.target.value)}
                      placeholder={
                        twelveDataProvider.configured
                          ? isAr
                            ? 'أدخل مفتاحاً جديداً فقط للتحديث (المفتاح الحالي محمي ومخفي)'
                            : 'Enter new TWELVE_DATA_API_KEY only to replace existing masked key'
                          : 'Enter TWELVE_DATA_API_KEY...'
                      }
                      className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm font-mono-tabular text-[#E6EDF7] placeholder-[#64748B] focus:outline-none focus:border-cyan-400/60"
                    />

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="submit"
                        disabled={savingKey || !keyInput.trim()}
                        className="min-h-[44px] px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-45 text-[#04101A] text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        {savingKey
                          ? isAr ? 'جارٍ الحفظ...' : 'Saving...'
                          : isAr ? 'حفظ (Save)' : 'Save'}
                      </button>

                      <button
                        type="button"
                        disabled={testingConn}
                        onClick={() => void handleTestConnection()}
                        className="min-h-[44px] px-4 py-2 rounded-xl bg-[#141D2B] border border-cyan-400/30 hover:border-cyan-400/60 text-cyan-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        <PlugZap className="w-3.5 h-3.5" />
                        <span>
                          {testingConn
                            ? isAr ? 'جارٍ الاختبار...' : 'Testing...'
                            : 'Test Connection'}
                        </span>
                      </button>

                      {twelveDataProvider.storageSource === 'runtime_memory' && (
                        <button
                          type="button"
                          disabled={clearingKey}
                          onClick={() => void handleClearRuntimeKey()}
                          aria-label={isAr ? 'مسح المفتاح المؤقت' : 'Clear runtime key'}
                          className="min-h-[44px] min-w-[44px] px-3 py-2 rounded-xl bg-[#080B10] border border-rose-500/25 text-rose-300 hover:bg-rose-500/10 inline-flex items-center justify-center shrink-0"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-[11px] text-[#7C8FA9]">
                    {isAr
                      ? 'لا يتم تخزين المفتاح في المتصفح أو جداول قاعدة البيانات العامة ولا يُرسل أي اتصال خارجي تلقائياً قبل ضغط Save أو Test Connection.'
                      : 'Keys are never stored in the browser or public DB tables, and no external call runs automatically until you click Save or Test Connection.'}
                  </p>
                </form>

                {/* Mobile-Friendly Supabase Edge Functions Secrets Guide */}
                <div className="rounded-xl bg-[#080B10] border border-sky-400/15 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setGuideOpen((v) => !v)}
                    className="w-full min-h-[44px] px-4 py-3 flex items-center justify-between gap-3 text-xs font-medium text-[#E6EDF7] hover:bg-[#121824] transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0" />
                      <span>
                        {isAr
                          ? 'خطوات تثبيت TWELVE_DATA_API_KEY في Supabase Edge Functions Secrets (مناسبة للهاتف)'
                          : 'Mobile-Friendly Steps: Add TWELVE_DATA_API_KEY in Supabase Edge Functions Secrets'}
                      </span>
                    </span>
                    {guideOpen ? (
                      <ChevronUp className="w-4 h-4 text-[#8B9BB4] shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[#8B9BB4] shrink-0" />
                    )}
                  </button>

                  {guideOpen && (
                    <div className="px-4 pb-4 pt-2 border-t border-sky-400/10 space-y-3 text-xs text-[#CBD5E1]">
                      <ol className="space-y-2 list-decimal list-inside">
                        <li>
                          {isAr
                            ? 'افتح لوحة تحكم مشروعك في Supabase (app.supabase.com) من متصفح الهاتف واختر المشروع.'
                            : 'Open your Supabase project dashboard (app.supabase.com) and select your project.'}
                        </li>
                        <li>
                          {isAr
                            ? 'افتح القائمة الجانبية (أيقونة الخطوط أعلى الشاشة) ثم اضغط على Edge Functions.'
                            : 'Open the sidebar menu and tap Edge Functions.'}
                        </li>
                        <li>
                          {isAr
                            ? 'اختر تبويب Secrets (الأسرار) ثم اضغط Add new secret.'
                            : 'Tap the Secrets tab, then click Add new secret.'}
                        </li>
                        <li>
                          {isAr
                            ? 'في حقل Name اكتب اسم المتغير تماماً كما هو أدناه، وفي Value ألصق مفتاح Twelve Data ثم اضغط Save.'
                            : 'Enter the exact key Name shown below, paste your Twelve Data API key in Value, and tap Save.'}
                        </li>
                        <li>
                          {isAr
                            ? `انشر دالة الحافة ${overview?.edgeFunctionName ?? 'bright-responder'} داخل مشروعك، ثم عد هنا واضغط Test Connection للتأكد من الاتصال عبر Supabase.`
                            : `Deploy the ${overview?.edgeFunctionName ?? 'bright-responder'} Edge Function, then return here and tap Test Connection.`}
                        </li>
                      </ol>

                      <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-[#0F141C] border border-sky-400/15" dir="ltr">
                        <span className="font-mono-tabular text-cyan-300">TWELVE_DATA_API_KEY</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void copyText('TWELVE_DATA_API_KEY', 'var')}
                            className="min-h-[36px] px-3 py-1 rounded-lg bg-[#141D2B] border border-sky-400/20 text-[11px] text-[#E6EDF7] inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            {copiedVar ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copiedVar ? (isAr ? 'تم النسخ' : 'Copied') : (isAr ? 'نسخ الاسم' : 'Copy Name')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void copyText(EDGE_FUNCTION_SNIPPET, 'code')}
                            className="min-h-[36px] px-3 py-1 rounded-lg bg-[#141D2B] border border-sky-400/20 text-[11px] text-[#E6EDF7] inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copiedCode ? (isAr ? 'تم نسخ الكود' : 'Code Copied') : (isAr ? 'نسخ مقتطف الدالة' : 'Copy Edge Snippet')}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Standalone XAU/USD H1 & H4 Programmatic Gold Monitor Controls & Independent Results */}
            <section className="rounded-2xl jarvis-card border border-amber-400/20 p-4 sm:p-5 space-y-5 min-w-0">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
                <div className="space-y-1 min-w-0 flex-1">
                  <h2 className="text-base font-semibold text-[#E6EDF7] flex items-start sm:items-center gap-2">
                    <TrendingUp className="w-4 h-4 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
                    <span className="break-words">
                      {isAr
                        ? 'مراقبة XAU/USD المستقلة — فريم H1 وH4 (برمجياً · 0 AI Tokens)'
                        : 'Standalone XAU/USD H1 & H4 Monitor (Programmatic · 0 AI Tokens)'}
                    </span>
                  </h2>
                  <p className="text-xs text-[#8B9BB4] break-words">
                    {isAr
                      ? 'يعتمد على إغلاق شموع Twelve Data فقط: اختراق الذيل دون إغلاق يُسجَّل كـ Liquidity Sweep ولا تُصدر أي إشارة دخول تلقائية.'
                      : 'Uses Twelve Data closed candles only: wick pierces without close are recorded as Liquidity Sweep; no auto entry signals.'}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={checkingGold}
                  onClick={() => void handleRunGoldCheck()}
                  className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-amber-500/15 border border-amber-400/30 hover:bg-amber-500/25 text-amber-200 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingGold ? 'animate-spin' : ''}`} />
                  <span>{isAr ? 'فحص H1 وH4 الآن' : 'Check H1 & H4 Now'}</span>
                </button>
              </div>

              {/* Adjustable Confirmation Margin Form */}
              <form
                onSubmit={handleSaveMarginConfig}
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-sky-400/10 items-end min-w-0"
              >
                <div>
                  <label className="block text-[11px] text-[#8B9BB4] mb-1">
                    {isAr ? 'نوع هامش التأكيد' : 'Margin Unit'}
                  </label>
                  <select
                    value={marginMode}
                    onChange={(e) => setMarginMode(e.target.value === 'percent' ? 'percent' : 'points')}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-xs text-[#E6EDF7]"
                  >
                    <option value="points">{isAr ? 'نقاط / دولار ($)' : 'Points / USD ($)'}</option>
                    <option value="percent">{isAr ? 'نسبة مئوية (%)' : 'Percentage (%)'}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-[#8B9BB4] mb-1">
                    {isAr ? 'قيمة الهامش القابلة للتعديل' : 'Confirmation Margin Value'}
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max={marginMode === 'percent' ? '5' : '250'}
                    dir="ltr"
                    value={marginValue}
                    onChange={(e) => setMarginValue(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-xs font-mono-tabular text-[#E6EDF7]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-[#8B9BB4] mb-1">
                    {isAr ? 'شموع القمة/القاع المرجعية' : 'Swing Lookback Candles'}
                  </label>
                  <input
                    type="number"
                    min="5"
                    max="80"
                    dir="ltr"
                    value={lookbackCandles}
                    onChange={(e) => setLookbackCandles(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-xs font-mono-tabular text-[#E6EDF7]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={savingMargin}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#141D2B] border border-cyan-400/30 hover:border-cyan-400/60 text-cyan-200 text-xs font-medium whitespace-nowrap"
                >
                  {savingMargin
                    ? isAr ? 'جارٍ الحفظ...' : 'Saving...'
                    : isAr ? 'حفظ الهامش' : 'Save Margin'}
                </button>
              </form>

              {/* Clear Error Banner (Zero Fake Data) */}
              {(goldCheckError || overview?.edgeFunctionError) && (
                <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2">
                  <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      {isAr
                        ? 'تعذر جلب بيانات الذهب والشموع من دالة Supabase Edge Function (لا يتم عرض أي بيانات وهمية)'
                        : 'Failed to fetch XAU/USD data from Supabase Edge Function (no fake data shown)'}
                    </div>
                    <div className="font-mono-tabular text-[11px] break-all" dir="ltr">
                      {goldCheckError ?? overview?.edgeFunctionError}
                    </div>
                  </div>
                </div>
              )}

              {/* Independent H1 and H4 Snapshot Cards */}
              {goldSnapshot && (goldSnapshot.h1 || goldSnapshot.h4) ? (
                <div className="space-y-3 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#8B9BB4]" dir="ltr">
                    <span className="font-mono-tabular text-amber-300 font-semibold">
                      XAU/USD Live Close: ${goldSnapshot.currentPrice.toFixed(2)}
                    </span>
                    <span className="font-mono-tabular break-words">
                      {goldSnapshot.source} · {goldSnapshot.saudiTime ?? new Date(goldSnapshot.checkedAt).toLocaleString()}
                    </span>
                  </div>

                  {(goldStatus || goldSnapshot.signalAssessment) && (
                    <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/15 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs min-w-0">
                      <div className="min-w-0">
                        <div className="text-[#7C8FA9]">
                          {isAr ? 'حالة المراقبة 24/7' : '24/7 Daemon & Watchdog'}
                        </div>
                        <div className={`font-medium mt-0.5 ${goldStatus?.monitoringActive ? 'text-emerald-400' : 'text-amber-300'}`}>
                          {goldStatus?.monitoringActive
                            ? isAr ? 'نشط على مدار الساعة' : '24/7 Active'
                            : isAr ? 'غير مفعل' : 'Inactive'}
                          {goldStatus ? ` · ${goldStatus.watchdogState}` : ''}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[#7C8FA9]">
                          {isAr ? 'جودة الإشارة والتوافق' : 'Signal Quality & Alignment'}
                        </div>
                        <div className="font-mono-tabular text-cyan-300 mt-0.5 break-words">
                          {goldSnapshot.signalAssessment
                            ? `${goldSnapshot.signalAssessment.qualityScore}/100 · ${isAr ? goldSnapshot.signalAssessment.verdictLabelAr : goldSnapshot.signalAssessment.verdictLabelEn}`
                            : '—'}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[#7C8FA9]">
                          {isAr ? 'توقيت السعودية وآخر تنبيه' : 'KSA Time & Alerts (24h)'}
                        </div>
                        <div className="font-mono-tabular text-[#DCE6F5] mt-0.5 break-words" dir="ltr">
                          {goldSnapshot.freshness?.isFresh === false
                            ? `STALE (${goldSnapshot.freshness.staleReason})`
                            : `${goldStatus?.recentAlertsCount24h ?? 0} alerts (24h)`}
                        </div>
                      </div>
                    </div>
                  )}

                  {(goldSnapshot.tradingSession ||
                    goldSnapshot.breakoutQuality ||
                    goldSnapshot.economicCalendar ||
                    goldStatus?.componentsHealth) && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs min-w-0">
                      <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-1.5 min-w-0">
                        <div className="text-cyan-300 font-semibold">
                          {isAr ? 'الجلسة، جودة الاختراق، وSMC' : 'Session, Breakout Quality & SMC'}
                        </div>
                        {goldSnapshot.tradingSession && (
                          <div className="text-[#E6EDF7] break-words">
                            {isAr
                              ? goldSnapshot.tradingSession.primarySessionLabelAr
                              : goldSnapshot.tradingSession.primarySessionLabelEn}{' '}
                            <span className="font-mono-tabular text-[11px] text-[#8B9BB4]" dir="ltr">
                              ({goldSnapshot.tradingSession.dstInfo.londonTzLabel}/
                              {goldSnapshot.tradingSession.dstInfo.newYorkTzLabel})
                            </span>
                          </div>
                        )}
                        {goldSnapshot.breakoutQuality && (
                          <div className="text-[11px] text-amber-300 font-mono-tabular" dir="ltr">
                            Breakout Quality: {goldSnapshot.breakoutQuality.score}/100 ({goldSnapshot.breakoutQuality.grade})
                          </div>
                        )}
                        {goldSnapshot.smcZones && (
                          <div className="text-[11px] text-[#9CB0C9] font-mono-tabular" dir="ltr">
                            FVG: {goldSnapshot.smcZones.fvgs.length} · OB: {goldSnapshot.smcZones.orderBlocks.length} · S/D:{' '}
                            {goldSnapshot.smcZones.supplyDemandZones.length}
                          </div>
                        )}
                      </div>

                      <div className="p-3 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-1.5 min-w-0">
                        <div className="text-cyan-300 font-semibold">
                          {isAr ? 'التقويم الاقتصادي وصحة الخدمات' : 'USD Economic Calendar & System Health'}
                        </div>
                        {goldSnapshot.economicCalendar && (
                          <div className="text-[11px] text-[#DCE6F5] break-words">
                            {goldSnapshot.economicCalendar.available
                              ? goldSnapshot.economicCalendar.imminentEvent
                                ? `⚠️ ${goldSnapshot.economicCalendar.imminentEvent.title} (${goldSnapshot.economicCalendar.imminentEvent.eventTimeKsa})`
                                : isAr
                                  ? `${goldSnapshot.economicCalendar.upcomingUsdEvents.length} أحداث USD قادمة (${goldSnapshot.economicCalendar.source})`
                                  : `${goldSnapshot.economicCalendar.upcomingUsdEvents.length} upcoming USD events`
                              : goldSnapshot.economicCalendar.error ?? 'Calendar offline'}
                          </div>
                        )}
                        {goldStatus?.componentsHealth && (
                          <div className="text-[11px] font-mono-tabular text-[#8B9BB4] break-words" dir="ltr">
                            TD: {goldStatus.componentsHealth.twelveData.status} · DB:{' '}
                            {goldStatus.componentsHealth.supabase.status} · TG:{' '}
                            {goldStatus.componentsHealth.telegram.status} · Cron:{' '}
                            {goldStatus.componentsHealth.cron.status}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">
                    <TimeframeResultCard tf={goldSnapshot.h1} isAr={isAr} />
                    <TimeframeResultCard tf={goldSnapshot.h4} isAr={isAr} />
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#7C8FA9]">
                  {isAr
                    ? `بعد تفعيل دالة ${overview?.edgeFunctionName ?? 'bright-responder'} وضغط "فحص H1 وH4 الآن"، ستظهر هنا نتيجة كل فريم والشموع المغلقة بشكل مستقل.`
                    : `Once ${overview?.edgeFunctionName ?? 'bright-responder'} is active and you click "Check H1 & H4 Now", independent H1 and H4 candles and structure results will appear here.`}
                </p>
              )}
            </section>

            {/* Extensible Registry: AI Providers & Future Connectors */}
            <section className="rounded-2xl bg-[#0F141C] border border-sky-400/15 p-5 space-y-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#E6EDF7]">
                  {isAr
                    ? 'مزودو الذكاء الاصطناعي والتوسعات المستقبلية'
                    : 'AI Providers & Extensible Registry'}
                </h2>
                <p className="text-xs text-[#8B9BB4]">
                  {isAr
                    ? 'سجل موحد لحالة محرك swift-action وخدمات البيانات، ومهيأ لإضافة نماذج ومزودين جدد مستقبلاً.'
                    : 'Unified provider registry tracking swift-action AI, market feeds, and extensible future models.'}
                </p>
              </div>

              <div className="divide-y divide-sky-400/10">
                {otherProviders.map((prov) => (
                  <div key={prov.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-[#E6EDF7]">
                        <span>{prov.serviceLabel}</span>
                        <span aria-hidden="true" className="text-[#64748B]">·</span>
                        <span className="font-mono-tabular text-xs text-cyan-300" dir="ltr">
                          {prov.envVarName}
                        </span>
                      </div>
                      <p className="text-xs text-[#8B9BB4]">
                        {isAr ? prov.descriptionAr : prov.descriptionEn}
                      </p>
                      {prov.lastError && (
                        <p className="text-xs text-amber-300 font-mono-tabular" dir="ltr">
                          {prov.lastError}
                        </p>
                      )}
                    </div>
                    <div className="shrink-0">{renderStatus(prov)}</div>
                  </div>
                ))}

                <div className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#7C8FA9]">
                  <span>
                    {isAr
                      ? 'مزودون إضافيون (أسعار الأسواق / نماذج الذكاء الاصطناعي)'
                      : 'Additional Providers (Market Feeds / AI Models)'}
                  </span>
                  <span>
                    {isAr
                      ? 'البنية مهيأة لإضافة مزودين جدد بدون تعديل الجداول'
                      : 'Extensible provider interface staged'}
                  </span>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
