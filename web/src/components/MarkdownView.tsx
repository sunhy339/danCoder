import React, { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import hljs from "highlight.js";
import { Check, Copy, FileCode2, WrapText } from "lucide-react";
import { toast } from "sonner";

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (React.isValidElement(node)) {
    return extractText((node.props as { children?: React.ReactNode }).children);
  }
  return "";
}

const COLLAPSE_LINE_LIMIT = 20;

const PreBlock: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  let lang = "text";
  if (React.isValidElement(children)) {
    const cls = String((children.props as { className?: string }).className ?? "");
    const m = /language-([a-zA-Z0-9_-]+)/.exec(cls);
    if (m) lang = m[1];
  }
  const rawCode = extractText(children).replace(/\n$/, "");
  const lineCount = rawCode ? rawCode.split(/\r?\n/).length : 0;
  const isLong = lineCount > COLLAPSE_LINE_LIMIT;
  const hiddenLines = lineCount - COLLAPSE_LINE_LIMIT;

  const onCopy = () => {
    navigator.clipboard?.writeText(rawCode);
    setCopied(true);
    toast.success("已复制代码块");
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-zinc-200/90 bg-[#FAFAFA]">
      <div className="flex items-center justify-between border-b border-zinc-200/80 bg-[#F4F4F5]/70 px-3 py-1.5 text-[11.5px] font-mono text-zinc-500">
        <span className="inline-flex items-center gap-1.5">
          <FileCode2 className="h-3.5 w-3.5 text-zinc-400" />
          <span>{lang}</span>
          {lineCount > 1 && <span className="text-zinc-400">· {lineCount} 行</span>}
        </span>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setWrapped((v) => !v)}
            title={wrapped ? "取消自动换行" : "自动换行"}
            className={`rounded-md p-1 transition-colors cursor-pointer ${
              wrapped ? "bg-zinc-200/80 text-zinc-900" : "text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-800"
            }`}
          >
            <WrapText className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={onCopy}
            className="inline-flex items-center gap-1 rounded-md border border-zinc-200/80 bg-white px-2 py-0.5 text-[11px] text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            {copied ? "已复制" : "复制"}
          </button>
        </div>
      </div>
      <div className={isLong && !expanded ? "max-h-[410px] overflow-hidden" : ""}>
        <pre
          className={`overflow-x-auto p-3.5 font-mono text-[12.5px] leading-relaxed text-zinc-800 ${
            wrapped ? "whitespace-pre-wrap break-all" : ""
          }`}
        >
          {children}
        </pre>
      </div>
      {isLong && (
        <button
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center justify-center border-t border-zinc-200/80 bg-[#F4F4F5]/60 py-1.5 text-[11.5px] text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-800 transition-colors cursor-pointer"
        >
          {expanded ? "收起代码" : `显示其余 ${hiddenLines} 行`}
        </button>
      )}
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

export const DiffView: React.FC<{
  diff: string;
  filePath?: string;
  maxLines?: number;
  viewMode?: "inline" | "split";
}> = ({ diff, filePath, maxLines = 220, viewMode = "inline" }) => {
  const [copied, setCopied] = useState(false);
  const all = diff.split(/\r?\n/);
  const lines = all.slice(0, maxLines);

  let added = 0;
  let removed = 0;
  for (const l of all) {
    if (l.startsWith("+") && !l.startsWith("+++")) added++;
    else if (l.startsWith("-") && !l.startsWith("---")) removed++;
  }

  const parsed = useMemo(() => {
    let oldLn = 0;
    let newLn = 0;
    return lines.map((ln) => {
      const hunkMatch = ln.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
      if (hunkMatch) {
        oldLn = Number(hunkMatch[1]);
        newLn = Number(hunkMatch[2]);
        return { kind: "hunk" as const, raw: ln, oldNo: "", newNo: "", text: ln };
      }
      if (ln.startsWith("diff --git ") || ln.startsWith("--- ") || ln.startsWith("+++ ") || ln.startsWith("index ")) {
        return { kind: "meta" as const, raw: ln, oldNo: "", newNo: "", text: ln };
      }
      if (ln.startsWith("+")) {
        const cur = newLn > 0 ? String(newLn++) : "";
        return { kind: "add" as const, raw: ln, oldNo: "", newNo: cur, text: ln.slice(1) };
      }
      if (ln.startsWith("-")) {
        const cur = oldLn > 0 ? String(oldLn++) : "";
        return { kind: "del" as const, raw: ln, oldNo: cur, newNo: "", text: ln.slice(1) };
      }
      const o = oldLn > 0 ? String(oldLn++) : "";
      const n = newLn > 0 ? String(newLn++) : "";
      return {
        kind: "ctx" as const,
        raw: ln,
        oldNo: o,
        newNo: n,
        text: ln.startsWith(" ") ? ln.slice(1) : ln,
      };
    });
  }, [lines]);

  const splitRows = useMemo(() => {
    if (viewMode !== "split") return [];
    const rows: Array<{
      left?: (typeof parsed)[number];
      right?: (typeof parsed)[number];
      hunk?: string;
    }> = [];
    let dels: Array<(typeof parsed)[number]> = [];
    let adds: Array<(typeof parsed)[number]> = [];
    const flush = () => {
      const max = Math.max(dels.length, adds.length);
      for (let i = 0; i < max; i++) {
        rows.push({ left: dels[i], right: adds[i] });
      }
      dels = [];
      adds = [];
    };
    for (const row of parsed) {
      if (row.kind === "meta") continue;
      if (row.kind === "hunk") {
        flush();
        rows.push({ hunk: row.text });
      } else if (row.kind === "del") {
        dels.push(row);
      } else if (row.kind === "add") {
        adds.push(row);
      } else {
        flush();
        rows.push({ left: row, right: row });
      }
    }
    flush();
    return rows;
  }, [parsed, viewMode]);

  const onCopyPath = () => {
    if (!filePath) return;
    navigator.clipboard?.writeText(filePath);
    setCopied(true);
    toast.success(`已复制路径 ${filePath}`);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
      {filePath && (
        <div className="flex items-center justify-between border-b border-zinc-200 bg-[#FAFAFA] px-3 py-1.5 text-[12px]">
          <div className="flex min-w-0 items-center gap-2 font-mono">
            <span className="truncate text-zinc-700">{filePath}</span>
            {(added > 0 || removed > 0) && (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] tabular-nums">
                <span className="text-emerald-600">+{added}</span>
                <span className="text-rose-600">-{removed}</span>
              </span>
            )}
          </div>
          <button
            onClick={onCopyPath}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            {copied ? "已复制" : "复制路径"}
          </button>
        </div>
      )}

      {viewMode === "split" ? (
        <div className="max-h-96 overflow-auto font-mono text-[12px] leading-5">
          {splitRows.map((r, idx) =>
            r.hunk ? (
              <div key={idx} className="bg-blue-50/70 px-3 py-0.5 text-[11.5px] font-semibold text-blue-700">
                {r.hunk}
              </div>
            ) : (
              <div key={idx} className="grid grid-cols-2 divide-x divide-zinc-200/80">
                <div
                  className={`flex px-2.5 ${
                    r.left?.kind === "del" ? "bg-rose-50/80 text-rose-900" : "text-zinc-600"
                  }`}
                >
                  <span className="mr-2 w-8 shrink-0 select-none text-right text-[11px] text-zinc-400">
                    {r.left?.oldNo || ""}
                  </span>
                  <span className="mr-1.5 w-3 shrink-0 select-none text-rose-500">
                    {r.left?.kind === "del" ? "-" : " "}
                  </span>
                  <span className="whitespace-pre-wrap break-all">{r.left?.text ?? ""}</span>
                </div>
                <div
                  className={`flex px-2.5 ${
                    r.right?.kind === "add" ? "bg-emerald-50/80 text-emerald-900" : "text-zinc-600"
                  }`}
                >
                  <span className="mr-2 w-8 shrink-0 select-none text-right text-[11px] text-zinc-400">
                    {r.right?.newNo || ""}
                  </span>
                  <span className="mr-1.5 w-3 shrink-0 select-none text-emerald-600">
                    {r.right?.kind === "add" ? "+" : " "}
                  </span>
                  <span className="whitespace-pre-wrap break-all">{r.right?.text ?? ""}</span>
                </div>
              </div>
            ),
          )}
        </div>
      ) : (
        <div className="max-h-96 overflow-auto font-mono text-[12px] leading-5">
          {parsed.map((row, idx) => {
            if (row.kind === "meta") {
              return (
                <div key={idx} className="bg-zinc-50 px-3 py-0.5 text-[11px] text-zinc-400">
                  {row.raw}
                </div>
              );
            }
            const cls =
              row.kind === "hunk"
                ? "bg-blue-50/70 text-blue-700 font-semibold"
                : row.kind === "add"
                  ? "bg-emerald-50/80 text-emerald-900"
                  : row.kind === "del"
                    ? "bg-rose-50/80 text-rose-900"
                    : "text-zinc-600";
            const sign = row.kind === "add" ? "+" : row.kind === "del" ? "-" : " ";
            const signCls =
              row.kind === "add" ? "text-emerald-600" : row.kind === "del" ? "text-rose-500" : "text-zinc-300";
            return (
              <div key={idx} className={`flex px-3 ${cls}`}>
                <span className="mr-2 w-8 shrink-0 select-none text-right text-[11px] text-zinc-400 tabular-nums">
                  {row.newNo || row.oldNo || idx + 1}
                </span>
                <span className={`mr-2 w-3 shrink-0 select-none ${signCls}`}>{sign}</span>
                <span className="whitespace-pre">{row.text || " "}</span>
              </div>
            );
          })}
          {all.length > maxLines && (
            <div className="border-t border-zinc-200 bg-zinc-50 px-3 py-1.5 text-[11px] text-zinc-500">
              ... 省略其余 {all.length - maxLines} 行，点击右侧工作台「审查」查看完整 Diff
            </div>
          )}
        </div>
      )}
    </div>
  );
};
