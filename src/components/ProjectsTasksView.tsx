import { useMemo, useState } from 'react';
import { AlertTriangle, Check, FolderKanban, Plus, Search, Trash2 } from 'lucide-react';
import type { ProjectRecord, TaskRecord, TaskStatus } from '../../server/types.ts';
import type { TranslationCopy } from '../i18n.ts';

interface ProjectsTasksViewProps {
  copy: TranslationCopy;
  projects: ProjectRecord[];
  tasks: TaskRecord[];
  onCreateProject: (payload: { name: string; description: string; priority: string }) => Promise<void>;
  onDeleteProject: (id: string) => Promise<void>;
  onCreateTask: (payload: { title: string; notes: string; priority: string; project_id: string | null }) => Promise<void>;
  onUpdateTaskStatus: (id: string, status: TaskStatus) => Promise<void>;
  onDeleteTask: (id: string) => Promise<void>;
}

export function ProjectsTasksView({
  copy,
  projects,
  tasks,
  onCreateProject,
  onDeleteProject,
  onCreateTask,
  onUpdateTaskStatus,
  onDeleteTask,
}: ProjectsTasksViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'in_progress' | 'completed' | 'failed'>('all');
  const [showProjectForm, setShowProjectForm] = useState(false);
  const [showTaskForm, setShowTaskForm] = useState(false);

  const [projName, setProjName] = useState('');
  const [projDesc, setProjDesc] = useState('');
  const [projPri, setProjPri] = useState<'low' | 'medium' | 'high' | 'critical'>('medium');

  const [taskTitle, setTaskTitle] = useState('');
  const [taskNotes, setTaskNotes] = useState('');
  const [taskPri, setTaskPri] = useState<'low' | 'medium' | 'high' | 'critical'>('medium');
  const [taskProjectId, setTaskProjectId] = useState<string>('');
  const [saving, setSaving] = useState(false);

  const projectMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.name);
    return map;
  }, [projects]);

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) => p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q)
    );
  }, [projects, search]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (q && !t.title.toLowerCase().includes(q) && !t.notes.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [tasks, statusFilter, search]);

  const handleProjectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projName.trim()) return;
    setSaving(true);
    try {
      await onCreateProject({ name: projName, description: projDesc, priority: projPri });
      setProjName('');
      setProjDesc('');
      setShowProjectForm(false);
    } finally {
      setSaving(false);
    }
  };

  const handleTaskSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    setSaving(true);
    try {
      await onCreateTask({
        title: taskTitle,
        notes: taskNotes,
        priority: taskPri,
        project_id: taskProjectId || null,
      });
      setTaskTitle('');
      setTaskNotes('');
      setShowTaskForm(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 min-w-0 w-full max-w-full overflow-y-auto overflow-x-hidden px-3 sm:px-6 lg:px-8 py-5 sm:py-6">
      <div className="max-w-5xl mx-auto space-y-8 min-w-0">
        {/* Search & Action Toolbar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
          <div className="relative flex-1 sm:max-w-md min-w-0 w-full">
            <Search className="w-4 h-4 text-[#64748B] absolute top-1/2 -translate-y-1/2 start-3.5" />
            <input
              type="text"
              dir="auto"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={copy.searchPlaceholder}
              className="w-full min-h-[44px] ps-10 pe-4 rounded-xl bg-[#0F141C] border border-sky-400/15 text-sm text-[#E6EDF7] placeholder-[#64748B] focus:outline-none focus:border-cyan-400"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowProjectForm((v) => !v)}
              className="flex-1 sm:flex-initial min-h-[44px] px-4 py-2 rounded-xl bg-[#121822] border border-sky-400/20 text-sm text-[#E6EDF7] flex items-center justify-center gap-1.5 hover:border-cyan-400/40 whitespace-nowrap"
            >
              <Plus className="w-4 h-4 text-cyan-400 shrink-0" />
              <span>{copy.newProjectBtn}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowTaskForm((v) => !v)}
              className="flex-1 sm:flex-initial min-h-[44px] px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-[#04101A] text-sm font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>{copy.newTaskBtn}</span>
            </button>
          </div>
        </div>

        {/* Create Project Form */}
        {showProjectForm && (
          <form
            onSubmit={handleProjectSubmit}
            className="rounded-2xl bg-[#0F141C] border border-cyan-400/30 p-5 space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                required
                dir="auto"
                value={projName}
                onChange={(e) => setProjName(e.target.value)}
                placeholder={copy.projectNamePlaceholder}
                className="sm:col-span-2 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7] placeholder-[#64748B]"
              />
              <select
                value={projPri}
                onChange={(e) => setProjPri(e.target.value as 'low' | 'medium' | 'high' | 'critical')}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
              >
                {(['low', 'medium', 'high', 'critical'] as const).map((p) => (
                  <option key={p} value={p}>
                    {copy.priorityLabels[p]}
                  </option>
                ))}
              </select>
            </div>
            <textarea
              rows={2}
              dir="auto"
              value={projDesc}
              onChange={(e) => setProjDesc(e.target.value)}
              placeholder={copy.projectDescPlaceholder}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7] placeholder-[#64748B]"
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={saving}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-sky-500 text-[#04101A] text-sm font-semibold"
              >
                {copy.createBtn}
              </button>
              <button
                type="button"
                onClick={() => setShowProjectForm(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#161E2B] text-[#9CB0C9] text-sm"
              >
                {copy.cancelBtn}
              </button>
            </div>
          </form>
        )}

        {/* Create Task Form */}
        {showTaskForm && (
          <form
            onSubmit={handleTaskSubmit}
            className="rounded-2xl bg-[#0F141C] border border-cyan-400/30 p-5 space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <input
                type="text"
                required
                dir="auto"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder={copy.taskTitlePlaceholder}
                className="sm:col-span-2 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7] placeholder-[#64748B]"
              />
              <select
                value={taskProjectId}
                onChange={(e) => setTaskProjectId(e.target.value)}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
              >
                <option value="">—</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                value={taskPri}
                onChange={(e) => setTaskPri(e.target.value as 'low' | 'medium' | 'high' | 'critical')}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
              >
                {(['low', 'medium', 'high', 'critical'] as const).map((p) => (
                  <option key={p} value={p}>
                    {copy.priorityLabels[p]}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="text"
              dir="auto"
              value={taskNotes}
              onChange={(e) => setTaskNotes(e.target.value)}
              placeholder={copy.taskNotesPlaceholder}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7] placeholder-[#64748B]"
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={saving}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-sky-500 text-[#04101A] text-sm font-semibold"
              >
                {copy.createBtn}
              </button>
              <button
                type="button"
                onClick={() => setShowTaskForm(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#161E2B] text-[#9CB0C9] text-sm"
              >
                {copy.cancelBtn}
              </button>
            </div>
          </form>
        )}

        {/* Projects Section */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#E6EDF7] flex items-center gap-2">
              <FolderKanban className="w-4 h-4 text-cyan-400" />
              <span>{copy.projectsTitle}</span>
              <span className="font-mono-tabular text-xs text-[#64748B]">
                {filteredProjects.length}
              </span>
            </h2>
          </div>

          {filteredProjects.length === 0 ? (
            <div className="rounded-2xl bg-[#0F141C] border border-sky-400/10 p-6 text-sm text-[#8B9BB4]">
              {copy.noProjects}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 min-w-0">
              {filteredProjects.map((project) => (
                <div
                  key={project.id}
                  className="rounded-2xl jarvis-card border border-sky-400/15 p-4 flex items-start justify-between gap-3 min-w-0"
                >
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <h3 className="text-sm font-semibold text-[#E6EDF7] bidi-plaintext truncate">
                      {project.name}
                    </h3>
                    {project.description && (
                      <p className="text-xs text-[#9CB0C9] leading-relaxed bidi-plaintext line-clamp-2 break-words">
                        {project.description}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#7C8FA9]">
                      <span>{copy.priorityLabels[project.priority]}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">
                        {new Date(project.created_at).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDeleteProject(project.id)}
                    aria-label={copy.deleteBtn}
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center text-[#64748B] hover:text-rose-400 transition-colors shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Tasks Section */}
        <section className="space-y-4 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
            <h2 className="text-base font-semibold text-[#E6EDF7]">
              {copy.tasksTitle}{' '}
              <span className="font-mono-tabular text-xs text-[#64748B] ms-1">
                {filteredTasks.length}
              </span>
            </h2>

            <div className="w-full sm:w-auto max-w-full min-w-0 flex flex-wrap items-center gap-1 p-1 bg-[#0F141C] border border-sky-400/15 rounded-xl">
              {(
                [
                  { id: 'all', label: copy.allFilter },
                  { id: 'pending', label: copy.pendingFilter },
                  { id: 'in_progress', label: copy.inProgressFilter },
                  { id: 'completed', label: copy.completedFilter },
                  { id: 'failed', label: copy.failedFilter },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    statusFilter === tab.id
                      ? 'bg-sky-500/20 text-cyan-200'
                      : 'text-[#8B9BB4] hover:text-[#E6EDF7]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredTasks.length === 0 ? (
            <div className="rounded-2xl bg-[#0F141C] border border-sky-400/10 p-6 text-sm text-[#8B9BB4]">
              {copy.noTasks}
            </div>
          ) : (
            <div className="rounded-2xl jarvis-card border border-sky-400/15 divide-y divide-sky-400/10 min-w-0 overflow-hidden">
              {filteredTasks.map((task) => {
                const isDone = task.status === 'completed';
                const isFailed = task.status === 'failed';
                const linkedProj = task.project_id ? projectMap.get(task.project_id) : null;
                return (
                  <div
                    key={task.id}
                    className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0"
                  >
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateTaskStatus(task.id, isDone ? 'pending' : 'completed')
                        }
                        aria-label={task.title}
                        className={`mt-0.5 min-w-[28px] min-h-[28px] w-7 h-7 rounded-lg border flex items-center justify-center transition-colors shrink-0 ${
                          isDone
                            ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                            : isFailed
                              ? 'bg-rose-500/15 border-rose-400/60 text-rose-400'
                              : 'bg-[#080B10] border-sky-400/25 hover:border-cyan-400'
                        }`}
                      >
                        {isDone ? (
                          <Check className="w-4 h-4" />
                        ) : isFailed ? (
                          <AlertTriangle className="w-4 h-4" />
                        ) : null}
                      </button>

                      <div className="space-y-1 min-w-0 flex-1">
                        <div
                          className={`text-sm font-medium bidi-plaintext break-words ${
                            isDone
                              ? 'line-through text-[#64748B]'
                              : isFailed
                                ? 'text-rose-200'
                                : 'text-[#E6EDF7]'
                          }`}
                        >
                          {task.title}
                        </div>
                        {task.notes && (
                          <p className="text-xs text-[#8B9BB4] bidi-plaintext break-words">
                            {task.notes}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#7C8FA9]">
                          <span
                            className={
                              isFailed
                                ? 'text-rose-400 font-medium'
                                : task.status === 'in_progress'
                                  ? 'text-cyan-300 font-medium'
                                  : isDone
                                    ? 'text-emerald-400'
                                    : ''
                            }
                          >
                            {copy.taskStatusLabels[task.status]}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{copy.priorityLabels[task.priority]}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {task.origin === 'autonomous' ? copy.autonomousTag : copy.manualTag}
                          </span>
                          {linkedProj && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-cyan-300 break-words">{linkedProj}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-end sm:justify-start gap-2 ps-10 sm:ps-0 shrink-0">
                      <select
                        value={task.status}
                        onChange={(e) => onUpdateTaskStatus(task.id, e.target.value as TaskStatus)}
                        className="min-h-[38px] px-2.5 py-1 rounded-xl bg-[#080B10] border border-sky-400/15 text-xs text-[#CBD5E1]"
                      >
                        {(['pending', 'in_progress', 'completed', 'failed', 'cancelled'] as const).map((s) => (
                          <option key={s} value={s}>
                            {copy.taskStatusLabels[s]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => onDeleteTask(task.id)}
                        aria-label={copy.deleteBtn}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#64748B] hover:text-rose-400 hover:bg-rose-500/10 shrink-0"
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
      </div>
    </div>
  );
}
