import React, { useMemo, useState } from "react";
import { hljs } from "../../lib/hljsCore";
import { Check, Copy, FileCode2 } from "lucide-react";
import { computeWordDiff, type WordDiffSegment } from "../../lib/wordDiff";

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
