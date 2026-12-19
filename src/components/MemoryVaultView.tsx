import { useMemo, useState } from 'react';
import { Brain, Plus, Search, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import type { MemoryCategory, MemoryRecord } from '../../server/types.ts';
import type { TranslationCopy } from '../i18n.ts';

interface MemoryVaultViewProps {
  copy: TranslationCopy;
  memories: MemoryRecord[];
  onCreateMemory: (payload: {
    category: MemoryCategory;
    memory_key: string;
    content: string;
    importance: number;
  }) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
}

const CLIENT_SECRET_PATTERN =
  /(\bsk-(?:or-v1-|proj-|live-|test-)?[a-zA-Z0-9_-]{16,}\b|\bAIza[0-9A-Za-z_-]{25,}\b|\bghp_[a-zA-Z0-9]{20,}\b|\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----|(?:password|passcode|api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|openrouter_api_key|service_role)\s*[:=]\s*[^\s]{6,})/i;

export function MemoryVaultView({
  copy,
  memories,
  onCreateMemory,
  onDeleteMemory,
}: MemoryVaultViewProps) {
  const [catFilter, setCatFilter] = useState<'all' | MemoryCategory>('all');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [category, setCategory] = useState<MemoryCategory>('preference');
  const [memoryKey, setMemoryKey] = useState('');
  const [content, setContent] = useState('');
  const [importance, setImportance] = useState(4);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return memories.filter((m) => {
      if (catFilter !== 'all' && m.category !== catFilter) return false;
      if (
        q &&
        !m.memory_key.toLowerCase().includes(q) &&
        !m.content.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [memories, catFilter, search]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!memoryKey.trim() || !content.trim()) return;

    if (CLIENT_SECRET_PATTERN.test(memoryKey) || CLIENT_SECRET_PATTERN.test(content)) {
      setFormError(copy.memorySecurityNote);
      return;
    }

    setSaving(true);
    try {
      await onCreateMemory({
        category,
        memory_key: memoryKey,
        content,
        importance,
      });
      setMemoryKey('');
      setContent('');
      setShowForm(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : copy.memorySecurityNote);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 min-w-0 w-full max-w-full overflow-y-auto overflow-x-hidden px-3 sm:px-6 lg:px-8 py-5 sm:py-6">
      <div className="max-w-5xl mx-auto space-y-6 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-w-0">
          <div className="space-y-1 min-w-0">
            <h1 className="text-xl font-semibold text-[#E6EDF7] flex items-center gap-2">
              <Brain className="w-5 h-5 text-cyan-400 shrink-0" />
              <span>{copy.memoryTitle}</span>
            </h1>
            <p className="text-sm text-[#8B9BB4] break-words">{copy.memorySubtitle}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setShowForm((v) => !v);
            }}
            className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-[#04101A] text-sm font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>{copy.addMemoryBtn}</span>
          </button>
        </div>

        {/* Strict Secret Guard Banner */}
        <div className="rounded-xl bg-[#0F141C] border border-cyan-400/20 px-4 py-2.5 flex items-start sm:items-center gap-2.5 text-xs text-[#9CB0C9] min-w-0">
          <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5 sm:mt-0" />
          <span className="break-words min-w-0">{copy.memorySecurityNote}</span>
        </div>

        {/* Search & Category Segmented Tabs */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0">
          <div className="relative w-full sm:w-72 shrink-0">
            <Search className="w-4 h-4 text-[#64748B] absolute top-1/2 -translate-y-1/2 start-3.5" />
            <input
              type="text"
              dir="auto"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={copy.memorySearchPlaceholder}
              className="w-full min-h-[44px] ps-10 pe-4 rounded-xl bg-[#0F141C] border border-sky-400/15 text-sm text-[#E6EDF7] placeholder-[#64748B] focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div className="w-full sm:flex-1 min-w-0 max-w-full flex flex-wrap items-center gap-1 p-1 bg-[#0F141C] border border-sky-400/15 rounded-xl">
            <button
              type="button"
              onClick={() => setCatFilter('all')}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                catFilter === 'all'
                  ? 'bg-sky-500/20 text-cyan-200'
                  : 'text-[#8B9BB4] hover:text-[#E6EDF7]'
              }`}
            >
              {copy.allFilter}
            </button>
            {(
              ['preference', 'fact', 'project_context', 'contact', 'instruction'] as const
            ).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCatFilter(cat)}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  catFilter === cat
                    ? 'bg-sky-500/20 text-cyan-200'
                    : 'text-[#8B9BB4] hover:text-[#E6EDF7]'
                }`}
              >
                {copy.memoryCategories[cat]}
              </button>
            ))}
          </div>
        </div>

        {showForm && (
          <form
            onSubmit={handleSubmit}
            className="rounded-2xl bg-[#0F141C] border border-cyan-400/30 p-5 space-y-4"
          >
            {formError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                <span>{formError}</span>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                required
                dir="auto"
                value={memoryKey}
                onChange={(e) => setMemoryKey(e.target.value)}
                placeholder={copy.memoryKeyPlaceholder}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7] placeholder-[#64748B]"
              />
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as MemoryCategory)}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
              >
                {(
                  ['preference', 'fact', 'project_context', 'contact', 'instruction'] as const
                ).map((cat) => (
                  <option key={cat} value={cat}>
                    {copy.memoryCategories[cat]}
                  </option>
                ))}
              </select>
              <select
                value={importance}
                onChange={(e) => setImportance(Number(e.target.value))}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-[#080B10] border border-sky-400/20 text-sm text-[#E6EDF7]"
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {copy.importanceLabel}: {n}/5
                  </option>
                ))}
              </select>
            </div>
            <textarea
              rows={3}
              required
              dir="auto"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={copy.memoryContentPlaceholder}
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
                onClick={() => setShowForm(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#161E2B] text-[#9CB0C9] text-sm"
              >
                {copy.cancelBtn}
              </button>
            </div>
          </form>
        )}

        {filtered.length === 0 ? (
          <div className="rounded-2xl bg-[#0F141C] border border-sky-400/10 p-6 text-sm text-[#8B9BB4]">
            {copy.noMemories}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 min-w-0">
            {filtered.map((mem) => (
              <article
                key={mem.id}
                className="rounded-2xl jarvis-card border border-sky-400/15 p-4 flex items-start justify-between gap-3 min-w-0"
              >
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#7C8FA9]">
                    <span className="text-cyan-300">{copy.memoryCategories[mem.category]}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">
                      {copy.importanceLabel} {mem.importance}/5
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold text-[#E6EDF7] bidi-plaintext break-words">
                    {mem.memory_key}
                  </h3>
                  <p className="text-xs text-[#CBD5E1] leading-relaxed bidi-plaintext break-words">
                    {mem.content}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteMemory(mem.id)}
                  aria-label={copy.deleteBtn}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#64748B] hover:text-rose-400 hover:bg-rose-500/10 shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
