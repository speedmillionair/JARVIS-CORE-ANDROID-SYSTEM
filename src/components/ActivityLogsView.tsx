import { useState } from 'react';
import { Activity, ShieldAlert } from 'lucide-react';
import type {
  ExecutionLogRecord,
  GeminiUsageSummary,
  ToolApprovalRecord,
  WorkspaceUsageSummary,
} from '../../server/types.ts';
import type { TranslationCopy } from '../i18n.ts';

interface ActivityLogsViewProps {
  copy: TranslationCopy;
  approvals: ToolApprovalRecord[];
  logs: ExecutionLogRecord[];
  usage: WorkspaceUsageSummary | null;
  onResolveApproval: (id: string, decision: 'approve' | 'reject') => Promise<void>;
  onTriggerHealthCheck: () => Promise<void>;
}

export function ActivityLogsView({
  copy,
  approvals,
  logs,
  usage,
  onResolveApproval,
  onTriggerHealthCheck,
}: ActivityLogsViewProps) {
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [runningHealth, setRunningHealth] = useState(false);
  const pendingApprovals = approvals.filter((a) => a.status === 'pending');

  const handleDecision = async (id: string, decision: 'approve' | 'reject') => {
    setResolvingId(id);
    try {
      await onResolveApproval(id, decision);
    } finally {
      setResolvingId(null);
    }
  };

  const handleHealthTrigger = async () => {
    setRunningHealth(true);
    try {
      await onTriggerHealthCheck();
    } finally {
      setRunningHealth(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 min-w-0 w-full max-w-full overflow-y-auto overflow-x-hidden px-3 sm:px-6 lg:px-8 py-5 sm:py-6">
      <div className="max-w-5xl mx-auto space-y-8 min-w-0">
        {/* J.A.R.V.I.S. AI Operations & 24/7 Summary */}
        <section className="rounded-2xl jarvis-card border border-sky-400/15 p-4 sm:p-5 space-y-4 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
            <h2 className="text-base font-semibold text-[#E6EDF7] break-words">{copy.usageTitle}</h2>
            <button
              type="button"
              disabled={runningHealth}
              onClick={() => void handleHealthTrigger()}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-[#141D2B] hover:bg-[#1B2738] border border-cyan-400/25 text-cyan-200 text-xs font-medium whitespace-nowrap shrink-0"
            >
              {copy.triggerHealthBtn}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-2 border-t border-sky-400/10 min-w-0">
            <div className="space-y-1 min-w-0">
              <div className="text-xs text-[#8B9BB4]">{copy.todayTokensLabel}</div>
              <div className="text-base font-semibold font-mono-tabular text-[#E6EDF7]" dir="ltr">
                {(usage?.todayTokens ?? 0).toLocaleString('en-US')}{' '}
                <span className="text-xs font-normal text-[#8B9BB4]">
                  / {(usage?.dailyAlertLimit ?? 100000).toLocaleString('en-US')}
                </span>
              </div>
              <div className="text-xs font-mono-tabular text-cyan-300" dir="ltr">
                ${(usage?.todayCostUsd ?? 0).toFixed(4)}
              </div>
            </div>

            <div className="space-y-1 min-w-0">
              <div className="text-xs text-[#8B9BB4]">{copy.monthTokensLabel}</div>
              <div className="text-base font-semibold font-mono-tabular text-[#E6EDF7]" dir="ltr">
                {(usage?.monthTokens ?? 0).toLocaleString('en-US')} {copy.tokensUnit}
              </div>
              <div className="text-xs font-mono-tabular text-cyan-300" dir="ltr">
                ${(usage?.monthCostUsd ?? 0).toFixed(4)}
              </div>
            </div>

            <div className="space-y-1 min-w-0">
              <div className="text-xs text-[#8B9BB4]">{copy.jobs24hLabel}</div>
              <div className="text-base font-semibold font-mono-tabular text-[#E6EDF7]" dir="ltr">
                {usage?.jobs24hSuccess ?? 0} ok · {usage?.jobs24hFailed ?? 0} fail
              </div>
              <div className="text-xs font-mono-tabular text-[#8B9BB4]" dir="ltr">
                {usage?.jobs24hAwaitingApproval ?? 0} approval · {usage?.jobs24hTotal ?? 0} total
              </div>
            </div>

            <div className="space-y-1 min-w-0">
              <div className="text-xs text-[#8B9BB4]">{copy.lastHealthLabel}</div>
              <div className="text-sm font-medium text-[#E6EDF7] break-words">
                {usage?.lastHealthStatus ? usage.lastHealthStatus : '—'}
              </div>
              <div className="text-xs font-mono-tabular text-[#8B9BB4]" dir="ltr">
                {usage?.lastHealthCheckAt
                  ? new Date(usage.lastHealthCheckAt).toLocaleString()
                  : '—'}
              </div>
            </div>
          </div>
        </section>

        {/* Pending High-Risk Approvals */}
        <section className="space-y-3 min-w-0">
          <h1 className="text-xl font-semibold text-[#E6EDF7] flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0" />
            <span>{copy.approvalsTitle}</span>
            <span className="font-mono-tabular text-xs text-[#64748B]">
              {pendingApprovals.length}
            </span>
          </h1>

          {pendingApprovals.length === 0 ? (
            <div className="rounded-2xl bg-[#0F141C] border border-sky-400/10 p-5 text-sm text-[#8B9BB4]">
              {copy.noApprovals}
            </div>
          ) : (
            <div className="space-y-3 min-w-0">
              {pendingApprovals.map((app) => (
                <div
                  key={app.id}
                  className="rounded-2xl bg-[#16140D] border border-amber-400/35 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-w-0"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="text-xs font-medium text-amber-300 break-words">
                      {copy.riskLabels[app.risk_level]} · {app.action_type}
                    </div>
                    <div className="text-sm font-semibold text-[#E6EDF7] bidi-plaintext break-words">
                      {app.title}
                    </div>
                    <p className="text-xs text-[#CBD5E1] bidi-plaintext break-words">{app.summary}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={resolvingId === app.id}
                      onClick={() => handleDecision(app.id, 'approve')}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#1A1204] text-xs font-semibold whitespace-nowrap shrink-0"
                    >
                      {copy.approveExecuteBtn}
                    </button>
                    <button
                      type="button"
                      disabled={resolvingId === app.id}
                      onClick={() => handleDecision(app.id, 'reject')}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-[#1F242D] hover:bg-[#2A303C] text-[#CBD5E1] text-xs font-medium whitespace-nowrap shrink-0"
                    >
                      {copy.rejectBtn}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Execution & Audit Logs */}
        <section className="space-y-3 min-w-0">
          <h2 className="text-lg font-semibold text-[#E6EDF7] flex items-center gap-2">
            <Activity className="w-5 h-5 text-cyan-400 shrink-0" />
            <span>{copy.logsTitle}</span>
            <span className="font-mono-tabular text-xs text-[#64748B]">{logs.length}</span>
          </h2>

          {logs.length === 0 ? (
            <div className="rounded-2xl bg-[#0F141C] border border-sky-400/10 p-6 text-sm text-[#8B9BB4]">
              {copy.noLogs}
            </div>
          ) : (
            <div className="rounded-2xl jarvis-card border border-sky-400/15 divide-y divide-sky-400/10 min-w-0 overflow-hidden">
              {logs.map((log) => {
                const statusColor =
                  log.status === 'success'
                    ? 'text-emerald-400'
                    : log.status === 'awaiting_approval'
                      ? 'text-amber-400'
                      : 'text-rose-400';

                const outPayload = (log.output_payload ?? {}) as Record<string, unknown>;
                const logUsage = (outPayload.usage ?? null) as Partial<GeminiUsageSummary> | null;

                return (
                  <div key={log.id} className="p-3.5 sm:p-4 space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs min-w-0">
                        <span className={`font-semibold ${statusColor}`}>
                          {copy.logStatusLabels[log.status]}
                        </span>
                        <span aria-hidden="true" className="text-[#64748B]">
                          ·
                        </span>
                        <span className="font-mono-tabular text-cyan-300 break-all">{log.tool_name}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-[#64748B]">
                        {logUsage && typeof logUsage.totalTokens === 'number' && (
                          <>
                            <span className="text-cyan-300/90 break-all" dir="ltr">
                              {logUsage.totalTokens.toLocaleString('en-US')} tok ·{' '}
                              {logUsage.model ?? 'swift-action'}
                            </span>
                            <span aria-hidden="true">·</span>
                          </>
                        )}
                        {typeof log.duration_ms === 'number' && <span>{log.duration_ms}ms</span>}
                        {typeof log.duration_ms === 'number' && <span aria-hidden="true">·</span>}
                        <span>{new Date(log.created_at).toLocaleString()}</span>
                      </div>
                    </div>
                    <p className="text-sm text-[#DCE6F5] bidi-plaintext break-words">{log.action_summary}</p>
                    {log.error_message && (
                      <p className="text-xs text-rose-400 bidi-plaintext break-words">{log.error_message}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

