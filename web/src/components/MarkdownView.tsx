/// <reference types="vite/client" />
import React, { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { hljs } from "../lib/hljsCore";
import { Check, Code2, Copy, Eye, FileCode2, GitBranch, Loader2, WrapText } from "lucide-react";
import {
  looksLikeMermaidDiagram,
  resolveWorkspaceImageSrc,
  sanitizeMarkdownHref,
} from "../lib/markdownUtils";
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


export { DiffView, JsonCodeCard } from "./markdown/DiffAndCodeCards";
