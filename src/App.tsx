/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Archive,
  Brain,
  Cpu,
  FolderKanban,
  LayoutGrid,
  LogOut,
  Plug,
  Terminal,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AiTaskType,
  AppLanguage,
  AssistantRuntimeStatus,
  CallSessionRecord,
  ChatMessageRecord,
  ConversationRecord,
  ExecutionLogRecord,
  GoldMonitorSnapshot,
  GoldMonitoringStatusReport,
  MemoryCategory,
  MemoryRecord,
  OwnerPreferencesRecord,
  ProjectRecord,
  ScheduledJobRecord,
  SystemAiConfig,
  SystemHealthStatus,
  TaskRecord,
  TaskStatus,
  ToolApprovalRecord,
  ToolEventSummary,
  WorkspaceUsageSummary,
} from '../server/types.ts';
import { COPY } from './i18n.ts';
import { api } from './api/client.ts';
import { AuthGate } from './components/AuthGate.tsx';
import { CommandCenter } from './components/CommandCenter.tsx';
import { ProjectsTasksView } from './components/ProjectsTasksView.tsx';
import { MemoryVaultView } from './components/MemoryVaultView.tsx';
import { ActivityLogsView } from './components/ActivityLogsView.tsx';
import { ApiIntegrationsView } from './components/ApiIntegrationsView.tsx';
import { BackupsView } from './components/BackupsView.tsx';
import { SystemStagesView } from './components/SystemStagesView.tsx';
import { AutonomousToolsView } from './components/AutonomousToolsView.tsx';
import {
  clearBrowserSupabaseSession,
  syncBrowserSupabaseSession,
} from './lib/supabaseClient.ts';

type ActiveModule = 'command' | 'tools' | 'projects' | 'memory' | 'logs' | 'integrations' | 'backups' | 'system';

const LANG_STORAGE_KEY = 'jarvis_ui_language';

function getInitialLanguage(): AppLanguage {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === 'en' || saved === 'ar') return saved;
  } catch {
    // Ignore storage restriction
  }
  return 'ar';
}

export default function App() {
  const [language, setLanguage] = useState<AppLanguage>(getInitialLanguage);
  const [activeModule, setActiveModule] = useState<ActiveModule>('command');
  const [booting, setBooting] = useState(true);
  const [health, setHealth] = useState<SystemHealthStatus | null>(null);
  const [user, setUser] = useState<{ id: string; email: string } | null>(null);
  const [preferences, setPreferences] = useState<OwnerPreferencesRecord | null>(null);

  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [approvals, setApprovals] = useState<ToolApprovalRecord[]>([]);
  const [logs, setLogs] = useState<ExecutionLogRecord[]>([]);
  const [calls, setCalls] = useState<CallSessionRecord[]>([]);
  const [scheduledJobs, setScheduledJobs] = useState<ScheduledJobRecord[]>([]);
  const [usageSummary, setUsageSummary] = useState<WorkspaceUsageSummary | null>(null);
  const [goldSnapshot, setGoldSnapshot] = useState<GoldMonitorSnapshot | null>(null);
  const [goldStatus, setGoldStatus] = useState<GoldMonitoringStatusReport | null>(null);
  const [goldError, setGoldError] = useState<string | null>(null);
  const [aiConfig, setAiConfig] = useState<SystemAiConfig | null>(null);

  const [runtimeStatus, setRuntimeStatus] = useState<AssistantRuntimeStatus>('idle');
  const [liveToolEvents, setLiveToolEvents] = useState<ToolEventSummary[]>([]);
  const [toastError, setToastError] = useState<string | null>(null);
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);

  const copy = COPY[language];

  // Synchronize HTML dir & lang attributes immediately on every language switch
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    try {
      localStorage.setItem(LANG_STORAGE_KEY, language);
    } catch {
      // Ignore storage restriction
    }
  }, [language]);

  const loadWorkspaceData = useCallback(async () => {
    const [
      convRes,
      projRes,
      taskRes,
      memRes,
      appRes,
      logRes,
      callRes,
      jobRes,
      usageRes,
      goldRes,
      goldStatusRes,
      aiRes,
    ] = await Promise.all([
      api.getConversations(),
      api.getProjects(),
      api.getTasks(),
      api.getMemories(),
      api.getApprovals(),
      api.getLogs(),
      api.getCalls(),
      api.getScheduledJobs(),
      api.getUsageSummary(),
      api.getGoldMonitorSnapshot(),
      api.getGoldMonitorStatus().catch(() => ({ status: null })),
      api.getAiConfig(),
    ]);

    setConversations(convRes.conversations);
    setProjects(projRes.projects);
    setTasks(taskRes.tasks);
    setMemories(memRes.memories);
    setApprovals(appRes.approvals);
    setLogs(logRes.logs);
    setCalls(callRes.calls);
    setScheduledJobs(jobRes.jobs);
    setUsageSummary(usageRes.usage);
    setGoldStatus(goldStatusRes.status);
    setGoldSnapshot(goldRes.snapshot ?? goldStatusRes.status?.latestSnapshot ?? null);
    setAiConfig(aiRes.aiConfig);

    if (convRes.conversations.length > 0) {
      setActiveConversationId((prev) => {
        const targetId = prev ?? convRes.conversations[0].id;
        void api.getMessages(targetId).then((mRes) => setMessages(mRes.messages));
        return targetId;
      });
    }
  }, []);

  const refreshHealthAndSession = useCallback(async () => {
    try {
      const [h, s] = await Promise.all([api.getHealth(), api.getSession()]);
      setHealth(h);
      if (s.authenticated && s.user) {
        setUser(s.user);
        await syncBrowserSupabaseSession(s);
        if (s.preferences) {
          setPreferences(s.preferences);
          if (!localStorage.getItem(LANG_STORAGE_KEY)) {
            setLanguage(s.preferences.language);
          }
        }
        await loadWorkspaceData();
      } else {
        setUser(null);
        await clearBrowserSupabaseSession();
      }
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Initialization error.');
    } finally {
      setBooting(false);
    }
  }, [loadWorkspaceData]);

  useEffect(() => {
    void refreshHealthAndSession();
  }, [refreshHealthAndSession]);

  const handleToggleLanguage = async () => {
    const nextLang: AppLanguage = language === 'ar' ? 'en' : 'ar';
    setLanguage(nextLang);
    if (user) {
      try {
        const { preferences: updated } = await api.updatePreferences({ language: nextLang });
        setPreferences(updated);
      } catch {
        // UI language remains switched locally even if network lags
      }
    }
  };

  const handleSelectConversation = async (id: string) => {
    setActiveConversationId(id);
    try {
      const { messages: rows } = await api.getMessages(id);
      setMessages(rows);
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Failed to load messages.');
    }
  };

  const handleNewConversation = () => {
    setActiveConversationId(null);
    setMessages([]);
    setRuntimeStatus('idle');
    setLiveToolEvents([]);
  };

  const handleDeleteConversation = async (id: string) => {
    try {
      await api.deleteConversation(id);
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (activeConversationId === id) {
        setActiveConversationId(null);
        setMessages([]);
      }
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Failed to delete conversation.');
    }
  };

  const handleSendCommand = async (
    messageText: string,
    task: AiTaskType,
    imageDataUrl?: string | null
  ) => {
    setToastError(null);
    setLiveToolEvents([]);
    setRuntimeStatus('thinking');

    // Optimistic local user message for zero-latency responsiveness
    const tempId = `temp-${Date.now()}`;
    const optimisticMsg: ChatMessageRecord = {
      id: tempId,
      conversation_id: activeConversationId ?? '',
      role: 'user',
      content: messageText,
      sources: [],
      tool_events: [],
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticMsg]);

    // Always route through the Express server agent (/api/agent/command) so Gemini receives
    // all declared server tools (Twelve Data D1/H1/H4, Supabase PostgreSQL, tasks, memories,
    // Telegram, system_health, approvals) and never bypasses the autonomous tool loop.
    try {
      await api.sendCommandStream(
        {
          conversationId: activeConversationId ?? undefined,
          message: messageText,
          language,
          task,
          imageDataUrl: task === 'vision' ? (imageDataUrl ?? null) : null,
          model: aiConfig?.preferredModel ?? null,
        },
        {
          onConversation: (conv) => {
            setActiveConversationId(conv.id);
            setConversations((prev) => [conv, ...prev.filter((c) => c.id !== conv.id)]);
          },
          onUserMessage: (savedUserMsg) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === tempId ? savedUserMsg : m))
            );
          },
          onStatus: (status) => {
            setRuntimeStatus(status);
          },
          onToolEvent: (ev) => {
            setLiveToolEvents((prev) => [...prev, ev]);
          },
          onDone: (data) => {
            setMessages((prev) => [...prev, data.message]);
            setLiveToolEvents([]);
            setRuntimeStatus(
              data.createdApprovals && data.createdApprovals.length > 0
                ? 'awaiting_approval'
                : 'idle'
            );
            void loadWorkspaceData();
          },
          onError: (errMsg) => {
            setToastError(errMsg);
            setRuntimeStatus('error');
          },
        }
      );
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Command execution failed.');
      setRuntimeStatus('error');
    }
  };

  const handleResolveApproval = async (id: string, decision: 'approve' | 'reject') => {
    try {
      await api.resolveApproval(id, decision);
      await loadWorkspaceData();
      setRuntimeStatus('idle');
    } catch (err) {
      setToastError(err instanceof Error ? err.message : 'Failed to resolve approval.');
    }
  };

  const handleSignOut = async () => {
    await api.signOut();
    await clearBrowserSupabaseSession();
    setUser(null);
    setConversations([]);
    setMessages([]);
    setProjects([]);
    setTasks([]);
    setMemories([]);
    setApprovals([]);
    setLogs([]);
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[#080B10] flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-cyan-400/30 border-t-cyan-400 animate-spin" />
      </div>
    );
  }

  if (!user) {
    return (
      <AuthGate
        language={language}
        onToggleLanguage={handleToggleLanguage}
        copy={copy}
        health={health}
        onRecheckHealth={refreshHealthAndSession}
        onAuthenticated={(data) => {
          setUser(data.user);
          setPreferences(data.preferences);
          void syncBrowserSupabaseSession(data).then(() => loadWorkspaceData());
        }}
      />
    );
  }

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');

  const navItems: Array<{
    id: ActiveModule;
    label: string;
    icon: typeof Terminal;
    count?: number;
  }> = [
    { id: 'command', label: copy.navCommand, icon: Terminal },
    { id: 'tools', label: language === 'ar' ? 'الأدوات والمحرك' : 'Tools & Engine', icon: Cpu },
    { id: 'projects', label: copy.navProjects, icon: FolderKanban },
    { id: 'memory', label: copy.navMemory, icon: Brain },
    {
      id: 'logs',
      label: copy.navLogs,
      icon: Activity,
      count: pendingApprovals.length > 0 ? pendingApprovals.length : undefined,
    },
    { id: 'integrations', label: copy.navIntegrations, icon: Plug },
    { id: 'backups', label: copy.navBackups, icon: Archive },
    { id: 'system', label: copy.navSystem, icon: LayoutGrid },
  ];

  const primaryMobileNav = navItems.slice(0, 4);
  const secondaryMobileNav = navItems.slice(4);
  const isSecondaryActive =
    activeModule === 'logs' || activeModule === 'integrations' || activeModule === 'backups' || activeModule === 'system';

  const isRealtimeOnline = Boolean(health?.supabaseReachable && health?.swiftActionConfigured);
  const connectionStateText = !health
    ? copy.connChecking
    : runtimeStatus === 'error' || !isRealtimeOnline
      ? copy.connOffline
      : copy.connOnline;

  return (
    <div className="h-dvh w-full max-w-full flex flex-col bg-[#080B10] text-[#E6EDF7] overflow-hidden">
      {/* Three-Zone Top Bar with Safe-Area Support & Real Connection Status */}
      <header className="shrink-0 w-full max-w-full pt-safe border-b border-sky-400/15 jarvis-glass z-30">
        <div className="h-12 sm:h-14 px-3 sm:px-5 lg:px-6 flex items-center justify-between gap-2 sm:gap-4 min-w-0">
          {/* Zone 1: Brand Mark + Wordmark + Real Connection Status */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 shrink-0">
            <div className="flex items-center gap-2 shrink-0">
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
              <span className="font-display text-base sm:text-lg font-semibold tracking-wider text-[#E6EDF7] whitespace-nowrap">
                {copy.brandTitle}
              </span>
            </div>

            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap ${
                !health
                  ? 'text-[#8B9BB4]'
                  : isRealtimeOnline && runtimeStatus !== 'error'
                    ? 'text-emerald-400'
                    : 'text-amber-300'
              }`}
              title={
                health
                  ? `Supabase: ${health.supabaseReachable ? 'OK' : 'Offline'} · swift-action: ${health.swiftActionConfigured ? 'Ready' : 'Pending'}`
                  : undefined
              }
            >
              <span className="text-[#475569] hidden xs:inline" aria-hidden="true">
                ·
              </span>
              {isRealtimeOnline && runtimeStatus !== 'error' ? (
                <Wifi className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <WifiOff className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{connectionStateText}</span>
            </span>
          </div>

          {/* Zone 2: Desktop & Tablet Single-Line Navigation (768px+) */}
          <nav
            aria-label="Primary Navigation"
            className="hidden md:flex items-center gap-3 lg:gap-5 min-w-0 overflow-x-auto no-scrollbar"
          >
            {navItems.map((item) => {
              const active = activeModule === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveModule(item.id)}
                  className={`min-h-[40px] px-1 text-xs lg:text-sm font-medium transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 border-b-2 ${
                    active
                      ? 'text-cyan-300 border-cyan-400'
                      : 'text-[#8B9BB4] hover:text-[#E6EDF7] border-transparent'
                  }`}
                >
                  <span>{item.label}</span>
                  {item.count !== undefined && (
                    <span className="font-mono-tabular text-[11px] text-amber-400">
                      ({item.count})
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Language Switch & Sign Out */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleToggleLanguage()}
              className="min-h-[40px] min-w-[44px] px-3 py-1.5 rounded-xl bg-[#121822] border border-sky-400/20 text-xs font-medium text-cyan-300 hover:bg-sky-500/10 transition-colors whitespace-nowrap shrink-0"
            >
              {copy.switchLangLabel}
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label={copy.signOut}
              title={copy.signOut}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#8B9BB4] hover:text-rose-400 hover:bg-rose-500/10 transition-colors shrink-0"
            >
              <LogOut className="w-4 h-4 rtl:rotate-180" />
            </button>
          </div>
        </div>
      </header>

      {/* Non-blocking Error Banner */}
      {toastError && (
        <div className="shrink-0 w-full max-w-full px-3 sm:px-5 py-2.5 bg-rose-500/15 border-b border-rose-500/30 text-xs text-rose-200 flex items-center justify-between gap-3">
          <span className="bidi-plaintext break-words min-w-0 flex-1">{toastError}</span>
          <button
            type="button"
            onClick={() => setToastError(null)}
            aria-label={copy.cancelBtn}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center text-rose-300 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Module Viewport (Flex-1 min-h-0 guarantees independent scroll and zero overlap with bottom nav) */}
      <main className="flex-1 flex flex-col min-h-0 min-w-0 w-full max-w-full overflow-hidden">
        {activeModule === 'command' && (
          <CommandCenter
            language={language}
            copy={copy}
            preferredModel={aiConfig?.preferredModel}
            conversations={conversations}
            activeConversationId={activeConversationId}
            messages={messages}
            pendingApprovals={pendingApprovals}
            runtimeStatus={runtimeStatus}
            liveToolEvents={liveToolEvents}
            onSelectConversation={(id) => void handleSelectConversation(id)}
            onNewConversation={handleNewConversation}
            onDeleteConversation={(id) => void handleDeleteConversation(id)}
            onSendCommand={handleSendCommand}
            onResolveApproval={handleResolveApproval}
          />
        )}

        {activeModule === 'tools' && (
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-5 max-w-6xl mx-auto w-full">
            <AutonomousToolsView
              language={language}
              copy={copy}
              health={health}
            />
          </div>
        )}

        {activeModule === 'projects' && (
          <ProjectsTasksView
            copy={copy}
            projects={projects}
            tasks={tasks}
            onCreateProject={async (payload) => {
              await api.createProject(payload);
              await loadWorkspaceData();
            }}
            onDeleteProject={async (id) => {
              await api.deleteProject(id);
              await loadWorkspaceData();
            }}
            onCreateTask={async (payload) => {
              await api.createTask(payload);
              await loadWorkspaceData();
            }}
            onUpdateTaskStatus={async (id, status: TaskStatus) => {
              await api.updateTask(id, { status });
              await loadWorkspaceData();
            }}
            onDeleteTask={async (id) => {
              await api.deleteTask(id);
              await loadWorkspaceData();
            }}
          />
        )}

        {activeModule === 'memory' && (
          <MemoryVaultView
            copy={copy}
            memories={memories}
            onCreateMemory={async (payload: {
              category: MemoryCategory;
              memory_key: string;
              content: string;
              importance: number;
            }) => {
              await api.createMemory(payload);
              await loadWorkspaceData();
            }}
            onDeleteMemory={async (id) => {
              await api.deleteMemory(id);
              await loadWorkspaceData();
            }}
          />
        )}

        {activeModule === 'logs' && (
          <ActivityLogsView
            copy={copy}
            approvals={approvals}
            logs={logs}
            usage={usageSummary}
            onResolveApproval={handleResolveApproval}
            onTriggerHealthCheck={async () => {
              try {
                await api.triggerHealthCheck();
                await loadWorkspaceData();
              } catch (err) {
                setToastError(err instanceof Error ? err.message : 'Health check failed.');
              }
            }}
          />
        )}

        {activeModule === 'integrations' && (
          <ApiIntegrationsView
            language={language}
            goldSnapshot={goldSnapshot}
            goldStatus={goldStatus}
            onGoldSnapshotUpdated={(snap) => setGoldSnapshot(snap)}
            onRefreshWorkspace={loadWorkspaceData}
          />
        )}

        {activeModule === 'backups' && (
          <BackupsView
            language={language}
            copy={copy}
            onRefreshWorkspace={loadWorkspaceData}
          />
        )}

        {activeModule === 'system' && (
          <SystemStagesView
            language={language}
            copy={copy}
            userEmail={user.email}
            health={health}
            preferences={preferences}
            aiConfig={aiConfig}
            calls={calls}
            scheduledJobs={scheduledJobs}
            goldSnapshot={goldSnapshot}
            goldStatus={goldStatus}
            goldError={goldError}
            onSavePreferences={async (payload) => {
              const { preferences: updated } = await api.updatePreferences(payload);
              setPreferences(updated);
            }}
            onUpdateAiConfig={async (preferredModel) => {
              const res = await api.updateAiConfig({ preferredModel });
              setAiConfig(res.aiConfig);
            }}
            onCreateScheduledJob={async (payload) => {
              await api.createScheduledJob(payload);
              await loadWorkspaceData();
            }}
            onToggleScheduledJob={async (id, enabled) => {
              await api.updateScheduledJob(id, { enabled });
              await loadWorkspaceData();
            }}
            onRunScheduledJobNow={async (id) => {
              try {
                await api.runScheduledJobNow(id);
                await loadWorkspaceData();
              } catch (err) {
                setToastError(err instanceof Error ? err.message : 'Failed to run scheduled job.');
              }
            }}
            onDeleteScheduledJob={async (id) => {
              await api.deleteScheduledJob(id);
              await loadWorkspaceData();
            }}
            onCheckGoldNow={async () => {
              setGoldError(null);
              try {
                const res = await api.runGoldMonitorCheck(false);
                setGoldSnapshot(res.snapshot);
                await loadWorkspaceData();
              } catch (err) {
                const msg = err instanceof Error ? err.message : 'Gold monitor check failed.';
                setGoldError(msg);
                setToastError(msg);
              }
            }}
            onTriggerGoldDailyReport={async () => {
              const res = await api.triggerGoldDailyReport(false);
              if (!res.ok && res.error) {
                setToastError(res.error);
              }
              await loadWorkspaceData();
              return res;
            }}
          />
        )}
      </main>

      {/* Mobile Bottom Sheet Drawer for Secondary Modules (APIs / Backups / System) */}
      {moreSheetOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex flex-col justify-end">
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-sm"
            onClick={() => setMoreSheetOpen(false)}
          />
          <div className="relative z-10 w-full max-w-full rounded-t-3xl jarvis-glass border-t border-cyan-400/25 px-4 pt-3 pb-safe sheet-enter">
            <div className="w-10 h-1 rounded-full bg-sky-400/25 mx-auto mb-3" />
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-sky-400/15">
              <span className="text-sm font-semibold text-[#E6EDF7]">{copy.moreModulesTitle}</span>
              <button
                type="button"
                onClick={() => setMoreSheetOpen(false)}
                aria-label={copy.cancelBtn}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#8B9BB4] hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-3 grid grid-cols-3 gap-2.5">
              {secondaryMobileNav.map((item) => {
                const Icon = item.icon;
                const active = activeModule === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveModule(item.id);
                      setMoreSheetOpen(false);
                    }}
                    className={`min-h-[76px] p-3 rounded-2xl border flex flex-col items-center justify-center gap-2 transition-colors ${
                      active
                        ? 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200'
                        : 'bg-[#0F141C]/90 border-sky-400/15 text-[#CBD5E1] hover:border-cyan-400/35'
                    }`}
                  >
                    <Icon className="w-5 h-5 shrink-0" />
                    <span className="text-xs font-medium whitespace-nowrap">{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="pt-2 pb-3 border-t border-sky-400/10 flex items-center justify-between gap-3 text-xs text-[#8B9BB4]">
              <span className="truncate font-mono-tabular" dir="ltr">
                {user.email}
              </span>
              <button
                type="button"
                onClick={() => {
                  setMoreSheetOpen(false);
                  void handleSignOut();
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5 rtl:rotate-180" />
                <span>{copy.signOut}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Thumb-Zone Bottom Navigation (5 clean destinations + safe-area inset) */}
      <nav
        aria-label="Mobile Navigation"
        className="shrink-0 w-full max-w-full md:hidden jarvis-glass border-t border-sky-400/15 pb-safe z-30"
      >
        <div className="grid grid-cols-5 items-stretch h-14">
          {primaryMobileNav.map((item) => {
            const Icon = item.icon;
            const active = activeModule === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setMoreSheetOpen(false);
                  setActiveModule(item.id);
                }}
                className={`min-h-[48px] px-1 flex flex-col items-center justify-center gap-1 transition-colors relative ${
                  active ? 'text-cyan-300' : 'text-[#8B9BB4] hover:text-[#CBD5E1]'
                }`}
              >
                {active && (
                  <span
                    className="absolute top-0 inset-x-4 h-0.5 rounded-full bg-cyan-400"
                    aria-hidden="true"
                  />
                )}
                <Icon className="w-5 h-5 shrink-0" />
                <span className="text-[11px] font-medium whitespace-nowrap leading-none">
                  {item.label}
                </span>
                {item.count !== undefined && (
                  <span className="absolute top-1.5 end-2.5 text-[10px] font-mono-tabular font-semibold text-amber-400">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setMoreSheetOpen((v) => !v)}
            className={`min-h-[48px] px-1 flex flex-col items-center justify-center gap-1 transition-colors relative ${
              isSecondaryActive || moreSheetOpen
                ? 'text-cyan-300'
                : 'text-[#8B9BB4] hover:text-[#CBD5E1]'
            }`}
          >
            {isSecondaryActive && (
              <span
                className="absolute top-0 inset-x-4 h-0.5 rounded-full bg-cyan-400"
                aria-hidden="true"
              />
            )}
            <LayoutGrid className="w-5 h-5 shrink-0" />
            <span className="text-[11px] font-medium whitespace-nowrap leading-none">
              {copy.navMore}
            </span>
          </button>
        </div>
      </nav>
    </div>
  );
}
