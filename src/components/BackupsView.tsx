import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCheck2,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import type {
  AppLanguage,
  BackupRestoreResult,
  BackupVerificationResult,
  JarvisBackupPayload,
} from '../../server/types.ts';
import type { TranslationCopy } from '../i18n.ts';
import { api } from '../api/client.ts';
import { copyTextSafely } from '../lib/clipboard.ts';

interface BackupsViewProps {
  language: AppLanguage;
  copy: TranslationCopy;
  onRefreshWorkspace: () => Promise<void>;
}

export function BackupsView({ language, copy, onRefreshWorkspace }: BackupsViewProps) {
  const isAr = language === 'ar';
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState<JarvisBackupPayload | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);

  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [parsedBackup, setParsedBackup] = useState<unknown>(null);
  const [verification, setVerification] = useState<BackupVerificationResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [restoreResult, setRestoreResult] = useState<BackupRestoreResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const triggerDownload = (payload: JarvisBackupPayload) => {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `jarvis-backup-${dateStamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleExport = async () => {
    setExporting(true);
    setErrorMsg(null);
    try {
      const { backup } = await api.exportBackup();
      setLastExport(backup);
      triggerDownload(backup);
      await onRefreshWorkspace();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to export backup.');
    } finally {
      setExporting(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    setRestoreResult(null);
    setConfirmReplace(false);
    setUploadedFileName(file.name);

    try {
      const rawText = await file.text();
      const json = JSON.parse(rawText) as unknown;
      setParsedBackup(json);
      setVerifying(true);
      const { verification: ver } = await api.verifyBackup(json);
      setVerification(ver);
    } catch (err) {
      setParsedBackup(null);
      setVerification(null);
      setErrorMsg(
        err instanceof Error ? err.message : isAr ? 'ملف JSON غير صالح.' : 'Invalid JSON file.'
      );
    } finally {
      setVerifying(false);
    }
  };

  const handleVerifyAgain = async () => {
    if (!parsedBackup) return;
    setVerifying(true);
    setErrorMsg(null);
    try {
      const { verification: ver } = await api.verifyBackup(parsedBackup);
      setVerification(ver);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  const handleRestore = async (mode: 'merge' | 'replace') => {
    if (!parsedBackup || !verification?.valid) return;
    if (mode === 'replace' && !confirmReplace) {
      setConfirmReplace(true);
      return;
    }

    setRestoring(true);
    setErrorMsg(null);
    try {
      const { restore } = await api.restoreBackup(parsedBackup, mode);
      setRestoreResult(restore);
      setConfirmReplace(false);
      await onRefreshWorkspace();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Backup restore failed.');
    } finally {
      setRestoring(false);
    }
  };

  const handleCopyHash = async (hash: string) => {
    const ok = await copyTextSafely(hash);
    if (ok) {
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 1800);
    }
  };

  return (
    <div className="flex-1 min-h-0 min-w-0 w-full max-w-full overflow-y-auto overflow-x-hidden px-3 sm:px-6 lg:px-8 py-5 sm:py-6">
      <div className="max-w-5xl mx-auto space-y-6 min-w-0">
        <div className="space-y-1 min-w-0">
          <h1 className="text-xl font-semibold text-[#E6EDF7] flex items-center gap-2">
            <Archive className="w-5 h-5 text-cyan-400 shrink-0" />
            <span className="break-words">{copy.backupsTitle}</span>
          </h1>
          <p className="text-sm text-[#8B9BB4] break-words">{copy.backupsSubtitle}</p>
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2 min-w-0">
            <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span className="bidi-plaintext break-words min-w-0 flex-1">{errorMsg}</span>
          </div>
        )}

        {/* Export Section */}
        <section className="rounded-2xl jarvis-card border border-sky-400/15 p-4 sm:p-5 space-y-4 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#E6EDF7]">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>
                  {isAr
                    ? 'نسخ احتياطي نظيف بدون أسرار (SHA-256)'
                    : 'Secret-Free SHA-256 Signed Backup'}
                </span>
              </div>
              <p className="text-xs text-[#8B9BB4]">
                {isAr
                  ? 'يشمل: التفضيلات، المحادثات، الرسائل، الذاكرة الآمنة، المشاريع، المهام، والمهام المجدولة.'
                  : 'Includes: Preferences, threads, messages, safe memories, projects, tasks, and scheduled jobs.'}
              </p>
            </div>

            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExport()}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-[#04101A] text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              <span>{exporting ? copy.exportingBackupBtn : copy.exportBackupBtn}</span>
            </button>
          </div>

          {lastExport && (
            <div className="p-4 rounded-xl bg-[#080B10] border border-emerald-400/20 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    {isAr ? 'تم التصدير بنجاح' : 'Exported successfully'} ·{' '}
                    {new Date(lastExport.exportedAt).toLocaleString()}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => triggerDownload(lastExport)}
                  className="text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
                >
                  {isAr ? 'تنزيل الملف مرة أخرى' : 'Download file again'}
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono-tabular" dir="ltr">
                <div>
                  <span className="text-[#7C8FA9]">Threads: </span>
                  <span className="text-[#E6EDF7]">{lastExport.counts.conversations}</span>
                </div>
                <div>
                  <span className="text-[#7C8FA9]">Msgs: </span>
                  <span className="text-[#E6EDF7]">{lastExport.counts.messages}</span>
                </div>
                <div>
                  <span className="text-[#7C8FA9]">Memories: </span>
                  <span className="text-[#E6EDF7]">{lastExport.counts.memories}</span>
                </div>
                <div>
                  <span className="text-[#7C8FA9]">Projects: </span>
                  <span className="text-[#E6EDF7]">{lastExport.counts.projects}</span>
                </div>
                <div>
                  <span className="text-[#7C8FA9]">Tasks: </span>
                  <span className="text-[#E6EDF7]">{lastExport.counts.tasks}</span>
                </div>
                <div>
                  <span className="text-[#7C8FA9]">Jobs: </span>
                  <span className="text-[#E6EDF7]">{lastExport.counts.scheduledJobs}</span>
                </div>
              </div>

              <div
                className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-sky-400/10"
                dir="ltr"
              >
                <span className="font-mono-tabular text-[11px] text-[#9CB0C9] break-all">
                  SHA-256: {lastExport.checksumSha256}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyHash(lastExport.checksumSha256)}
                  className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#141D2B] border border-sky-400/15 text-[11px] text-[#E6EDF7] inline-flex items-center gap-1"
                >
                  {copiedHash ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedHash ? copy.copiedMessageNotice : copy.copyMessageBtn}</span>
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Verify & Restore Section */}
        <section className="rounded-2xl jarvis-card border border-sky-400/15 p-4 sm:p-5 space-y-4 min-w-0">
          <h2 className="text-base font-semibold text-[#E6EDF7] flex items-center gap-2">
            <FileCheck2 className="w-4 h-4 text-cyan-400 shrink-0" />
            <span>{copy.verifyRestoreTitle}</span>
          </h2>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-[#141D2B] border border-cyan-400/30 hover:border-cyan-400/60 text-cyan-200 text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Upload className="w-4 h-4" />
              <span>{copy.selectBackupFileBtn}</span>
            </button>

            {uploadedFileName && (
              <span className="text-xs font-mono-tabular text-[#9CB0C9]" dir="ltr">
                {uploadedFileName}
              </span>
            )}

            {Boolean(parsedBackup) && (
              <button
                type="button"
                disabled={verifying}
                onClick={() => void handleVerifyAgain()}
                className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#080B10] border border-sky-400/20 text-xs text-[#E6EDF7] whitespace-nowrap"
              >
                {copy.verifyIntegrityBtn}
              </button>
            )}
          </div>

          {verification && (
            <div className="p-4 rounded-xl bg-[#080B10] border border-sky-400/15 space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {verification.valid && verification.checksumValid ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-400 font-semibold">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{copy.checksumValidLabel}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-rose-400 font-semibold">
                    <XCircle className="w-4 h-4 shrink-0" />
                    <span>{verification.error ?? copy.checksumInvalidLabel}</span>
                  </span>
                )}

                {verification.exportedAt && (
                  <span className="font-mono-tabular text-[#7C8FA9]" dir="ltr">
                    {verification.version} · {new Date(verification.exportedAt).toLocaleString()}
                  </span>
                )}
              </div>

              {verification.counts && (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono-tabular" dir="ltr">
                  <div>
                    <span className="text-[#7C8FA9]">Threads: </span>
                    <span className="text-[#E6EDF7]">{verification.counts.conversations}</span>
                  </div>
                  <div>
                    <span className="text-[#7C8FA9]">Msgs: </span>
                    <span className="text-[#E6EDF7]">{verification.counts.messages}</span>
                  </div>
                  <div>
                    <span className="text-[#7C8FA9]">Memories: </span>
                    <span className="text-[#E6EDF7]">{verification.counts.memories}</span>
                  </div>
                  <div>
                    <span className="text-[#7C8FA9]">Projects: </span>
                    <span className="text-[#E6EDF7]">{verification.counts.projects}</span>
                  </div>
                  <div>
                    <span className="text-[#7C8FA9]">Tasks: </span>
                    <span className="text-[#E6EDF7]">{verification.counts.tasks}</span>
                  </div>
                  <div>
                    <span className="text-[#7C8FA9]">Jobs: </span>
                    <span className="text-[#E6EDF7]">{verification.counts.scheduledJobs}</span>
                  </div>
                </div>
              )}

              {verification.warnings.length > 0 && (
                <div className="space-y-1 text-amber-300">
                  {verification.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {verification.valid && (
                <div className="space-y-3 pt-2 border-t border-sky-400/10">
                  {confirmReplace && (
                    <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-400/30 text-amber-200 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>{copy.restoreConfirmReplace}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={restoring}
                      onClick={() => void handleRestore('merge')}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-[#04101A] text-xs font-semibold whitespace-nowrap"
                    >
                      {copy.restoreMergeBtn}
                    </button>

                    <button
                      type="button"
                      disabled={restoring}
                      onClick={() => void handleRestore('replace')}
                      className={`min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap border ${
                        confirmReplace
                          ? 'bg-rose-500 hover:bg-rose-400 border-rose-400 text-white'
                          : 'bg-[#141D2B] hover:bg-[#1E2634] border-rose-400/35 text-rose-300'
                      }`}
                    >
                      {confirmReplace
                        ? isAr
                          ? 'تأكيد الاستبدال الكامل الآن'
                          : 'Confirm Full Replace'
                        : copy.restoreReplaceBtn}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {restoreResult && (
            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-400/30 text-xs text-emerald-200 space-y-2">
              <div className="font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <span>
                  {isAr
                    ? `تمت الاستعادة بنجاح (الوضع: ${restoreResult.mode})`
                    : `Restore completed successfully (mode: ${restoreResult.mode})`}
                </span>
              </div>
              <div className="font-mono-tabular" dir="ltr">
                Threads: {restoreResult.restoredCounts.conversations} · Messages:{' '}
                {restoreResult.restoredCounts.messages} · Memories:{' '}
                {restoreResult.restoredCounts.memories} · Projects:{' '}
                {restoreResult.restoredCounts.projects} · Tasks:{' '}
                {restoreResult.restoredCounts.tasks} · Jobs:{' '}
                {restoreResult.restoredCounts.scheduledJobs}
                {restoreResult.skippedSecretsCount > 0
                  ? ` · Skipped secrets: ${restoreResult.skippedSecretsCount}`
                  : ''}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
