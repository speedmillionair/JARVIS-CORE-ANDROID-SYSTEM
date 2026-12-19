import { useState } from 'react';
import { Check, Copy, RefreshCw, ShieldCheck } from 'lucide-react';
import type { AppLanguage, SystemHealthStatus } from '../../server/types.ts';
import type { TranslationCopy } from '../i18n.ts';
import { api } from '../api/client.ts';
import { copyTextSafely } from '../lib/clipboard.ts';
import { JarvisOrb } from './JarvisOrb.tsx';

interface AuthGateProps {
  language: AppLanguage;
  onToggleLanguage: () => void;
  copy: TranslationCopy;
  health: SystemHealthStatus | null;
  onRecheckHealth: () => Promise<void>;
  onAuthenticated: (data: {
    user: { id: string; email: string };
    preferences: {
      owner_id: string;
      language: AppLanguage;
      assistant_name: string;
      response_style: string;
      timezone: string;
    };
    supabaseUrl?: string;
    supabaseAnonKey?: string;
    supabaseSession?: { access_token: string; refresh_token: string };
  }) => void;
}

export function AuthGate({
  language,
  onToggleLanguage,
  copy,
  health,
  onRecheckHealth,
  onAuthenticated,
}: AuthGateProps) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const needsSetup = !health?.supabaseConfigured || !health?.schemaReady;

  const handleCopySql = async () => {
    try {
      const { sql } = await api.getSetupSchema();
      const ok = await copyTextSafely(sql);
      if (ok) {
        setCopiedSql(true);
        setTimeout(() => setCopiedSql(false), 2500);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load SQL schema.');
    }
  };

  const handleRecheck = async () => {
    setRechecking(true);
    setErrorMsg(null);
    try {
      await onRecheckHealth();
    } finally {
      setRechecking(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setSubmitting(true);
    try {
      if (mode === 'signin') {
        const res = await api.signIn(email, password);
        onAuthenticated({
          user: res.user,
          preferences: res.preferences,
          supabaseUrl: res.supabaseUrl,
          supabaseAnonKey: res.supabaseAnonKey,
          supabaseSession: res.supabaseSession,
        });
      } else {
        const res = await api.signUp(email, password);
        if (res.emailConfirmationRequired) {
          setInfoMsg(copy.emailConfirmNotice);
          setMode('signin');
        } else if (res.authenticated && res.user && res.preferences) {
          onAuthenticated({
            user: res.user,
            preferences: res.preferences,
            supabaseUrl: res.supabaseUrl,
            supabaseAnonKey: res.supabaseAnonKey,
            supabaseSession: res.supabaseSession,
          });
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Authentication error.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh w-full max-w-full overflow-x-hidden bg-[#080B10] text-[#E6EDF7] flex flex-col">
      <header className="shrink-0 w-full max-w-full pt-safe border-b border-sky-400/15 jarvis-glass">
        <div className="flex items-center justify-between gap-4 px-4 sm:px-8 h-14 min-w-0">
          <div className="flex items-center gap-2.5 shrink-0">
            <span
              className="w-7 h-7 rounded-lg bg-cyan-500/12 border border-cyan-400/30 flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 text-cyan-300" fill="none">
                <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.4" />
                <circle cx="12" cy="12" r="4.5" stroke="currentColor" strokeWidth="1.6" strokeDasharray="10 4" />
                <circle cx="12" cy="12" r="1.8" fill="currentColor" />
              </svg>
            </span>
            <span className="font-display text-lg font-semibold tracking-wider text-[#E6EDF7] whitespace-nowrap">
              {copy.brandTitle}
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleLanguage}
            className="min-h-[44px] min-w-[44px] px-4 py-2 text-xs font-medium text-cyan-300 bg-[#121822] border border-sky-400/25 rounded-xl hover:bg-sky-500/10 transition-colors whitespace-nowrap shrink-0"
          >
            {copy.switchLangLabel}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-8 pb-safe min-w-0 w-full max-w-full">
        <div className="w-full max-w-lg space-y-6 min-w-0">
          <div className="flex flex-col items-center text-center space-y-2 min-w-0">
            <JarvisOrb
              status={needsSetup ? 'awaiting_approval' : 'idle'}
              statusLabel={
                needsSetup
                  ? language === 'ar'
                    ? 'بانتظار إكمال الإعداد'
                    : 'Setup Required'
                  : copy.statusLabels.idle
              }
            />
            <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#E6EDF7] text-balance">
              {needsSetup
                ? copy.setupRequiredTitle
                : mode === 'signin'
                  ? copy.authSignInTitle
                  : copy.authSignUpTitle}
            </h1>
            <p className="text-sm text-[#8B9BB4] leading-relaxed max-w-md break-words">
              {needsSetup ? copy.setupRequiredDesc : copy.authSingleOwnerNote}
            </p>
          </div>

          {needsSetup ? (
            <div className="rounded-2xl jarvis-card border border-sky-400/15 p-4 sm:p-6 space-y-5 min-w-0">
              <div className="space-y-3 text-sm min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-sky-400/10">
                  <span className="text-[#8B9BB4]">{copy.missingSecretsLabel}</span>
                  <span className="font-mono-tabular text-xs text-cyan-300 break-all" dir="ltr">
                    {health?.missingEnvVars?.length
                      ? health.missingEnvVars.join(' · ')
                      : language === 'ar'
                        ? 'مكتملة'
                        : 'Configured'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-sky-400/10">
                  <span className="text-[#8B9BB4]">{copy.schemaStatusLabel}</span>
                  <span
                    className={`text-xs font-medium ${
                      health?.schemaReady ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {health?.schemaReady ? copy.schemaReadyText : copy.schemaPendingText}
                  </span>
                </div>
              </div>

              {errorMsg && (
                <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-xl px-3.5 py-2.5">
                  {errorMsg}
                </p>
              )}

              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={handleCopySql}
                  className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-cyan-500/15 border border-cyan-400/35 text-cyan-200 text-sm font-medium flex items-center justify-center gap-2 hover:bg-cyan-500/25 transition-colors whitespace-nowrap"
                >
                  {copiedSql ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  <span>{copiedSql ? copy.copiedSqlBtn : copy.copySqlBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={handleRecheck}
                  disabled={rechecking}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#141B26] border border-sky-400/20 text-[#E6EDF7] text-sm font-medium flex items-center justify-center gap-2 hover:bg-[#192230] transition-colors whitespace-nowrap disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 ${rechecking ? 'animate-spin' : ''}`} />
                  <span>{copy.recheckBtn}</span>
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              className="rounded-2xl bg-[#0F141C] border border-sky-400/15 p-5 sm:p-6 space-y-4"
            >
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#8B9BB4]">
                  {copy.emailLabel}
                </label>
                <input
                  type="email"
                  required
                  dir="ltr"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="owner@example.com"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7] placeholder-[#5B6B82] focus:outline-none focus:border-cyan-400"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#8B9BB4]">
                  {copy.passwordLabel}
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  dir="ltr"
                  autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7] placeholder-[#5B6B82] focus:outline-none focus:border-cyan-400"
                />
              </div>

              {errorMsg && (
                <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-xl px-3.5 py-2.5">
                  {errorMsg}
                </p>
              )}
              {infoMsg && (
                <p className="text-xs text-cyan-300 bg-cyan-500/10 border border-cyan-400/25 rounded-xl px-3.5 py-2.5">
                  {infoMsg}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-sky-500 hover:bg-sky-400 text-[#04101A] font-semibold text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>{mode === 'signin' ? copy.signInBtn : copy.signUpBtn}</span>
              </button>

              <div className="pt-1 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setInfoMsg(null);
                    setMode(mode === 'signin' ? 'signup' : 'signin');
                  }}
                  className="min-h-[44px] px-3 text-xs text-cyan-300 hover:text-cyan-200 transition-colors"
                >
                  {mode === 'signin' ? copy.switchToSignUp : copy.switchToSignIn}
                </button>
              </div>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
