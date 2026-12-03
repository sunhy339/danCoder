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
    <div className="my-3 overflow-hidden rounded-xl border border-zinc-200 bg-[#FAFAFA]">
      <div className="flex items-center justify-between border-b border-zinc-200/80 bg-zinc-100/70 px-3.5 py-1.5 text-[11.5px] font-mono text-zinc-500">
        <span>{lang || "code"}</span>
        <button
          onClick={onCopy}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 transition-colors cursor-pointer"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-[12.5px] leading-relaxed text-zinc-800">
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const DiffView: React.FC<{ diff: string; maxLines?: number }> = ({ diff, maxLines = 180 }) => {
  const all = diff.split(/\r?\n/);
  const lines = all.slice(0, maxLines);
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white font-mono text-[12px] leading-5">
      {lines.map((ln, idx) => {
        const isHunk = ln.startsWith("@@ ") || ln.startsWith("diff --git ");
        const isAdd = ln.startsWith("+") && !ln.startsWith("+++");
        const isDel = ln.startsWith("-") && !ln.startsWith("---");
        const cls = isHunk
          ? "bg-blue-50 text-blue-700 font-semibold"
          : isAdd
            ? "bg-emerald-50 text-emerald-800"
            : isDel
              ? "bg-rose-50 text-rose-800"
              : "text-zinc-600";
        return (
          <div key={idx} className={`flex px-3 ${cls}`}>
            <span className="mr-3 w-7 shrink-0 select-none text-right text-[11px] text-zinc-400">
              {idx + 1}
            </span>
            <span className="whitespace-pre">{ln || " "}</span>
          </div>
        );
      })}
      {all.length > maxLines && (
        <div className="border-t border-zinc-200 bg-zinc-50 px-3 py-1.5 text-[11px] text-zinc-500">
          ... 省略其余 {all.length - maxLines} 行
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
        <strong key={i} className="font-semibold text-zinc-900">
          {p.slice(2, -2)}
        </strong>
      );
    }
    if (p.startsWith("`") && p.endsWith("`")) {
      return (
        <code
          key={i}
          className="rounded-md border border-zinc-200/80 bg-zinc-100 px-1.5 py-0.5 font-mono text-[12.5px] text-zinc-800"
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
    <div className="space-y-1.5 text-[14.5px] leading-[1.72] text-zinc-800">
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
              <div key={`${bIdx}-${lIdx}`} className="pt-2 text-[15.5px] font-semibold text-zinc-900">
                {renderInline(text)}
              </div>
            );
          }
          if (/^\d+\.\s+/.test(trimmed)) {
            const m = /^(\d+\.)\s+(.*)$/.exec(trimmed)!;
            return (
              <div key={`${bIdx}-${lIdx}`} className="flex gap-2 pl-1">
                <span className="shrink-0 font-medium text-zinc-500">{m[1]}</span>
                <span className="flex-1">{renderInline(m[2])}</span>
              </div>
            );
          }
          if (/^[-*]\s+/.test(trimmed)) {
            return (
              <div key={`${bIdx}-${lIdx}`} className="flex gap-2 pl-3">
                <span className="text-zinc-400">•</span>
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
