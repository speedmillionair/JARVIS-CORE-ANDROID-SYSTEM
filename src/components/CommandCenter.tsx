import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  History,
  ImagePlus,
  MessageSquare,
  Mic,
  Plus,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AiTaskType,
  AppLanguage,
  AssistantRuntimeStatus,
  ChatMessageRecord,
  ConversationRecord,
  ToolApprovalRecord,
  ToolEventSummary,
} from '../../server/types.ts';
import type { TranslationCopy } from '../i18n.ts';
import { copyTextSafely } from '../lib/clipboard.ts';
import { JarvisOrb } from './JarvisOrb.tsx';
import { MessageContent } from './MessageContent.tsx';

interface CommandCenterProps {
  language: AppLanguage;
  copy: TranslationCopy;
  preferredModel?: string | null;
  conversations: ConversationRecord[];
  activeConversationId: string | null;
  messages: ChatMessageRecord[];
  pendingApprovals: ToolApprovalRecord[];
  runtimeStatus: AssistantRuntimeStatus;
  liveToolEvents: ToolEventSummary[];
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onDeleteConversation: (id: string) => void;
  onSendCommand: (message: string, task: AiTaskType, imageDataUrl?: string | null) => Promise<void>;
  onResolveApproval: (id: string, decision: 'approve' | 'reject') => Promise<void>;
}

const ALLOWED_VISION_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_VISION_BYTES = 4 * 1024 * 1024;

export function CommandCenter({
  language,
  copy,
  preferredModel,
  conversations,
  activeConversationId,
  messages,
  pendingApprovals,
  runtimeStatus,
  liveToolEvents,
  onSelectConversation,
  onNewConversation,
  onDeleteConversation,
  onSendCommand,
  onResolveApproval,
}: CommandCenterProps) {
  const [draft, setDraft] = useState('');
  const [selectedTask, setSelectedTask] = useState<AiTaskType>('chat');
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [attachedImageName, setAttachedImageName] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [voiceNoticeOpen, setVoiceNoticeOpen] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleCopyMessage = async (msgId: string, content: string) => {
    const copied = await copyTextSafely(content);
    if (copied) {
      setCopiedMsgId(msgId);
      setTimeout(() => {
        setCopiedMsgId((curr) => (curr === msgId ? null : curr));
      }, 2000);
    }
  };

  const isBusy =
    runtimeStatus === 'thinking' ||
    runtimeStatus === 'researching' ||
    runtimeStatus === 'executing';

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, liveToolEvents.length, pendingApprovals.length]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [draft]);

  const handleImageFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setImageError(null);
    const file = e.target.files?.[0];
    if (!file) return;

    if (!ALLOWED_VISION_MIME.has(file.type)) {
      setImageError(
        language === 'ar'
          ? 'صيغة الصورة غير مدعومة. استخدم PNG أو JPEG أو WebP أو GIF.'
          : 'Unsupported image format. Please use PNG, JPEG, WebP, or GIF.'
      );
      e.target.value = '';
      return;
    }

    if (file.size > MAX_VISION_BYTES) {
      setImageError(
        language === 'ar'
          ? 'حجم الصورة يتجاوز الحد الأقصى (4 ميجابايت).'
          : 'Image exceeds the 4MB maximum size limit.'
      );
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAttachedImage(reader.result);
        setAttachedImageName(file.name);
        setSelectedTask('vision');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    const imageToSend = selectedTask === 'vision' ? attachedImage : null;
    const finalMessage =
      trimmed ||
      (imageToSend
        ? language === 'ar'
          ? 'حلل هذه الصورة المرفقة بدقة'
          : 'Analyze this attached image'
        : '');
    if (!finalMessage || isBusy) return;

    setDraft('');
    setAttachedImage(null);
    setAttachedImageName(null);
    setImageError(null);
    await onSendCommand(finalMessage, selectedTask, imageToSend);
  };

  const handleResolve = async (id: string, decision: 'approve' | 'reject') => {
    setResolvingId(id);
    try {
      await onResolveApproval(id, decision);
    } finally {
      setResolvingId(null);
    }
  };

  const SendIcon = language === 'ar' ? ArrowLeft : ArrowRight;

  return (
    <div className="flex-1 flex min-h-0 min-w-0 w-full max-w-full relative overflow-hidden">
      {/* Desktop Conversation Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-e border-sky-400/15 bg-[#0B0F16]">
        <div className="p-3 border-b border-sky-400/10 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#8B9BB4] truncate">
            {copy.threadsTitle}
          </span>
          <button
            type="button"
            onClick={onNewConversation}
            className="min-h-[36px] px-3 py-1.5 rounded-lg bg-sky-500/15 border border-cyan-400/25 text-cyan-300 text-xs font-medium flex items-center gap-1.5 hover:bg-sky-500/25 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span>{copy.newThread}</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {conversations.length === 0 ? (
            <p className="text-xs text-[#64748B] px-3 py-4">{copy.emptyThreads}</p>
          ) : (
            conversations.map((conv) => {
              const active = conv.id === activeConversationId;
              return (
                <div
                  key={conv.id}
                  className={`group flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs transition-colors min-w-0 ${
                    active
                      ? 'bg-[#141D2B] text-[#E6EDF7] border border-cyan-400/25'
                      : 'text-[#9CB0C9] hover:bg-[#111722]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectConversation(conv.id)}
                    className="flex-1 text-start truncate min-h-[28px] min-w-0 bidi-plaintext"
                  >
                    {conv.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteConversation(conv.id)}
                    aria-label={copy.deleteBtn}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1.5 text-[#64748B] hover:text-rose-400 transition-opacity shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Mobile Threads Drawer */}
      {threadsOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-sm"
            onClick={() => setThreadsOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] jarvis-glass border-e border-sky-400/20 flex flex-col h-full pt-safe pb-safe">
            <div className="p-4 border-b border-sky-400/15 flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[#E6EDF7] truncate">{copy.threadsTitle}</span>
              <button
                type="button"
                onClick={() => setThreadsOpen(false)}
                aria-label={copy.cancelBtn}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#8B9BB4] hover:text-white shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-3">
              <button
                type="button"
                onClick={() => {
                  onNewConversation();
                  setThreadsOpen(false);
                }}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-sky-500/15 border border-cyan-400/30 text-cyan-200 text-sm font-medium flex items-center justify-center gap-2"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span>{copy.newThread}</span>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-3 pb-6 space-y-1.5">
              {conversations.map((conv) => (
                <div
                  key={conv.id}
                  className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm min-w-0 ${
                    conv.id === activeConversationId
                      ? 'bg-[#141D2B] text-[#E6EDF7] border border-cyan-400/25'
                      : 'text-[#9CB0C9]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectConversation(conv.id);
                      setThreadsOpen(false);
                    }}
                    className="flex-1 text-start truncate min-h-[40px] min-w-0 bidi-plaintext"
                  >
                    {conv.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteConversation(conv.id)}
                    aria-label={copy.deleteBtn}
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center text-[#64748B] hover:text-rose-400 shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Main Command Center Column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 w-full max-w-full overflow-hidden">
        {/* Slim Context Bar: Thread Controls + Live Assistant Status */}
        <div className="shrink-0 w-full max-w-full px-3 sm:px-6 py-2 border-b border-sky-400/10 bg-[#0A0E14]/90 flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 lg:hidden shrink-0">
            <button
              type="button"
              onClick={() => setThreadsOpen(true)}
              className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-[#121822] border border-sky-400/15 text-xs text-[#9CB0C9] hover:text-[#E6EDF7] flex items-center gap-1.5 whitespace-nowrap"
            >
              <History className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span>{copy.threadsTitle}</span>
            </button>
            <button
              type="button"
              onClick={onNewConversation}
              aria-label={copy.newThread}
              title={copy.newThread}
              className="min-h-[38px] min-w-[38px] rounded-xl bg-[#121822] border border-sky-400/15 text-cyan-300 hover:bg-cyan-500/15 flex items-center justify-center shrink-0"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          {messages.length > 0 ? (
            <div className="flex-1 flex items-center justify-end lg:justify-start min-w-0 overflow-hidden">
              <JarvisOrb
                compact
                status={runtimeStatus}
                statusLabel={copy.statusLabels[runtimeStatus]}
              />
            </div>
          ) : (
            <span className="hidden lg:inline text-xs text-[#8B9BB4] truncate">
              {copy.brandSubtitle}
            </span>
          )}
        </div>

        {/* Independent Scrollable Chat Stream */}
        <div className="flex-1 min-h-0 min-w-0 w-full max-w-full overflow-y-auto overflow-x-hidden px-3 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-5">
          {messages.length === 0 ? (
            <div className="max-w-3xl mx-auto py-3 sm:py-8 flex flex-col items-center text-center space-y-5 min-w-0">
              <JarvisOrb
                status={runtimeStatus}
                statusLabel={copy.statusLabels[runtimeStatus]}
              />

              <div className="space-y-2 max-w-xl px-1">
                <h1 className="font-display text-xl sm:text-3xl font-semibold text-[#E6EDF7] text-balance">
                  {copy.welcomeTitle}
                </h1>
                <p className="text-xs sm:text-base text-[#8B9BB4] leading-relaxed">
                  {copy.welcomeSubtitle}
                </p>
              </div>

              <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3 text-start min-w-0">
                {copy.quickPrompts.map((prompt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={isBusy}
                    onClick={() => onSendCommand(prompt, idx === 2 ? 'coding' : 'chat', null)}
                    className="min-h-[52px] p-3.5 sm:p-4 rounded-2xl jarvis-card border border-sky-400/15 hover:border-cyan-400/40 hover:bg-[#131A25] text-xs sm:text-sm text-[#CBD5E1] leading-relaxed text-start transition-colors bidi-plaintext break-words min-w-0"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="max-w-3xl mx-auto space-y-5 min-w-0 w-full">
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const isCopied = copiedMsgId === msg.id;
                return (
                  <article
                    key={msg.id}
                    className={`flex flex-col min-w-0 max-w-full ${
                      isUser ? 'items-end' : 'items-start'
                    } space-y-1.5`}
                  >
                    <div
                      className={`min-w-0 overflow-hidden text-sm sm:text-[15px] leading-relaxed shadow-sm ${
                        isUser
                          ? 'max-w-[90%] sm:max-w-[82%] rounded-2xl rounded-ee-md bg-gradient-to-br from-sky-500/20 to-cyan-500/12 border border-sky-400/35 text-[#E6EDF7] px-3.5 sm:px-4 py-3'
                          : 'w-full max-w-[98%] sm:max-w-[90%] rounded-2xl rounded-es-md jarvis-card border border-sky-400/22 text-[#DCE6F5]'
                      }`}
                    >
                      {!isUser && (
                        <div className="flex items-center justify-between gap-3 px-3.5 sm:px-4 py-2 border-b border-sky-400/15 bg-[#131A26]/90 min-w-0">
                          <span className="text-[11px] font-mono-tabular font-semibold tracking-wider text-cyan-300 truncate">
                            J.A.R.V.I.S.
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyMessage(msg.id, msg.content)}
                            aria-label={isCopied ? copy.copiedMessageNotice : copy.copyMessageBtn}
                            title={isCopied ? copy.copiedMessageNotice : copy.copyMessageBtn}
                            className={`inline-flex items-center gap-1.5 min-h-[28px] px-2.5 py-1 rounded-lg border text-xs transition-colors cursor-pointer shrink-0 ${
                              isCopied
                                ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-300'
                                : 'bg-[#182232] border-cyan-400/25 text-cyan-200 hover:text-white hover:border-cyan-400/50 hover:bg-cyan-500/20'
                            }`}
                          >
                            {isCopied ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            ) : (
                              <Copy className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span className="text-[11px] font-medium">
                              {isCopied ? copy.copiedMessageNotice : copy.copyMessageBtn}
                            </span>
                          </button>
                        </div>
                      )}

                      <div className={isUser ? 'min-w-0 max-w-full' : 'px-3.5 sm:px-4 py-3.5 min-w-0 max-w-full'}>
                        <MessageContent
                          content={msg.content}
                          isUser={isUser}
                          copyLabel={copy.copyMessageBtn}
                          copiedLabel={copy.copiedMessageNotice}
                        />
                      </div>
                    </div>

                    {/* Copy action below every message */}
                    <div
                      className={`flex items-center gap-1.5 px-1 ${
                        isUser ? 'self-end' : 'self-start'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void handleCopyMessage(msg.id, msg.content)}
                        aria-label={isCopied ? copy.copiedMessageNotice : copy.copyMessageBtn}
                        title={isCopied ? copy.copiedMessageNotice : copy.copyMessageBtn}
                        className={`inline-flex items-center gap-1.5 min-h-[32px] px-2.5 py-1 rounded-lg border text-xs transition-colors cursor-pointer ${
                          isCopied
                            ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                            : 'bg-[#121924] border-sky-400/20 text-[#B4C4D8] hover:text-white hover:border-cyan-400/40 hover:bg-[#182232]'
                        }`}
                      >
                        {isCopied ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <Copy className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="text-[11px] font-medium">
                          {isCopied ? copy.copiedMessageNotice : copy.copyMessageBtn}
                        </span>
                      </button>
                    </div>

                    {/* Tool Execution Summaries */}
                    {!isUser && Array.isArray(msg.tool_events) && msg.tool_events.length > 0 && (
                      <div className="max-w-full sm:max-w-[90%] px-2 space-y-1 min-w-0">
                        <div className="text-[11px] font-medium text-[#7C8FA9]">
                          {copy.toolsExecutedLabel}
                        </div>
                        {msg.tool_events.map((ev, i) => (
                          <div
                            key={i}
                            className="flex flex-wrap items-center gap-1.5 text-xs text-[#9CB0C9] min-w-0"
                          >
                            <CheckCircle2
                              className={`w-3.5 h-3.5 shrink-0 ${
                                ev.status === 'failed'
                                  ? 'text-rose-400'
                                  : ev.status === 'awaiting_approval'
                                    ? 'text-amber-400'
                                    : 'text-emerald-400'
                              }`}
                            />
                            <span className="bidi-plaintext break-words min-w-0">{ev.summary}</span>
                            {typeof ev.durationMs === 'number' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono-tabular text-[11px] text-[#64748B]">
                                  {ev.durationMs}ms
                                </span>
                              </>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Verified Google Search Sources */}
                    {!isUser && Array.isArray(msg.sources) && msg.sources.length > 0 && (
                      <div className="max-w-full sm:max-w-[90%] px-2 space-y-1.5 min-w-0">
                        <div className="text-[11px] font-medium text-[#7C8FA9]">
                          {copy.sourcesLabel}
                        </div>
                        <div className="flex flex-col gap-1 min-w-0">
                          {msg.sources.slice(0, 6).map((src, i) => (
                            <a
                              key={i}
                              href={src.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs text-cyan-300 hover:text-cyan-200 underline underline-offset-2 truncate max-w-full min-w-0"
                            >
                              <ExternalLink className="w-3 h-3 shrink-0" />
                              <span className="truncate">{src.title}</span>
                            </a>
                          ))}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}

              {/* Live Tool Execution Stream Indicator while busy */}
              {isBusy && liveToolEvents.length > 0 && (
                <div className="rounded-xl bg-[#0F141C] border border-cyan-400/20 px-4 py-3 space-y-1.5 max-w-full min-w-0">
                  {liveToolEvents.map((ev, idx) => (
                    <div key={idx} className="flex flex-wrap items-center gap-2 text-xs text-cyan-200 min-w-0">
                      <span className="font-mono-tabular text-[11px] text-cyan-400 shrink-0">
                        {ev.toolName}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="break-words min-w-0">{ev.summary}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Explicit Approval Cards for High-Risk Actions */}
              {pendingApprovals.map((app) => (
                <div
                  key={app.id}
                  className="rounded-2xl bg-[#16140D] border border-amber-400/35 p-4 space-y-3 max-w-full min-w-0"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="text-xs font-medium text-amber-300 break-words">
                        {copy.riskLabels[app.risk_level]} · {app.action_type}
                      </div>
                      <h3 className="text-sm font-semibold text-[#E6EDF7] bidi-plaintext break-words">
                        {app.title}
                      </h3>
                      <p className="text-xs text-[#CBD5E1] leading-relaxed bidi-plaintext break-words">
                        {app.summary}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={resolvingId === app.id}
                      onClick={() => handleResolve(app.id, 'approve')}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#1A1204] text-xs font-semibold transition-colors disabled:opacity-50"
                    >
                      {copy.approveExecuteBtn}
                    </button>
                    <button
                      type="button"
                      disabled={resolvingId === app.id}
                      onClick={() => handleResolve(app.id, 'reject')}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-[#1F242D] hover:bg-[#2A303C] text-[#CBD5E1] text-xs font-medium transition-colors disabled:opacity-50"
                    >
                      {copy.rejectBtn}
                    </button>
                  </div>
                </div>
              ))}

              <div ref={scrollEndRef} />
            </div>
          )}
        </div>

        {/* Honest Stage 3 Voice Readiness Banner */}
        {voiceNoticeOpen && (
          <div className="shrink-0 mx-3 sm:mx-6 lg:mx-8 mb-2 rounded-xl bg-[#101824] border border-cyan-400/30 px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs text-[#CBD5E1] max-w-full min-w-0">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
              <span className="break-words min-w-0">{copy.voiceStage3Notice}</span>
            </div>
            <button
              type="button"
              onClick={() => setVoiceNoticeOpen(false)}
              aria-label={copy.cancelBtn}
              className="min-h-[32px] min-w-[32px] flex items-center justify-center text-[#8B9BB4] hover:text-white shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Anchored Thumb-Zone Command Composer */}
        <form
          onSubmit={handleSubmit}
          className="shrink-0 w-full max-w-full min-w-0 px-3 sm:px-6 lg:px-8 pt-2 pb-2.5 border-t border-sky-400/15 jarvis-glass space-y-2"
        >
          <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full py-0.5">
              {(
                [
                  { id: 'chat', icon: MessageSquare, label: copy.taskLabels.chat },
                  { id: 'vision', icon: Eye, label: copy.taskLabels.vision },
                  { id: 'coding', icon: Code2, label: copy.taskLabels.coding },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = selectedTask === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedTask(item.id)}
                    className={`min-h-[36px] px-2.5 sm:px-3 py-1 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-cyan-500/20 border border-cyan-400/45 text-cyan-200'
                        : 'bg-[#121822] border border-sky-400/15 text-[#8B9BB4] hover:text-[#E6EDF7]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}

              {selectedTask === 'vision' && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    onChange={handleImageFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[36px] px-2.5 sm:px-3 py-1 rounded-xl bg-[#141D2B] border border-cyan-400/30 text-cyan-200 hover:bg-cyan-500/15 text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                  >
                    <ImagePlus className="w-3.5 h-3.5 shrink-0" />
                    <span>{copy.attachImageBtn}</span>
                  </button>
                </>
              )}
            </div>

            <div className="text-[11px] font-mono-tabular text-[#64748B] hidden md:block whitespace-nowrap shrink-0" dir="ltr">
              swift-action · {copy.activeModelLabel}: {preferredModel || 'Auto'}
            </div>
          </div>

          {selectedTask === 'vision' && !attachedImage && !imageError && (
            <div className="max-w-3xl mx-auto text-[11px] text-[#8B9BB4] break-words">
              {copy.visionModeHint}
            </div>
          )}

          {imageError && (
            <div className="max-w-3xl mx-auto text-xs text-rose-400 flex items-center gap-1.5 min-w-0">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span className="break-words min-w-0">{imageError}</span>
            </div>
          )}

          {attachedImage && selectedTask === 'vision' && (
            <div className="max-w-3xl mx-auto flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#0F141C] border border-cyan-400/25 min-w-0">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <img
                  src={attachedImage}
                  alt={attachedImageName ?? 'attachment'}
                  className="w-10 h-10 rounded-lg object-cover border border-sky-400/20 shrink-0"
                />
                <span className="text-xs text-[#DCE6F5] truncate font-mono-tabular min-w-0" dir="ltr">
                  {attachedImageName ?? 'image'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setAttachedImage(null);
                  setAttachedImageName(null);
                  setImageError(null);
                }}
                className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#161E2B] text-xs text-[#CBD5E1] hover:text-rose-300 whitespace-nowrap shrink-0"
              >
                {copy.removeImageBtn}
              </button>
            </div>
          )}

          <div className="max-w-3xl mx-auto w-full min-w-0 rounded-2xl bg-[#0D131D] border border-sky-400/22 focus-within:border-cyan-400/65 p-1.5 flex items-end gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setVoiceNoticeOpen((v) => !v)}
              aria-label={copy.voiceStage3Btn}
              title={copy.voiceStage3Btn}
              className={`min-h-[42px] min-w-[42px] rounded-xl flex items-center justify-center transition-colors shrink-0 ${
                voiceNoticeOpen
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-400/35'
                  : 'text-[#8B9BB4] hover:text-cyan-300 hover:bg-[#141D2B]'
              }`}
            >
              <Mic className="w-4 h-4" />
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              dir="auto"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit(e);
                }
              }}
              placeholder={copy.askPlaceholder}
              className="flex-1 min-w-0 min-h-[42px] max-h-32 px-2 py-2.5 bg-transparent text-sm text-[#E6EDF7] placeholder-[#64748B] focus:outline-none resize-none bidi-plaintext leading-snug"
            />

            <button
              type="submit"
              disabled={(!draft.trim() && !(selectedTask === 'vision' && attachedImage)) || isBusy}
              aria-label={copy.sendCommand}
              className="min-h-[42px] min-w-[44px] px-3 sm:px-4 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:bg-[#172130] disabled:text-[#5B6B82] text-[#04101A] font-semibold text-sm flex items-center justify-center gap-1.5 transition-colors shrink-0"
            >
              <SendIcon className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">{copy.sendCommand}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
