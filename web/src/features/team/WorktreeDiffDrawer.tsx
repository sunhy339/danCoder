import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  FileDiff,
  GitBranch,
  GitMerge,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";

export interface WorktreeDiffPayload {
  available: boolean;
  merged?: boolean;
  branchName?: string;
  worktreePath?: string;
  changedFiles: Array<{ path: string; status: string }>;
  diff: string;
  hasChanges: boolean;
  error?: string;
}

export interface ParsedDiffLine {
  kind: "add" | "del" | "hunk" | "meta" | "ctx";
  text: string;
}

export interface ParsedDiffFile {
  filePath: string;
  added: number;
  removed: number;
  lines: ParsedDiffLine[];
}

export function parseUnifiedDiffFiles(diffText: string): ParsedDiffFile[] {
  const raw = (diffText || "").trim();
  if (!raw) return [];
  const files: ParsedDiffFile[] = [];
  let current: ParsedDiffFile | null = null;

  const ensureFile = (filePath: string): ParsedDiffFile => {
    const entry: ParsedDiffFile = { filePath, added: 0, removed: 0, lines: [] };
    files.push(entry);
    current = entry;
    return entry;
  };

  for (const line of raw.split(/\r?\n/)) {
    const headerMatch = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (headerMatch) {
      ensureFile(headerMatch[2]!.trim());
      current!.lines.push({ kind: "meta", text: line });
      continue;
    }
    if (!current) ensureFile("changes.patch");
    if (line.startsWith("@@")) {
      current!.lines.push({ kind: "hunk", text: line });
    } else if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("index ") || line.startsWith("new file")) {
      current!.lines.push({ kind: "meta", text: line });
    } else if (line.startsWith("+")) {
      current!.added += 1;
      current!.lines.push({ kind: "add", text: line });
    } else if (line.startsWith("-")) {
      current!.removed += 1;
      current!.lines.push({ kind: "del", text: line });
    } else {
      current!.lines.push({ kind: "ctx", text: line });
    }
  }
  return files;
}

export interface WorktreeDiffDrawerProps {
  open: boolean;
  agentId: string;
  memberName: string;
  branchName?: string;
  worktreeMerged?: boolean;
  isLive?: boolean;
  /** Optional preloaded diff payload (used in unit tests or snapshot previews). */
  initialDiff?: WorktreeDiffPayload | null;
  onClose: () => void;
  onRefresh?: () => void;
}

const LINE_STYLE: Record<ParsedDiffLine["kind"], string> = {
  add: "bg-emerald-500/15 text-emerald-200",
  del: "bg-rose-500/15 text-rose-200",
  hunk: "bg-sky-500/15 text-sky-300 font-semibold",
  meta: "text-zinc-500",
  ctx: "text-zinc-300",
};

export const WorktreeDiffDrawer: React.FC<WorktreeDiffDrawerProps> = ({
  open,
  agentId,
  memberName,
  branchName,
  worktreeMerged = false,
  isLive = true,
  initialDiff = null,
  onClose,
  onRefresh,
}) => {
  const [payload, setPayload] = useState<WorktreeDiffPayload | null>(initialDiff);
  const [loading, setLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string>("__ALL__");
  const [merging, setMerging] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string; conflicts?: string[] } | null>(null);

  const loadDiff = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/subagents/${encodeURIComponent(agentId)}/worktree-diff`);
      const data = (await res.json().catch(() => ({}))) as { worktree?: WorktreeDiffPayload; error?: string };
      if (data.worktree) {
        setPayload(data.worktree);
      } else {
        setPayload({
          available: false,
          branchName,
          changedFiles: [],
          diff: "",
          hasChanges: false,
          error: data.error || "无法加载 Worktree Diff",
        });
      }
    } catch (err) {
      setPayload({
        available: false,
        branchName,
        changedFiles: [],
        diff: "",
        hasChanges: false,
        error: (err as Error).message,
      });
    } finally {
      setLoading(false);
    }
  }, [agentId, branchName]);

  useEffect(() => {
    if (!open) return;
    setSelectedFile("__ALL__");
    setConfirmDiscard(false);
    if (initialDiff) {
      setPayload(initialDiff);
      return;
    }
    void loadDiff();
  }, [open, initialDiff, loadDiff]);

  const parsedFiles = useMemo(() => parseUnifiedDiffFiles(payload?.diff ?? ""), [payload?.diff]);
  const totals = useMemo(
    () => parsedFiles.reduce((acc, f) => ({ added: acc.added + f.added, removed: acc.removed + f.removed }), { added: 0, removed: 0 }),
    [parsedFiles],
  );
  const visibleFiles = useMemo(
    () => (selectedFile === "__ALL__" ? parsedFiles : parsedFiles.filter((f) => f.filePath === selectedFile)),
    [parsedFiles, selectedFile],
  );

  if (!open) return null;

  const isMerged = Boolean(worktreeMerged || payload?.merged);
  const effectiveBranch = payload?.branchName || branchName || "worktree";

  const handleCopyDiff = async () => {
    if (!payload?.diff) return;
    try {
      await navigator.clipboard.writeText(payload.diff);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const handleMerge = async () => {
    if (merging || discarding) return;
    setMerging(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/subagents/${encodeURIComponent(agentId)}/worktree-merge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cleanup: true }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
        conflicts?: string[];
      };
      if (res.ok && data.ok) {
        setFeedback({ ok: true, text: data.message || `已成功合入分支 ${effectiveBranch} 到主分支。` });
        setPayload((prev) => (prev ? { ...prev, merged: true } : prev));
        onRefresh?.();
      } else {
        setFeedback({
          ok: false,
          text: data.error || "合入分支失败，主分支已保持干净未污染。",
          conflicts: data.conflicts,
        });
      }
    } catch (err) {
      setFeedback({ ok: false, text: (err as Error).message });
    } finally {
      setMerging(false);
    }
  };

  const handleDiscard = async () => {
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    if (discarding || merging) return;
    setDiscarding(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/subagents/${encodeURIComponent(agentId)}/worktree-discard`, {
        method: "POST",
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      if (res.ok && data.ok) {
        setFeedback({ ok: true, text: data.message || `已丢弃隔离分支 ${effectiveBranch}。` });
        setConfirmDiscard(false);
        onRefresh?.();
      } else {
        setFeedback({ ok: false, text: data.error || "丢弃分支失败。" });
      }
    } catch (err) {
      setFeedback({ ok: false, text: (err as Error).message });
    } finally {
      setDiscarding(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-zinc-950/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Worktree 变更审查 · ${memberName}`}
    >
      <div className="flex h-full w-full max-w-3xl flex-col bg-white shadow-2xl border-l border-zinc-200">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FileDiff className="h-4 w-4 text-sky-600 shrink-0" />
              <h3 className="truncate text-[14.5px] font-semibold text-zinc-900">
                Worktree 变更审查 · {memberName}
              </h3>
              {isMerged && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                  <Check className="h-3 w-3" /> 已合入
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px] text-zinc-500">
              <span className="inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-zinc-700">
                <GitBranch className="h-3 w-3 text-emerald-600" />
                {effectiveBranch}
              </span>
              {payload?.worktreePath && (
                <span className="truncate font-mono text-[11px] text-zinc-400" title={payload.worktreePath}>
                  {payload.worktreePath}
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {payload?.diff && (
              <button
                type="button"
                onClick={() => void handleCopyDiff()}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? "已复制" : "复制 Diff"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadDiff()}
              disabled={loading}
              title="刷新变更"
              className="rounded-lg border border-zinc-200 p-1.5 text-zinc-600 hover:bg-zinc-50 disabled:opacity-40 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="关闭"
              className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary & File Filter Chips */}
        <div className="border-b border-zinc-100 bg-zinc-50/70 px-5 py-2.5 space-y-2">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-medium text-zinc-700">
              共 {payload?.changedFiles.length ?? parsedFiles.length} 个变更文件
            </span>
            <div className="flex items-center gap-2 font-mono text-[11.5px] tabular-nums">
              <span className="text-emerald-700">+{totals.added}</span>
              <span className="text-rose-600">-{totals.removed}</span>
            </div>
          </div>
          {parsedFiles.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedFile("__ALL__")}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                  selectedFile === "__ALL__"
                    ? "bg-zinc-900 text-white"
                    : "border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100"
                }`}
              >
                全部文件 ({parsedFiles.length})
              </button>
              {parsedFiles.map((f) => (
                <button
                  key={f.filePath}
                  type="button"
                  onClick={() => setSelectedFile(f.filePath)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-[11px] cursor-pointer ${
                    selectedFile === f.filePath
                      ? "bg-sky-600 text-white"
                      : "border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100"
                  }`}
                >
                  <span className="max-w-[200px] truncate">{f.filePath}</span>
                  <span className={selectedFile === f.filePath ? "text-emerald-200" : "text-emerald-600"}>
                    +{f.added}
                  </span>
                  <span className={selectedFile === f.filePath ? "text-rose-200" : "text-rose-600"}>
                    -{f.removed}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div
            className={`mx-5 mt-3 rounded-lg border px-3 py-2 text-[12px] ${
              feedback.ok
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-rose-200 bg-rose-50 text-rose-800"
            }`}
          >
            <div className="flex items-start gap-2">
              {feedback.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
              <div className="min-w-0">
                <div>{feedback.text}</div>
                {feedback.conflicts && feedback.conflicts.length > 0 && (
                  <div className="mt-1 font-mono text-[11px]">
                    冲突文件: {feedback.conflicts.join(", ")}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Diff Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>正在加载 Worktree Diff...</span>
            </div>
          ) : !payload || (!payload.available && !payload.diff) ? (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-6 text-center text-[12.5px] text-zinc-500">
              {payload?.error || "当前分支暂无可审查的代码改动。"}
            </div>
          ) : visibleFiles.length === 0 ? (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-6 text-center text-[12.5px] text-zinc-500">
              Worktree 工作区干净，暂无未合入改动。
            </div>
          ) : (
            visibleFiles.map((file) => (
              <div key={file.filePath} className="overflow-hidden rounded-xl border border-zinc-200 bg-zinc-950">
                <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900 px-3.5 py-2 text-[11.5px]">
                  <span className="font-mono font-medium text-zinc-200">{file.filePath}</span>
                  <span className="font-mono text-[11px] tabular-nums">
                    <span className="text-emerald-400">+{file.added}</span>{" "}
                    <span className="text-rose-400">-{file.removed}</span>
                  </span>
                </div>
                <div className="overflow-x-auto py-2 font-mono text-[11px] leading-relaxed">
                  {file.lines.map((ln, idx) => (
                    <div key={idx} className={`whitespace-pre px-3.5 ${LINE_STYLE[ln.kind]}`}>
                      {ln.text || " "}
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer Actions */}
        {isLive && !isMerged && (
          <div className="flex items-center justify-between gap-3 border-t border-zinc-200 bg-zinc-50 px-5 py-3">
            <button
              type="button"
              disabled={discarding || merging}
              onClick={() => void handleDiscard()}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium cursor-pointer disabled:opacity-40 ${
                confirmDiscard
                  ? "border-rose-600 bg-rose-600 text-white hover:bg-rose-700"
                  : "border-rose-200 bg-white text-rose-700 hover:bg-rose-50"
              }`}
            >
              {discarding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              <span>{confirmDiscard ? "确认丢弃分支？" : "丢弃分支"}</span>
            </button>

            <div className="flex items-center gap-2">
              {confirmDiscard && (
                <button
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                  className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-600 hover:bg-zinc-100 cursor-pointer"
                >
                  取消
                </button>
              )}
              <button
                type="button"
                disabled={merging || discarding || !payload?.available}
                onClick={() => void handleMerge()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-emerald-700 disabled:opacity-40 cursor-pointer"
              >
                {merging ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitMerge className="h-3.5 w-3.5" />}
                <span>{merging ? "正在合入..." : "合入主分支"}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
