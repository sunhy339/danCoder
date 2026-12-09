import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  Bot,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  Download,
  FastForward,
  Flag,
  FolderOpen,
  GitBranch,
  GitFork,
  GitMerge,
  History,
  Layers,
  LayoutGrid,
  Loader2,
  Pin,
  PinOff,
  Play,
  PlayCircle,
  Plus,
  Repeat,
  Save,
  SearchCheck,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Upload,
  Workflow,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { computeDagLayout, wouldCreateDagCycle } from "../lib/dagLayout";
import { isPlainEnter, useEscapeKey } from "../lib/keyboard";
import {
  AGENT_ROLE_PRESETS,
  buildAvailableVariables,
  type NodePermissionMode,
  type WorkflowNodeKind,
} from "../lib/workflowPresets";
import { VariablePromptEditor } from "./ui/VariablePromptEditor";

interface AcpAgentStatus {
  id: string;
  name: string;
  description?: string;
  command?: string;
  args?: string[];
  builtin: boolean;
  available: boolean;
  active: boolean;
}

interface AcpModelOption {
  providerId: string;
  providerName: string;
  model: string;
}

interface AcpToolOption {
  name: string;
  description: string;
  isMcp: boolean;
}

interface AcpStartInputField {
  key: string;
  label: string;
  type: "text" | "textarea" | "select" | "boolean";
  defaultValue?: string;
  options?: string[];
  placeholder?: string;
}

interface AcpWorkflowNode {
  id: string;
  name: string;
  kind?: WorkflowNodeKind;
  agent: string;
  provider?: string;
  model?: string;
  promptTemplate: string;
  dependsOn?: string[];
  dependsOnBranches?: Record<string, "true" | "false">;
  continueOnError?: boolean;
  timeoutMs?: number;
  retries?: number;
  cwd?: string;
  permissionMode?: NodePermissionMode;
  inputSchema?: AcpStartInputField[];
  shellCommand?: string;
  approvalPrompt?: string;
  conditionPattern?: string;
  conditionMode?: "contains" | "not_contains" | "regex" | "non_empty" | "equals";
  loopMaxIterations?: number;
  loopVerifyCommand?: string;
  loopStopPattern?: string;
  mergeStrategy?: "concat" | "first_success" | "json";
  outputFilePath?: string;
  toolName?: string;
  toolArgsJson?: string;
  reviewRef?: string;
  reviewStaged?: boolean;
  iterationSplit?: "lines" | "json_array" | "comma";
  iterationConcurrency?: number;
  iterationMaxItems?: number;
  position?: { x: number; y: number };
}

interface AcpWorkflowDefinition {
  id: string;
  name: string;
  description?: string;
  nodes: AcpWorkflowNode[];
  builtin?: boolean;
}

interface AcpNodeRunResult {
  nodeId: string;
  name: string;
  agent: string;
  status: "done" | "error" | "skipped";
  output: string;
  error?: string;
  durationMs: number;
  branchResult?: "true" | "false";
  iterations?: number;
  pinned?: boolean;
}

interface AcpPipelineRunReport {
  runId: string;
  workflowName: string;
  goal: string;
  createdAt?: number;
  durationMs: number;
  ok: boolean;
  nodes: AcpNodeRunResult[];
}

interface PendingApprovalState {
  runId: string;
  nodeId: string;
  name: string;
  prompt: string;
  upstreamPreview: string;
}

interface WorkspaceHints {
  workspaceRoot: string;
  scripts: Array<{ label: string; command: string }>;
  dirs: string[];
}

type LiveNodeState = "idle" | "running" | "waiting_approval" | "done" | "error" | "skipped";

interface AcpFlowNodeData extends Record<string, unknown> {
  nodeId: string;
  name: string;
  kind: WorkflowNodeKind;
  agent: string;
  modelLabel?: string;
  available: boolean;
  liveState: LiveNodeState;
  liveProgressText?: string;
  branchResult?: "true" | "false";
  durationMs?: number;
  previewText: string;
  permissionMode?: NodePermissionMode;
  retries?: number;
  isPinned?: boolean;
  onQuickAddChild: (parentId: string, kind: WorkflowNodeKind) => void;
  onQuickAddParallel: (siblingId: string) => void;
  onQuickResumeFrom: (nodeId: string) => void;
  onQuickTest: (nodeId: string) => void;
  onQuickDuplicate: (nodeId: string) => void;
  onQuickDelete: (nodeId: string) => void;
}

interface DeletableEdgeData extends Record<string, unknown> {
  branchLabel?: string;
  onDeleteEdge: (source: string, target: string) => void;
}

const NODE_WIDTH = 268;
const NODE_HEIGHT = 128;

function getHarnessBadgeStyle(agentId: string): { bg: string; text: string; dot: string; minimap: string } {
  const id = agentId.toLowerCase();
  if (id === "claude-code")
    return { bg: "bg-amber-50 border-amber-200", text: "text-amber-800", dot: "bg-amber-500", minimap: "#f59e0b" };
  if (id === "codex")
    return { bg: "bg-emerald-50 border-emerald-200", text: "text-emerald-800", dot: "bg-emerald-500", minimap: "#10b981" };
  if (id === "gemini")
    return { bg: "bg-indigo-50 border-indigo-200", text: "text-indigo-800", dot: "bg-indigo-500", minimap: "#6366f1" };
  if (id === "antigravity")
    return { bg: "bg-cyan-50 border-cyan-200", text: "text-cyan-800", dot: "bg-cyan-500", minimap: "#06b6d4" };
  if (id === "dancoder")
    return { bg: "bg-zinc-100 border-zinc-200", text: "text-zinc-800", dot: "bg-zinc-700", minimap: "#52525b" };
  return { bg: "bg-purple-50 border-purple-200", text: "text-purple-800", dot: "bg-purple-500", minimap: "#a855f7" };
}

function getKindMeta(kind: WorkflowNodeKind): {
  label: string;
  headerBg: string;
  iconBg: string;
  minimap: string;
  Icon: React.FC<{ className?: string }>;
} {
  switch (kind) {
    case "start":
      return {
        label: "开始 / 入参",
        headerBg: "bg-emerald-50/75 border-b border-emerald-100",
        iconBg: "bg-emerald-600 text-white",
        minimap: "#10b981",
        Icon: PlayCircle,
      };
    case "loop":
      return {
        label: "自愈循环 Loop",
        headerBg: "bg-violet-50/75 border-b border-violet-100",
        iconBg: "bg-violet-600 text-white",
        minimap: "#7c3aed",
        Icon: Repeat,
      };
    case "shell":
      return {
        label: "Shell 命令",
        headerBg: "bg-slate-50 border-b border-slate-100",
        iconBg: "bg-slate-800 text-white",
        minimap: "#334155",
        Icon: Terminal,
      };
    case "approval":
      return {
        label: "人工审批",
        headerBg: "bg-amber-50/70 border-b border-amber-100",
        iconBg: "bg-amber-500 text-white",
        minimap: "#f59e0b",
        Icon: ShieldCheck,
      };
    case "condition":
      return {
        label: "IF / ELSE 分支",
        headerBg: "bg-cyan-50/70 border-b border-cyan-100",
        iconBg: "bg-cyan-600 text-white",
        minimap: "#0891b2",
        Icon: GitBranch,
      };
    case "merge":
      return {
        label: "并行合并 Merge",
        headerBg: "bg-teal-50/70 border-b border-teal-100",
        iconBg: "bg-teal-600 text-white",
        minimap: "#0d9488",
        Icon: GitMerge,
      };
    case "end":
      return {
        label: "结束 / 交付",
        headerBg: "bg-rose-50/60 border-b border-rose-100",
        iconBg: "bg-rose-600 text-white",
        minimap: "#e11d48",
        Icon: Flag,
      };
    case "tool":
      return {
        label: "MCP / 工具节点",
        headerBg: "bg-sky-50/75 border-b border-sky-100",
        iconBg: "bg-sky-600 text-white",
        minimap: "#0284c7",
        Icon: Wrench,
      };
    case "review":
      return {
        label: "对抗代码审查",
        headerBg: "bg-orange-50/75 border-b border-orange-100",
        iconBg: "bg-orange-600 text-white",
        minimap: "#ea580c",
        Icon: SearchCheck,
      };
    case "iteration":
      return {
        label: "批量迭代 Map",
        headerBg: "bg-fuchsia-50/70 border-b border-fuchsia-100",
        iconBg: "bg-fuchsia-600 text-white",
        minimap: "#c026d3",
        Icon: Layers,
      };
    default:
      return {
        label: "AI Agent",
        headerBg: "bg-indigo-50/50 border-b border-indigo-100/70",
        iconBg: "bg-indigo-600 text-white",
        minimap: "#6366f1",
        Icon: Bot,
      };
  }
}

const PERMISSION_LABEL: Record<NodePermissionMode, string> = {
  readonly: "只读",
  "workspace-write": "可写",
  auto: "自动",
};

const NODE_KIND_MENU: Array<{
  kind: WorkflowNodeKind;
  label: string;
  desc: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  { kind: "agent", label: "AI Agent", desc: "多 Harness / 独立模型", Icon: Bot },
  { kind: "loop", label: "自愈循环 Loop", desc: "写代码→跑测试→失败自动修", Icon: Repeat },
  { kind: "iteration", label: "批量迭代 Map", desc: "拆分列表并发逐项处理", Icon: Layers },
  { kind: "condition", label: "IF / ELSE 分支", desc: "绿口(通过) / 红口(未通过)", Icon: GitBranch },
  { kind: "tool", label: "MCP / 工具节点", desc: "确定性调用连接器与内置工具", Icon: Wrench },
  { kind: "review", label: "对抗代码审查", desc: "多视角自动审查 Git 变更", Icon: SearchCheck },
  { kind: "shell", label: "Shell 命令", desc: "零 LLM 跑构建/测试/Git", Icon: Terminal },
  { kind: "approval", label: "人工审批门控", desc: "暂停等待人工确认", Icon: ShieldCheck },
  { kind: "merge", label: "并行合并 Merge", desc: "汇总多路并行产出", Icon: GitMerge },
  { kind: "start", label: "开始 / 入参", desc: "定义结构化启动表单", Icon: PlayCircle },
  { kind: "end", label: "结束 / 交付", desc: "汇总输出并可写入文件", Icon: Flag },
];

const DeletableEdge = memo<EdgeProps<Edge<DeletableEdgeData>>>(
  ({
    id,
    source,
    target,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    style,
    markerEnd,
    selected,
    data,
  }) => {
    const [edgePath, labelX, labelY] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
    });
    const [hovered, setHovered] = useState(false);

    return (
      <>
        <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={style} />
        <path
          d={edgePath}
          fill="none"
          stroke="transparent"
          strokeWidth={18}
          className="cursor-pointer"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        />
        {(hovered || selected || data?.branchLabel) && (
          <EdgeLabelRenderer>
            <div
              style={{
                position: "absolute",
                transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
                pointerEvents: "all",
              }}
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={() => setHovered(false)}
              className="nodrag nopan flex items-center gap-1"
            >
              {data?.branchLabel && (
                <span
                  className={`rounded-full border px-1.5 py-0.5 text-[9.5px] font-semibold shadow-2xs ${
                    data.branchLabel === "True"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-rose-200 bg-rose-50 text-rose-700"
                  }`}
                >
                  {data.branchLabel === "True" ? "通过" : "未通过"}
                </span>
              )}
              {(hovered || selected) && data?.onDeleteEdge && (
                <button
                  type="button"
                  title="断开连线"
                  onClick={(e) => {
                    e.stopPropagation();
                    data.onDeleteEdge(source, target);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded-full border border-rose-200 bg-white text-rose-500 shadow-sm hover:bg-rose-500 hover:text-white cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </EdgeLabelRenderer>
        )}
      </>
    );
  },
);
DeletableEdge.displayName = "DeletableEdge";

const AcpRichNode = memo<NodeProps<Node<AcpFlowNodeData>>>(({ data, selected }) => {
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const kindMeta = getKindMeta(data.kind);
  const KindIcon = kindMeta.Icon;
  const badge = getHarnessBadgeStyle(data.agent);
  const isRunning = data.liveState === "running";
  const isWaiting = data.liveState === "waiting_approval";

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

      {/* Colored Header Strip */}
      <div className={`flex items-center justify-between gap-2 rounded-t-2xl px-3 py-2 ${kindMeta.headerBg}`}>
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
          <p className="line-clamp-2 min-h-[30px] text-[11.5px] leading-relaxed text-zinc-600">
            {data.previewText || "点击右侧配置此节点..."}
          </p>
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

const NODE_TYPES = { acpRich: AcpRichNode };
const EDGE_TYPES = { deletable: DeletableEdge };

function getNodePreviewText(node: AcpWorkflowNode): string {
  const kind: WorkflowNodeKind = node.kind ?? "agent";
  if (kind === "start") {
    const count = node.inputSchema?.length ?? 0;
    return count > 0
      ? `结构化表单入参（${count} 个字段：${node.inputSchema!.map((f) => f.label || f.key).join(" / ")}）`
      : "流水线起点（接收本次任务目标 {{goal}}）";
  }
  if (kind === "shell") return node.shellCommand || node.promptTemplate || "";
  if (kind === "loop") {
    const maxN = node.loopMaxIterations ?? 3;
    return `最多 ${maxN} 轮 · 验证：${node.loopVerifyCommand || node.loopStopPattern || "单轮完成"}`;
  }
  if (kind === "approval") return node.approvalPrompt || "暂停并等待人工确认通过后继续";
  if (kind === "condition") {
    if (node.conditionMode === "non_empty") return "上游输出非空 → 通过 / 否则未通过";
    const modeLabel =
      node.conditionMode === "not_contains"
        ? "不包含"
        : node.conditionMode === "regex"
          ? "正则匹配"
          : node.conditionMode === "equals"
            ? "等于"
            : "包含";
    return node.conditionPattern ? `上游 ${modeLabel} "${node.conditionPattern}"` : "默认放行（请设置条件）";
  }
  if (kind === "merge") {
    const s =
      node.mergeStrategy === "first_success"
        ? "取首个成功分支"
        : node.mergeStrategy === "json"
          ? "合并为 JSON 对象"
          : "按顺序拼接全部并行分支";
    return `收敛策略：${s}`;
  }
  if (kind === "end") {
    return node.outputFilePath ? `交付汇总并写入：${node.outputFilePath}` : "汇总上游产出作为最终交付结果";
  }
  if (kind === "tool") {
    return node.toolName ? `调用工具：${node.toolName}` : "请选择要调用的 MCP 或内置工具";
  }
  if (kind === "review") {
    return node.reviewStaged
      ? "审查暂存区变更 (git diff --staged)"
      : node.reviewRef
        ? `审查指定范围：${node.reviewRef}`
        : "多视角对抗审查当前工作区全部改动";
  }
  if (kind === "iteration") {
    const mode = node.iterationSplit === "json_array" ? "JSON数组" : node.iterationSplit === "comma" ? "逗号分隔" : "按行拆分";
    return `${mode} · 并发 ${node.iterationConcurrency ?? 3} · 上限 ${node.iterationMaxItems ?? 10} 项`;
  }
  return node.promptTemplate.replace(/\s+/g, " ").trim();
}

const AcpWorkflowStudioInner: React.FC = () => {
  const { fitView } = useReactFlow();
  const [agents, setAgents] = useState<AcpAgentStatus[]>([]);
  const [availableModels, setAvailableModels] = useState<AcpModelOption[]>([]);
  const [availableTools, setAvailableTools] = useState<AcpToolOption[]>([]);
  const [defaultModel, setDefaultModel] = useState<string>("");
  const [hints, setHints] = useState<WorkspaceHints>({ workspaceRoot: "", scripts: [], dirs: [""] });
  const [workflows, setWorkflows] = useState<AcpWorkflowDefinition[]>([]);
  const [runHistory, setRunHistory] = useState<AcpPipelineRunReport[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pinnedOutputs, setPinnedOutputs] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<AcpWorkflowDefinition>({
    id: "custom-workflow",
    name: "自定义多 Harness 编排",
    description: "",
    nodes: [
      {
        id: "start",
        name: "开始输入",
        kind: "start",
        agent: "dancoder",
        dependsOn: [],
        promptTemplate: "",
      },
      {
        id: "design",
        name: "方案设计",
        kind: "agent",
        agent: "dancoder",
        permissionMode: "readonly",
        dependsOn: ["start"],
        promptTemplate: "请针对目标输出技术方案：\n\n{{goal}}",
      },
    ],
  });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>("design");
  const [inspectorTab, setInspectorTab] = useState<"basic" | "advanced" | "output">("basic");

  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [addDockMenuOpen, setAddDockMenuOpen] = useState(false);
  const [formInputsOpen, setFormInputsOpen] = useState(false);
  const [formInputs, setFormInputs] = useState<Record<string, string>>({});

  const [goal, setGoal] = useState("");
  const [mockUpstream, setMockUpstream] = useState("");
  const [running, setRunning] = useState(false);
  const [testingNodeId, setTestingNodeId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteWf, setConfirmDeleteWf] = useState(false);

  const [liveStates, setLiveStates] = useState<Record<string, LiveNodeState>>({});
  const [liveProgress, setLiveProgress] = useState<Record<string, string>>({});
  const [liveResults, setLiveResults] = useState<Record<string, AcpNodeRunResult>>({});
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalState | null>(null);
  const [approvalNote, setApprovalNote] = useState("");
  const [resolvingApproval, setResolvingApproval] = useState(false);

  const runAbortRef = useRef<AbortController | null>(null);
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node<AcpFlowNodeData>>([]);

  useEscapeKey(aiModalOpen, () => setAiModalOpen(false));
  useEscapeKey(addDockMenuOpen, () => setAddDockMenuOpen(false));
  useEscapeKey(historyOpen, () => setHistoryOpen(false));

  const loadRunHistory = useCallback(async () => {
    try {
      const r = await fetch("/api/acp/runs");
      const d = (await r.json()) as { runs?: AcpPipelineRunReport[] };
      if (Array.isArray(d.runs)) setRunHistory(d.runs);
    } catch {
      // ignore
    }
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [agRes, wfRes, hintRes] = await Promise.all([
        fetch("/api/acp/agents").then((r) => r.json()),
        fetch("/api/acp/workflows").then((r) => r.json()),
        fetch("/api/acp/workspace-hints").then((r) => r.json()).catch(() => ({ scripts: [], dirs: [""] })),
      ]);
      const agList = Array.isArray(agRes.agents) ? (agRes.agents as AcpAgentStatus[]) : [];
      const modelList = Array.isArray(agRes.models) ? (agRes.models as AcpModelOption[]) : [];
      const toolList = Array.isArray(agRes.tools) ? (agRes.tools as AcpToolOption[]) : [];
      const wfList = Array.isArray(wfRes.workflows) ? (wfRes.workflows as AcpWorkflowDefinition[]) : [];
      setAgents(agList);
      setAvailableModels(modelList);
      setAvailableTools(toolList);
      setDefaultModel(typeof agRes.defaultModel === "string" ? agRes.defaultModel : "");
      setHints({
        workspaceRoot: typeof hintRes.workspaceRoot === "string" ? hintRes.workspaceRoot : "",
        scripts: Array.isArray(hintRes.scripts) ? hintRes.scripts : [],
        dirs: Array.isArray(hintRes.dirs) ? hintRes.dirs : [""],
      });
      setWorkflows(wfList);
      void loadRunHistory();
      if (wfList.length > 0) {
        setDraft((prev) => {
          const matched = wfList.find((w) => w.id === prev.id);
          if (matched) return matched;
          const first = wfList[0];
          setSelectedNodeId(first.nodes[0]?.id ?? null);
          return first;
        });
      }
    } catch {
      toast.error("加载 ACP 工作流配置失败");
    }
  }, []);

  useEffect(() => {
    void loadAll();
    return () => {
      runAbortRef.current?.abort();
    };
  }, [loadAll]);

  // Sync default values of Start node inputSchema into formInputs
  const startFields = useMemo<AcpStartInputField[]>(() => {
    const out: AcpStartInputField[] = [];
    for (const n of draft.nodes) {
      if (n.kind === "start" && Array.isArray(n.inputSchema)) {
        out.push(...n.inputSchema);
      }
    }
    return out;
  }, [draft.nodes]);

  useEffect(() => {
    if (startFields.length === 0) return;
    setFormInputs((prev) => {
      const next = { ...prev };
      for (const f of startFields) {
        if (f.key && next[f.key] === undefined && f.defaultValue !== undefined) {
          next[f.key] = f.defaultValue;
        }
      }
      return next;
    });
  }, [startFields]);

  const autoLayout = useMemo(
    () => computeDagLayout(draft.nodes, { nodeWidth: NODE_WIDTH, nodeHeight: NODE_HEIGHT, gapX: 96, gapY: 48 }),
    [draft.nodes],
  );

  const selectedNode = useMemo(
    () => (selectedNodeId ? draft.nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [draft.nodes, selectedNodeId],
  );

  const agentMap = useMemo(() => {
    const m = new Map<string, AcpAgentStatus>();
    for (const a of agents) m.set(a.id, a);
    return m;
  }, [agents]);

  const handleCreateNode = useCallback((kind: WorkflowNodeKind, parentId?: string) => {
    setDraft((prev) => {
      const idx = prev.nodes.length + 1;
      const prefix =
        kind === "shell"
          ? "cmd"
          : kind === "approval"
            ? "approve"
            : kind === "condition"
              ? "if"
              : kind === "loop"
                ? "loop"
                : kind === "merge"
                  ? "merge"
                  : kind === "start"
                    ? "start"
                    : kind === "end"
                      ? "end"
                      : "node";
      let nextId = `${prefix}_${idx}`;
      const existingIds = new Set(prev.nodes.map((n) => n.id));
      while (existingIds.has(nextId)) nextId = `${prefix}_${idx}_${Math.random().toString(36).slice(2, 4)}`;

      const parent = parentId ? prev.nodes.find((n) => n.id === parentId) : undefined;
      const basePos = parent?.position
        ? { x: parent.position.x + NODE_WIDTH + 96, y: parent.position.y }
        : undefined;

      const defaults: Record<WorkflowNodeKind, Partial<AcpWorkflowNode>> = {
        start: { name: "开始 / 入参", agent: "dancoder", promptTemplate: "", inputSchema: [] },
        agent: {
          name: `AI 节点 ${idx}`,
          agent: "dancoder",
          permissionMode: "workspace-write",
          promptTemplate: parentId
            ? `请基于上游产出继续推进目标：\n\n[原始目标]\n{{goal}}\n\n[上游产出]\n{{node.${parentId}.output}}`
            : "请完成以下目标：\n\n{{goal}}",
        },
        loop: {
          name: `自愈循环 ${idx}`,
          agent: "dancoder",
          permissionMode: "workspace-write",
          loopMaxIterations: 3,
          loopVerifyCommand: "npm test",
          promptTemplate:
            "请完成编码实现。若为第 {{loop.iteration}} 轮修复，请先解决上次验证报错：\n\n{{loop.last_error}}\n\n[目标]\n{{goal}}",
        },
        shell: {
          name: `Shell 命令 ${idx}`,
          agent: "dancoder",
          shellCommand: "npm test",
          promptTemplate: "",
          timeoutMs: 120_000,
        },
        approval: {
          name: `人工确认 ${idx}`,
          agent: "dancoder",
          promptTemplate: "",
          approvalPrompt: "请审阅上游节点产出，确认后点击「通过并继续」。",
        },
        condition: {
          name: `条件分支 ${idx}`,
          agent: "dancoder",
          promptTemplate: "",
          conditionMode: "contains",
          conditionPattern: "PASS",
        },
        merge: {
          name: `合并汇总 ${idx}`,
          agent: "dancoder",
          promptTemplate: "",
          mergeStrategy: "concat",
        },
        end: {
          name: "汇总交付",
          agent: "dancoder",
          promptTemplate: "# 执行结果汇总\n\n目标：{{goal}}\n\n{{prev_output}}",
        },
        tool: {
          name: `工具调用 ${idx}`,
          agent: "dancoder",
          promptTemplate: "",
          toolName: "codebase_search",
          toolArgsJson: '{\n  "query": "{{goal}}"\n}',
        },
        review: {
          name: `对抗代码审查 ${idx}`,
          agent: "dancoder",
          promptTemplate: "",
          reviewStaged: false,
        },
        iteration: {
          name: `批量迭代 ${idx}`,
          agent: "dancoder",
          permissionMode: "readonly",
          iterationSplit: "lines",
          iterationConcurrency: 3,
          iterationMaxItems: 10,
          promptTemplate: "请针对第 {{iter.index}} 项条目完成分析与处理：\n\n{{iter.item}}",
        },
      };

      const newNode: AcpWorkflowNode = {
        id: nextId,
        kind,
        dependsOn: kind === "start" ? [] : parentId ? [parentId] : [],
        position: basePos,
        ...(defaults[kind] as Pick<AcpWorkflowNode, "name" | "agent" | "promptTemplate">),
      };
      setSelectedNodeId(nextId);
      setInspectorTab("basic");
      return { ...prev, nodes: [...prev.nodes, newNode] };
    });
  }, []);

  const handleAddParallelBranch = useCallback((siblingId: string) => {
    setDraft((prev) => {
      const sibling = prev.nodes.find((n) => n.id === siblingId);
      if (!sibling) return prev;
      const idx = prev.nodes.length + 1;
      let nextId = `parallel_${idx}`;
      const existing = new Set(prev.nodes.map((n) => n.id));
      while (existing.has(nextId)) nextId = `parallel_${idx}_${Math.random().toString(36).slice(2, 4)}`;

      const newNode: AcpWorkflowNode = {
        id: nextId,
        name: `并行分支 ${idx}`,
        kind: "agent",
        agent: "dancoder",
        permissionMode: sibling.permissionMode ?? "readonly",
        dependsOn: [...(sibling.dependsOn ?? [])],
        dependsOnBranches: sibling.dependsOnBranches ? { ...sibling.dependsOnBranches } : undefined,
        promptTemplate: "请与同级节点并行完成独立视角分析或任务：\n\n[目标]\n{{goal}}\n\n[上游]\n{{prev_output}}",
        position: sibling.position
          ? { x: sibling.position.x, y: sibling.position.y + NODE_HEIGHT + 44 }
          : undefined,
      };
      setSelectedNodeId(nextId);
      setInspectorTab("basic");
      toast.success("已添加同波次并行分支节点");
      return { ...prev, nodes: [...prev.nodes, newNode] };
    });
  }, []);

  const handleDuplicateNode = useCallback((nodeId: string) => {
    setDraft((prev) => {
      const src = prev.nodes.find((n) => n.id === nodeId);
      if (!src) return prev;
      let nextId = `${src.id}_copy`;
      const existing = new Set(prev.nodes.map((n) => n.id));
      let n = 2;
      while (existing.has(nextId)) nextId = `${src.id}_copy_${n++}`;
      const copy: AcpWorkflowNode = {
        ...JSON.parse(JSON.stringify(src)),
        id: nextId,
        name: `${src.name} (副本)`,
        position: src.position ? { x: src.position.x + 32, y: src.position.y + 44 } : undefined,
      };
      setSelectedNodeId(nextId);
      return { ...prev, nodes: [...prev.nodes, copy] };
    });
  }, []);

  const handleDeleteNode = useCallback((nodeId: string) => {
    setDraft((prev) => {
      if (prev.nodes.length <= 1) {
        toast.error("编排图至少保留 1 个节点");
        return prev;
      }
      const nextNodes = prev.nodes
        .filter((n) => n.id !== nodeId)
        .map((n) => {
          const nextBranches = n.dependsOnBranches ? { ...n.dependsOnBranches } : undefined;
          if (nextBranches) delete nextBranches[nodeId];
          return {
            ...n,
            dependsOn: (n.dependsOn ?? []).filter((d) => d !== nodeId),
            dependsOnBranches: nextBranches,
          };
        });
      setSelectedNodeId((cur) => (cur === nodeId ? nextNodes[0]?.id ?? null : cur));
      return { ...prev, nodes: nextNodes };
    });
  }, []);

  const handleTestNode = useCallback(
    async (nodeId: string) => {
      const targetNode = draft.nodes.find((n) => n.id === nodeId);
      if (!targetNode || testingNodeId) return;
      setSelectedNodeId(nodeId);
      setTestingNodeId(nodeId);
      setLiveStates((prev) => ({ ...prev, [nodeId]: "running" }));
      try {
        const res = await fetch("/api/acp/node/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            node: targetNode,
            goal: goal.trim() || "单步试跑测试目标",
            inputs: formInputs,
            mockUpstream: mockUpstream.trim() || undefined,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; result?: AcpNodeRunResult; error?: string };
        if (data.result) {
          setLiveStates((prev) => ({ ...prev, [nodeId]: data.result!.status }));
          setLiveResults((prev) => ({ ...prev, [nodeId]: data.result! }));
          setInspectorTab("output");
          if (data.result.status === "done") toast.success(`节点「${targetNode.name}」试跑成功`);
          else toast.error(`节点试跑失败：${data.result.error || "未知错误"}`);
        } else {
          setLiveStates((prev) => ({ ...prev, [nodeId]: "error" }));
          toast.error(data.error || "单步试跑失败");
        }
      } catch (err) {
        setLiveStates((prev) => ({ ...prev, [nodeId]: "error" }));
        toast.error(`试跑失败：${(err as Error).message}`);
      } finally {
        setTestingNodeId(null);
      }
    },
    [draft.nodes, goal, formInputs, mockUpstream, testingNodeId],
  );

  const handleRunPipelineRef = useRef<(overridePinned?: Record<string, string>) => Promise<void>>(async () => {});

  const handleResumeFromNode = useCallback(
    (startNodeId: string) => {
      // Collect downstream closure of startNodeId (including startNodeId itself) so they will re-run,
      // while all other already-done nodes reuse their cached outputs via pinnedOutputs!
      const downstream = new Set<string>([startNodeId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const n of draft.nodes) {
          if (downstream.has(n.id)) continue;
          if ((n.dependsOn ?? []).some((d) => downstream.has(d))) {
            downstream.add(n.id);
            grew = true;
          }
        }
      }
      const resumePinned: Record<string, string> = { ...pinnedOutputs };
      let reusedCount = 0;
      for (const [nid, res] of Object.entries(liveResults)) {
        if (!downstream.has(nid) && res.status === "done") {
          resumePinned[nid] = res.output;
          reusedCount += 1;
        }
      }
      toast.info(`从「${draft.nodes.find((n) => n.id === startNodeId)?.name ?? startNodeId}」断点续跑（复用 ${reusedCount} 个上游缓存）`);
      void handleRunPipelineRef.current(resumePinned);
    },
    [draft.nodes, liveResults, pinnedOutputs],
  );

  // Sync draft & live states into React Flow without breaking 60fps drag
  useEffect(() => {
    setRfNodes((prevRfNodes) => {
      const prevMap = new Map(prevRfNodes.map((n) => [n.id, n]));
      return draft.nodes.map((node) => {
        const existing = prevMap.get(node.id);
        const fallbackPos = autoLayout.positions[node.id] ?? { x: 40, y: 40 };
        const pos = node.position ?? existing?.position ?? { x: fallbackPos.x, y: fallbackPos.y };
        const ag = agentMap.get(node.agent);
        const res = liveResults[node.id];
        const liveState: LiveNodeState = liveStates[node.id] ?? (res ? res.status : "idle");
        const kind: WorkflowNodeKind = node.kind ?? "agent";

        return {
          id: node.id,
          type: "acpRich",
          position: pos,
          selected: selectedNodeId === node.id,
          data: {
            nodeId: node.id,
            name: node.name,
            kind,
            agent: node.agent,
            modelLabel: node.agent === "dancoder" && node.model ? node.model : undefined,
            available: ag ? ag.available : true,
            liveState,
            liveProgressText: liveProgress[node.id],
            branchResult: res?.branchResult,
            durationMs: res?.durationMs,
            previewText: getNodePreviewText(node),
            permissionMode: node.permissionMode,
            retries: node.retries,
            isPinned: Object.prototype.hasOwnProperty.call(pinnedOutputs, node.id),
            onQuickAddChild: (pid, k) => handleCreateNode(k, pid),
            onQuickAddParallel: handleAddParallelBranch,
            onQuickResumeFrom: handleResumeFromNode,
            onQuickTest: (nid) => void handleTestNode(nid),
            onQuickDuplicate: handleDuplicateNode,
            onQuickDelete: handleDeleteNode,
          },
        };
      });
    });
  }, [
    draft.nodes,
    autoLayout,
    agentMap,
    liveStates,
    liveProgress,
    liveResults,
    pinnedOutputs,
    selectedNodeId,
    setRfNodes,
    handleCreateNode,
    handleAddParallelBranch,
    handleResumeFromNode,
    handleTestNode,
    handleDuplicateNode,
    handleDeleteNode,
  ]);

  const handleDeleteEdgePair = useCallback((source: string, target: string) => {
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => {
        if (n.id !== target) return n;
        const nextBranches = n.dependsOnBranches ? { ...n.dependsOnBranches } : undefined;
        if (nextBranches) delete nextBranches[source];
        return {
          ...n,
          dependsOn: (n.dependsOn ?? []).filter((d) => d !== source),
          dependsOnBranches: nextBranches,
        };
      }),
    }));
  }, []);

  const flowEdges = useMemo<Edge<DeletableEdgeData>[]>(() => {
    const nodeById = new Map(draft.nodes.map((n) => [n.id, n]));
    const edges: Edge<DeletableEdgeData>[] = [];
    for (const node of draft.nodes) {
      const targetState = liveStates[node.id] ?? liveResults[node.id]?.status ?? "idle";
      for (const depId of node.dependsOn ?? []) {
        const srcNode = nodeById.get(depId);
        const srcState = liveStates[depId] ?? liveResults[depId]?.status ?? "idle";
        const isCondSrc = srcNode?.kind === "condition";
        const branch = isCondSrc ? node.dependsOnBranches?.[depId] ?? "true" : undefined;
        const isActiveFlow = targetState === "running" || targetState === "waiting_approval";
        const isCompletedFlow = srcState === "done" && targetState === "done";
        const strokeColor = isActiveFlow
          ? "#2563eb"
          : isCompletedFlow
            ? "#10b981"
            : branch === "true"
              ? "#10b981"
              : branch === "false"
                ? "#f43f5e"
                : "#94a3b8";

        edges.push({
          id: `${depId}->${node.id}`,
          type: "deletable",
          source: depId,
          sourceHandle: branch,
          target: node.id,
          animated: isActiveFlow,
          style: { stroke: strokeColor, strokeWidth: isActiveFlow ? 2.4 : 1.75 },
          markerEnd: { type: MarkerType.ArrowClosed, color: strokeColor, width: 16, height: 16 },
          data: {
            branchLabel: branch === "true" ? "True" : branch === "false" ? "False" : undefined,
            onDeleteEdge: handleDeleteEdgePair,
          },
        });
      }
    }
    return edges;
  }, [draft.nodes, liveStates, liveResults, handleDeleteEdgePair]);

  const resetRunVisuals = () => {
    setLiveStates({});
    setLiveProgress({});
    setLiveResults({});
    setPendingApproval(null);
    setApprovalNote("");
  };

  const handleSelectWorkflow = (wfId: string) => {
    const found = workflows.find((w) => w.id === wfId);
    if (!found) return;
    setDraft(JSON.parse(JSON.stringify(found)) as AcpWorkflowDefinition);
    setSelectedNodeId(found.nodes[0]?.id ?? null);
    setPinnedOutputs({});
    resetRunVisuals();
    setConfirmDeleteWf(false);
    setTimeout(() => void fitView({ padding: 0.2, duration: 240 }), 40);
  };

  const handleCreateBlank = () => {
    setPinnedOutputs({});
    const newId = `workflow-${Date.now().toString(36).slice(-4)}`;
    setDraft({
      id: newId,
      name: "新建多 Harness 编排",
      description: "",
      builtin: false,
      nodes: [
        { id: "start", name: "开始 / 入参", kind: "start", agent: "dancoder", dependsOn: [], promptTemplate: "" },
        {
          id: "step_1",
          name: "AI 执行节点",
          kind: "agent",
          agent: "dancoder",
          permissionMode: "workspace-write",
          dependsOn: ["start"],
          promptTemplate: "请完成以下任务：\n\n{{goal}}",
        },
        {
          id: "end",
          name: "汇总交付",
          kind: "end",
          agent: "dancoder",
          dependsOn: ["step_1"],
          promptTemplate: "{{prev_output}}",
        },
      ],
    });
    setSelectedNodeId("step_1");
    setInspectorTab("basic");
    resetRunVisuals();
    setConfirmDeleteWf(false);
    setTimeout(() => void fitView({ padding: 0.24, duration: 220 }), 40);
  };

  const handleAutoArrange = () => {
    const fresh = computeDagLayout(draft.nodes, {
      nodeWidth: NODE_WIDTH,
      nodeHeight: NODE_HEIGHT,
      gapX: 96,
      gapY: 48,
    });
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => {
        const p = fresh.positions[n.id];
        return p ? { ...n, position: { x: p.x, y: p.y } } : n;
      }),
    }));
    setTimeout(() => void fitView({ padding: 0.2, duration: 260 }), 30);
  };

  const handleUpdateNode = (nodeId: string, patch: Partial<AcpWorkflowNode>) => {
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)),
    }));
  };

  const handleToggleDep = (node: AcpWorkflowNode, depId: string) => {
    const current = node.dependsOn ?? [];
    if (current.includes(depId)) {
      const nextBranches = node.dependsOnBranches ? { ...node.dependsOnBranches } : undefined;
      if (nextBranches) delete nextBranches[depId];
      handleUpdateNode(node.id, { dependsOn: current.filter((d) => d !== depId), dependsOnBranches: nextBranches });
      return;
    }
    if (wouldCreateDagCycle(draft.nodes, node.id, depId)) {
      toast.error("该依赖会形成环路，已阻止（循环逻辑请使用 Loop 节点）");
      return;
    }
    handleUpdateNode(node.id, { dependsOn: [...current, depId] });
  };

  const handleIsValidConnection = useCallback(
    (conn: Edge | Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return false;
      return !wouldCreateDagCycle(draft.nodes, conn.target, conn.source);
    },
    [draft.nodes],
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target) return;
      if (wouldCreateDagCycle(draft.nodes, conn.target, conn.source)) {
        toast.error("连接会形成环路，已阻止（循环逻辑请使用自愈 Loop 节点）");
        return;
      }
      const branch: "true" | "false" | undefined =
        conn.sourceHandle === "true" || conn.sourceHandle === "false" ? conn.sourceHandle : undefined;
      setDraft((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n): AcpWorkflowNode => {
          if (n.id !== conn.target) return n;
          const deps = n.dependsOn ?? [];
          const nextDeps = deps.includes(conn.source!) ? deps : [...deps, conn.source!];
          const nextBranches: Record<string, "true" | "false"> | undefined = branch
            ? { ...(n.dependsOnBranches ?? {}), [conn.source!]: branch }
            : n.dependsOnBranches;
          return { ...n, dependsOn: nextDeps, dependsOnBranches: nextBranches };
        }),
      }));
    },
    [draft.nodes],
  );

  const handleEdgesDelete = useCallback((deleted: Edge[]) => {
    if (deleted.length === 0) return;
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => {
        const toRemove = new Set(deleted.filter((e) => e.target === n.id).map((e) => e.source));
        if (toRemove.size === 0) return n;
        const nextBranches = n.dependsOnBranches ? { ...n.dependsOnBranches } : undefined;
        if (nextBranches) {
          for (const sid of toRemove) delete nextBranches[sid];
        }
        return {
          ...n,
          dependsOn: (n.dependsOn ?? []).filter((d) => !toRemove.has(d)),
          dependsOnBranches: nextBranches,
        };
      }),
    }));
  }, []);

  const handleNodeDragStop = useCallback((_ev: unknown, dragged: Node) => {
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) =>
        n.id === dragged.id
          ? { ...n, position: { x: Math.round(dragged.position.x), y: Math.round(dragged.position.y) } }
          : n,
      ),
    }));
  }, []);

  const handleAiGenerate = async () => {
    const desc = aiPrompt.trim();
    if (!desc || generating) return;
    setGenerating(true);
    try {
      const res = await fetch("/api/acp/workflows/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: desc }),
      });
      const data = await res.json();
      if (!data.ok || !data.workflow) {
        toast.error(data.error || "AI 生成编排图失败");
        return;
      }
      setDraft(data.workflow as AcpWorkflowDefinition);
      setSelectedNodeId(data.workflow.nodes?.[0]?.id ?? null);
      setAiModalOpen(false);
      resetRunVisuals();
      toast.success(`已生成 ${data.workflow.nodes.length} 个节点的 DAG 编排图`);
      setTimeout(() => void fitView({ padding: 0.2, duration: 280 }), 50);
    } catch (err) {
      toast.error(`生成失败：${(err as Error).message}`);
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveWorkflow = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/acp/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "保存失败");
        return;
      }
      if (Array.isArray(data.workflows)) setWorkflows(data.workflows);
      if (data.workflow) setDraft(data.workflow);
      toast.success("编排模板已保存");
    } catch (err) {
      toast.error(`保存失败：${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteWorkflow = async () => {
    if (!confirmDeleteWf) {
      setConfirmDeleteWf(true);
      return;
    }
    setConfirmDeleteWf(false);
    try {
      const res = await fetch(`/api/acp/workflows/${encodeURIComponent(draft.id)}`, { method: "DELETE" });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "删除失败");
        return;
      }
      const nextList = Array.isArray(data.workflows) ? (data.workflows as AcpWorkflowDefinition[]) : [];
      setWorkflows(nextList);
      if (nextList[0]) {
        setDraft(nextList[0]);
        setSelectedNodeId(nextList[0].nodes[0]?.id ?? null);
      }
      toast.success("已删除自定义模板");
    } catch (err) {
      toast.error(`删除失败：${(err as Error).message}`);
    }
  };

  const handleStopPipeline = () => {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setRunning(false);
    setPendingApproval(null);
    toast.info("已中止流水线运行");
  };

  const handleResolveApproval = async (approved: boolean) => {
    if (!pendingApproval || resolvingApproval) return;
    setResolvingApproval(true);
    try {
      const res = await fetch("/api/acp/pipeline/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runId: pendingApproval.runId,
          nodeId: pendingApproval.nodeId,
          approved,
          note: approvalNote.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        toast.success(approved ? "已批准继续执行" : "已驳回并中止下游");
        setPendingApproval(null);
        setApprovalNote("");
      } else {
        toast.error(data.error || "审批响应失败");
      }
    } catch (err) {
      toast.error(`审批提交失败：${(err as Error).message}`);
    } finally {
      setResolvingApproval(false);
    }
  };

  const handleRunPipeline = async (overridePinned?: Record<string, string>) => {
    const cleanGoal = goal.trim();
    if (!cleanGoal || running) {
      if (!cleanGoal) toast.error("请先在底部输入本次流水线的任务目标");
      return;
    }
    runAbortRef.current?.abort();
    const ac = new AbortController();
    runAbortRef.current = ac;
    setRunning(true);
    setFormInputsOpen(false);
    resetRunVisuals();

    const effectivePinned = overridePinned ?? pinnedOutputs;

    try {
      const res = await fetch("/api/acp/pipeline/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workflowName: draft.name,
          goal: cleanGoal,
          inputs: formInputs,
          pinnedOutputs: Object.keys(effectivePinned).length > 0 ? effectivePinned : undefined,
          nodes: draft.nodes,
        }),
        signal: ac.signal,
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => ({}));
        toast.error(errData.error || "流水线启动失败");
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let finalReport: AcpPipelineRunReport | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx = buf.indexOf("\n\n");
        while (idx !== -1) {
          const block = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 2);
          idx = buf.indexOf("\n\n");
          const dataLine = block
            .split("\n")
            .find((l) => l.startsWith("data:"))
            ?.slice(5)
            .trim();
          if (!dataLine) continue;
          try {
            const ev = JSON.parse(dataLine) as {
              type: string;
              runId?: string;
              nodeId?: string;
              name?: string;
              message?: string;
              prompt?: string;
              upstreamPreview?: string;
              result?: AcpNodeRunResult;
              report?: AcpPipelineRunReport;
              error?: string;
            };
            if (ev.type === "node_start" && ev.nodeId) {
              setLiveStates((prev) => ({ ...prev, [ev.nodeId!]: "running" }));
            } else if (ev.type === "node_progress" && ev.nodeId && ev.message) {
              setLiveProgress((prev) => ({ ...prev, [ev.nodeId!]: ev.message! }));
            } else if (ev.type === "node_waiting_approval" && ev.runId && ev.nodeId) {
              setLiveStates((prev) => ({ ...prev, [ev.nodeId!]: "waiting_approval" }));
              setPendingApproval({
                runId: ev.runId,
                nodeId: ev.nodeId,
                name: ev.name || ev.nodeId,
                prompt: ev.prompt || "",
                upstreamPreview: ev.upstreamPreview || "",
              });
            } else if (
              (ev.type === "node_done" || ev.type === "node_error" || ev.type === "node_skipped") &&
              ev.result
            ) {
              const r = ev.result;
              setLiveStates((prev) => ({ ...prev, [r.nodeId]: r.status }));
              setLiveResults((prev) => ({ ...prev, [r.nodeId]: r }));
              setLiveProgress((prev) => {
                const copy = { ...prev };
                delete copy[r.nodeId];
                return copy;
              });
            } else if (ev.type === "pipeline_done" && ev.report) {
              finalReport = ev.report;
            } else if (ev.type === "pipeline_error" && ev.error) {
              toast.error(ev.error);
            }
          } catch {
            // ignore malformed SSE chunk
          }
        }
      }

      if (finalReport) {
        void loadRunHistory();
        if (finalReport.ok) toast.success("流水线执行完成");
        else toast.error("流水线部分节点失败，点击节点查看产出");
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        toast.error(`运行失败：${(err as Error).message}`);
      }
    } finally {
      if (runAbortRef.current === ac) runAbortRef.current = null;
      setRunning(false);
      setPendingApproval(null);
    }
  };
  handleRunPipelineRef.current = handleRunPipeline;

  const handleReplayRun = (rep: AcpPipelineRunReport) => {
    const nextStates: Record<string, LiveNodeState> = {};
    const nextResults: Record<string, AcpNodeRunResult> = {};
    for (const n of rep.nodes) {
      nextStates[n.nodeId] = n.status;
      nextResults[n.nodeId] = n;
    }
    setLiveStates(nextStates);
    setLiveResults(nextResults);
    if (rep.goal) setGoal(rep.goal);
    setHistoryOpen(false);
    toast.success(`已回放历史运行（${rep.nodes.length} 节点），可点击任意节点查看产出或续跑`);
  };

  const selectedResult = selectedNode ? liveResults[selectedNode.id] : undefined;
  const selectedKind: WorkflowNodeKind = selectedNode?.kind ?? "agent";

  const availableVars = useMemo(() => {
    if (!selectedNode) return [];
    return buildAvailableVariables({
      selectedKind,
      allNodes: draft.nodes,
      selectedNodeId: selectedNode.id,
      dependsOn: selectedNode.dependsOn ?? [],
    });
  }, [selectedNode, selectedKind, draft.nodes]);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#f8fafc]">
      {/* Minimal Single Header Bar (48px) */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-zinc-200/90 bg-white px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white">
            <Workflow className="h-4 w-4" />
          </div>
          <select
            value={workflows.some((w) => w.id === draft.id) ? draft.id : ""}
            onChange={(e) => handleSelectWorkflow(e.target.value)}
            className="max-w-[260px] rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[12px] font-medium text-zinc-700 outline-none focus:border-zinc-400"
          >
            {!workflows.some((w) => w.id === draft.id) && <option value="">{draft.name}（未保存）</option>}
            {workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} {w.builtin ? "（内置）" : ""}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={draft.name}
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
            className="w-48 truncate rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-[13px] font-semibold text-zinc-900 outline-none hover:border-zinc-200 focus:border-zinc-300 focus:bg-white"
          />
          <div className="hidden items-center gap-2 border-l border-zinc-200 pl-3 text-[11px] text-zinc-500 xl:flex">
            {agents.map((a) => (
              <span key={a.id} className="inline-flex items-center gap-1" title={a.description || a.name}>
                <span className={`h-1.5 w-1.5 rounded-full ${a.available ? "bg-emerald-500" : "bg-zinc-300"}`} />
                <span>{a.id}</span>
              </span>
            ))}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setHistoryOpen((v) => !v);
              void loadRunHistory();
            }}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] cursor-pointer ${
              historyOpen
                ? "border-indigo-300 bg-indigo-50 font-medium text-indigo-700"
                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span>运行历史 ({runHistory.length})</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(JSON.stringify(draft, null, 2));
              toast.success("已复制当前编排图 JSON 到剪贴板");
            }}
            title="导出当前编排图为 JSON"
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出</span>
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                const raw = await navigator.clipboard.readText();
                const parsed = JSON.parse(raw) as AcpWorkflowDefinition;
                if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
                  toast.error("剪贴板内容不是有效的编排图 JSON");
                  return;
                }
                setDraft({
                  id: parsed.id || `imported-${Date.now().toString(36).slice(-4)}`,
                  name: parsed.name || "导入的编排图",
                  description: parsed.description || "",
                  nodes: parsed.nodes,
                  builtin: false,
                });
                setSelectedNodeId(parsed.nodes[0]?.id ?? null);
                resetRunVisuals();
                toast.success(`已导入 ${parsed.nodes.length} 个节点的编排图`);
                setTimeout(() => void fitView({ padding: 0.2, duration: 240 }), 40);
              } catch {
                toast.error("请先复制有效的编排图 JSON 到剪贴板再点导入");
              }
            }}
            title="从剪贴板 JSON 导入编排图"
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>导入</span>
          </button>
          <button
            type="button"
            onClick={handleCreateBlank}
            className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
          >
            新建空白
          </button>
          <button
            type="button"
            onClick={() => void handleSaveWorkflow()}
            disabled={saving}
            className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? "保存中..." : "保存模板"}</span>
          </button>
          {!draft.builtin && workflows.some((w) => w.id === draft.id) && (
            <button
              type="button"
              onClick={() => void handleDeleteWorkflow()}
              onMouseLeave={() => setConfirmDeleteWf(false)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] cursor-pointer ${
                confirmDeleteWf
                  ? "border-rose-300 bg-rose-50 text-rose-700"
                  : "border-zinc-200 bg-white text-zinc-500 hover:text-rose-600"
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{confirmDeleteWf ? "确认删除" : "删除"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Full-Bleed Canvas + Slide-out Inspector */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Run History Replay Drawer */}
        {historyOpen && (
          <div className="flex w-[320px] shrink-0 flex-col border-r border-zinc-200 bg-white shadow-lg">
            <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-900">
                <History className="h-4 w-4 text-indigo-600" />
                <span>运行历史回放</span>
              </div>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto p-3">
              {runHistory.length === 0 ? (
                <div className="py-12 text-center text-[12px] text-zinc-400">暂无运行记录</div>
              ) : (
                runHistory.map((rep) => (
                  <button
                    key={rep.runId}
                    type="button"
                    onClick={() => handleReplayRun(rep)}
                    className="w-full rounded-xl border border-zinc-200 bg-zinc-50/60 p-3 text-left transition-colors hover:border-indigo-300 hover:bg-indigo-50/40 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12px] font-semibold text-zinc-900">{rep.workflowName}</span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          rep.ok ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                        }`}
                      >
                        {rep.ok ? "成功" : "含失败"}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] text-zinc-500">{rep.goal}</p>
                    <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-zinc-400">
                      <span>{rep.createdAt ? new Date(rep.createdAt).toLocaleString() : rep.runId}</span>
                      <span>{(rep.durationMs / 1000).toFixed(1)}s</span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          {/* Pending Human Approval Banner */}
          {pendingApproval && (
            <div className="absolute left-1/2 top-4 z-30 w-[560px] max-w-[92%] -translate-x-1/2 rounded-2xl border border-amber-300 bg-white/95 p-4 shadow-xl backdrop-blur-md">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500 text-white">
                  <ShieldCheck className="h-4 w-4" />
                </span>
                <div>
                  <div className="text-[13px] font-semibold text-zinc-900">等待人工审批：{pendingApproval.name}</div>
                  <div className="text-[11.5px] text-amber-800">{pendingApproval.prompt}</div>
                </div>
              </div>
              {pendingApproval.upstreamPreview && (
                <pre className="mt-2.5 max-h-36 overflow-y-auto whitespace-pre-wrap rounded-xl border border-zinc-200 bg-zinc-50 p-2.5 font-mono text-[11px] text-zinc-700">
                  {pendingApproval.upstreamPreview}
                </pre>
              )}
              <div className="mt-3 flex items-center gap-2">
                <input
                  type="text"
                  value={approvalNote}
                  onChange={(e) => setApprovalNote(e.target.value)}
                  placeholder="可选：补充审批批注或修改要求..."
                  className="flex-1 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[12px] outline-none focus:border-amber-400"
                />
                <button
                  type="button"
                  disabled={resolvingApproval}
                  onClick={() => void handleResolveApproval(false)}
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                >
                  驳回中止
                </button>
                <button
                  type="button"
                  disabled={resolvingApproval}
                  onClick={() => void handleResolveApproval(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>通过并继续</span>
                </button>
              </div>
            </div>
          )}

          {/* AI Graph Generator Popover */}
          {aiModalOpen && (
            <div className="absolute bottom-20 left-1/2 z-30 w-[560px] max-w-[92%] -translate-x-1/2 rounded-2xl border border-indigo-200 bg-white p-4 shadow-2xl">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-900">
                  <Sparkles className="h-4 w-4 text-indigo-600" />
                  <span>AI 自然语言一键生成编排图</span>
                </div>
                <button
                  type="button"
                  onClick={() => setAiModalOpen(false)}
                  className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <textarea
                rows={3}
                autoFocus
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (isPlainEnter(e) && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void handleAiGenerate();
                  }
                }}
                placeholder="描述你想要的协作流程，例如：先让架构师出方案，再并行让后端和前端开发，最后跑测试并审查"
                className="mt-2.5 w-full rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5 text-[12.5px] text-zinc-800 outline-none focus:border-indigo-400 focus:bg-white"
              />
              <div className="mt-2.5 flex items-center justify-between">
                <span className="text-[11px] text-zinc-400">Ctrl + Enter 快速生成</span>
                <button
                  type="button"
                  onClick={() => void handleAiGenerate()}
                  disabled={generating || !aiPrompt.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-1.5 text-[12px] font-medium text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  <span>{generating ? "生成中..." : "立即生成 DAG"}</span>
                </button>
              </div>
            </div>
          )}

          {/* Start Node Structured Form Inputs Popover */}
          {formInputsOpen && startFields.length > 0 && (
            <div className="absolute bottom-20 left-1/2 z-30 w-[520px] max-w-[92%] -translate-x-1/2 rounded-2xl border border-emerald-200 bg-white p-4 shadow-2xl">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-zinc-900">开始节点 · 结构化表单参数</span>
                <button
                  type="button"
                  onClick={() => setFormInputsOpen(false)}
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-100 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="space-y-2.5">
                {startFields.map((f) => (
                  <div key={f.key} className="space-y-1">
                    <label className="text-[11px] font-medium text-zinc-600">
                      {f.label} <span className="font-mono text-zinc-400">({`{{input.${f.key}}}`})</span>
                    </label>
                    {f.type === "select" && Array.isArray(f.options) && f.options.length > 0 ? (
                      <select
                        value={formInputs[f.key] ?? f.defaultValue ?? ""}
                        onChange={(e) => setFormInputs((prev) => ({ ...prev, [f.key]: e.target.value }))}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] outline-none"
                      >
                        {f.options.map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                    ) : f.type === "textarea" ? (
                      <textarea
                        rows={2}
                        value={formInputs[f.key] ?? ""}
                        onChange={(e) => setFormInputs((prev) => ({ ...prev, [f.key]: e.target.value }))}
                        placeholder={f.placeholder}
                        className="w-full rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[12px] outline-none"
                      />
                    ) : (
                      <input
                        type="text"
                        value={formInputs[f.key] ?? ""}
                        onChange={(e) => setFormInputs((prev) => ({ ...prev, [f.key]: e.target.value }))}
                        placeholder={f.placeholder}
                        className="w-full rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[12px] outline-none"
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <ReactFlow
            nodes={rfNodes}
            edges={flowEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onNodeClick={(_ev, node) => {
              setSelectedNodeId(node.id);
            }}
            onPaneClick={() => {
              setSelectedNodeId(null);
              setAddDockMenuOpen(false);
            }}
            onNodeDragStop={handleNodeDragStop}
            onConnect={handleConnect}
            onEdgesDelete={handleEdgesDelete}
            isValidConnection={handleIsValidConnection}
            fitView
            fitViewOptions={{ padding: 0.22 }}
            deleteKeyCode={["Backspace", "Delete"]}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#cbd5e1" />
            <Controls
              showInteractive={false}
              position="bottom-left"
              className="!mb-20 !rounded-xl !border !border-zinc-200 !bg-white !shadow-sm"
            />
            <MiniMap
              pannable
              zoomable
              position="bottom-right"
              nodeColor={(n) => {
                const d = n.data as AcpFlowNodeData | undefined;
                if (d?.kind && d.kind !== "agent") return getKindMeta(d.kind).minimap;
                return getHarnessBadgeStyle(String(d?.agent ?? "dancoder")).minimap;
              }}
              className="!mb-20 !rounded-xl !border !border-zinc-200 !bg-white/95 !shadow-sm"
            />
          </ReactFlow>

          {/* Bottom Centered Floating Dock */}
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
            <div className="pointer-events-auto flex w-full max-w-[880px] items-center gap-2 rounded-2xl border border-zinc-200/90 bg-white/95 p-2 shadow-xl backdrop-blur-md">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setAddDockMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>节点</span>
                </button>
                {addDockMenuOpen && (
                  <div className="absolute bottom-11 left-0 z-30 grid w-[340px] grid-cols-2 gap-1 rounded-2xl border border-zinc-200 bg-white p-2 shadow-2xl">
                    {NODE_KIND_MENU.map((opt) => (
                      <button
                        key={opt.kind}
                        type="button"
                        onClick={() => {
                          setAddDockMenuOpen(false);
                          handleCreateNode(opt.kind, selectedNode?.id);
                        }}
                        className="flex items-start gap-2 rounded-xl px-2.5 py-2 text-left hover:bg-zinc-100 cursor-pointer"
                      >
                        <opt.Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-600" />
                        <div className="min-w-0">
                          <div className="truncate text-[11.5px] font-medium text-zinc-800">{opt.label}</div>
                          <div className="truncate text-[10px] text-zinc-400">{opt.desc}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setAiModalOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[12px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>AI 生成</span>
              </button>

              <button
                type="button"
                onClick={handleAutoArrange}
                title="按拓扑波次一键整理布局"
                className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>整理</span>
              </button>

              {startFields.length > 0 && (
                <button
                  type="button"
                  onClick={() => setFormInputsOpen((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[12px] font-medium cursor-pointer ${
                    formInputsOpen
                      ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                      : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>参数 ({startFields.length})</span>
                </button>
              )}

              <div className="h-5 w-px bg-zinc-200" />

              <input
                type="text"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                onKeyDown={(e) => {
                  if (isPlainEnter(e)) {
                    e.preventDefault();
                    void handleRunPipeline();
                  }
                }}
                placeholder="输入本次流水线的任务目标（{{goal}}），回车直接运行..."
                className="min-w-0 flex-1 bg-transparent px-1.5 text-[12.5px] text-zinc-800 placeholder:text-zinc-400 outline-none"
              />

              {running ? (
                <button
                  type="button"
                  onClick={handleStopPipeline}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-rose-700 cursor-pointer"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleRunPipeline()}
                  disabled={!goal.trim()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-1.5 text-[12px] font-medium text-white hover:bg-emerald-700 disabled:opacity-45 cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>运行</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Slide-out Right Inspector Drawer */}
        {selectedNode && (
          <div className="flex w-[392px] shrink-0 flex-col border-l border-zinc-200 bg-white shadow-lg">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold text-zinc-900">{selectedNode.name}</div>
                <div className="font-mono text-[10.5px] text-zinc-400">{getKindMeta(selectedKind).label}</div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={Boolean(testingNodeId)}
                  onClick={() => void handleTestNode(selectedNode.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11.5px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
                >
                  {testingNodeId === selectedNode.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Play className="h-3 w-3" />
                  )}
                  <span>单步试跑</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedNodeId(null)}
                  className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 border-b border-zinc-200 bg-zinc-50/70 px-3 pt-2 text-[12px]">
              {(
                [
                  { id: "basic", label: "核心配置" },
                  { id: "advanced", label: "高级策略" },
                  { id: "output", label: selectedResult ? "运行产出 ●" : "运行产出" },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setInspectorTab(t.id)}
                  className={`border-b-2 pb-2 font-medium transition-colors cursor-pointer ${
                    inspectorTab === t.id
                      ? "border-zinc-900 text-zinc-900"
                      : "border-transparent text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {inspectorTab === "basic" && (
                <>
                  {/* n8n-style Upstream Input Data Preview (so user never guesses what upstream produced) */}
                  {(selectedNode.dependsOn?.length ?? 0) > 0 && (
                    <div className="space-y-1.5 rounded-xl border border-indigo-100 bg-indigo-50/40 p-2.5">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-900">
                        <span>上游输入数据预览（点击一键引用）</span>
                        <span className="font-mono text-[10px] text-indigo-500">
                          {selectedNode.dependsOn!.length} 个上游
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {selectedNode.dependsOn!.map((depId) => {
                          const depNode = draft.nodes.find((n) => n.id === depId);
                          const depRes = liveResults[depId];
                          const preview =
                            depRes?.output?.trim() ||
                            (depNode?.kind === "start" && depNode.inputSchema?.length
                              ? `表单字段：${depNode.inputSchema.map((f) => f.label || f.key).join(" / ")}`
                              : "尚未运行（可点上游节点「试跑」预览真实数据）");
                          return (
                            <div
                              key={depId}
                              className="rounded-lg border border-indigo-100/90 bg-white px-2.5 py-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-[11px] font-semibold text-zinc-800">
                                  {depNode?.name ?? depId}
                                </span>
                                {(selectedKind === "agent" || selectedKind === "loop" || selectedKind === "end" || selectedKind === "iteration") && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const tok = `{{node.${depId}.output}}`;
                                      const cur = selectedNode.promptTemplate || "";
                                      handleUpdateNode(selectedNode.id, {
                                        promptTemplate: cur ? `${cur}\n${tok}` : tok,
                                      });
                                      toast.success(`已插入「${depNode?.name ?? depId} · 输出」`);
                                    }}
                                    className="shrink-0 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                                  >
                                    + 引用输出
                                  </button>
                                )}
                              </div>
                              <p className="mt-1 line-clamp-2 font-mono text-[10px] text-zinc-500">{preview}</p>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Node Name */}
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-zinc-500">节点名称</label>
                    <input
                      type="text"
                      value={selectedNode.name}
                      onChange={(e) => handleUpdateNode(selectedNode.id, { name: e.target.value })}
                      className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 text-[12.5px] text-zinc-900 outline-none focus:border-zinc-400"
                    />
                  </div>

                  {/* START Node: Structured Input Schema Editor */}
                  {selectedKind === "start" && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div>
                          <label className="text-[11.5px] font-medium text-zinc-700">自定义入参字段</label>
                          <p className="mt-0.5 text-[10.5px] text-zinc-400">
                            运行前弹出给用户填写，下游节点点「+ 变量」即可直接引用
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const list = selectedNode.inputSchema ?? [];
                            const nextKey = `param_${list.length + 1}`;
                            handleUpdateNode(selectedNode.id, {
                              inputSchema: [
                                ...list,
                                { key: nextKey, label: `参数 ${list.length + 1}`, type: "text", defaultValue: "" },
                              ],
                            });
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                        >
                          <Plus className="h-3 w-3" />
                          <span>加字段</span>
                        </button>
                      </div>
                      {(selectedNode.inputSchema ?? []).map((f, idx) => (
                        <div key={idx} className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
                          <div className="flex items-end gap-1.5">
                            <div className="w-28 space-y-1">
                              <span className="block text-[10px] font-medium text-zinc-500">变量键名（英文）</span>
                              <input
                                type="text"
                                value={f.key}
                                onChange={(e) => {
                                  const list = [...(selectedNode.inputSchema ?? [])];
                                  list[idx] = { ...f, key: e.target.value.replace(/[^a-zA-Z0-9_-]/g, "") };
                                  handleUpdateNode(selectedNode.id, { inputSchema: list });
                                }}
                                placeholder="如 scope"
                                className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11px]"
                              />
                            </div>
                            <div className="min-w-0 flex-1 space-y-1">
                              <span className="block text-[10px] font-medium text-zinc-500">表单显示名称</span>
                              <input
                                type="text"
                                value={f.label}
                                onChange={(e) => {
                                  const list = [...(selectedNode.inputSchema ?? [])];
                                  list[idx] = { ...f, label: e.target.value };
                                  handleUpdateNode(selectedNode.id, { inputSchema: list });
                                }}
                                placeholder="如 改动范围/模块"
                                className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11.5px]"
                              />
                            </div>
                            <button
                              type="button"
                              title="删除此入参字段"
                              onClick={() => {
                                const list = (selectedNode.inputSchema ?? []).filter((_, i) => i !== idx);
                                handleUpdateNode(selectedNode.id, { inputSchema: list });
                              }}
                              className="mb-0.5 rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="space-y-1">
                            <span className="block text-[10px] font-medium text-zinc-500">默认值（可选，运行时未填则自动使用）</span>
                            <input
                              type="text"
                              value={f.defaultValue ?? ""}
                              onChange={(e) => {
                                const list = [...(selectedNode.inputSchema ?? [])];
                                list[idx] = { ...f, defaultValue: e.target.value };
                                handleUpdateNode(selectedNode.id, { inputSchema: list });
                              }}
                              placeholder="留空表示无默认值"
                              className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px]"
                            />
                          </div>
                        </div>
                      ))}
                      {(selectedNode.inputSchema ?? []).length === 0 && (
                        <p className="rounded-xl border border-dashed border-zinc-200 py-4 text-center text-[11.5px] text-zinc-400">
                          暂无自定义表单字段，默认接收底部「任务目标」
                        </p>
                      )}
                    </div>
                  )}

                  {/* AGENT & LOOP Shared Engine / Role / Model / Prompt */}
                  {(selectedKind === "agent" || selectedKind === "loop") && (
                    <>
                      {/* One-click Role Presets */}
                      {selectedKind === "agent" && (
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-medium text-zinc-500">一键套用角色预设（免从零写 Prompt）</label>
                          <div className="grid grid-cols-3 gap-1.5">
                            {AGENT_ROLE_PRESETS.map((preset) => (
                              <button
                                key={preset.id}
                                type="button"
                                onClick={() => {
                                  handleUpdateNode(selectedNode.id, {
                                    name: preset.label,
                                    permissionMode: preset.permissionMode,
                                    promptTemplate: preset.promptTemplate,
                                  });
                                  toast.success(`已套用「${preset.label}」预设`);
                                }}
                                className="rounded-xl border border-zinc-200 bg-zinc-50/70 px-2 py-1.5 text-left hover:border-indigo-300 hover:bg-indigo-50/50 cursor-pointer"
                              >
                                <div className="text-[11.5px] font-semibold text-zinc-800">{preset.label}</div>
                                <div className="text-[9.5px] text-zinc-400">{preset.badge}</div>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Harness & Independent Model */}
                      <div className="grid grid-cols-1 gap-2.5">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-zinc-500">执行引擎（Harness）</label>
                          <select
                            value={selectedNode.agent}
                            onChange={(e) =>
                              handleUpdateNode(selectedNode.id, {
                                agent: e.target.value,
                                ...(e.target.value !== "dancoder" ? { provider: undefined, model: undefined } : {}),
                              })
                            }
                            className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                          >
                            {agents.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name} ({a.available ? "可用" : "未检测到命令"})
                              </option>
                            ))}
                          </select>
                        </div>

                        {selectedNode.agent === "dancoder" && (
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-zinc-500">独立模型选择（可按节点分厂商）</label>
                            <select
                              value={
                                selectedNode.provider && selectedNode.model
                                  ? `${selectedNode.provider}::${selectedNode.model}`
                                  : ""
                              }
                              onChange={(e) => {
                                const raw = e.target.value;
                                if (!raw) {
                                  handleUpdateNode(selectedNode.id, { provider: undefined, model: undefined });
                                  return;
                                }
                                const sep = raw.indexOf("::");
                                if (sep > 0) {
                                  handleUpdateNode(selectedNode.id, {
                                    provider: raw.slice(0, sep),
                                    model: raw.slice(sep + 2),
                                  });
                                }
                              }}
                              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                            >
                              <option value="">跟随默认模型{defaultModel ? ` (${defaultModel})` : ""}</option>
                              {availableModels.map((m) => (
                                <option key={`${m.providerId}::${m.model}`} value={`${m.providerId}::${m.model}`}>
                                  [{m.providerName}] {m.model}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>

                      {/* Loop Specific Controls */}
                      {selectedKind === "loop" && (
                        <div className="space-y-2.5 rounded-xl border border-violet-200 bg-violet-50/40 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-[11px] font-semibold text-violet-900">最大循环轮数（防失控熔断）</label>
                            <input
                              type="number"
                              min={1}
                              max={10}
                              value={selectedNode.loopMaxIterations ?? 3}
                              onChange={(e) =>
                                handleUpdateNode(selectedNode.id, {
                                  loopMaxIterations: Math.min(10, Math.max(1, Number(e.target.value) || 3)),
                                })
                              }
                              className="w-16 rounded-lg border border-violet-200 bg-white px-2 py-1 text-center font-mono text-[12px]"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-violet-900">每轮验证命令（退出码 0 即跳出循环）</label>
                            <div className="flex flex-wrap gap-1">
                              {hints.scripts.slice(0, 6).map((sc) => (
                                <button
                                  key={sc.command}
                                  type="button"
                                  onClick={() => handleUpdateNode(selectedNode.id, { loopVerifyCommand: sc.command })}
                                  className="rounded-md border border-violet-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-violet-700 hover:bg-violet-100 cursor-pointer"
                                >
                                  {sc.command}
                                </button>
                              ))}
                            </div>
                            <input
                              type="text"
                              value={selectedNode.loopVerifyCommand ?? ""}
                              onChange={(e) => handleUpdateNode(selectedNode.id, { loopVerifyCommand: e.target.value })}
                              placeholder="例如：npm test 或 npm run build"
                              className="w-full rounded-lg border border-violet-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
                            />
                          </div>
                        </div>
                      )}

                      {/* Rich Chinese Pill Variable Prompt Editor */}
                      <VariablePromptEditor
                        value={selectedNode.promptTemplate}
                        onChange={(next) => handleUpdateNode(selectedNode.id, { promptTemplate: next })}
                        variables={availableVars}
                        minRows={6}
                      />
                    </>
                  )}

                  {/* SHELL Node with package.json Script Presets */}
                  {selectedKind === "shell" && (
                    <div className="space-y-2">
                      <label className="text-[11px] font-medium text-zinc-500">快捷选择当前项目命令（零手敲）</label>
                      <div className="flex flex-wrap gap-1.5">
                        {hints.scripts.slice(0, 10).map((sc) => (
                          <button
                            key={sc.command}
                            type="button"
                            onClick={() => handleUpdateNode(selectedNode.id, { shellCommand: sc.command })}
                            className={`rounded-lg border px-2 py-1 font-mono text-[11px] cursor-pointer ${
                              selectedNode.shellCommand === sc.command
                                ? "border-zinc-900 bg-zinc-900 text-white"
                                : "border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100"
                            }`}
                          >
                            {sc.command}
                          </button>
                        ))}
                      </div>
                      <textarea
                        rows={3}
                        spellCheck={false}
                        value={selectedNode.shellCommand ?? ""}
                        onChange={(e) => handleUpdateNode(selectedNode.id, { shellCommand: e.target.value })}
                        placeholder="或手动输入任意终端命令..."
                        className="w-full rounded-xl border border-zinc-200 bg-zinc-900 p-2.5 font-mono text-[12px] text-emerald-300 outline-none focus:border-zinc-500"
                      />
                    </div>
                  )}

                  {/* CONDITION Node (True / False dual outputs) */}
                  {selectedKind === "condition" && (
                    <div className="space-y-2.5">
                      <div className="rounded-xl border border-cyan-200 bg-cyan-50/50 p-2.5 text-[11.5px] text-cyan-900">
                        右侧 <b>绿色圆点（通过）</b> 连满足条件后的下游，<b>红色圆点（未通过）</b> 连兜底/修复下游。
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-500">判断方式</label>
                        <select
                          value={selectedNode.conditionMode ?? "contains"}
                          onChange={(e) =>
                            handleUpdateNode(selectedNode.id, {
                              conditionMode: e.target.value as NonNullable<AcpWorkflowNode["conditionMode"]>,
                            })
                          }
                          className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12px] outline-none"
                        >
                          <option value="contains">上游输出包含关键词</option>
                          <option value="not_contains">上游输出不包含关键词</option>
                          <option value="equals">上游输出完全等于</option>
                          <option value="non_empty">上游输出非空</option>
                          <option value="regex">匹配正则表达式</option>
                        </select>
                      </div>
                      {selectedNode.conditionMode !== "non_empty" && (
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-zinc-500">目标关键词 / 正则</label>
                          <input
                            type="text"
                            value={selectedNode.conditionPattern ?? ""}
                            onChange={(e) => handleUpdateNode(selectedNode.id, { conditionPattern: e.target.value })}
                            placeholder="例如：PASS 或 FAIL"
                            className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] outline-none"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* APPROVAL Node */}
                  {selectedKind === "approval" && (
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-zinc-500">审批弹窗说明</label>
                      <textarea
                        rows={4}
                        value={selectedNode.approvalPrompt ?? ""}
                        onChange={(e) => handleUpdateNode(selectedNode.id, { approvalPrompt: e.target.value })}
                        placeholder="说明需要人工审核哪些内容..."
                        className="w-full rounded-xl border border-zinc-200 p-2.5 text-[12px] outline-none"
                      />
                    </div>
                  )}

                  {/* MERGE Node */}
                  {selectedKind === "merge" && (
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-zinc-500">并行分支收敛策略</label>
                      <select
                        value={selectedNode.mergeStrategy ?? "concat"}
                        onChange={(e) =>
                          handleUpdateNode(selectedNode.id, {
                            mergeStrategy: e.target.value as NonNullable<AcpWorkflowNode["mergeStrategy"]>,
                          })
                        }
                        className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12px] outline-none"
                      >
                        <option value="concat">按分节拼接全部已完成上游（推荐）</option>
                        <option value="first_success">取第一个成功分支的输出</option>
                        <option value="json">合并为结构化 JSON 对象</option>
                      </select>
                    </div>
                  )}

                  {/* END Node */}
                  {selectedKind === "end" && (
                    <div className="space-y-3">
                      <VariablePromptEditor
                        value={selectedNode.promptTemplate}
                        onChange={(next) => handleUpdateNode(selectedNode.id, { promptTemplate: next })}
                        variables={availableVars}
                        placeholder="留空则默认直接输出上游汇总内容..."
                        minRows={4}
                      />
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-500">
                          自动写入工作区文件（可选，留空则仅展示）
                        </label>
                        <input
                          type="text"
                          spellCheck={false}
                          value={selectedNode.outputFilePath ?? ""}
                          onChange={(e) => handleUpdateNode(selectedNode.id, { outputFilePath: e.target.value })}
                          placeholder="例如：reports/workflow-summary.md"
                          className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] outline-none"
                        />
                      </div>
                    </div>
                  )}

                  {/* TOOL / MCP Node */}
                  {selectedKind === "tool" && (
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-500">选择要调用的 MCP 连接器或内置工具</label>
                        <select
                          value={selectedNode.toolName ?? ""}
                          onChange={(e) => handleUpdateNode(selectedNode.id, { toolName: e.target.value })}
                          className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] outline-none"
                        >
                          <option value="">-- 请选择工具 --</option>
                          {availableTools.map((t) => (
                            <option key={t.name} value={t.name}>
                              {t.isMcp ? "[MCP] " : ""}
                              {t.name} — {t.description.slice(0, 40)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-500">工具 JSON 参数（支持 {`{{goal}}`} / {`{{prev_output}}`}）</label>
                        <textarea
                          rows={5}
                          spellCheck={false}
                          value={selectedNode.toolArgsJson ?? "{}"}
                          onChange={(e) => handleUpdateNode(selectedNode.id, { toolArgsJson: e.target.value })}
                          className="w-full rounded-xl border border-zinc-200 bg-zinc-50 p-2.5 font-mono text-[11.5px] outline-none"
                        />
                      </div>
                    </div>
                  )}

                  {/* REVIEW Node */}
                  {selectedKind === "review" && (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-orange-200 bg-orange-50/50 p-2.5 text-[11.5px] text-orange-900">
                        自动调用 DanCoder 3 视角并行对抗审查引擎（安全边界 / 逻辑架构 / 测试性能），输出去重后的结构化缺陷报告。
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-500">Git 对比基线（可选，留空审查当前工作区改动）</label>
                        <input
                          type="text"
                          value={selectedNode.reviewRef ?? ""}
                          onChange={(e) => handleUpdateNode(selectedNode.id, { reviewRef: e.target.value })}
                          placeholder="例如：HEAD~1 或 main"
                          className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] outline-none"
                        />
                      </div>
                      <label className="flex items-center gap-2 text-[12px] text-zinc-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedNode.reviewStaged)}
                          onChange={(e) => handleUpdateNode(selectedNode.id, { reviewStaged: e.target.checked })}
                        />
                        <span>仅审查暂存区（git diff --staged）</span>
                      </label>
                    </div>
                  )}

                  {/* ITERATION (Map) Node */}
                  {selectedKind === "iteration" && (
                    <div className="space-y-3">
                      <div className="grid grid-cols-3 gap-2">
                        <div className="space-y-1">
                          <label className="text-[10.5px] font-medium text-zinc-500">拆分方式</label>
                          <select
                            value={selectedNode.iterationSplit ?? "lines"}
                            onChange={(e) =>
                              handleUpdateNode(selectedNode.id, {
                                iterationSplit: e.target.value as "lines" | "json_array" | "comma",
                              })
                            }
                            className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11.5px] outline-none"
                          >
                            <option value="lines">按行拆分</option>
                            <option value="comma">按逗号拆分</option>
                            <option value="json_array">JSON 数组</option>
                          </select>
                        </div>
                        <div className="space-y-1">
                          <label className="text-[10.5px] font-medium text-zinc-500">并发数 (1-5)</label>
                          <input
                            type="number"
                            min={1}
                            max={5}
                            value={selectedNode.iterationConcurrency ?? 3}
                            onChange={(e) =>
                              handleUpdateNode(selectedNode.id, {
                                iterationConcurrency: Math.min(5, Math.max(1, Number(e.target.value) || 3)),
                              })
                            }
                            className="w-full rounded-lg border border-zinc-200 px-2 py-1 font-mono text-[11.5px]"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[10.5px] font-medium text-zinc-500">上限 (1-20)</label>
                          <input
                            type="number"
                            min={1}
                            max={20}
                            value={selectedNode.iterationMaxItems ?? 10}
                            onChange={(e) =>
                              handleUpdateNode(selectedNode.id, {
                                iterationMaxItems: Math.min(20, Math.max(1, Number(e.target.value) || 10)),
                              })
                            }
                            className="w-full rounded-lg border border-zinc-200 px-2 py-1 font-mono text-[11.5px]"
                          />
                        </div>
                      </div>
                      <VariablePromptEditor
                        value={selectedNode.promptTemplate}
                        onChange={(next) => handleUpdateNode(selectedNode.id, { promptTemplate: next })}
                        variables={availableVars}
                        placeholder="输入对每一项条目的处理指令，按 / 插入「当前条目」..."
                        minRows={5}
                      />
                    </div>
                  )}
                </>
              )}

              {inspectorTab === "advanced" && (
                <div className="space-y-4">
                  {(selectedKind === "agent" || selectedKind === "loop") && (
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-zinc-500">执行权限级别</label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: "readonly", label: "只读分析" },
                            { id: "workspace-write", label: "工作区可写" },
                            { id: "auto", label: "全自动" },
                          ] as const
                        ).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => handleUpdateNode(selectedNode.id, { permissionMode: m.id })}
                            className={`rounded-xl border py-1.5 text-[11.5px] font-medium cursor-pointer ${
                              (selectedNode.permissionMode ?? "workspace-write") === m.id
                                ? "border-zinc-900 bg-zinc-900 text-white"
                                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                            }`}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Workspace Directory Picker with Real Path Display & Native Folder Dialog */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] font-medium text-zinc-500">执行目录（留空则跟随当前工作区）</label>
                      {window.dancoderDesktop?.pickFolder && (
                        <button
                          type="button"
                          onClick={async () => {
                            const picked = await window.dancoderDesktop?.pickFolder();
                            if (picked) {
                              handleUpdateNode(selectedNode.id, { cwd: picked });
                              toast.success(`已设置节点执行目录：${picked}`);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                        >
                          <FolderOpen className="h-3 w-3 text-zinc-500" />
                          <span>选择文件夹...</span>
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      spellCheck={false}
                      value={selectedNode.cwd ?? ""}
                      onChange={(e) => handleUpdateNode(selectedNode.id, { cwd: e.target.value })}
                      placeholder={hints.workspaceRoot ? `默认跟随：${hints.workspaceRoot}` : "留空默认跟随当前工作区"}
                      className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[11.5px] text-zinc-800 outline-none focus:border-zinc-400"
                    />
                    {hints.dirs.length > 1 && (
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() => handleUpdateNode(selectedNode.id, { cwd: "" })}
                          className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                            !(selectedNode.cwd ?? "")
                              ? "border-zinc-900 bg-zinc-900 text-white"
                              : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100"
                          }`}
                        >
                          根目录
                        </button>
                        {hints.dirs
                          .filter(Boolean)
                          .slice(0, 8)
                          .map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => handleUpdateNode(selectedNode.id, { cwd: d })}
                              className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                                selectedNode.cwd === d
                                  ? "border-zinc-900 bg-zinc-900 text-white"
                                  : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100"
                              }`}
                            >
                              ./{d}
                            </button>
                          ))}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-zinc-500">超时时间（秒）</label>
                      <input
                        type="number"
                        min={5}
                        max={1800}
                        value={Math.round((selectedNode.timeoutMs ?? 180_000) / 1000)}
                        onChange={(e) =>
                          handleUpdateNode(selectedNode.id, {
                            timeoutMs: Math.max(5, Number(e.target.value) || 180) * 1000,
                          })
                        }
                        className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-zinc-500">失败自动重试（0-3 次）</label>
                      <input
                        type="number"
                        min={0}
                        max={3}
                        value={selectedNode.retries ?? 0}
                        onChange={(e) =>
                          handleUpdateNode(selectedNode.id, {
                            retries: Math.min(3, Math.max(0, Number(e.target.value) || 0)),
                          })
                        }
                        className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] outline-none"
                      />
                    </div>
                  </div>

                  {selectedKind !== "start" && (
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-zinc-500">上游依赖节点</label>
                      <div className="flex flex-wrap gap-1.5">
                        {draft.nodes
                          .filter((n) => n.id !== selectedNode.id)
                          .map((other) => {
                            const checked = (selectedNode.dependsOn ?? []).includes(other.id);
                            return (
                              <button
                                key={other.id}
                                type="button"
                                onClick={() => handleToggleDep(selectedNode, other.id)}
                                className={`rounded-lg border px-2 py-1 text-[11px] cursor-pointer ${
                                  checked
                                    ? "border-zinc-900 bg-zinc-900 text-white"
                                    : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100"
                                }`}
                              >
                                {other.name}
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  )}

                  <label className="flex items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2.5 text-[12px] text-zinc-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(selectedNode.continueOnError)}
                      onChange={(e) => handleUpdateNode(selectedNode.id, { continueOnError: e.target.checked })}
                    />
                    <span>失败时允许下游继续（配合条件分流很有用）</span>
                  </label>

                  <div className="border-t border-zinc-100 pt-2">
                    <button
                      type="button"
                      onClick={() => handleDeleteNode(selectedNode.id)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>删除此节点</span>
                    </button>
                  </div>
                </div>
              )}

              {inspectorTab === "output" && (
                <div className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-zinc-500">单步试跑模拟上游输入（可选）</label>
                    <textarea
                      rows={2}
                      value={mockUpstream}
                      onChange={(e) => setMockUpstream(e.target.value)}
                      placeholder="用于单独调试本节点时替代 {{prev_output}}..."
                      className="w-full rounded-xl border border-zinc-200 p-2 font-mono text-[11px] outline-none"
                    />
                  </div>

                  {selectedResult ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span
                          className={`font-semibold ${
                            selectedResult.status === "done"
                              ? "text-emerald-700"
                              : selectedResult.status === "error"
                                ? "text-rose-700"
                                : "text-zinc-500"
                          }`}
                        >
                          {selectedResult.status === "done"
                            ? "✅ 执行成功"
                            : selectedResult.status === "error"
                              ? "❌ 执行失败"
                              : "⏭️ 已跳过"}
                          {selectedResult.iterations ? ` (${selectedResult.iterations} 轮)` : ""}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[11px] text-zinc-400">
                            {selectedResult.pinned ? "PIN" : `${(selectedResult.durationMs / 1000).toFixed(2)}s`}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const isPinned = Object.prototype.hasOwnProperty.call(pinnedOutputs, selectedNode.id);
                              if (isPinned) {
                                setPinnedOutputs((prev) => {
                                  const next = { ...prev };
                                  delete next[selectedNode.id];
                                  return next;
                                });
                                toast.info("已取消固定产出");
                              } else {
                                setPinnedOutputs((prev) => ({
                                  ...prev,
                                  [selectedNode.id]: selectedResult.output || "",
                                }));
                                toast.success("已固定此产出，下次运行直接复用零消耗");
                              }
                            }}
                            className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] cursor-pointer ${
                              Object.prototype.hasOwnProperty.call(pinnedOutputs, selectedNode.id)
                                ? "border-violet-300 bg-violet-50 font-medium text-violet-700"
                                : "border-zinc-200 text-zinc-600 hover:bg-zinc-50"
                            }`}
                          >
                            {Object.prototype.hasOwnProperty.call(pinnedOutputs, selectedNode.id) ? (
                              <PinOff className="h-3 w-3" />
                            ) : (
                              <Pin className="h-3 w-3" />
                            )}
                            <span>{Object.prototype.hasOwnProperty.call(pinnedOutputs, selectedNode.id) ? "取消Pin" : "Pin"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleResumeFromNode(selectedNode.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                          >
                            <FastForward className="h-3 w-3" />
                            <span>从此续跑</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard.writeText(selectedResult.output || selectedResult.error || "");
                              toast.success("已复制节点产出");
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-1.5 py-0.5 text-[10.5px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                          >
                            <Copy className="h-3 w-3" />
                            <span>复制</span>
                          </button>
                        </div>
                      </div>
                      <pre className="max-h-[420px] overflow-y-auto whitespace-pre-wrap rounded-xl border border-zinc-200 bg-zinc-50 p-3 font-mono text-[11px] leading-relaxed text-zinc-800">
                        {selectedResult.error || selectedResult.output || "(无文本输出)"}
                      </pre>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50/70 py-10 text-center text-[12px] text-zinc-400">
                      暂无运行产出，点击右上角「单步试跑」或底部「运行」
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export const AcpWorkflowStudio: React.FC = () => (
  <ReactFlowProvider>
    <AcpWorkflowStudioInner />
  </ReactFlowProvider>
);
