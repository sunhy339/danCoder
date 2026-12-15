import React, { useCallback, useEffect, useState } from "react";
import { Check, GitBranch, GitMerge, Loader2, MessageSquarePlus, Play, RefreshCw, Send, Trash2 } from "lucide-react";

interface FileChange {
  status: string;
  path: string;
  additions: number;
  deletions: number;
}

interface DiffSnapshot {
  worktreePath: string;
  branch: string;
  changedFiles: FileChange[];
  diffStat: string;
  diffText: string;
  truncated: boolean;
}

interface NodeDiffViewerProps {
  worktreePath?: string;
  worktreeBranch?: string;
  onSendAnnotation?: (annotationText: string) => void;
  onWorktreeResolved?: (action: "merged" | "discarded") => void;
}

export const NodeDiffViewer: React.FC<NodeDiffViewerProps> = ({
  worktreePath,
  worktreeBranch,
  onSendAnnotation,
  onWorktreeResolved,
}) => {
  const [data, setData] = useState<DiffSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [merging, setMerging] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifySummary, setVerifySummary] = useState<{ passed: boolean; text: string } | null>(null);
  const [annotatingLine, setAnnotatingLine] = useState<{ idx: number; content: string } | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [copiedNote, setCopiedNote] = useState(false);

  const loadDiff = useCallback(async () => {
    setLoading(true);
    try {
      const qs = worktreePath ? `?path=${encodeURIComponent(worktreePath)}` : "";
      const res = await fetch(`/api/workflow/worktree/diff${qs}`);
      const json = await res.json();
      if (json.ok) setData(json);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [worktreePath]);

  useEffect(() => {
    void loadDiff();
  }, [loadDiff]);

  const handleVerify = async () => {
    const wtPath = worktreePath || data?.worktreePath;
    if (!wtPath) return;
    setVerifying(true);
    setNotice(null);
    try {
      const res = await fetch("/api/workflow/worktree/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          worktreePath: wtPath,
          commands: [{ id: "typecheck", label: "类型检查", command: "npm run typecheck" }],
        }),
      });
      const json = await res.json();
      if (json.ok && json.report) {
        const passed = json.report.status === "verified_unapplied";
        const first = json.report.checks?.[0];
        setVerifySummary({
          passed,
          text: `${json.report.statusLabel}${first ? `（退出码 ${first.exitCode} · ${first.durationMs}ms）` : ""}`,
        });
      } else {
        setNotice(json.error || "工程验收失败");
      }
    } catch (err) {
      setNotice((err as Error).message || "工程验收请求失败");
    } finally {
      setVerifying(false);
    }
  };

  const handleMerge = async () => {
    const branch = worktreeBranch || data?.branch;
    if (!branch) return;
    setMerging(true);
    setNotice(null);
    try {
      const res = await fetch("/api/workflow/worktree/safe-apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch }),
      });
      const json = await res.json();
      setNotice(json.error || json.message || (json.ok ? "已安全应用到当前项目（未自动推送）" : "应用已阻止，请先处理原项目改动"));
      if (json.ok) {
        onWorktreeResolved?.("merged");
        void loadDiff();
      }
    } catch (err) {
      setNotice((err as Error).message || "应用失败");
    } finally {
      setMerging(false);
    }
  };

  const handleDiscardWorktree = async () => {
    const wtPath = worktreePath || data?.worktreePath;
    const branch = worktreeBranch || data?.branch;
    if (!wtPath) return;
    setCleaning(true);
    setNotice(null);
    try {
      const res = await fetch("/api/workflow/worktree/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ worktreePath: wtPath, branch }),
      });
      const json = await res.json();
      if (json.ok) {
        setNotice("已丢弃改动并清理独立 Worktree");
        setData(null);
        onWorktreeResolved?.("discarded");
      } else {
        setNotice(json.error || json.message || "清理失败");
      }
    } catch (err) {
      setNotice((err as Error).message || "清理失败");
    } finally {
      setCleaning(false);
    }
  };

  const handleSubmitNote = () => {
    if (!annotatingLine || !noteDraft.trim()) return;
    const formatted = `[Diff 行批注 #${annotatingLine.idx + 1}] \`${annotatingLine.content.trim().slice(0, 120)}\`\n修改意见：${noteDraft.trim()}`;
    if (onSendAnnotation) {
      onSendAnnotation(formatted);
    } else {
      navigator.clipboard?.writeText(formatted).catch(() => {});
      setCopiedNote(true);
      window.setTimeout(() => setCopiedNote(false), 1800);
    }
    setNotice("已生成行级批注（可直接粘贴到节点指令或发回修复）");
    setAnnotatingLine(null);
    setNoteDraft("");
  };

  const diffLines = (data?.diffText ?? "").split(/\r?\n/).slice(0, 320);
  const effectiveBranch = worktreeBranch || data?.branch;
  const canMerge = Boolean(effectiveBranch && effectiveBranch.startsWith("dancoder-wf/"));

  return (
    <div className="flex h-full flex-col bg-[var(--dc-pane-surface)] text-[11.5px]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--dc-pane-divider)] px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-zinc-600">
          <GitBranch className="h-3 w-3 shrink-0 text-zinc-400" />
          <span className="truncate font-mono">{effectiveBranch || "主工作区"}</span>
          {data && (
            <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
              {data.changedFiles.length} 文件
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {canMerge && (
            <>
              <button
                type="button"
                onClick={() => void handleVerify()}
                disabled={verifying || merging || cleaning}
                title="在独立工作副本中运行真实工程验收"
                className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer disabled:opacity-50"
              >
                {verifying ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                运行验收
              </button>
              <button
                type="button"
                onClick={() => void handleMerge()}
                disabled={merging || cleaning}
                title="应用前自动重查原项目本地修改，有冲突则停止"
                className="inline-flex items-center gap-1 rounded-md bg-zinc-900 px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
              >
                {merging ? <Loader2 className="h-3 w-3 animate-spin" /> : <GitMerge className="h-3 w-3" />}
                确认应用到项目
              </button>
              <button
                type="button"
                onClick={() => void handleDiscardWorktree()}
                disabled={merging || cleaning}
                title="放弃此副本改动并清理独立工作副本"
                className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10.5px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer disabled:opacity-50"
              >
                {cleaning ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                丢弃副本
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void loadDiff()}
            className="rounded-md border border-zinc-200 bg-white p-1 text-zinc-500 hover:text-zinc-800 cursor-pointer"
            title="刷新差异"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>
      {verifySummary && (
        <div
          className={`border-b px-2.5 py-1 text-[11px] font-medium ${
            verifySummary.passed
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-700"
          }`}
        >
          工程验收：{verifySummary.text}
        </div>
      )}

      {notice && (
        <div className="border-b border-emerald-200 bg-emerald-50/80 px-2.5 py-1 text-[11px] text-emerald-800">
          {copiedNote && <Check className="mr-1 inline h-3 w-3" />}
          {notice}
        </div>
      )}

      {loading && !data ? (
        <div className="flex flex-1 items-center justify-center gap-1.5 text-zinc-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> 读取工作区 Diff...
        </div>
      ) : !data || (data.changedFiles.length === 0 && !data.diffText) ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 p-4 text-center text-zinc-400">
          <span>当前工作区暂无未提交代码变更</span>
          <span className="text-[10.5px]">节点写入代码后点击右上角刷新，即可逐行查看与批注 Diff</span>
        </div>
      ) : (
        <div className="flex-1 overflow-auto font-mono text-[10.5px] leading-[1.55]">
          {data.changedFiles.length > 0 && (
            <div className="flex flex-wrap gap-1 border-b border-[var(--dc-pane-divider)] bg-zinc-50/70 px-2.5 py-1.5">
              {data.changedFiles.slice(0, 12).map((f) => (
                <span
                  key={f.path}
                  className="inline-flex items-center gap-1 rounded border border-zinc-200/80 bg-white px-1.5 py-0.5 text-[10px] text-zinc-700"
                >
                  <span className="font-semibold text-zinc-500">{f.status}</span>
                  <span className="max-w-[160px] truncate">{f.path}</span>
                  {f.additions > 0 && <span className="text-emerald-600">+{f.additions}</span>}
                  {f.deletions > 0 && <span className="text-rose-600">-{f.deletions}</span>}
                </span>
              ))}
            </div>
          )}

          <div className="py-1">
            {diffLines.map((line, idx) => {
              const isAdd = line.startsWith("+") && !line.startsWith("+++");
              const isDel = line.startsWith("-") && !line.startsWith("---");
              const isHunk = line.startsWith("@@");
              const isHeader = line.startsWith("diff --git") || line.startsWith("+++") || line.startsWith("---");
              const rowCls = isAdd
                ? "bg-[var(--dc-diff-add)] text-emerald-950 dark:text-emerald-200"
                : isDel
                  ? "bg-[var(--dc-diff-del)] text-rose-950 dark:text-rose-200"
                  : isHunk
                    ? "bg-blue-50/70 text-blue-700"
                    : isHeader
                      ? "bg-zinc-100/70 font-semibold text-zinc-700"
                      : "text-zinc-600";
              return (
                <div key={idx}>
                  <div
                    onClick={() => setAnnotatingLine({ idx, content: line })}
                    className={`group/line flex cursor-pointer items-start gap-1.5 px-2 hover:brightness-95 ${rowCls}`}
                    title="点击对该行添加批注"
                  >
                    <span className="w-6 shrink-0 select-none text-right text-[9.5px] opacity-40">{idx + 1}</span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">{line || " "}</span>
                    <MessageSquarePlus className="mt-0.5 h-3 w-3 shrink-0 opacity-0 group-hover/line:opacity-60" />
                  </div>
                  {annotatingLine?.idx === idx && (
                    <div className="mx-2 my-1 flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white p-1.5 shadow-xs font-sans">
                      <input
                        autoFocus
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleSubmitNote();
                          if (e.key === "Escape") setAnnotatingLine(null);
                        }}
                        placeholder="写下针对这一行的修改批注，Enter 生成..."
                        className="min-w-0 flex-1 bg-transparent px-1.5 text-[11px] text-zinc-800 outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleSubmitNote}
                        className="inline-flex items-center gap-1 rounded bg-zinc-900 px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                      >
                        <Send className="h-2.5 w-2.5" /> 批注
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
