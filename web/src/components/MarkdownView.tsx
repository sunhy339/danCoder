import React, { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import hljs from "highlight.js";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (React.isValidElement(node)) {
    return extractText((node.props as { children?: React.ReactNode }).children);
  }
  return "";
}

const PreBlock: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const [copied, setCopied] = useState(false);
  let lang = "code";
  if (React.isValidElement(children)) {
    const cls = String((children.props as { className?: string }).className ?? "");
    const m = /language-([a-zA-Z0-9_-]+)/.exec(cls);
    if (m) lang = m[1];
  }
  const rawCode = extractText(children).replace(/\n$/, "");

  const onCopy = () => {
    navigator.clipboard?.writeText(rawCode);
    setCopied(true);
    toast.success("已复制代码块");
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-zinc-200 bg-[#FAFAFA]">
      <div className="flex items-center justify-between border-b border-zinc-200/80 bg-zinc-100/70 px-3.5 py-1.5 text-[11.5px] font-mono text-zinc-500">
        <span>{lang}</span>
        <button
          onClick={onCopy}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 transition-colors cursor-pointer"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-[12.5px] leading-relaxed text-zinc-800">
        {children}
      </pre>
    </div>
  );
};

export const MarkdownView: React.FC<{ content: string }> = ({ content }) => {
  return (
    <div className="dc-md space-y-2 text-[14.5px] leading-[1.72] text-zinc-800">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]}
        components={{
          pre: ({ children }) => <PreBlock>{children}</PreBlock>,
          code: ({ className, children, ...props }) => {
            const isBlock = Boolean(className && className.includes("hljs"));
            if (isBlock) {
              return (
                <code className={className} {...props}>
                  {children}
                </code>
              );
            }
            return (
              <code
                className="rounded-md border border-zinc-200/80 bg-zinc-100 px-1.5 py-0.5 font-mono text-[12.5px] text-zinc-800"
                {...props}
              >
                {children}
              </code>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};

export const CodeFileView: React.FC<{ filePath: string; content: string }> = ({ filePath, content }) => {
  const [copied, setCopied] = useState(false);

  const highlightedLines = useMemo(() => {
    const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
    const langMap: Record<string, string> = {
      ts: "typescript",
      tsx: "typescript",
      js: "javascript",
      jsx: "javascript",
      mjs: "javascript",
      py: "python",
      json: "json",
      css: "css",
      html: "xml",
      md: "markdown",
      sh: "bash",
      ps1: "powershell",
      go: "go",
      rs: "rust",
    };
    const lang = langMap[ext];
    try {
      const html =
        lang && hljs.getLanguage(lang)
          ? hljs.highlight(content, { language: lang }).value
          : hljs.highlightAuto(content.slice(0, 20000)).value;
      return html.split(/\r?\n/);
    } catch {
      return content.split(/\r?\n/);
    }
  }, [filePath, content]);

  const onCopy = () => {
    navigator.clipboard?.writeText(content);
    setCopied(true);
    toast.success(`已复制 ${filePath}`);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
      <div className="flex items-center justify-between border-b border-zinc-200 bg-[#FAFAFA] px-3 py-1.5 font-mono text-[11.5px] text-zinc-500">
        <span className="truncate">{filePath}</span>
        <button
          onClick={onCopy}
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <div className="overflow-x-auto py-2 font-mono text-[12px] leading-5">
        {highlightedLines.map((lnHtml, i) => (
          <div key={i} className="flex px-3 hover:bg-zinc-50">
            <span className="mr-3 w-8 shrink-0 select-none text-right text-[11px] text-zinc-400">
              {i + 1}
            </span>
            <span
              className="whitespace-pre text-zinc-800"
              dangerouslySetInnerHTML={{ __html: lnHtml || " " }}
            />
          </div>
        ))}
      </div>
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
