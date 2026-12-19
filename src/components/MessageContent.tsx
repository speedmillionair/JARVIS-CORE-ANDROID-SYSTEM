import { Fragment, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyTextSafely } from '../lib/clipboard.ts';

interface MessageContentProps {
  content: string;
  isUser: boolean;
  copyLabel: string;
  copiedLabel: string;
}

type Block =
  | { type: 'code'; lang: string; code: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'heading'; level: number; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'kv_card'; rows: Array<{ label: string; value: string }> }
  | { type: 'paragraph'; text: string };

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  return /^\|?[\s:|-]+\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseBlocks(raw: string): Block[] {
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. Fenced Code Block ```lang
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i += 1;
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // 2. Markdown Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && !lines[i].trim().startsWith('```')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // 3. Markdown Headings (#, ##, ###)
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // 4. Unordered or Ordered Lists
    if (/^[-*•]\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed)) {
      const ordered = /^\d+[.)]\s+/.test(trimmed);
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (!cur) break;
        const bulletMatch = cur.match(/^[-*•]\s+(.+)$/);
        const numMatch = cur.match(/^\d+[.)]\s+(.+)$/);
        if (ordered && numMatch) {
          items.push(numMatch[1]);
          i += 1;
        } else if (!ordered && bulletMatch) {
          items.push(bulletMatch[1]);
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // 5. Consecutive structured Key: Value lines (2+ lines) for executive reports
    const kvMatch = trimmed.match(/^([^:：]{2,42})[:：]\s+(.+)$/);
    if (kvMatch && !/^https?$/i.test(kvMatch[1].trim())) {
      const kvRows: Array<{ label: string; value: string }> = [];
      let j = i;
      while (j < lines.length) {
        const cur = lines[j].trim();
        const m = cur.match(/^([^:：]{2,42})[:：]\s+(.+)$/);
        if (!m || /^https?$/i.test(m[1].trim()) || cur.startsWith('```')) break;
        kvRows.push({ label: m[1].replace(/\*\*/g, '').trim(), value: m[2].trim() });
        j += 1;
      }
      if (kvRows.length >= 2) {
        blocks.push({ type: 'kv_card', rows: kvRows });
        i = j;
        continue;
      }
    }

    // 6. Regular Paragraph (collect lines until blank line or special block)
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrimmed = next.trim();
      if (
        !nextTrimmed ||
        nextTrimmed.startsWith('```') ||
        /^#{1,3}\s+/.test(nextTrimmed) ||
        /^[-*•]\s+/.test(nextTrimmed) ||
        /^\d+[.)]\s+/.test(nextTrimmed) ||
        (nextTrimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function renderInline(text: string): React.ReactNode {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          dir="ltr"
          className="px-1.5 py-0.5 rounded-md bg-[#080B10] border border-sky-400/20 font-mono-tabular text-[12.5px] text-cyan-200 inline-block max-w-full break-all"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-[#F1F5F9]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function CodeBlockCard({
  lang,
  code,
  copyLabel,
  copiedLabel,
}: {
  lang: string;
  code: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopyCode = async () => {
    const ok = await copyTextSafely(code);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      className="w-full max-w-full min-w-0 rounded-xl bg-[#070A0F] border border-sky-400/20 overflow-hidden my-1"
      dir="ltr"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-[#0D131D] border-b border-sky-400/15">
        <span className="font-mono-tabular text-[11px] uppercase tracking-wider text-cyan-300">
          {lang || 'code'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopyCode()}
          className="inline-flex items-center gap-1 min-h-[28px] px-2 py-0.5 rounded-md bg-[#141D2B] border border-sky-400/20 text-[11px] text-[#CBD5E1] hover:text-white transition-colors"
        >
          {copied ? (
            <Check className="w-3 h-3 text-emerald-400 shrink-0" />
          ) : (
            <Copy className="w-3 h-3 shrink-0" />
          )}
          <span>{copied ? copiedLabel : copyLabel}</span>
        </button>
      </div>
      <pre className="w-full max-w-full overflow-x-auto p-3 text-xs font-mono-tabular text-[#DCE6F5] leading-relaxed select-text">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MessageContent({
  content,
  isUser,
  copyLabel,
  copiedLabel,
}: MessageContentProps) {
  if (isUser) {
    return (
      <div className="whitespace-pre-wrap break-words bidi-plaintext select-text" dir="auto">
        {content}
      </div>
    );
  }

  const blocks = parseBlocks(content);

  return (
    <div className="space-y-2.5 min-w-0 max-w-full select-text">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return (
            <CodeBlockCard
              key={idx}
              lang={block.lang}
              code={block.code}
              copyLabel={copyLabel}
              copiedLabel={copiedLabel}
            />
          );
        }

        if (block.type === 'table') {
          return (
            <div
              key={idx}
              className="w-full max-w-full min-w-0 overflow-x-auto rounded-xl bg-[#080C12] border border-sky-400/20"
            >
              <table className="w-full text-xs text-start border-collapse">
                <thead className="bg-[#111824] text-cyan-200 border-b border-sky-400/15">
                  <tr>
                    {block.headers.map((h, hIdx) => (
                      <th
                        key={hIdx}
                        className="px-3 py-2 font-semibold whitespace-nowrap text-start"
                      >
                        {renderInline(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-sky-400/10 text-[#DCE6F5]">
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-[#101722]/70">
                      {row.map((cell, cIdx) => (
                        <td
                          key={cIdx}
                          className="px-3 py-2 align-top break-words bidi-plaintext"
                          dir="auto"
                        >
                          {renderInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        if (block.type === 'heading') {
          return (
            <div
              key={idx}
              dir="auto"
              className={`font-semibold text-cyan-200 bidi-plaintext break-words pt-1 ${
                block.level === 1
                  ? 'text-base border-b border-sky-400/15 pb-1'
                  : block.level === 2
                    ? 'text-[15px]'
                    : 'text-sm text-[#E6EDF7]'
              }`}
            >
              {renderInline(block.text)}
            </div>
          );
        }

        if (block.type === 'kv_card') {
          return (
            <div
              key={idx}
              className="w-full max-w-full min-w-0 rounded-xl bg-[#090D14] border border-sky-400/15 divide-y divide-sky-400/10 overflow-hidden"
            >
              {block.rows.map((row, rIdx) => (
                <div
                  key={rIdx}
                  className="px-3 py-2 flex flex-col sm:flex-row sm:items-baseline justify-between gap-1 sm:gap-3 text-xs"
                >
                  <span className="text-[#8B9BB4] font-medium shrink-0 bidi-plaintext" dir="auto">
                    {row.label}
                  </span>
                  <span
                    className="text-[#E6EDF7] font-mono-tabular break-words bidi-plaintext sm:text-end"
                    dir="auto"
                  >
                    {renderInline(row.value)}
                  </span>
                </div>
              ))}
            </div>
          );
        }

        if (block.type === 'list') {
          const Tag = block.ordered ? 'ol' : 'ul';
          return (
            <Tag
              key={idx}
              dir="auto"
              className={`space-y-1.5 ps-5 text-[#DCE6F5] bidi-plaintext ${
                block.ordered ? 'list-decimal' : 'list-disc marker:text-cyan-400'
              }`}
            >
              {block.items.map((item, iIdx) => (
                <li key={iIdx} className="leading-relaxed break-words">
                  {renderInline(item)}
                </li>
              ))}
            </Tag>
          );
        }

        return (
          <p
            key={idx}
            dir="auto"
            className="whitespace-pre-wrap break-words leading-relaxed bidi-plaintext"
          >
            {renderInline(block.text)}
          </p>
        );
      })}
    </div>
  );
}
