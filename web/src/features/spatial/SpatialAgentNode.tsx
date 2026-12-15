import { memo, useEffect, useRef, useState } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  ArrowRight,
  FileDiff,
  GitBranch,
  GitFork,
  Loader2,
  MessageSquare,
  RotateCcw,
  Send,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import { Dropdown } from "../../components/Dropdown";
import { MarkdownView } from "../../components/MarkdownView";
import { NodeDiffViewer } from "../workflow/canvas/NodeDiffViewer";
import { SpatialTerminalPane } from "./SpatialTerminalPane";
import type { SpatialAgentNodeData } from "./types";

export const SpatialAgentNode = memo<NodeProps<Node<SpatialAgentNodeData>>>(({ data, selected }) => {
  const {
    window: win,
    agentOptions,
    upstreamTitles,
    downstreamCount,
    convergence,
    onUpdateWindow,
    onRunPrompt,
    onCancelRun,
    onHandoffToDownstream,
    onSpawnRaceSibling,
    onDeleteWindow,
  } = data;

  const [hasDraft, setHasDraft] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const composerRef = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (win.activeTab === "chat" && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [win.messages.length, win.activeTab, win.status]);

  const submit = () => {
    const text = (composerRef.current?.value ?? "").trim();
    if (!text || win.status === "running") return;
    if (composerRef.current) composerRef.current.value = "";
    setHasDraft(false);
    onRunPrompt(win.id, text);
  };

  const commitTitle = () => {
    setEditingTitle(false);
    const cleaned = (titleInputRef.current?.value ?? "").trim();
    if (cleaned && cleaned !== win.title) {
      onUpdateWindow(win.id, { title: cleaned });
    }
  };

  const isTerminalOnly = win.kind === "terminal";

  return (
    <div className="relative h-[410px] w-[500px]">
      {/* Left/Right Handoff Handles outside overflow-hidden so dragging works cleanly */}
      <Handle
        type="target"
        position={Position.Left}
        className="!-left-[8px] !z-30 !h-4 !w-4 !cursor-crosshair !border-2 !border-white !bg-zinc-400 !shadow-xs hover:!scale-125 hover:!bg-zinc-900"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!-right-[8px] !z-30 !h-4 !w-4 !cursor-crosshair !border-2 !border-white !bg-zinc-500 !shadow-xs hover:!scale-125 hover:!bg-zinc-900"
      />

      <div
        data-selected={selected ? "true" : "false"}
        className="dc-pane-card flex h-full w-full flex-col overflow-hidden"
      >

      {/* Quiet Drag Header (Orca + TermCanvas) */}
      <div className="dc-pane-header cursor-grab active:cursor-grabbing select-none">
        <div className="flex min-w-0 items-center gap-2">
          <span className="dc-state-dot" data-state={win.status} />
          {editingTitle ? (
            <input
              ref={titleInputRef}
              autoFocus
              defaultValue={win.title}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") commitTitle();
                if (e.key === "Escape") {
                  setEditingTitle(false);
                }
              }}
              className="nodrag nopan w-28 rounded border border-zinc-300 bg-white px-1.5 py-0.5 text-[11px] font-medium text-zinc-900 outline-none"
            />
          ) : (
            <span
              onDoubleClick={(e) => {
                e.stopPropagation();
                setEditingTitle(true);
              }}
              title="双击重命名窗口"
              className="max-w-[115px] truncate font-semibold text-[var(--dc-text)]"
            >
              {win.title}
            </span>
          )}

          {!isTerminalOnly && (
            <div className="nodrag nopan w-[132px]" onMouseDown={(e) => e.stopPropagation()}>
              <Dropdown
                value={win.agent}
                options={agentOptions}
                onChange={(v) => onUpdateWindow(win.id, { agent: v })}
              />
            </div>
          )}
        </div>

        <div className="nodrag nopan flex shrink-0 items-center gap-1" onMouseDown={(e) => e.stopPropagation()}>
          {!isTerminalOnly && (
            <>
              <button
                type="button"
                onClick={() => onUpdateWindow(win.id, { isolateWorktree: !win.isolateWorktree })}
                title={
                  win.isolateWorktree
                    ? `已开启独立 Git Worktree 隔离${win.worktreeBranch ? ` (${win.worktreeBranch})` : ""}`
                    : "点击开启独立 Git Worktree 隔离（防并行改文件冲突）"
                }
                className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
                  win.isolateWorktree
                    ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                    : "text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700"
                }`}
              >
                <GitBranch className="h-2.5 w-2.5" />
                WT
              </button>

              <div className="dc-pill-tabs">
                <button
                  type="button"
                  className="dc-pill-tab"
                  data-active={win.activeTab === "chat"}
                  onClick={() => onUpdateWindow(win.id, { activeTab: "chat" })}
                >
                  <MessageSquare className="h-2.5 w-2.5" /> 对话
                </button>
                <button
                  type="button"
                  className="dc-pill-tab"
                  data-active={win.activeTab === "terminal"}
                  onClick={() => onUpdateWindow(win.id, { activeTab: "terminal" })}
                >
                  <Terminal className="h-2.5 w-2.5" /> 终端
                </button>
                <button
                  type="button"
                  className="dc-pill-tab"
                  data-active={win.activeTab === "diff"}
                  onClick={() => onUpdateWindow(win.id, { activeTab: "diff" })}
                >
                  <FileDiff className="h-2.5 w-2.5" />
                  Diff
                  {(win.changedFilesCount ?? 0) > 0 && (
                    <span className="ml-0.5 rounded-full bg-zinc-900 px-1 text-[9px] text-white">
                      {win.changedFilesCount}
                    </span>
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={() => onSpawnRaceSibling(win.id)}
                title="创建并行赛马对比窗口（独立 Worktree 跑同一需求）"
                className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer"
              >
                <GitFork className="h-3 w-3" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDeleteWindow(win.id);
            }}
            title="关闭此窗口"
            className="rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {!isTerminalOnly && (
        <details className="nodrag nopan border-b px-3 py-1 text-xs" onKeyDown={e => e.stopPropagation()}>
          <summary className="cursor-pointer">输出验收 · {win.acceptance ? (win.acceptance.mode === 'json' ? 'JSON 对象' : '精确文本') : '未启用'}</summary>
          <fieldset disabled={win.status === 'running'} className="grid gap-2 py-2">
            <div className="flex gap-2">
              {(['off', 'exact', 'json'] as const).map(mode => (
                <button key={mode} type="button" className="rounded border px-2 py-1 aria-pressed:bg-zinc-200"
                  aria-pressed={(win.acceptance?.mode ?? 'off') === mode}
                  onClick={() => { if (mode !== win.acceptance?.mode) onUpdateWindow(win.id, { acceptance: mode === 'off' ? undefined : { mode, value: '', retry: false } }); }}>
                  {mode === 'off' ? '关闭' : mode === 'exact' ? '精确文本' : 'JSON 对象'}
                </button>
              ))}
            </div>
            {win.acceptance && <>
              <textarea className="nowheel rounded border p-1" rows={2} value={win.acceptance.value}
                placeholder={win.acceptance.mode === 'exact' ? '期望的完整回复，忽略首尾空白' : '必需的顶层字段，用英文逗号分隔；留空仅检查对象'}
                onChange={e => onUpdateWindow(win.id, { acceptance: { ...win.acceptance!, value: e.target.value } })} />
              <label><input type="checkbox" checked={win.acceptance.retry}
                onChange={e => onUpdateWindow(win.id, { acceptance: { ...win.acceptance!, retry: e.target.checked } })} /> 失败自动重试一次（可能重复写入和计费）</label>
              <span>仅检查下次回复，不校验文件。失败后暂停此路径。</span>
            </>}
          </fieldset>
        </details>
      )}
      {/* Sub-header: Upstream Handoff / Convergence Policy / Stale / Version Strip */}
      {(upstreamTitles.length > 0 || win.worktreeBranch || win.stale || win.lastResult) && !isTerminalOnly && (
        <div className="nodrag nopan flex items-center justify-between gap-1.5 border-b border-[var(--dc-pane-divider)] bg-zinc-50/70 px-2.5 py-1 text-[10.5px] text-zinc-500">
          <div className="flex min-w-0 items-center gap-1.5 truncate">
            {upstreamTitles.length > 0 && (
              <span className="truncate">
                上游：<strong className="font-medium text-zinc-700">{upstreamTitles.join(" + ")}</strong>
              </span>
            )}
            {convergence && convergence.totalRequired >= 2 && (
              <button
                type="button"
                title={`当前汇合策略：${convergence.policy}（点击切换 ALL / ANY）· ${convergence.reason}`}
                onClick={() =>
                  onUpdateWindow(win.id, { joinPolicy: convergence.policy === "ALL" ? "ANY" : "ALL" })
                }
                className="shrink-0 rounded border border-zinc-300 bg-white px-1.5 py-0 text-[9.5px] font-semibold text-zinc-700 hover:bg-zinc-100 cursor-pointer"
              >
                {convergence.policy}
              </button>
            )}
            {convergence && convergence.hasDependencyEdges && (
              <span
                title={convergence.reason}
                className={`shrink-0 rounded px-1.5 py-0 text-[9.5px] font-medium ${
                  convergence.ready
                    ? "bg-emerald-50 text-emerald-700"
                    : convergence.blocked
                      ? "bg-amber-50 text-amber-800"
                      : "bg-zinc-100 text-zinc-600"
                }`}
              >
                {convergence.ready ? `就绪 ${convergence.satisfiedCount}/${convergence.totalRequired}` : `等待 ${convergence.satisfiedCount}/${convergence.totalRequired}`}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {win.stale && (
              <span
                title={win.staleReason || "上游已重跑，当前结果已过期"}
                className="rounded bg-amber-100 px-1.5 py-0 text-[9.5px] font-medium text-amber-900"
              >
                结果已过期
              </span>
            )}
            {win.lastResult && (
              <span
                title={`run: ${win.lastResult.runId} · attempt #${win.lastResult.attempt} · status: ${win.lastResult.status}`}
                className="rounded bg-zinc-200/70 px-1 py-0 font-mono text-[9.5px] text-zinc-600"
              >
                v{win.lastResult.resultVersion}
              </span>
            )}
            {win.worktreeBranch && (
              <span className="rounded bg-emerald-50 px-1.5 py-0 font-mono text-[9.5px] text-emerald-700">
                {win.worktreeBranch}
              </span>
            )}
            {win.lastUsage && win.lastUsage.totalTokens > 0 && (
              <span
                title={`Prompt: ${win.lastUsage.promptTokens} · Completion: ${win.lastUsage.completionTokens} · Cached: ${win.lastUsage.cachedTokens ?? 0}${typeof win.lastTtftMs === "number" ? ` · TTFT: ${win.lastTtftMs}ms` : ""}`}
                className="rounded bg-blue-50 px-1.5 py-0 font-mono text-[9.5px] text-blue-700"
              >
                {win.lastUsage.totalTokens >= 1000
                  ? `${(win.lastUsage.totalTokens / 1000).toFixed(1)}k tok`
                  : `${win.lastUsage.totalTokens} tok`}
                {typeof win.lastCostUsd === "number" ? ` · $${win.lastCostUsd.toFixed(4)}` : ""}
              </span>
            )}
          </div>
        </div>
      )}

      {convergence?.hasDependencyEdges && !convergence.ready && win.status !== 'running' && (
        <div role="status" className="shrink-0 truncate border-b border-amber-100 bg-amber-50 px-3 py-1 text-[11px] text-amber-900" title={convergence.reason}>
          {convergence.reason}
        </div>
      )}
      <div className="nodrag nopan nowheel min-h-0 flex-1 overflow-hidden">
        {isTerminalOnly || win.activeTab === "terminal" ? (
          <SpatialTerminalPane termId={`sp_${win.id}`} cwd={win.worktreePath} />
        ) : win.activeTab === "diff" ? (
          <NodeDiffViewer
            worktreePath={win.worktreePath}
            worktreeBranch={win.worktreeBranch}
            onSendAnnotation={(note) => {
              onUpdateWindow(win.id, { activeTab: "chat" });
              onRunPrompt(win.id, `请根据以下行级代码批注直接修复代码：\n\n${note}`);
            }}
            onWorktreeResolved={(action) => {
              if (action === "discarded") {
                onUpdateWindow(win.id, {
                  worktreePath: undefined,
                  worktreeBranch: undefined,
                  changedFilesCount: 0,
                });
              } else {
                onUpdateWindow(win.id, { changedFilesCount: 0 });
              }
            }}
          />
        ) : (
          <div className="flex h-full flex-col">
            <div ref={scrollRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3 text-[12px]">
              {win.status === "stuck" && (
                <div className="rounded-lg border border-orange-200 bg-orange-50 px-2.5 py-1.5 text-[11px] text-orange-900">
                  节点报告卡住（<code>{win.stuckReason || "stuck"}</code>），请直接回复补充信息或切到「终端」处理。
                </div>
              )}
              {win.messages.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-zinc-400">
                  <span className="text-[12.5px] font-medium text-zinc-500">直接输入需求即可指挥 {win.agent}</span>
                  <span className="text-[11px]">
                    可从右侧拖拽连线到其他窗口接力，或点右上角「WT」隔离代码分支
                  </span>
                </div>
              ) : (
                win.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-xl px-3 py-2 leading-relaxed ${
                      m.role === "user"
                        ? "ml-6 bg-zinc-900 text-white"
                        : m.role === "system"
                          ? "border border-rose-200 bg-rose-50 text-rose-800"
                          : "mr-3 border border-zinc-200/80 bg-zinc-50/90 text-zinc-800"
                    }`}
                  >
                    {m.role === "assistant" && m.toolLogs && m.toolLogs.length > 0 && (
                      <details className="mb-1.5 rounded-lg border border-zinc-200/80 bg-white/90 px-2 py-1 text-[10.5px] text-zinc-600">
                        <summary className="cursor-pointer select-none font-medium text-zinc-700">
                          工具调用与执行轨迹（{m.toolLogs.length} 步）
                        </summary>
                        <div className="mt-1 max-h-32 space-y-0.5 overflow-y-auto font-mono text-[10px] text-zinc-500">
                          {m.toolLogs.map((line, i) => (
                            <div key={i} className="truncate" title={line}>
                              • {line}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                    {m.role === "assistant" ? (
                      <div className="text-[11.5px] leading-relaxed">
                        <MarkdownView content={m.content} />
                      </div>
                    ) : (
                      <pre className="whitespace-pre-wrap break-words font-sans text-[11.5px]">{m.content}</pre>
                    )}
                    {m.durationMs !== undefined && (
                      <div className="mt-1 text-right font-mono text-[9.5px] opacity-55">
                        {(m.durationMs / 1000).toFixed(1)}s
                      </div>
                    )}
                  </div>
                ))
              )}
              {win.status === "running" && (
                <div className="rounded-xl border border-blue-200/80 bg-blue-50/70 px-2.5 py-2 text-[11px] text-blue-900">
                  <div className="flex items-center gap-1.5 font-medium text-blue-700">
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                    <span>{win.agent} 正在执行工具与生成...</span>
                  </div>
                  {win.liveToolLogs && win.liveToolLogs.length > 0 && (
                    <div className="mt-1.5 max-h-28 space-y-0.5 overflow-y-auto border-t border-blue-200/60 pt-1.5 font-mono text-[10px] text-blue-800/90">
                      {win.liveToolLogs.slice(-8).map((line, idx) => (
                        <div key={idx} className="truncate" title={line}>
                          ▸ {line}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Direct Natural-Language Composer + Summary & One-Click Retry / Handoff */}
            <div className="border-t border-[var(--dc-pane-divider)] bg-[var(--dc-pane-header)] p-2">
              {(() => {
                const lastUserPrompt = [...win.messages].reverse().find((m) => m.role === "user")?.content;
                const lastAssistant = [...win.messages].reverse().find((m) => m.role === "assistant");
                const canRetry = (win.status === "error" || win.status === "cancelled" || win.status === "stuck") && Boolean(lastUserPrompt);
                const canHandoff = downstreamCount > 0 && Boolean(win.lastOutput) && win.status !== "running";
                const statusLabel =
                  win.status === "running"
                    ? "运行中"
                    : win.status === "done"
                      ? `完成${lastAssistant?.durationMs ? ` · ${(lastAssistant.durationMs / 1000).toFixed(1)}s` : ""}`
                      : win.status === "error"
                        ? "失败"
                        : win.status === "cancelled"
                          ? "已取消"
                          : win.status === "stuck"
                            ? "卡住"
                            : "";
                if (!statusLabel && !canRetry && !canHandoff) return null;
                return (
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-[10.5px]">
                    <div className="flex items-center gap-1.5 text-zinc-500">
                      {statusLabel && (
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-600">{statusLabel}</span>
                      )}
                      {(win.changedFilesCount ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => onUpdateWindow(win.id, { activeTab: "diff" })}
                          className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                        >
                          已改 {win.changedFilesCount} 个文件
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {canRetry && lastUserPrompt && (
                        <button
                          type="button"
                          onClick={() => onRunPrompt(win.id, lastUserPrompt)}
                          className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 font-medium text-amber-900 hover:bg-amber-100 cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" /> 重试
                        </button>
                      )}
                      {canHandoff && (
                        <button
                          type="button"
                          onClick={() => onHandoffToDownstream(win.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2 py-0.5 font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                        >
                          把产出接力给 {downstreamCount} 个下游窗口 <ArrowRight className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}
              <div className="flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2 py-1 focus-within:border-zinc-400">
                <input
                  ref={composerRef}
                  defaultValue=""
                  onChange={(e) => {
                    const nonEmpty = e.currentTarget.value.trim().length > 0;
                    if (nonEmpty !== hasDraft) setHasDraft(nonEmpty);
                  }}
                  onCompositionEnd={(e) => {
                    const nonEmpty = e.currentTarget.value.trim().length > 0;
                    if (nonEmpty !== hasDraft) setHasDraft(nonEmpty);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                  placeholder={`向 ${win.agent} 发任务，Enter 执行...`}
                  disabled={win.status === "running"}
                  className="min-w-0 flex-1 bg-transparent text-[12px] text-zinc-800 outline-none placeholder:text-zinc-400 disabled:opacity-50"
                />
                {win.status === "running" ? (
                  <button
                    type="button"
                    onClick={() => onCancelRun(win.id)}
                    title="取消本次执行"
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={submit}
                    disabled={!hasDraft}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                  >
                    <Send className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
    </div>
  );
});
SpatialAgentNode.displayName = "SpatialAgentNode";
