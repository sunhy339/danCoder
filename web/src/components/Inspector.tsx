import React, { useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  FileCode2,
  FileDiff,
  Folder,
  FolderOpen,
  GitBranch,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
  Zap,
} from "lucide-react";
import type { AppState, FileEntry, GitChange } from "../types";
import { CodeFileView, DiffView } from "./MarkdownView";

export interface OpenWorkbenchTab {
  id: string;
  title: string;
  kind: "file" | "diff";
  path: string;
  content: string;
}

interface InspectorProps {
  state: AppState;
  activeTab: string;
  setActiveTab: (id: string) => void;
  openTabs: OpenWorkbenchTab[];
  onOpenFileTab: (relPath: string) => void;
  onOpenDiffTab: (relPath: string) => void;
  onCloseTab: (id: string) => void;
  onAttachFile: (relPath: string) => void;
  onRefresh: () => void;
  onQuickCommand: (cmd: string) => void;
}

function fmtK(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n || 0);
}

export const Inspector: React.FC<InspectorProps> = ({
  state,
  activeTab,
  setActiveTab,
  openTabs,
  onOpenFileTab,
  onOpenDiffTab,
  onCloseTab,
  onAttachFile,
  onRefresh,
  onQuickCommand,
}) => {
  const [treeMap, setTreeMap] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [gitChanges, setGitChanges] = useState<GitChange[]>([]);

  const loadDir = async (dir: string) => {
    try {
      const res = await fetch(`/api/files?dir=${encodeURIComponent(dir)}`);
      const data = (await res.json()) as { entries?: FileEntry[] };
      setTreeMap((prev) => ({ ...prev, [dir]: data.entries ?? [] }));
    } catch {
      // ignore
    }
  };

  const loadGitChanges = async () => {
    try {
      const res = await fetch("/api/git-changes");
      const data = (await res.json()) as { files?: GitChange[] };
      setGitChanges(data.files ?? []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadDir("");
    void loadGitChanges();
  }, [state.checkpoints.length, state.usage.totalTokens]);

  const toggleDir = (relPath: string) => {
    const next = !expanded[relPath];
    setExpanded((prev) => ({ ...prev, [relPath]: next }));
    if (next && !treeMap[relPath]) void loadDir(relPath);
  };

  const renderTree = (dir: string, depth = 0): React.ReactNode => {
    const entries = treeMap[dir] ?? [];
    return entries.map((ent) => {
      const isOpen = Boolean(expanded[ent.path]);
      return (
        <div key={ent.path}>
          <div
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className="group flex items-center justify-between rounded-md py-1 pr-2 text-[12.5px] text-zinc-700 hover:bg-zinc-100 cursor-pointer"
            onClick={() => (ent.isDir ? toggleDir(ent.path) : onOpenFileTab(ent.path))}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {ent.isDir ? (
                <>
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  )}
                  {isOpen ? (
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-blue-500/80" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-3.5 shrink-0" />
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                </>
              )}
              <span className="truncate">{ent.name}</span>
            </div>
            <button
              title={`引用 @${ent.path}`}
              onClick={(e) => {
                e.stopPropagation();
                onAttachFile(ent.isDir ? `${ent.path}/` : ent.path);
              }}
              className="hidden rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-blue-600 hover:bg-blue-600 hover:text-white group-hover:inline-block cursor-pointer"
            >
              @
            </button>
          </div>
          {ent.isDir && isOpen && renderTree(ent.path, depth + 1)}
        </div>
      );
    });
  };

  const pct = Math.min(100, Math.round((state.contextTokens / Math.max(1, state.maxContextTokens)) * 100));
  const compactPct = Math.round((state.compactThresholdRatio || 0.8) * 100);
  const currentOpenTab = openTabs.find((t) => t.id === activeTab);

  return (
    <aside className="flex h-full w-full flex-col bg-white">
      {/* CC-Haha Style Multi-Tab Bar — exact h-11 alignment with top bar */}
      <div className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-b border-[#EAEAEA] bg-[#FAFAFA] px-2.5">
        {[
          { id: "harness", label: "Harness 透视" },
          { id: "files", label: "文件" },
          { id: "changes", label: `变更 (${gitChanges.length})` },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`shrink-0 rounded-md px-2.5 py-1 text-[12px] transition-colors cursor-pointer ${
              activeTab === t.id
                ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                : "text-zinc-500 hover:text-zinc-800"
            }`}
          >
            {t.label}
          </button>
        ))}

        {openTabs.map((ot) => (
          <div
            key={ot.id}
            onClick={() => setActiveTab(ot.id)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[12px] cursor-pointer ${
              activeTab === ot.id
                ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                : "text-zinc-500 hover:text-zinc-800"
            }`}
          >
            <span className="font-mono text-[10px] font-bold text-blue-600">
              {ot.kind === "diff" ? "DIFF" : "TS"}
            </span>
            <span className="max-w-[110px] truncate">{ot.title}</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                onCloseTab(ot.id);
              }}
              className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-3.5">
        {currentOpenTab ? (
          currentOpenTab.kind === "diff" ? (
            <DiffView diff={currentOpenTab.content} maxLines={500} />
          ) : (
            <CodeFileView filePath={currentOpenTab.path} content={currentOpenTab.content} />
          )
        ) : activeTab === "files" ? (
          (treeMap[""] ?? []).length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center py-20 text-center text-zinc-400">
              <Folder className="mb-2.5 h-8 w-8 stroke-[1.5] text-zinc-300" />
              <div className="text-[13px] font-medium text-zinc-500">当前工作区暂无文件</div>
              <div className="mt-1 text-[11.5px] text-zinc-400">
                在左侧让 DanCoder 创建文件后会实时出现在这里
              </div>
            </div>
          ) : (
            <div>{renderTree("")}</div>
          )
        ) : activeTab === "changes" ? (
          <div className="space-y-4">
            <div>
              <div className="mb-2 flex items-center justify-between text-[12px] font-semibold text-zinc-700">
                <span className="inline-flex items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5 text-emerald-600" /> 工作区未提交改动
                </span>
                <button
                  onClick={() => onOpenDiffTab("")}
                  className="text-[11.5px] font-medium text-blue-600 hover:underline cursor-pointer"
                >
                  全部 Diff
                </button>
              </div>
              {gitChanges.length === 0 ? (
                <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-4 text-center text-[12px] text-zinc-400">
                  工作区干净，暂无未提交改动
                </div>
              ) : (
                <div className="space-y-1">
                  {gitChanges.map((f) => (
                    <button
                      key={f.path}
                      onClick={() => onOpenDiffTab(f.path)}
                      className="flex w-full items-center justify-between rounded-lg border border-zinc-200/80 bg-white px-2.5 py-1.5 text-left text-[12px] hover:border-blue-300 hover:bg-blue-50/30 cursor-pointer"
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <FileDiff className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        <span className="truncate font-mono text-zinc-800">{f.path}</span>
                      </span>
                      <span className="ml-2 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-zinc-600">
                        {f.status}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Rewind Time Machine */}
            <div>
              <div className="mb-2 flex items-center justify-between text-[12px] font-semibold text-zinc-700">
                <span className="inline-flex items-center gap-1.5">
                  <History className="h-3.5 w-3.5 text-amber-600" /> 时光机检查点 (/rewind)
                </span>
                <span className="font-mono text-[11px] text-zinc-400">{state.checkpoints.length}</span>
              </div>
              {state.checkpoints.length === 0 ? (
                <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-3 text-[12px] text-zinc-400">
                  每轮对话修改文件前会自动留存无污染快照
                </div>
              ) : (
                <div className="space-y-1.5">
                  {[...state.checkpoints].reverse().slice(0, 10).map((cp) => (
                    <div
                      key={cp.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12px] text-zinc-800">
                          <span className="font-mono text-zinc-400">T{cp.turnIndex}</span> {cp.promptPreview}
                        </div>
                        <div className="font-mono text-[10.5px] text-zinc-400">
                          {Object.keys(cp.files || {}).length} 个文件快照
                        </div>
                      </div>
                      <button
                        onClick={() => onQuickCommand(`/rewind ${cp.id}`)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" /> 回退
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Harness Telemetry Tab */
          <div className="space-y-3.5">
            <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-3.5">
              <div className="mb-2 flex items-center justify-between text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-800">
                  <Activity className="h-3.5 w-3.5 text-blue-600" /> 上下文与缓存透视
                </span>
                <button
                  onClick={() => {
                    onRefresh();
                    void loadGitChanges();
                  }}
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="relative h-2 overflow-hidden rounded-full bg-zinc-200">
                <div
                  className={`h-full transition-all ${
                    pct >= compactPct ? "bg-rose-500" : pct >= 65 ? "bg-amber-500" : "bg-blue-600"
                  }`}
                  style={{ width: `${pct}%` }}
                />
                <div className="absolute top-0 bottom-0 w-0.5 bg-white" style={{ left: "65%" }} />
                <div className="absolute top-0 bottom-0 w-0.5 bg-amber-600" style={{ left: `${compactPct}%` }} />
              </div>
              <div className="mt-1.5 flex justify-between font-mono text-[10.5px] text-zinc-500">
                <span>{fmtK(state.contextTokens)} ({pct}%)</span>
                <span>65%微压缩 · {compactPct}%摘要</span>
                <span>{fmtK(state.maxContextTokens)}</span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-zinc-200/80 bg-white p-2">
                  <div className="text-[10.5px] text-zinc-400">Prompt 缓存命中</div>
                  <div className="font-mono text-[14px] font-bold text-emerald-600">{state.cacheHitRate}%</div>
                </div>
                <div className="rounded-lg border border-zinc-200/80 bg-white p-2">
                  <div className="text-[10.5px] text-zinc-400">预估会话花费</div>
                  <div className="font-mono text-[14px] font-bold text-zinc-900">${state.estimatedCostUsd.toFixed(4)}</div>
                </div>
              </div>
              <button
                onClick={() => onQuickCommand("/compact")}
                className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
              >
                <Zap className="h-3.5 w-3.5 text-amber-500" /> 立即执行上下文压缩 (/compact)
              </button>
            </div>

            {/* Live Plan */}
            <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-3.5">
              <div className="mb-2 text-[12.5px] font-semibold text-zinc-800">实时执行计划 (Plan)</div>
              {state.plan && state.plan.steps.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="text-[12px] font-medium text-zinc-900">{state.plan.goal}</div>
                  {state.plan.steps.map((s) => (
                    <div key={s.id} className="flex items-start gap-2 text-[12px]">
                      {s.status === "done" ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      ) : s.status === "in_progress" ? (
                        <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
                      ) : (
                        <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-300" />
                      )}
                      <span className={s.status === "done" ? "text-zinc-400 line-through" : "text-zinc-700"}>
                        {s.title}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[12px] text-zinc-400">暂无活动计划，可输入 /plan 启动只读规划</div>
              )}
            </div>

            {/* Runtime Summary */}
            <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-3.5 space-y-2">
              <div className="text-[12.5px] font-semibold text-zinc-800">LSP / MCP / 后台任务</div>
              <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-zinc-500">
                {state.lspSummary}
                {"\n\n"}
                {state.mcpSummary}
                {"\n\n"}
                {state.tasksSummary}
              </pre>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
