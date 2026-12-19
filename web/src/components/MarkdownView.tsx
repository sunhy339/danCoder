/// <reference types="vite/client" />
import React, { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { hljs } from "../lib/hljsCore";
import { Check, Code2, Copy, Eye, FileCode2, GitBranch, Loader2, WrapText } from "lucide-react";
import {
  looksLikeMermaidDiagram,
  resolveWorkspaceImageSrc,
  sanitizeMarkdownHref,
} from "../lib/markdownUtils";
import { computeWordDiff, type WordDiffSegment } from "../lib/wordDiff";
import { ZoomableImage } from "./ui/ZoomableImage";

let mermaidInitializedTheme: "dark" | "neutral" | null = null;
const MERMAID_CACHE_MAX = 80;
const mermaidSvgCache = new Map<string, string>();
const getMermaidTheme = (): "dark" | "neutral" =>
  typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "neutral";

function setMermaidCache(key: string, svg: string): void {
  if (mermaidSvgCache.size >= MERMAID_CACHE_MAX) {
    const firstKey = mermaidSvgCache.keys().next().value;
    if (firstKey !== undefined) mermaidSvgCache.delete(firstKey);
  }
  mermaidSvgCache.set(key, svg);
}

const MermaidBlock: React.FC<{ code: string; streaming?: boolean }> = ({ code, streaming }) => {
  const uid = useId().replace(/[:]/g, "");
  const trimmed = code.trim();
  const [theme, setTheme] = useState<"dark" | "neutral">(getMermaidTheme);
  const cacheKey = `${theme}:${trimmed}`;
  const [svg, setSvg] = useState<string>(() => (!streaming && trimmed ? mermaidSvgCache.get(cacheKey) ?? "" : ""));
  const [failed, setFailed] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const obs = new MutationObserver(() => setTheme(getMermaidTheme()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (streaming || !trimmed) return;
    const hit = mermaidSvgCache.get(cacheKey);
    if (hit) { setSvg(hit); setFailed(false); return; }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const mod = await import("mermaid");
        const mermaid = mod.default;
        if (mermaidInitializedTheme !== theme) {
          mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme, fontFamily: "var(--font-sans)" });
          mermaidInitializedTheme = theme;
        }
        const renderId = `dc-mermaid-${uid}-${Date.now().toString(36)}`;
        const { svg: rendered } = await mermaid.render(renderId, trimmed);
        if (!cancelled) {
          setMermaidCache(cacheKey, rendered);
          setSvg(rendered);
          setFailed(false);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    }, 120);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [trimmed, streaming, uid, theme, cacheKey]);

  const onCopy = () => {
    navigator.clipboard?.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)]">
      <div className="flex items-center justify-between border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5 text-[12px] font-mono text-[var(--dc-muted)]">
        <span className="inline-flex items-center gap-1.5">
          <GitBranch className="h-3.5 w-3.5 text-[var(--dc-brand)]" />
          <span className="font-medium text-[var(--dc-text-2)]">mermaid</span>
          {streaming ? (
            <span className="inline-flex items-center gap-1 rounded bg-[var(--dc-surface)] px-1.5 py-0.5 text-[11px] font-sans text-[var(--dc-muted)]">
              <Loader2 className="h-2.5 w-2.5 animate-spin" /> 生成中
            </span>
          ) : (
            svg && !failed && <span className="rounded bg-[var(--dc-brand-soft)] px-1.5 py-0.5 text-[11px] text-[var(--dc-brand-ink)]">图表</span>
          )}
        </span>
        <div className="flex items-center gap-1">
          {!streaming && svg && !failed && (
            <button
              type="button"
              onClick={() => setShowSource((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              {showSource ? <Eye className="h-3 w-3" /> : <Code2 className="h-3 w-3" />}
              {showSource ? "图表" : "源码"}
            </button>
          )}
          <button
            type="button"
            onClick={onCopy}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-[var(--dc-ok)]" /> : <Copy className="h-3 w-3" />}
            {copied ? "已复制" : "复制"}
          </button>
        </div>
      </div>
      {streaming ? (
        <div className="flex items-center gap-2 bg-[var(--dc-surface)] px-4 py-3 text-[12px] text-[var(--dc-muted)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-brand)]" />
          <span>Mermaid 图表流式生成中，完成后自动渲染...</span>
        </div>
      ) : svg && !failed && !showSource ? (
        <div
          className="overflow-x-auto bg-[var(--dc-surface)] p-5 flex justify-center [&>svg]:max-w-full [&>svg]:h-auto"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <pre className="overflow-x-auto bg-[var(--dc-surface)] p-3.5 font-mono text-[13px] leading-[1.6] text-[var(--dc-text)]">
          {code}
        </pre>
      )}
    </div>
  );
};

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (React.isValidElement(node)) {
    return extractText((node.props as { children?: React.ReactNode }).children);
  }
  return "";
}

const COLLAPSE_LINE_LIMIT = 20;

const PreBlock: React.FC<{ children?: React.ReactNode; streaming?: boolean }> = ({ children, streaming }) => {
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
  const lowerLang = lang.toLowerCase();
  if (
    lowerLang === "mermaid" ||
    ((lowerLang === "text" || lowerLang === "plaintext" || lowerLang === "plain") &&
      looksLikeMermaidDiagram(rawCode))
  ) {
    return <MermaidBlock code={rawCode} streaming={streaming} />;
  }
  const lineCount = rawCode ? rawCode.split(/\r?\n/).length : 0;
  const isLong = lineCount > COLLAPSE_LINE_LIMIT;
  const hiddenLines = lineCount - COLLAPSE_LINE_LIMIT;

  const onCopy = () => {
    navigator.clipboard?.writeText(rawCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)]">
      <div className="flex items-center justify-between border-b border-[var(--dc-border)] px-3 py-1.5 text-[12px] font-mono text-[var(--dc-muted)]">
        <span className="inline-flex items-center gap-1.5">
          <FileCode2 className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
          <span>{lang}</span>
          {lineCount > 1 && <span className="text-[var(--dc-subtle)]">· {lineCount} 行</span>}
        </span>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setWrapped((v) => !v)}
            title={wrapped ? "取消自动换行" : "自动换行"}
            className={`rounded-md p-1 transition-colors cursor-pointer ${
              wrapped ? "bg-[var(--dc-active)] text-[var(--dc-text)]" : "text-[var(--dc-subtle)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
            }`}
          >
            <WrapText className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={onCopy}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-[var(--dc-ok)]" /> : <Copy className="h-3 w-3" />}
            {copied ? "已复制" : "复制"}
          </button>
        </div>
      </div>
      <div className={isLong && !expanded ? "max-h-[410px] overflow-hidden" : ""}>
        <pre
          className={`m-0 overflow-x-auto bg-[var(--dc-surface)] px-3.5 py-2.5 font-mono text-[13px] leading-[1.6] text-[var(--dc-text)] ${
            wrapped ? "whitespace-pre-wrap break-all" : ""
          }`}
        >
          {children}
        </pre>
      </div>
      {isLong && (
        <button
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center justify-center border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] py-1.5 text-[12px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
        >
          {expanded ? "收起代码" : `显示其余 ${hiddenLines} 行`}
        </button>
      )}
    </div>
  );
};

// Static rendering cannot resume a suspended component after returning HTML.
const MarkdownRenderer = import.meta.env.SSR
  ? (await import("./MarkdownRenderer")).default
  : React.lazy(() => import("./MarkdownRenderer"));

function useThrottledStreamingContent(content: string, streaming: boolean, intervalMs = 60): string {
  const [rendered, setRendered] = useState(content);
  const lastUpdateRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const latest = useRef(content);
  useEffect(() => {
    latest.current = content;
    if (!streaming) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      lastUpdateRef.current = Date.now();
      setRendered(content);
      return;
    }

    const now = Date.now();
    const elapsed = now - lastUpdateRef.current;
    if (elapsed >= intervalMs) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      lastUpdateRef.current = now;
      setRendered(content);
    } else if (timerRef.current === null) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        lastUpdateRef.current = Date.now();
        setRendered(latest.current);
      }, intervalMs - elapsed);
    }
  }, [content, streaming, intervalMs]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return streaming ? rendered : content;
}
export const MarkdownView: React.FC<{ content: string; streaming?: boolean }> = memo(({ content, streaming = false }) => {
  const displayContent = useThrottledStreamingContent(content, streaming);
  const components = useMemo(
    () => ({
      a: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => {
        const classified = sanitizeMarkdownHref(href);
        if (classified.kind === "unsafe") {
          return <span className="text-[var(--dc-text-2)]">{children}</span>;
        }
        if (classified.kind === "workspace_file") {
          return (
            <a
              href={classified.href}
              onClick={(e) => {
                e.preventDefault();
                window.dispatchEvent(new CustomEvent("dancoder:open-file", { detail: { path: classified.href } }));
              }}
              title={`在工作台打开 ${classified.href}`}
              className="text-[var(--dc-brand)] underline decoration-[var(--dc-brand)]/35 underline-offset-2 hover:text-[var(--dc-brand-ink)] hover:decoration-[var(--dc-brand)] cursor-pointer"
              {...props}
            >
              {children}
            </a>
          );
        }
        return (
          <a
            href={classified.href}
            target={classified.kind === "external" ? "_blank" : undefined}
            rel={classified.kind === "external" ? "noopener noreferrer" : undefined}
            onClick={(e) => {
              if (classified.kind === "external" && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0) {
                e.preventDefault();
                window.dispatchEvent(new CustomEvent("dancoder:open-url", { detail: { url: classified.href } }));
              }
            }}
            title={classified.kind === "external" ? "在右侧边栏打开（按住 Ctrl 在系统浏览器打开）" : undefined}
            className="text-[var(--dc-brand)] underline decoration-[var(--dc-brand)]/35 underline-offset-2 hover:text-[var(--dc-brand-ink)] hover:decoration-[var(--dc-brand)] cursor-pointer"
            {...props}
          >
            {children}
          </a>
        );
      },
      img: ({ src, alt }: React.ImgHTMLAttributes<HTMLImageElement>) => {
        const resolvedSrc = resolveWorkspaceImageSrc(src);
        if (!resolvedSrc) return null;
        return (
          <ZoomableImage
            src={resolvedSrc}
            alt={alt || "image"}
            className="my-2 max-h-[420px] max-w-full rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] object-contain shadow-2xs"
          />
        );
      },
      table: ({ children, ...props }: React.TableHTMLAttributes<HTMLTableElement>) => (
        <div className="dc-md-table-wrap my-3 overflow-x-auto rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)]">
          <table className="w-full border-collapse text-[13px]" {...props}>
            {children}
          </table>
        </div>
      ),
      pre: ({ children }: { children?: React.ReactNode }) => <PreBlock streaming={streaming}>{children}</PreBlock>,
      code: ({ className, children, ...props }: React.HTMLAttributes<HTMLElement>) => {
        const isBlock = Boolean(className && (className.includes("hljs") || className.includes("language-")));
        if (isBlock) {
          return (
            <code className={className} {...props}>
              {children}
            </code>
          );
        }
        return (
          <code
            className="rounded-[5px] bg-[var(--dc-surface-2)] px-[5px] py-[1px] font-mono text-[12.5px] font-normal text-[var(--dc-text)]"
            {...props}
          >
            {children}
          </code>
        );
      },
    }),
    [streaming],
  );

  return (
    <div className="dc-md dc-markdown min-w-0 max-w-none break-words [overflow-wrap:anywhere] text-[var(--dc-text)]">
      <React.Suspense fallback={<div className="whitespace-pre-wrap">{displayContent}</div>}>
        <MarkdownRenderer streaming={streaming} components={components}>{displayContent}</MarkdownRenderer>
      </React.Suspense>
    </div>
  );
});
MarkdownView.displayName = "MarkdownView";

function detectLangFromPath(filePath?: string): string | undefined {
  if (!filePath) return undefined;
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    mts: "typescript",
    cts: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    json: "json",
    css: "css",
    scss: "scss",
    html: "xml",
    htm: "xml",
    xml: "xml",
    svg: "xml",
    py: "python",
    md: "markdown",
    sh: "bash",
    bash: "bash",
    ps1: "powershell",
    yml: "yaml",
    yaml: "yaml",
    go: "go",
    rs: "rust",
    java: "java",
    sql: "sql",
  };
  return map[ext];
}

function highlightCodeLine(text: string, lang?: string): string | null {
  if (!text || !lang || !hljs.getLanguage(lang)) return null;
  try {
    return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}

export const JsonCodeCard: React.FC<{
  title?: string;
  data: unknown;
  defaultOpen?: boolean;
}> = ({ title = "工具输入", data, defaultOpen = true }) => {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(defaultOpen);
  const formatted = useMemo(() => {
    try {
      return typeof data === "string" ? data : JSON.stringify(data, null, 2);
    } catch {
      return String(data ?? "");
    }
  }, [data]);
  const lineCount = useMemo(() => formatted ? formatted.split(/\r?\n/).length : 0, [formatted]);
  const highlighted = useMemo(() => open ? highlightCodeLine(formatted, "json") : null, [formatted, open]);

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)]">
      <div
        onClick={() => setOpen((v) => !v)}
        className="flex items-center justify-between px-3 py-1.5 text-[12px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] cursor-pointer select-none"
      >
        <span className="inline-flex items-center gap-1.5 font-mono">
          <FileCode2 className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
          <span>{title}</span>
          <span className="text-[var(--dc-border-strong)]">·</span>
          <span>json</span>
          <span className="text-[var(--dc-border-strong)]">·</span>
          <span>{lineCount} 行</span>
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            navigator.clipboard?.writeText(formatted);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
        >
          {copied ? <Check className="h-3 w-3 text-[var(--dc-ok)]" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      {open && (
        <pre className="max-h-56 overflow-auto border-t border-[var(--dc-border)] bg-[var(--dc-surface)] p-3 font-mono text-[12px] leading-[1.6] text-[var(--dc-text-2)]">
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

export const DiffView: React.FC<{
  diff: string;
  filePath?: string;
  maxLines?: number;
  viewMode?: "inline" | "split";
}> = ({ diff, filePath, maxLines = 220, viewMode = "inline" }) => {
  const [copied, setCopied] = useState(false);
  const { all, added, removed, parsed } = useMemo(() => {
    const allLines = diff.split(/\r?\n/);
    const sliced = allLines.slice(0, maxLines);
    let addCnt = 0;
    let delCnt = 0;
    for (const l of allLines) {
      if (l.startsWith("+") && !l.startsWith("+++")) addCnt++;
      else if (l.startsWith("-") && !l.startsWith("---")) delCnt++;
    }
    let oldLn = 0;
    let newLn = 0;
    const parsedRows = sliced.map((ln) => {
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
      return { kind: "ctx" as const, raw: ln, oldNo: o, newNo: n, text: ln.startsWith(" ") ? ln.slice(1) : ln };
    });
    return { all: allLines, added: addCnt, removed: delCnt, parsed: parsedRows };
  }, [diff, maxLines]);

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

  const lang = useMemo(() => detectLangFromPath(filePath), [filePath]);

  const inlineWordDiffs = useMemo(() => {
    const map = new Map<number, WordDiffSegment[]>();
    if (viewMode === "split") return map;
    let i = 0;
    while (i < parsed.length) {
      if (parsed[i]?.kind !== "del") {
        i++;
        continue;
      }
      const delStart = i;
      while (i < parsed.length && parsed[i]?.kind === "del") i++;
      const addStart = i;
      while (i < parsed.length && parsed[i]?.kind === "add") i++;
      const pairCount = Math.min(addStart - delStart, i - addStart);
      for (let k = 0; k < pairCount; k++) {
        const wd = computeWordDiff(parsed[delStart + k]!.text, parsed[addStart + k]!.text);
        if (wd) {
          map.set(delStart + k, wd.left);
          map.set(addStart + k, wd.right);
        }
      }
    }
    return map;
  }, [parsed, viewMode]);

  const renderWordSegments = (segments: WordDiffSegment[], kind: "add" | "del") => {
    const markCls =
      kind === "add"
        ? "rounded-[2px] bg-[var(--dc-diff-add-word)] px-[1px]"
        : "rounded-[2px] bg-[var(--dc-diff-del-word)] px-[1px]";
    return segments.map((seg, i) =>
      seg.changed ? (
        <span key={i} className={markCls}>
          {seg.text}
        </span>
      ) : (
        <React.Fragment key={i}>{seg.text}</React.Fragment>
      ),
    );
  };

  const onCopyPath = () => {
    if (!filePath) return;
    navigator.clipboard?.writeText(filePath);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)]">
      {filePath && (
        <div className="flex items-center justify-between border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5 text-[12px]">
          <div className="flex min-w-0 items-center gap-2 font-mono">
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />
            <span className="truncate text-[var(--dc-text-2)]">{filePath}</span>
            {(added > 0 || removed > 0) && (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium tabular-nums">
                <span className="text-[var(--dc-ok)]">+{added}</span>
                <span className="text-[var(--dc-er)]">-{removed}</span>
              </span>
            )}
          </div>
          <button
            onClick={onCopyPath}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-[var(--dc-ok)]" /> : <Copy className="h-3 w-3" />}
            {copied ? "已复制" : "复制路径"}
          </button>
        </div>
      )}

      {viewMode === "split" ? (
        <div className="max-h-96 overflow-auto font-mono text-[12px] leading-5">
          {splitRows.map((r, idx) =>
            r.hunk ? (
              <div key={idx} className="bg-[var(--dc-info-soft)] px-3 py-0.5 text-[11.5px] font-semibold text-[var(--dc-info-ink)]">
                {r.hunk}
              </div>
            ) : (() => {
              const splitWordDiff =
                r.left?.kind === "del" && r.right?.kind === "add"
                  ? computeWordDiff(r.left.text, r.right.text)
                  : null;
              return (
                <div key={idx} className="grid grid-cols-2 divide-x divide-[var(--dc-border)]">
                  <div
                    className={`flex px-2.5 ${
                      r.left?.kind === "del" ? "bg-[var(--dc-diff-del)] text-[var(--dc-er-ink)]" : "text-[var(--dc-text-2)]"
                    }`}
                  >
                    <span className="mr-2 w-8 shrink-0 select-none text-right text-[11px] text-[var(--dc-muted)] tabular-nums">
                      {r.left?.oldNo || ""}
                    </span>
                    <span className="mr-1.5 w-3 shrink-0 select-none text-[var(--dc-er)]">
                      {r.left?.kind === "del" ? "-" : " "}
                    </span>
                    <span className="whitespace-pre-wrap break-all">
                      {splitWordDiff ? renderWordSegments(splitWordDiff.left, "del") : (r.left?.text ?? "")}
                    </span>
                  </div>
                  <div
                    className={`flex px-2.5 ${
                      r.right?.kind === "add" ? "bg-[var(--dc-diff-add)] text-[var(--dc-ok-ink)]" : "text-[var(--dc-text-2)]"
                    }`}
                  >
                    <span className="mr-2 w-8 shrink-0 select-none text-right text-[11px] text-[var(--dc-muted)] tabular-nums">
                      {r.right?.newNo || ""}
                    </span>
                    <span className="mr-1.5 w-3 shrink-0 select-none text-[var(--dc-ok)]">
                      {r.right?.kind === "add" ? "+" : " "}
                    </span>
                    <span className="whitespace-pre-wrap break-all">
                      {splitWordDiff ? renderWordSegments(splitWordDiff.right, "add") : (r.right?.text ?? "")}
                    </span>
                  </div>
                </div>
              );
            })(),
          )}
        </div>
      ) : (
        <div className="max-h-96 overflow-auto font-mono text-[12px] leading-[1.6]">
          {parsed.map((row, idx) => {
            if (row.kind === "meta") {
              if (filePath && (row.raw.startsWith("---") || row.raw.startsWith("+++") || row.raw.startsWith("diff "))) {
                return null;
              }
              return (
                <div key={idx} className="bg-[var(--dc-surface-2)] px-3 py-0.5 text-[11px] text-[var(--dc-subtle)]">
                  {row.raw}
                </div>
              );
            }
            if (row.kind === "hunk") {
              return (
                <div
                  key={idx}
                  className="border-y border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-0.5 text-[11px] text-[var(--dc-muted)]"
                >
                  {row.text}
                </div>
              );
            }
            const rowBg =
              row.kind === "add"
                ? "bg-[var(--dc-diff-add)]"
                : row.kind === "del"
                  ? "bg-[var(--dc-diff-del)]"
                  : "";
            const numColor =
              row.kind === "add"
                ? "text-[var(--dc-ok-ink)]/70"
                : row.kind === "del"
                  ? "text-[var(--dc-er-ink)]/70"
                  : "text-[var(--dc-subtle)]";
            const sign = row.kind === "add" ? "+" : row.kind === "del" ? "-" : " ";
            const signCls =
              row.kind === "add" ? "text-[var(--dc-ok)] font-medium" : row.kind === "del" ? "text-[var(--dc-er)] font-medium" : "text-[var(--dc-border-strong)]";
            const html = highlightCodeLine(row.text, lang);
            return (
              <div key={idx} className={`flex px-2.5 ${rowBg}`}>
                <span className={`w-8 shrink-0 select-none text-right text-[11px] tabular-nums pr-2 ${numColor}`}>
                  {row.oldNo ?? ""}
                </span>
                <span className={`w-8 shrink-0 select-none text-right text-[11px] tabular-nums pr-2.5 ${numColor}`}>
                  {row.newNo ?? ""}
                </span>
                <span className={`w-4 shrink-0 select-none text-center ${signCls}`}>{sign}</span>
                {inlineWordDiffs.has(idx) && (row.kind === "add" || row.kind === "del") ? (
                  <span className="whitespace-pre text-[var(--dc-text)]">
                    {renderWordSegments(inlineWordDiffs.get(idx)!, row.kind)}
                  </span>
                ) : html ? (
                  <span className="whitespace-pre text-[var(--dc-text)] hljs" dangerouslySetInnerHTML={{ __html: html }} />
                ) : (
                  <span className="whitespace-pre text-[var(--dc-text)]">{row.text || " "}</span>
                )}
              </div>
            );
          })}
          {all.length > maxLines && (
            <div className="border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5 text-[11px] text-[var(--dc-muted)]">
              ... 省略其余 {all.length - maxLines} 行，点击右侧工作台「审查」查看完整 Diff
            </div>
          )}
        </div>
      )}
    </div>
  );
};
