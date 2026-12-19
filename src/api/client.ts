import type {
  AiTaskType,
  ApiIntegrationsOverview,
  AppLanguage,
  BackupRestoreResult,
  BackupVerificationResult,
  CallSessionRecord,
  ChatMessageRecord,
  ConversationRecord,
  ExecutionLogRecord,
  GoldMarginConfig,
  GoldMonitorSnapshot,
  GoldMonitoringStatusReport,
  IntegrationConnectionStatus,
  IntegrationStorageSource,
  JarvisBackupPayload,
  MemoryRecord,
  OwnerPreferencesRecord,
  ProjectRecord,
  ScheduledJobRecord,
  SystemAiConfig,
  SystemHealthStatus,
  TaskRecord,
  ToolApprovalRecord,
  ToolEventSummary,
  ToolRegistryItem,
  TwelveDataUsageReport,
  WorkspaceUsageSummary,
} from '../../server/types.ts';

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const maxRetries = 2;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers,
        credentials: 'include',
      });

      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const errMsg = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
        throw new Error(errMsg);
      }
      return data as T;
    } catch (err) {
      lastError = err;
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      const isNetworkError =
        msg.includes('failed to fetch') ||
        msg.includes('network') ||
        msg.includes('load failed') ||
        err instanceof TypeError;

      if (attempt < maxRetries && isNetworkError) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
        continue;
      }
      throw err;
    }
  }

  throw lastError;
}

export const api = {
  getHealth: () => apiFetch<SystemHealthStatus>('/api/health'),
  getSetupSchema: () => apiFetch<{ sql: string }>('/api/setup/schema'),

  getSession: () =>
    apiFetch<{
      authenticated: boolean;
      configured: boolean;
      missingEnvVars?: string[];
      user?: { id: string; email: string };
      preferences?: OwnerPreferencesRecord;
      supabaseUrl?: string;
      supabaseAnonKey?: string;
      supabaseSession?: { access_token: string; refresh_token: string };
      error?: string;
    }>('/api/auth/session'),

  signIn: (email: string, password: string) =>
    apiFetch<{
      authenticated: boolean;
      user: { id: string; email: string };
      preferences: OwnerPreferencesRecord;
      supabaseUrl?: string;
      supabaseAnonKey?: string;
      supabaseSession?: { access_token: string; refresh_token: string };
    }>('/api/auth/signin', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  signUp: (email: string, password: string) =>
    apiFetch<{
      authenticated: boolean;
      emailConfirmationRequired?: boolean;
      message?: string;
      user?: { id: string; email: string };
      preferences?: OwnerPreferencesRecord;
      supabaseUrl?: string;
      supabaseAnonKey?: string;
      supabaseSession?: { access_token: string; refresh_token: string };
    }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  signOut: () => apiFetch<{ ok: boolean }>('/api/auth/signout', { method: 'POST' }),

  updatePreferences: (payload: Partial<OwnerPreferencesRecord>) =>
    apiFetch<{ preferences: OwnerPreferencesRecord }>('/api/workspace/preferences', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getConversations: () =>
    apiFetch<{ conversations: ConversationRecord[] }>('/api/workspace/conversations'),

  createConversation: (title: string, language: AppLanguage) =>
    apiFetch<{ conversation: ConversationRecord }>('/api/workspace/conversations', {
      method: 'POST',
      body: JSON.stringify({ title, language }),
    }),

  deleteConversation: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/workspace/conversations/${id}`, { method: 'DELETE' }),

  getMessages: (conversationId: string) =>
    apiFetch<{ messages: ChatMessageRecord[] }>(`/api/workspace/conversations/${conversationId}/messages`),

  getProjects: () => apiFetch<{ projects: ProjectRecord[] }>('/api/workspace/projects'),

  createProject: (payload: { name: string; description: string; priority: string }) =>
    apiFetch<{ project: ProjectRecord }>('/api/workspace/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateProject: (id: string, payload: Partial<ProjectRecord>) =>
    apiFetch<{ project: ProjectRecord }>(`/api/workspace/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteProject: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/workspace/projects/${id}`, { method: 'DELETE' }),

  getTasks: () => apiFetch<{ tasks: TaskRecord[] }>('/api/workspace/tasks'),

  createTask: (payload: { title: string; notes?: string; priority: string; project_id?: string | null }) =>
    apiFetch<{ task: TaskRecord }>('/api/workspace/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTask: (id: string, payload: Partial<TaskRecord>) =>
    apiFetch<{ task: TaskRecord }>(`/api/workspace/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteTask: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/workspace/tasks/${id}`, { method: 'DELETE' }),

  getMemories: () => apiFetch<{ memories: MemoryRecord[] }>('/api/workspace/memories'),

  createMemory: (payload: {
    category: string;
    memory_key: string;
    content: string;
    importance: number;
  }) =>
    apiFetch<{ memory: MemoryRecord }>('/api/workspace/memories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteMemory: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/workspace/memories/${id}`, { method: 'DELETE' }),

  getApprovals: () => apiFetch<{ approvals: ToolApprovalRecord[] }>('/api/workspace/approvals'),

  resolveApproval: (id: string, decision: 'approve' | 'reject') =>
    apiFetch<{ approval: ToolApprovalRecord }>(`/api/workspace/approvals/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),

  getLogs: () => apiFetch<{ logs: ExecutionLogRecord[] }>('/api/workspace/logs'),

  getUsageSummary: () => apiFetch<{ usage: WorkspaceUsageSummary }>('/api/workspace/usage-summary'),

  triggerHealthCheck: () =>
    apiFetch<{ ok: boolean; telegramSent: boolean }>('/api/workspace/cron/trigger-health', {
      method: 'POST',
    }),

  getGoldMonitorSnapshot: () =>
    apiFetch<{ snapshot: GoldMonitorSnapshot | null }>('/api/workspace/monitors/gold'),

  getGoldMonitorStatus: () =>
    apiFetch<{ status: GoldMonitoringStatusReport }>('/api/workspace/monitors/gold/status'),

  runGoldMonitorCheck: (notifyTelegram = false) =>
    apiFetch<{ snapshot: GoldMonitorSnapshot; breakouts: Array<{ direction: string; level: number }> }>(
      '/api/workspace/monitors/gold/check',
      {
        method: 'POST',
        body: JSON.stringify({ notifyTelegram }),
      }
    ),

  updateGoldMarginConfig: (payload: GoldMarginConfig) =>
    apiFetch<{ ok: boolean; goldMarginConfig: GoldMarginConfig }>('/api/workspace/monitors/gold/config', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  triggerGoldDailyReport: (isTest = false) =>
    apiFetch<{
      ok: boolean;
      skippedDuplicate: boolean;
      telegramSent: boolean;
      messageId?: number;
      dateKeyKsa: string;
      reportText: string;
      error?: string;
    }>('/api/workspace/monitors/gold/daily-report', {
      method: 'POST',
      body: JSON.stringify({ isTest }),
    }),

  getIntegrations: () =>
    apiFetch<ApiIntegrationsOverview>('/api/workspace/integrations'),

  saveIntegrationSecret: (payload: { envVarName: string; apiKey: string }) =>
    apiFetch<{
      ok: boolean;
      maskedKey: string;
      storageSource: IntegrationStorageSource;
      overview: ApiIntegrationsOverview;
    }>('/api/workspace/integrations/secrets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  clearIntegrationSecret: (envVarName: string) =>
    apiFetch<{ ok: boolean; overview: ApiIntegrationsOverview }>(
      `/api/workspace/integrations/secrets/${encodeURIComponent(envVarName)}`,
      { method: 'DELETE' }
    ),

  testIntegrationConnection: (payload: {
    providerId: string;
    candidateKey?: string;
    language?: AppLanguage;
  }) =>
    apiFetch<{
      connected: boolean;
      status?: IntegrationConnectionStatus;
      statusCode?: number;
      storageSource?: IntegrationStorageSource;
      edgeFunctionReady?: boolean;
      edgeFunctionUrl?: string;
      endpointUrl?: string;
      model?: string | null;
      replyPreview?: string | null;
      usage?: TwelveDataUsageReport | null;
      error: string | null;
      overview: ApiIntegrationsOverview;
    }>('/api/workspace/integrations/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getAiConfig: () => apiFetch<{ aiConfig: SystemAiConfig }>('/api/workspace/ai-config'),

  updateAiConfig: (payload: { preferredModel: string | null }) =>
    apiFetch<{ ok: boolean; aiConfig: SystemAiConfig }>('/api/workspace/ai-config', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  exportBackup: () => apiFetch<{ backup: JarvisBackupPayload }>('/api/workspace/backups/export'),

  verifyBackup: (backup: unknown) =>
    apiFetch<{ verification: BackupVerificationResult }>('/api/workspace/backups/verify', {
      method: 'POST',
      body: JSON.stringify({ backup }),
    }),

  restoreBackup: (backup: unknown, mode: 'merge' | 'replace') =>
    apiFetch<{ restore: BackupRestoreResult }>('/api/workspace/backups/restore', {
      method: 'POST',
      body: JSON.stringify({ backup, mode }),
    }),

  getCalls: () =>
    apiFetch<{
      calls: CallSessionRecord[];
      architecture: {
        stage: number;
        liveTelephonyEnabled: boolean;
        providerMode: string;
        sipWebhookConfigured: boolean;
        saudiE164Compatible: boolean;
        supportedPrefixExample: string;
        endpoints: string[];
      };
    }>('/api/telephony/calls'),

  getScheduledJobs: () => apiFetch<{ jobs: ScheduledJobRecord[] }>('/api/workspace/scheduled-jobs'),

  createScheduledJob: (payload: {
    name: string;
    cron_expression: string;
    prompt_instruction: string;
    risk_tier?: 'low_risk' | 'approval_required';
    enabled?: boolean;
  }) =>
    apiFetch<{ job: ScheduledJobRecord }>('/api/workspace/scheduled-jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateScheduledJob: (
    id: string,
    payload: Partial<Pick<ScheduledJobRecord, 'name' | 'cron_expression' | 'prompt_instruction' | 'risk_tier' | 'enabled'>>
  ) =>
    apiFetch<{ job: ScheduledJobRecord }>(`/api/workspace/scheduled-jobs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  runScheduledJobNow: (id: string) =>
    apiFetch<{ ok: boolean; outcome: { outcome: string } }>(`/api/workspace/scheduled-jobs/${id}/run`, {
      method: 'POST',
    }),

  deleteScheduledJob: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/workspace/scheduled-jobs/${id}`, { method: 'DELETE' }),

  getToolRegistry: () =>
    apiFetch<{ tools: ToolRegistryItem[] }>('/api/workspace/tools'),

  testTool: (name: string, payload?: Record<string, unknown>) =>
    apiFetch<{
      ok: boolean;
      toolName: string;
      status: string;
      durationMs: number;
      summary?: string;
      result: Record<string, unknown>;
      error?: string;
    }>(`/api/workspace/tools/${encodeURIComponent(name)}/test`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  executeDatabaseTool: (name: string, args: Record<string, unknown>) =>
    apiFetch<{
      ok: boolean;
      result: Record<string, unknown>;
      summary: string;
      status: string;
      error?: string;
    }>('/api/workspace/tools/execute', {
      method: 'POST',
      body: JSON.stringify({ toolName: name, args }),
    }),

  runAutonomousTests: (testNumber?: number) =>
    apiFetch<{
      ok: boolean;
      total: number;
      passed: number;
      failed: number;
      results: Array<{
        testNumber: number;
        testId: string;
        title: string;
        titleAr: string;
        status: 'passed' | 'failed' | 'running' | 'skipped';
        toolUsed: string;
        durationMs: number;
        outputSummary: string;
        details?: Record<string, unknown>;
        error?: string;
      }>;
    }>('/api/workspace/autonomous-tests/run', {
      method: 'POST',
      body: JSON.stringify({ testNumber }),
    }),

  async sendCommandStream(
    payload: {
      conversationId?: string;
      message: string;
      language: AppLanguage;
      task?: AiTaskType;
      imageDataUrl?: string | null;
      model?: string | null;
    },
    handlers: {
      onConversation?: (conv: ConversationRecord) => void;
      onUserMessage?: (msg: ChatMessageRecord) => void;
      onStatus?: (status: 'thinking' | 'researching' | 'executing' | 'awaiting_approval') => void;
      onToolEvent?: (ev: ToolEventSummary) => void;
      onDone?: (data: {
        conversationId: string;
        message: ChatMessageRecord;
        createdApprovals: ToolApprovalRecord[];
      }) => void;
      onError?: (err: string) => void;
    }
  ): Promise<void> {
    const res = await fetch('/api/agent/command', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'include',
      body: JSON.stringify(payload),
    });

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => 'Command failed.');
      handlers.onError?.(text);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        const lines = block.split('\n');
        let eventType = 'message';
        let dataLine = '';
        for (const line of lines) {
          if (line.startsWith('event:')) {
            eventType = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLine += line.slice(5).trim();
          }
        }
        if (!dataLine) continue;
        try {
          const parsed = JSON.parse(dataLine) as Record<string, unknown>;
          if (eventType === 'conversation' && parsed.conversation) {
            handlers.onConversation?.(parsed.conversation as ConversationRecord);
          } else if (eventType === 'user_message' && parsed.message) {
            handlers.onUserMessage?.(parsed.message as ChatMessageRecord);
          } else if (eventType === 'status' && typeof parsed.status === 'string') {
            handlers.onStatus?.(
              parsed.status as 'thinking' | 'researching' | 'executing' | 'awaiting_approval'
            );
          } else if (eventType === 'tool_event' && parsed.toolEvent) {
            handlers.onToolEvent?.(parsed.toolEvent as ToolEventSummary);
          } else if (eventType === 'done') {
            handlers.onDone?.(
              parsed as unknown as {
                conversationId: string;
                message: ChatMessageRecord;
                createdApprovals: ToolApprovalRecord[];
              }
            );
          } else if (eventType === 'error' && typeof parsed.error === 'string') {
            handlers.onError?.(parsed.error);
          }
        } catch {
          // Ignore malformed chunk
        }
      }
    }
  },
};
