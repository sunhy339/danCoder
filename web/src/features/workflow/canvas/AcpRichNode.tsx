import { memo, useState } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  CheckCircle2,
  Circle,
  Copy,
  FastForward,
  GitFork,
  Loader2,
  Maximize2,
  Pin,
  Play,
  Plus,
  ShieldAlert,
  SkipForward,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { getHarnessBadgeStyle, getKindMeta, NODE_KIND_MENU, PERMISSION_LABEL } from "../nodeCatalog";
import type { AcpFlowNodeData } from "../types";
import { LiveNodeWindow } from "./LiveNodeWindow";

export const AcpRichNode = memo<NodeProps<Node<AcpFlowNodeData>>>(({ data, selected }) => {
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [windowExpanded, setWindowExpanded] = useState(false);
  const kindMeta = getKindMeta(data.kind);
  const KindIcon = kindMeta.Icon;
  const badge = getHarnessBadgeStyle(data.agent);
  const isRunning = data.liveState === "running";
  const isWaiting = data.liveState === "waiting_approval";

  if (windowExpanded) {
    return (
      <div className="relative z-40">
        {data.kind !== "start" && (
          <Handle
            type="target"
            position={Position.Left}
            className="!-left-[7px] !h-3.5 !w-3.5 !border-2 !border-white !bg-zinc-400"
          />
        )}
        <LiveNodeWindow
          nodeId={data.nodeId}
          name={data.name}
          agent={data.agent}
          liveState={data.liveState}
          liveProgress={data.liveProgressText}
          outputPreview={data.output || data.previewText}
          durationMs={data.durationMs}
          worktreePath={data.worktreePath}
          worktreeBranch={data.worktreeBranch}
          contractOutcome={data.contractOutcome}
          stuckReason={data.stuckReason}
          onCollapse={() => setWindowExpanded(false)}
          onQuickTest={data.onQuickTest}
        />
        {data.kind !== "end" && (
          <Handle
            type="source"
            position={Position.Right}
            className="!-right-[7px] !h-3.5 !w-3.5 !border-2 !border-white !bg-zinc-400"
          />
        )}
      </div>
    );
  }

  // NEVER put transition-all here — keeps React Flow dragging at 60fps.
  const frameCls = isRunning
    ? "border-blue-500 ring-4 ring-blue-500/20 shadow-md"
    : isWaiting
      ? "border-amber-500 ring-4 ring-amber-500/20 shadow-md"
      : selected
        ? "border-zinc-900 ring-2 ring-zinc-900/12 shadow-md"
        : data.liveState === "done"
          ? "border-emerald-300 shadow-xs"
          : data.liveState === "error"
            ? "border-rose-300 shadow-xs"
            : data.liveState === "skipped"
              ? "border-zinc-200/70 opacity-65 shadow-2xs"
              : "border-zinc-200/95 hover:border-zinc-300 shadow-xs";

  return (
    <div
      className={`group relative flex w-[268px] flex-col rounded-2xl border bg-white transition-shadow ${frameCls} ${addMenuOpen ? "z-50" : ""}`}
    >
      {/* Floating Quick Action Pill: bottom-full + pb-2 creates a zero-gap hover bridge */}
      <div
        className={`nodrag nopan absolute bottom-full right-0 z-40 pb-2 transition-opacity ${
          selected
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"
        }`}
      >
        <div className="flex items-center gap-0.5 rounded-xl border border-zinc-200 bg-white/95 px-1 py-0.5 text-[10.5px] font-medium shadow-md backdrop-blur-xs">
          {data.kind !== "start" && (
            <>
              <button
                type="button"
                title="展开为独立活窗口（实时输出 / PTY 终端 / Diff 批注）"
                onClick={(e) => {
                  e.stopPropagation();
                  setWindowExpanded(true);
                }}
                className="inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-zinc-700 hover:bg-zinc-100 hover:text-zinc-950 cursor-pointer"
              >
                <Maximize2 className="h-3 w-3" />
                <span>窗口</span>
              </button>
              <button
                type="button"
                title="在下方添加同级并行分支节点"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onQuickAddParallel(data.nodeId);
                }}
                className="inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-zinc-600 hover:bg-teal-50 hover:text-teal-700 cursor-pointer"
              >
                <GitFork className="h-3 w-3" />
                <span>并行</span>
              </button>
              <button
                type="button"
                title="从此节点断点续跑（复用上游已完成缓存）"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onQuickResumeFrom(data.nodeId);
                }}
                className="inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-zinc-600 hover:bg-emerald-50 hover:text-emerald-700 cursor-pointer"
              >
                <FastForward className="h-3 w-3" />
                <span>续跑</span>
              </button>
              <button
                type="button"
                title="单独试跑此节点"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onQuickTest(data.nodeId);
                }}
                className="inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-zinc-600 hover:bg-indigo-50 hover:text-indigo-600 cursor-pointer"
              >
                <Play className="h-3 w-3" />
                <span>试跑</span>
              </button>
              <button
                type="button"
                title="复制节点"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onQuickDuplicate(data.nodeId);
                }}
                className="inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
              >
                <Copy className="h-3 w-3" />
                <span>复制</span>
              </button>
            </>
          )}
          <button
            type="button"
            title="移除节点"
            onClick={(e) => {
              e.stopPropagation();
              data.onQuickDelete(data.nodeId);
            }}
            className="inline-flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-zinc-500 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
          >
            <Trash2 className="h-3 w-3" />
            <span>删除</span>
          </button>
        </div>
      </div>

      {/* Left Input Handle (omitted on Start nodes) */}
      {data.kind !== "start" && (
        <Handle
          type="target"
          position={Position.Left}
          className="!-left-[7px] !h-3.5 !w-3.5 !border-2 !border-white !bg-zinc-400 hover:!scale-125 hover:!bg-indigo-600"
        />
      )}

      {/* Colored Header Strip (double-click to open Live Node Window) */}
      <div
        onDoubleClick={(e) => {
          if (data.kind === "start") return;
          e.stopPropagation();
          setWindowExpanded(true);
        }}
        title={data.kind === "start" ? undefined : "双击展开为独立工作窗口（输出 / 终端 / Diff）"}
        className={`flex items-center justify-between gap-2 rounded-t-2xl px-3 py-2 ${kindMeta.headerBg}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${kindMeta.iconBg}`}>
            <KindIcon className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-semibold leading-tight text-zinc-900">{data.name}</div>
            {data.name.trim() !== kindMeta.label && (
              <div className="text-[10px] leading-tight text-zinc-500">{kindMeta.label}</div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {data.isPinned && (
            <span
              title="已固定产出（下次运行直接复用，不消耗 Token）"
              className="inline-flex items-center gap-0.5 rounded bg-violet-100 px-1 py-0.5 font-mono text-[9px] font-semibold text-violet-700"
            >
              <Pin className="h-2.5 w-2.5" />
              PIN
            </span>
          )}
          {data.durationMs !== undefined && (
            <span className="font-mono text-[10px] text-zinc-500">{(data.durationMs / 1000).toFixed(1)}s</span>
          )}
          {isRunning ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
          ) : isWaiting ? (
            <ShieldAlert className="h-3.5 w-3.5 animate-pulse text-amber-600" />
          ) : data.liveState === "done" ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
          ) : data.liveState === "error" ? (
            <XCircle className="h-3.5 w-3.5 text-rose-600" />
          ) : data.liveState === "skipped" ? (
            <SkipForward className="h-3.5 w-3.5 text-zinc-400" />
          ) : (
            <Circle className="h-3 w-3 text-zinc-300" />
          )}
        </div>
      </div>

      {/* Body Summary */}
      <div className="flex flex-1 flex-col justify-between gap-2 px-3 py-2.5">
        {data.liveProgressText && isRunning ? (
          <div className="rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700">
            {data.liveProgressText}
          </div>
        ) : data.kind === "shell" ? (
          <div className="truncate rounded-lg bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px] text-emerald-300">
            $ {data.previewText || "点击选择或输入命令"}
          </div>
        ) : (
          <div className="space-y-1.5">
            {data.ioBinding && (
              <div className="flex items-center gap-1.5 rounded-lg border border-zinc-200/80 bg-zinc-50 px-2 py-1 text-[10.5px]">
                <span className="shrink-0 font-medium text-zinc-400">{data.ioBinding.label}</span>
                <span className="truncate rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-700 shadow-[0_1px_1px_rgba(0,0,0,0.03)]">
                  {`{x} `}
                  {data.ioBinding.token.replace(/^\{\{\s*|\s*\}\}$/g, "")}
                </span>
              </div>
            )}
            <p className="line-clamp-2 min-h-[26px] text-[11.5px] leading-relaxed text-zinc-600">
              {data.previewText || "点击右侧配置此节点..."}
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-1">
          {data.kind === "agent" || data.kind === "loop" ? (
            <div className="flex flex-wrap items-center gap-1">
              <span
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium ${badge.bg} ${badge.text}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${data.available ? badge.dot : "bg-zinc-400"}`} />
                <span className="max-w-[92px] truncate">{data.agent}</span>
              </span>
              {data.modelLabel && (
                <span
                  title={`指定模型：${data.modelLabel}`}
                  className="max-w-[92px] truncate rounded-md border border-indigo-200/80 bg-indigo-50 px-1.5 py-0.5 font-mono text-[9.5px] text-indigo-700"
                >
                  {data.modelLabel}
                </span>
              )}
              {data.permissionMode && (
                <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-600">
                  {PERMISSION_LABEL[data.permissionMode]}
                </span>
              )}
              {(data.retries ?? 0) > 0 && (
                <span className="rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700">
                  重试×{data.retries}
                </span>
              )}
            </div>
          ) : data.kind === "condition" && data.branchResult ? (
            <span
              className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                data.branchResult === "true"
                  ? "bg-emerald-50 text-emerald-700"
                  : "bg-rose-50 text-rose-700"
              }`}
            >
              命中：{data.branchResult === "true" ? "通过 (True)" : "未通过 (False)"}
            </span>
          ) : (
            <span className="font-mono text-[10px] text-zinc-400">#{data.nodeId}</span>
          )}
        </div>
      </div>

      {/* Right Output Handles: True/False dual ports for Condition, single port for others (except End) */}
      {data.kind === "condition" ? (
        <>
          <div className="pointer-events-none absolute right-2 top-[38%] -translate-y-1/2 rounded bg-emerald-50 px-1 text-[9px] font-semibold text-emerald-700">
            通过
          </div>
          <Handle
            id="true"
            type="source"
            position={Position.Right}
            style={{ top: "38%" }}
            className="!-right-[7px] !h-3.5 !w-3.5 !border-2 !border-white !bg-emerald-500 hover:!scale-125"
          />
          <div className="pointer-events-none absolute right-2 top-[72%] -translate-y-1/2 rounded bg-rose-50 px-1 text-[9px] font-semibold text-rose-700">
            未通过
          </div>
          <Handle
            id="false"
            type="source"
            position={Position.Right}
            style={{ top: "72%" }}
            className="!-right-[7px] !h-3.5 !w-3.5 !border-2 !border-white !bg-rose-500 hover:!scale-125"
          />
        </>
      ) : data.kind !== "end" ? (
        <>
          <Handle
            type="source"
            position={Position.Right}
            className="!-right-[7px] !h-3.5 !w-3.5 !border-2 !border-white !bg-zinc-400 hover:!scale-125 hover:!bg-indigo-600"
          />
          {/* Right "+" Downstream Inserter: left-full + pl-2.5 creates a zero-gap hover bridge */}
          <div
            className={`nodrag nopan absolute left-full top-1/2 z-40 -translate-y-1/2 pl-2.5 transition-opacity ${
              selected || addMenuOpen
                ? "pointer-events-auto opacity-100"
                : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"
            }`}
          >
            <div className="relative">
              <button
                type="button"
                title="在下游快捷插入新节点"
                onClick={(e) => {
                  e.stopPropagation();
                  setAddMenuOpen((v) => !v);
                }}
                className="flex h-6 w-6 items-center justify-center rounded-full border border-indigo-200 bg-indigo-50 text-indigo-600 shadow-xs hover:bg-indigo-600 hover:text-white cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              {addMenuOpen && (
                <div className="absolute left-full top-1/2 z-50 -translate-y-1/2 pl-2">
                  <div className="w-44 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-2xl">
                    <div className="flex items-center justify-between px-2 pb-1 text-[10px] font-medium text-zinc-400">
                      <span>插入下游节点</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setAddMenuOpen(false);
                        }}
                        className="rounded p-0.5 hover:bg-zinc-100 hover:text-zinc-600 cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                    {NODE_KIND_MENU.filter((x) => x.kind !== "start").map((opt) => (
                      <button
                        key={opt.kind}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setAddMenuOpen(false);
                          data.onQuickAddChild(data.nodeId, opt.kind);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-zinc-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                      >
                        <opt.Icon className="h-3.5 w-3.5 text-zinc-500" />
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
});
AcpRichNode.displayName = "AcpRichNode";
