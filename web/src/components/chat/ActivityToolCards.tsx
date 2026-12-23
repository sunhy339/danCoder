import React, { useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Loader2,
  Terminal,
  WrapText,
} from "lucide-react";
import { hljs } from "../../lib/hljsCore";
import { numberedCodeLines, outputPreview } from "../../lib/outputPreview";
import {
  countOutputLines,
  detectShellLabel,
  fmtDuration,
  parseShellOutput,
  type ToolCategory,
  type ToolErrorSeverity,
} from "../../lib/activityModel";

function inferHljsLang(filePath?: string): string | undefined {
  if (!filePath) return undefined;
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    json: "json",
    py: "python",
    css: "css",
    scss: "scss",
    html: "xml",
    htm: "xml",
    md: "markdown",
    sh: "bash",
    ps1: "powershell",
    yaml: "yaml",
    yml: "yaml",
    go: "go",
    rs: "rust",
  };
  return map[ext];
}

function highlightCodeLine(code: string, lang?: string): string {
  if (!lang || !code) return "";
  try {
    return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return "";
  }
}

export const ActivityJsonCard: React.FC<{
  title?: string;
  data: unknown;
  defaultOpen?: boolean;
}> = ({ title = "工具输入", data, defaultOpen = true }) => {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(defaultOpen);
  const [wrapped, setWrapped] = useState(true);

  const formatted = useMemo(() => {
    try {
      return typeof data === "string" ? data : JSON.stringify(data, null, 2);
    } catch {
      return String(data ?? "");
    }
  }, [data]);

  const lineCount = useMemo(() => (formatted ? formatted.split(/\r?\n/).length : 0), [formatted]);
  const highlighted = useMemo(
    () => (open ? highlightCodeLine(formatted, "json") : ""),
    [formatted, open],
  );

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-code-bg)]">
      <div
        onClick={() => setOpen((v) => !v)}
        className="flex items-center justify-between px-3 py-1.5 text-[11.5px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] cursor-pointer select-none"
      >
        <span className="inline-flex items-center gap-1.5 font-mono">
          <FileCode2 className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
          <span className="font-sans">{title}</span>
          <span className="text-[var(--dc-border-strong)]">·</span>
          <span>json</span>
          <span className="text-[var(--dc-border-strong)]">·</span>
          <span className="font-sans tabular-nums">{lineCount} 行</span>
        </span>
        <div className="flex items-center gap-1">
          {open && (
            <button
              type="button"
              title={wrapped ? "取消自动换行" : "开启自动换行"}
              onClick={(e) => {
                e.stopPropagation();
                setWrapped((w) => !w);
              }}
              className={`rounded-md p-1 transition-colors cursor-pointer ${
                wrapped
                  ? "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                  : "text-[var(--dc-subtle)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
              }`}
            >
              <WrapText className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              navigator.clipboard?.writeText(formatted);
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-[var(--dc-ok)]" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
      </div>
      {open && (
        <pre
          className={`dc-json-code max-h-60 overflow-auto border-t border-[var(--dc-border)] px-3.5 py-2.5 font-mono text-[12px] leading-[1.6] text-[var(--dc-text-2)] ${
            wrapped ? "whitespace-pre-wrap break-words" : "whitespace-pre"
          }`}
        >
          {highlighted ? (
            <code className="block bg-transparent p-0 hljs" dangerouslySetInnerHTML={{ __html: highlighted }} />
          ) : (
            <code className="block bg-transparent p-0">{formatted}</code>
          )}
        </pre>
      )}
    </div>
  );
};

export const ShellToolCard: React.FC<{
  command: string;
  output: string;
  isError: boolean;
  severity: ToolErrorSeverity;
  running: boolean;
  durationMs?: number;
  args: Record<string, unknown>;
}> = ({ command, output, isError, severity, running, durationMs, args }) => {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const { cleanOutput, exitCode, note } = useMemo(() => parseShellOutput(output, isError), [output, isError]);
  const { preview, hiddenCount } = useMemo(() => outputPreview(cleanOutput, 12), [cleanOutput]);
  const isLong = hiddenCount > 0;
  const visibleOutput = expanded ? cleanOutput : preview;
  const shellLabel = detectShellLabel(command);
  const hasArgs = Object.keys(args).length > 0;

  const badgeTone = !isError
    ? exitCode === 0
      ? "bg-[var(--dc-ok-soft)] text-[var(--dc-ok-ink)]"
      : "bg-[var(--dc-surface)] text-[var(--dc-muted)]"
    : severity === "recovered"
      ? "bg-[var(--dc-wn-soft)] text-[var(--dc-wn-ink)]"
      : "bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)]";

  return (
    <div className="space-y-2">
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-code-bg)]">
        <div className="flex items-center justify-between border-b border-[var(--dc-border)] px-3 py-1.5 text-[11.5px] text-[var(--dc-muted)]">
          <span className="inline-flex items-center gap-1.5 font-mono">
            <Terminal className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
            <span>{shellLabel}</span>
          </span>
          <div className="flex items-center gap-2">
            {!running && (
              <span className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium ${badgeTone}`}>
                退出码 {exitCode}
                {!isError && note ? ` · ${note}` : ""}
                {isError && severity === "recovered" ? " · 已恢复" : ""}
              </span>
            )}
            {durationMs ? (
              <span className="font-mono text-[11px] tabular-nums text-[var(--dc-subtle)]">
                {fmtDuration(durationMs)}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(cleanOutput || command);
                setCopied(true);
                setTimeout(() => setCopied(false), 1400);
              }}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              {copied ? <Check className="h-3 w-3 text-[var(--dc-ok)]" /> : <Copy className="h-3 w-3" />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          </div>
        </div>
        <div className="px-3.5 py-2.5 font-mono text-[12px] leading-[1.65]">
          {command && (
            <div className="flex items-start gap-1.5 text-[var(--dc-text)] whitespace-pre-wrap break-words">
              <span className="select-none font-semibold text-[var(--dc-subtle)]">$</span>
              <span className="min-w-0 flex-1">{command}</span>
            </div>
          )}
          {visibleOutput ? (
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-[var(--dc-text-2)]">
              {visibleOutput}
            </pre>
          ) : running ? (
            <div className="mt-2 flex items-center gap-1.5 text-[var(--dc-brand)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>命令执行中...</span>
            </div>
          ) : (
            <div className="mt-1.5 text-[var(--dc-subtle)]">(无输出)</div>
          )}
        </div>
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="w-full border-t border-[var(--dc-border)] py-1.5 text-center text-[11.5px] font-medium text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            {expanded ? "收起输出" : `展开其余 ${hiddenCount} 行`}
          </button>
        )}
      </div>
      {hasArgs && <ActivityJsonCard title="工具输入" data={args} defaultOpen={false} />}
    </div>
  );
};

export const GenericToolCard: React.FC<{
  category?: ToolCategory;
  output: string;
  isError: boolean;
  severity: ToolErrorSeverity;
  args: Record<string, unknown>;
  filePath?: string;
}> = ({ category, output, isError, severity, args, filePath }) => {
  const isReadNoError = category === "read" && !isError;
  const [copied, setCopied] = useState(false);
  const [outputOpen, setOutputOpen] = useState(!isReadNoError);
  const [expanded, setExpanded] = useState(false);

  const { preview, hiddenCount } = useMemo(() => outputPreview(output || "", 14, true), [output]);
  const totalLines = useMemo(() => countOutputLines(output), [output]);
  const isLong = hiddenCount > 0;
  const visible = expanded ? output || "" : preview;
  const lang = !isError ? inferHljsLang(filePath) : undefined;
  const lines = useMemo(() => (outputOpen && lang ? numberedCodeLines(visible) : null), [outputOpen, lang, visible]);
  const hasArgs = Object.keys(args).length > 0;

  const borderCls =
    severity === "blocking"
      ? "border-[var(--dc-er-border)]"
      : severity === "recovered"
        ? "border-[var(--dc-wn-border)]"
        : "border-[var(--dc-border)]";

  return (
    <div className="space-y-2">
      {hasArgs && <ActivityJsonCard title="工具输入" data={args} defaultOpen={isReadNoError} />}
      {(output || !isReadNoError) && (
        <div className={`overflow-hidden rounded-xl border bg-[var(--dc-code-bg)] ${borderCls}`}>
          <div
            onClick={isReadNoError ? () => setOutputOpen((v) => !v) : undefined}
            className={`flex items-center justify-between px-3 py-1.5 text-[11.5px] text-[var(--dc-muted)] ${
              isReadNoError ? "cursor-pointer select-none hover:text-[var(--dc-text)]" : ""
            } ${outputOpen ? "border-b border-[var(--dc-border)]" : ""}`}
          >
            <span
              className={`inline-flex items-center gap-1.5 ${
                severity === "blocking"
                  ? "font-medium text-[var(--dc-er-ink)]"
                  : severity === "recovered"
                    ? "font-medium text-[var(--dc-wn-ink)]"
                    : ""
              }`}
            >
              {isReadNoError &&
                (outputOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />)}
              <span>
                {severity === "blocking"
                  ? "工具报错"
                  : severity === "recovered"
                    ? "中间报错（后续已恢复）"
                    : isReadNoError
                      ? `输出内容${totalLines > 0 ? ` · ${totalLines} 行` : ""}`
                      : filePath
                        ? `输出 · ${filePath}`
                        : "输出"}
              </span>
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                navigator.clipboard?.writeText(output || "");
                setCopied(true);
                setTimeout(() => setCopied(false), 1400);
              }}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              {copied ? <Check className="h-3 w-3 text-[var(--dc-ok)]" /> : <Copy className="h-3 w-3" />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          </div>
          {outputOpen && (
            <>
              {lines ? (
                <div className="max-h-72 overflow-auto py-2 font-mono text-[12px] leading-[1.6]">
                  {lines.map((line, idx) => {
                    if (idx === 0 && /^File:\s+/i.test(line)) {
                      return (
                        <div key={idx} className="px-3 pb-1 text-[11px] text-[var(--dc-subtle)]">
                          {line}
                        </div>
                      );
                    }
                    const m = /^\s*(\d+):\s?(.*)$/.exec(line);
                    if (m) {
                      const html = highlightCodeLine(m[2], lang);
                      return (
                        <div key={idx} className="flex px-2 hover:bg-[var(--dc-hover)]">
                          <span className="mr-3 w-9 shrink-0 select-none text-right text-[11px] tabular-nums text-[var(--dc-subtle)]">
                            {m[1]}
                          </span>
                          {html ? (
                            <span
                              className="whitespace-pre-wrap break-all text-[var(--dc-text)] hljs"
                              dangerouslySetInnerHTML={{ __html: html }}
                            />
                          ) : (
                            <span className="whitespace-pre-wrap break-all text-[var(--dc-text)]">{m[2]}</span>
                          )}
                        </div>
                      );
                    }
                    const html = highlightCodeLine(line, lang);
                    return (
                      <div key={idx} className="px-3">
                        {html ? (
                          <span className="whitespace-pre-wrap break-all hljs" dangerouslySetInnerHTML={{ __html: html }} />
                        ) : (
                          <span className="whitespace-pre-wrap break-all text-[var(--dc-text-2)]">{line}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words px-3.5 py-2.5 font-mono text-[12px] leading-[1.6] text-[var(--dc-text-2)]">
                  {visible || "(无输出)"}
                </pre>
              )}
              {isLong && (
                <button
                  type="button"
                  onClick={() => setExpanded((v) => !v)}
                  className="w-full border-t border-[var(--dc-border)] py-1.5 text-center text-[11.5px] font-medium text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
                >
                  {expanded ? "收起输出" : `展开其余 ${hiddenCount} 行`}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

function renderInlineThinkingTokens(text: string): React.ReactNode {
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className="mx-0.5 rounded-[4px] border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-1.5 py-[1px] font-mono text-[11.5px] text-[var(--dc-text-2)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <span key={idx} className="font-medium text-[var(--dc-text-2)]">
          {part.slice(2, -2)}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const ThinkingProse: React.FC<{ raw: string }> = ({ raw }) => {
  const [expanded, setExpanded] = useState(false);
  const cleaned = (raw || "")
    .replace(/\*\*(\S[^\n*]*?)\*\*(?=\*\*)/g, "**$1**\n\n")
    .trim();
  if (!cleaned) {
    return <div className="text-[12px] text-[var(--dc-subtle)]">(无推理正文)</div>;
  }
  const paragraphs = cleaned.split(/\n{2,}/);
  const isLong = cleaned.length > 680 || paragraphs.length > 5;

  return (
    <div className="relative">
      <div
        className={`space-y-2.5 text-[12.5px] leading-[1.72] text-[var(--dc-muted)] ${
          isLong && !expanded ? "max-h-44 overflow-hidden dc-thinking-fade" : ""
        }`}
      >
        {paragraphs.map((para, idx) => {
          const trimmed = para.trim();
          const headingMatch = /^\*\*([^\n*]+)\*\*$/.exec(trimmed);
          if (headingMatch) {
            return (
              <div key={idx} className="text-[12.5px] font-medium text-[var(--dc-text-2)]">
                {headingMatch[1]}
              </div>
            );
          }
          return (
            <p key={idx} className="whitespace-pre-wrap">
              {renderInlineThinkingTokens(trimmed)}
            </p>
          );
        })}
      </div>
      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-1 text-[11.5px] text-[var(--dc-subtle)] hover:text-[var(--dc-text-2)] cursor-pointer"
        >
          {expanded ? "收起推理" : "展开完整思考"}
        </button>
      )}
    </div>
  );
};
