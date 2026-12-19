import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  BackupCounts,
  BackupRestoreResult,
  BackupVerificationResult,
  ChatMessageRecord,
  ConversationRecord,
  JarvisBackupPayload,
  MemoryRecord,
  OwnerPreferencesRecord,
  ProjectRecord,
  ScheduledJobRecord,
  TaskRecord,
} from '../types.ts';
import { containsSensitiveSecret, redactSecrets } from '../security/guards.ts';

function computeDataChecksum(data: JarvisBackupPayload['data']): string {
  const canonical = JSON.stringify(data);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export async function buildWorkspaceBackup(
  db: SupabaseClient,
  ownerId: string,
  ownerEmail: string
): Promise<JarvisBackupPayload> {
  const [prefsRes, convRes, msgRes, memRes, projRes, taskRes, jobRes] = await Promise.all([
    db.from('owner_preferences').select('*').eq('owner_id', ownerId).maybeSingle(),
    db.from('conversations').select('*').eq('owner_id', ownerId).order('created_at', { ascending: true }),
    db.from('messages').select('*').eq('owner_id', ownerId).order('created_at', { ascending: true }),
    db.from('memories').select('*').eq('owner_id', ownerId).order('created_at', { ascending: true }),
    db.from('projects').select('*').eq('owner_id', ownerId).order('created_at', { ascending: true }),
    db.from('tasks').select('*').eq('owner_id', ownerId).order('created_at', { ascending: true }),
    db.from('scheduled_jobs').select('*').eq('owner_id', ownerId).order('created_at', { ascending: true }),
  ]);

  const rawMemories = (memRes.data ?? []) as MemoryRecord[];
  const safeMemories = rawMemories.filter(
    (m) =>
      !containsSensitiveSecret(m.memory_key).hasSecret &&
      !containsSensitiveSecret(m.content).hasSecret
  );

  const safeMessages = ((msgRes.data ?? []) as ChatMessageRecord[]).map((m) => ({
    ...m,
    content: redactSecrets(m.content),
  }));

  const data: JarvisBackupPayload['data'] = {
    preferences: (prefsRes.data as OwnerPreferencesRecord | null) ?? null,
    conversations: (convRes.data ?? []) as ConversationRecord[],
    messages: safeMessages,
    memories: safeMemories,
    projects: (projRes.data ?? []) as ProjectRecord[],
    tasks: (taskRes.data ?? []) as TaskRecord[],
    scheduledJobs: (jobRes.data ?? []) as ScheduledJobRecord[],
  };

  const counts: BackupCounts = {
    preferences: data.preferences ? 1 : 0,
    conversations: data.conversations.length,
    messages: data.messages.length,
    memories: data.memories.length,
    projects: data.projects.length,
    tasks: data.tasks.length,
    scheduledJobs: data.scheduledJobs.length,
  };

  return {
    version: 'jarvis_backup_v1',
    exportedAt: new Date().toISOString(),
    ownerEmail,
    includesSecrets: false,
    checksumSha256: computeDataChecksum(data),
    counts,
    data,
  };
}

export function verifyWorkspaceBackup(rawInput: unknown): BackupVerificationResult {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return {
      valid: false,
      checksumValid: false,
      version: null,
      exportedAt: null,
      ownerEmail: null,
      counts: null,
      warnings: [],
      error: 'Backup payload must be a valid JSON object.',
    };
  }

  const obj = rawInput as Partial<JarvisBackupPayload>;
  if (obj.version !== 'jarvis_backup_v1') {
    return {
      valid: false,
      checksumValid: false,
      version: typeof obj.version === 'string' ? obj.version : null,
      exportedAt: null,
      ownerEmail: null,
      counts: null,
      warnings: [],
      error: 'Unsupported backup version. Expected jarvis_backup_v1.',
    };
  }

  if (!obj.data || typeof obj.data !== 'object') {
    return {
      valid: false,
      checksumValid: false,
      version: obj.version,
      exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : null,
      ownerEmail: typeof obj.ownerEmail === 'string' ? obj.ownerEmail : null,
      counts: null,
      warnings: [],
      error: 'Missing data section inside backup payload.',
    };
  }

  const requiredArrays: Array<keyof JarvisBackupPayload['data']> = [
    'conversations',
    'messages',
    'memories',
    'projects',
    'tasks',
    'scheduledJobs',
  ];

  for (const key of requiredArrays) {
    if (!Array.isArray(obj.data[key])) {
      return {
        valid: false,
        checksumValid: false,
        version: obj.version,
        exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : null,
        ownerEmail: typeof obj.ownerEmail === 'string' ? obj.ownerEmail : null,
        counts: null,
        warnings: [],
        error: `Backup data section "${key}" must be an array.`,
      };
    }
  }

  const expectedHash = computeDataChecksum(obj.data);
  const providedHash = typeof obj.checksumSha256 === 'string' ? obj.checksumSha256.trim().toLowerCase() : '';
  const checksumValid = Boolean(providedHash) && providedHash === expectedHash;

  const warnings: string[] = [];
  if (!checksumValid) {
    warnings.push('SHA-256 checksum mismatch: the backup file may have been altered or corrupted.');
  }

  let secretMemoryCount = 0;
  for (const mem of obj.data.memories) {
    if (
      containsSensitiveSecret(String(mem.memory_key ?? '')).hasSecret ||
      containsSensitiveSecret(String(mem.content ?? '')).hasSecret
    ) {
      secretMemoryCount++;
    }
  }
  if (secretMemoryCount > 0) {
    warnings.push(`${secretMemoryCount} memory item(s) resemble secrets/passwords and will be skipped on restore.`);
  }

  const counts: BackupCounts = {
    preferences: obj.data.preferences ? 1 : 0,
    conversations: obj.data.conversations.length,
    messages: obj.data.messages.length,
    memories: obj.data.memories.length,
    projects: obj.data.projects.length,
    tasks: obj.data.tasks.length,
    scheduledJobs: obj.data.scheduledJobs.length,
  };

  return {
    valid: checksumValid,
    checksumValid,
    version: obj.version,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : null,
    ownerEmail: typeof obj.ownerEmail === 'string' ? obj.ownerEmail : null,
    counts,
    warnings,
    error: checksumValid ? null : 'SHA-256 integrity verification failed.',
  };
}

export async function restoreWorkspaceBackup(params: {
  db: SupabaseClient;
  ownerId: string;
  rawBackup: unknown;
  mode: 'merge' | 'replace';
}): Promise<BackupRestoreResult> {
  const { db, ownerId, rawBackup, mode } = params;
  const check = verifyWorkspaceBackup(rawBackup);

  if (!check.valid || !check.checksumValid) {
    throw new Error(check.error ?? 'Backup integrity verification failed.');
  }

  const backup = rawBackup as JarvisBackupPayload;
  const data = backup.data;
  const warnings = [...check.warnings];
  let skippedSecretsCount = 0;

  // In replace mode, clear owner workspace tables safely in FK order before restoring
  if (mode === 'replace') {
    await db.from('messages').delete().eq('owner_id', ownerId);
    await db.from('tasks').delete().eq('owner_id', ownerId);
    await db.from('memories').delete().eq('owner_id', ownerId);
    await db.from('conversations').delete().eq('owner_id', ownerId);
    await db.from('projects').delete().eq('owner_id', ownerId);
    await db.from('scheduled_jobs').delete().eq('owner_id', ownerId);
  }

  let restoredPrefs = 0;
  if (data.preferences) {
    const p = data.preferences;
    const { error } = await db.from('owner_preferences').upsert({
      owner_id: ownerId,
      language: p.language === 'en' ? 'en' : 'ar',
      assistant_name: String(p.assistant_name ?? 'J.A.R.V.I.S.').slice(0, 60),
      response_style: String(p.response_style ?? 'concise_executive').slice(0, 60),
      timezone: String(p.timezone ?? 'Asia/Riyadh').slice(0, 64),
      updated_at: new Date().toISOString(),
    });
    if (!error) restoredPrefs = 1;
  }

  let restoredConversations = 0;
  if (data.conversations.length > 0) {
    const rows = data.conversations.map((c) => ({
      id: c.id,
      owner_id: ownerId,
      title: String(c.title ?? 'Restored Thread').slice(0, 140),
      language: c.language === 'en' ? 'en' : 'ar',
      created_at: c.created_at,
      updated_at: c.updated_at,
    }));
    const { error } = await db.from('conversations').upsert(rows, { onConflict: 'id' });
    if (!error) restoredConversations = rows.length;
    else warnings.push(`Conversations restore notice: ${error.message}`);
  }

  let restoredMessages = 0;
  if (data.messages.length > 0) {
    const rows = data.messages.map((m) => ({
      id: m.id,
      owner_id: ownerId,
      conversation_id: m.conversation_id,
      role: m.role === 'assistant' || m.role === 'system' ? m.role : 'user',
      content: redactSecrets(String(m.content ?? '')),
      sources: Array.isArray(m.sources) ? m.sources : [],
      tool_events: Array.isArray(m.tool_events) ? m.tool_events : [],
      created_at: m.created_at,
    }));
    const { error } = await db.from('messages').upsert(rows, { onConflict: 'id' });
    if (!error) restoredMessages = rows.length;
    else warnings.push(`Messages restore notice: ${error.message}`);
  }

  let restoredProjects = 0;
  if (data.projects.length > 0) {
    const rows = data.projects.map((p) => ({
      id: p.id,
      owner_id: ownerId,
      name: String(p.name ?? 'Project').slice(0, 140),
      description: String(p.description ?? '').slice(0, 2000),
      status:
        p.status === 'paused' || p.status === 'completed' || p.status === 'archived'
          ? p.status
          : 'active',
      priority:
        p.priority === 'low' || p.priority === 'high' || p.priority === 'critical'
          ? p.priority
          : 'medium',
      created_at: p.created_at,
      updated_at: p.updated_at,
    }));
    const { error } = await db.from('projects').upsert(rows, { onConflict: 'id' });
    if (!error) restoredProjects = rows.length;
    else warnings.push(`Projects restore notice: ${error.message}`);
  }

  let restoredTasks = 0;
  if (data.tasks.length > 0) {
    const rows = data.tasks.map((t) => ({
      id: t.id,
      owner_id: ownerId,
      project_id: t.project_id ?? null,
      title: String(t.title ?? 'Task').slice(0, 200),
      notes: String(t.notes ?? '').slice(0, 2000),
      status:
        t.status === 'in_progress' ||
        t.status === 'awaiting_approval' ||
        t.status === 'completed' ||
        t.status === 'failed' ||
        t.status === 'cancelled'
          ? t.status
          : 'pending',
      priority:
        t.priority === 'low' || pIsValidPriority(t.priority) ? t.priority : 'medium',
      due_at: t.due_at ?? null,
      origin: t.origin === 'autonomous' ? 'autonomous' : 'manual',
      created_at: t.created_at,
      updated_at: t.updated_at,
    }));
    const { error } = await db.from('tasks').upsert(rows, { onConflict: 'id' });
    if (!error) restoredTasks = rows.length;
    else warnings.push(`Tasks restore notice: ${error.message}`);
  }

  let restoredMemories = 0;
  if (data.memories.length > 0) {
    const safeRows = [];
    for (const m of data.memories) {
      if (
        containsSensitiveSecret(String(m.memory_key ?? '')).hasSecret ||
        containsSensitiveSecret(String(m.content ?? '')).hasSecret
      ) {
        skippedSecretsCount++;
        continue;
      }
      safeRows.push({
        id: m.id,
        owner_id: ownerId,
        category:
          m.category === 'preference' ||
          m.category === 'project_context' ||
          m.category === 'contact' ||
          m.category === 'instruction'
            ? m.category
            : 'fact',
        memory_key: String(m.memory_key ?? '').slice(0, 120),
        content: String(m.content ?? '').slice(0, 2000),
        importance:
          typeof m.importance === 'number' && m.importance >= 1 && m.importance <= 5
            ? Math.round(m.importance)
            : 3,
        active: typeof m.active === 'boolean' ? m.active : true,
        source_conversation_id: m.source_conversation_id ?? null,
        created_at: m.created_at,
        updated_at: m.updated_at,
      });
    }
    if (safeRows.length > 0) {
      const { error } = await db.from('memories').upsert(safeRows, { onConflict: 'id' });
      if (!error) restoredMemories = safeRows.length;
      else warnings.push(`Memories restore notice: ${error.message}`);
    }
  }

  let restoredJobs = 0;
  if (data.scheduledJobs.length > 0) {
    const rows = data.scheduledJobs.map((j) => ({
      id: j.id,
      owner_id: ownerId,
      name: String(j.name ?? 'Job').slice(0, 120),
      cron_expression: String(j.cron_expression ?? '0 8 * * *').slice(0, 64),
      prompt_instruction: String(j.prompt_instruction ?? '').slice(0, 1500),
      risk_tier: j.risk_tier === 'approval_required' ? 'approval_required' : 'low_risk',
      enabled: Boolean(j.enabled),
      last_run_at: j.last_run_at ?? null,
      next_run_at: j.next_run_at ?? null,
      last_status: j.last_status ?? null,
      created_at: j.created_at,
    }));
    const { error } = await db.from('scheduled_jobs').upsert(rows, { onConflict: 'id' });
    if (!error) restoredJobs = rows.length;
    else warnings.push(`Scheduled jobs restore notice: ${error.message}`);
  }

  return {
    ok: true,
    mode,
    restoredCounts: {
      preferences: restoredPrefs,
      conversations: restoredConversations,
      messages: restoredMessages,
      memories: restoredMemories,
      projects: restoredProjects,
      tasks: restoredTasks,
      scheduledJobs: restoredJobs,
    },
    skippedSecretsCount,
    warnings,
  };
}

function pIsValidPriority(val: unknown): val is 'low' | 'medium' | 'high' | 'critical' {
  return val === 'low' || val === 'medium' || val === 'high' || val === 'critical';
}
