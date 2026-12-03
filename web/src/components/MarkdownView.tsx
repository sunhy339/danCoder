import React, { useState } from "react";
import { Check, Copy } from "lucide-react";

const CodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);
  const onCopy = () => {
    navigator.clipboard?.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="my-2.5 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/90">
      <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900/70 px-3 py-1.5 text-[11px] font-mono text-zinc-400">
        <span>{lang || "code"}</span>
        <button
          onClick={onCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 transition-colors cursor-pointer"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[12.5px] leading-relaxed text-zinc-200">
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const DiffView: React.FC<{ diff: string; maxLines?: number }> = ({ diff, maxLines = 140 }) => {
  const all = diff.split(/\r?\n/);
  const lines = all.slice(0, maxLines);
  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 font-mono text-[12px] leading-5">
      {lines.map((ln, idx) => {
        const isHunk = ln.startsWith("@@ ") || ln.startsWith("diff --git ");
        const isAdd = ln.startsWith("+") && !ln.startsWith("+++");
        const isDel = ln.startsWith("-") && !ln.startsWith("---");
        const cls = isHunk
          ? "bg-sky-500/10 text-sky-400 font-semibold"
          : isAdd
            ? "bg-emerald-500/12 text-emerald-300"
            : isDel
              ? "bg-rose-500/12 text-rose-300"
              : "text-zinc-400";
        return (
          <div key={idx} className={`flex px-2.5 ${cls}`}>
            <span className="mr-3 w-7 shrink-0 select-none text-right text-[11px] text-zinc-600">
              {idx + 1}
            </span>
            <span className="whitespace-pre">{ln || " "}</span>
          </div>
        );
      })}
      {all.length > maxLines && (
        <div className="border-t border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-500">
          ... {all.length - maxLines} more lines omitted
        </div>
      )}
    </div>
  );
};

function renderInline(line: string): React.ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((p, i) => {
    if (p.startsWith("**") && p.endsWith("**")) {
      return (
        <strong key={i} className="font-semibold text-zinc-50">
          {p.slice(2, -2)}
        </strong>
      );
    }
    if (p.startsWith("`") && p.endsWith("`")) {
      return (
        <code
          key={i}
          className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[12px] text-sky-300"
        >
          {p.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={i}>{p}</React.Fragment>;
  });
}

export const MarkdownView: React.FC<{ content: string }> = ({ content }) => {
  const blocks = content.split(/(```[a-zA-Z0-9_-]*\n[\s\S]*?```)/g);
  return (
    <div className="space-y-1.5 text-[13.5px] leading-relaxed text-zinc-200">
      {blocks.map((block, bIdx) => {
        const fence = /^```([a-zA-Z0-9_-]*)\n([\s\S]*?)```$/.exec(block);
        if (fence) {
          return <CodeBlock key={bIdx} lang={fence[1]} code={fence[2].replace(/\n$/, "")} />;
        }
        return block.split(/\r?\n/).map((line, lIdx) => {
          const trimmed = line.trim();
          if (!trimmed) return <div key={`${bIdx}-${lIdx}`} className="h-1.5" />;
          if (/^#{1,3}\s+/.test(trimmed)) {
            const text = trimmed.replace(/^#{1,3}\s+/, "");
            return (
              <div key={`${bIdx}-${lIdx}`} className="pt-1 text-[14.5px] font-semibold text-zinc-50">
                {renderInline(text)}
              </div>
            );
          }
          if (/^[-*]\s+/.test(trimmed)) {
            return (
              <div key={`${bIdx}-${lIdx}`} className="flex gap-2 pl-2">
                <span className="text-zinc-500">•</span>
                <span className="flex-1">{renderInline(trimmed.slice(2))}</span>
              </div>
            );
          }
          return <div key={`${bIdx}-${lIdx}`}>{renderInline(line)}</div>;
        });
      })}
    </div>
  );
};
