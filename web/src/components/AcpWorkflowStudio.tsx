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
  GitBranch,
  LayoutGrid,
  Loader2,
  Play,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Workflow,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { computeDagLayout, wouldCreateDagCycle } from "../lib/dagLayout";
import { isPlainEnter, useEscapeKey } from "../lib/keyboard";

type NodeKind = "agent" | "shell" | "approval" | "condition";
type PermissionMode = "readonly" | "workspace-write" | "auto";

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

interface AcpWorkflowNode {
  id: string;
  name: string;
  kind?: NodeKind;
  agent: string;
  provider?: string;
  model?: string;
  promptTemplate: string;
  dependsOn?: string[];
  continueOnError?: boolean;
  timeoutMs?: number;
  retries?: number;
  cwd?: string;
  permissionMode?: PermissionMode;
  shellCommand?: string;
  approvalPrompt?: string;
  conditionPattern?: string;
  conditionMode?: "contains" | "not_contains" | "regex";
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
}

interface AcpPipelineRunReport {
  runId: string;
  workflowName: string;
  goal: string;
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

type LiveNodeState = "idle" | "running" | "waiting_approval" | "done" | "error" | "skipped";

interface AcpFlowNodeData extends Record<string, unknown> {
  nodeId: string;
  name: string;
  kind: NodeKind;
  agent: string;
  modelLabel?: string;
  available: boolean;
  liveState: LiveNodeState;
  durationMs?: number;
  previewText: string;
  permissionMode?: PermissionMode;
  retries?: number;
  onQuickAddChild: (parentId: string, kind: NodeKind) => void;
  onQuickTest: (nodeId: string) => void;
  onQuickDuplicate: (nodeId: string) => void;
  onQuickDelete: (nodeId: string) => void;
}

interface DeletableEdgeData extends Record<string, unknown> {
  onDeleteEdge: (source: string, target: string) => void;
}

const NODE_WIDTH = 264;
const NODE_HEIGHT = 124;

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

function getKindMeta(kind: NodeKind): {
  label: string;
  headerBg: string;
  iconBg: string;
  minimap: string;
  Icon: React.FC<{ className?: string }>;
} {
  if (kind === "shell") {
    return {
      label: "Shell 命令",
      headerBg: "bg-slate-50 border-b border-slate-100",
      iconBg: "bg-slate-800 text-white",
      minimap: "#334155",
      Icon: Terminal,
    };
  }
  if (kind === "approval") {
    return {
      label: "人工审批",
      headerBg: "bg-amber-50/70 border-b border-amber-100",
      iconBg: "bg-amber-500 text-white",
      minimap: "#f59e0b",
      Icon: ShieldCheck,
    };
  }
  if (kind === "condition") {
    return {
      label: "条件门控",
      headerBg: "bg-cyan-50/70 border-b border-cyan-100",
      iconBg: "bg-cyan-600 text-white",
      minimap: "#0891b2",
      Icon: GitBranch,
    };
  }
  return {
    label: "AI Agent",
    headerBg: "bg-indigo-50/50 border-b border-indigo-100/70",
    iconBg: "bg-indigo-600 text-white",
    minimap: "#6366f1",
    Icon: Bot,
  };
}

const PERMISSION_LABEL: Record<PermissionMode, string> = {
  readonly: "只读",
  "workspace-write": "可写",
  auto: "自动",
};

const DeletableEdge = memo<EdgeProps<Edge<DeletableEdgeData>>>(
  ({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, style, markerEnd, selected, data }) => {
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
        {(hovered || selected) && data?.onDeleteEdge && (
          <EdgeLabelRenderer>
            <div
              style={{
                position: "absolute",
                transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
                pointerEvents: "all",
              }}
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={() => setHovered(false)}
              className="nodrag nopan"
            >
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

  // Note: NEVER put transition-all here — it fights React Flow's 60fps drag transforms.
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
            : "border-zinc-200/95 hover:border-zinc-300 shadow-xs";

  return (
    <div
      className={`group relative flex w-[264px] flex-col rounded-2xl border bg-white transition-shadow ${frameCls}`}
      onMouseLeave={() => setAddMenuOpen(false)}
    >
      {/* Floating Quick Action Pill on Hover */}
      <div className="nodrag nopan pointer-events-none absolute -top-8 right-1 flex items-center gap-0.5 rounded-lg border border-zinc-200 bg-white/95 p-0.5 opacity-0 shadow-sm backdrop-blur-xs transition-opacity group-hover:pointer-events-auto group-hover:opacity-100">
        <button
          type="button"
          title="单步试跑此节点"
          onClick={(e) => {
            e.stopPropagation();
            data.onQuickTest(data.nodeId);
          }}
          className="rounded-md p-1 text-zinc-500 hover:bg-indigo-50 hover:text-indigo-600 cursor-pointer"
        >
          <Play className="h-3 w-3" />
        </button>
        <button
          type="button"
          title="复制节点"
          onClick={(e) => {
            e.stopPropagation();
            data.onQuickDuplicate(data.nodeId);
          }}
          className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
        >
          <Copy className="h-3 w-3" />
        </button>
        <button
          type="button"
          title="移除节点"
          onClick={(e) => {
            e.stopPropagation();
            data.onQuickDelete(data.nodeId);
          }}
          className="rounded-md p-1 text-zinc-500 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>

      {/* Left Input Handle (Enlarged for easy aiming) */}
      <Handle
        type="target"
        position={Position.Left}
        className="!-left-[7px] !h-3.5 !w-3.5 !border-2 !border-white !bg-zinc-400 hover:!scale-125 hover:!bg-indigo-600"
      />

      {/* Colored Header Strip */}
      <div className={`flex items-center justify-between gap-2 rounded-t-2xl px-3 py-2 ${kindMeta.headerBg}`}>
        <div className="flex min-w-0 items-center gap-2">
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${kindMeta.iconBg}`}>
            <KindIcon className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-semibold leading-tight text-zinc-900">{data.name}</div>
            <div className="text-[10px] leading-tight text-zinc-500">{kindMeta.label}</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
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
        {data.kind === "shell" ? (
          <div className="truncate rounded-lg bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px] text-emerald-300">
            $ {data.previewText || "未配置命令"}
          </div>
        ) : (
          <p className="line-clamp-2 min-h-[30px] text-[11.5px] leading-relaxed text-zinc-600">
            {data.previewText || "点击右侧配置此节点内容..."}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-1">
          {data.kind === "agent" ? (
            <div className="flex items-center gap-1">
              <span
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium ${badge.bg} ${badge.text}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${data.available ? badge.dot : "bg-zinc-400"}`} />
                <span className="max-w-[100px] truncate">{data.agent}</span>
              </span>
              {data.modelLabel && (
                <span
                  title={`指定模型：${data.modelLabel}`}
                  className="max-w-[96px] truncate rounded-md border border-indigo-200/80 bg-indigo-50 px-1.5 py-0.5 font-mono text-[9.5px] text-indigo-700"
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
          ) : (
            <span className="font-mono text-[10px] text-zinc-400">#{data.nodeId}</span>
          )}
          <span className="font-mono text-[10px] text-zinc-400">
            {data.kind === "agent" ? `#${data.nodeId}` : isWaiting ? "待确认" : ""}
          </span>
        </div>
      </div>

      {/* Right Output Handle */}
      <Handle
        type="source"
        position={Position.Right}
        className="!-right-[7px] !h-3.5 !w-3.5 !border-2 !border-white !bg-zinc-400 hover:!scale-125 hover:!bg-indigo-600"
      />

      {/* Dify-style Quick "+" Downstream Node Inserter */}
      <div className="nodrag nopan absolute -right-7 top-1/2 -translate-y-1/2 opacity-0 transition-opacity group-hover:opacity-100">
        <button
          type="button"
          title="在下游快捷插入新节点"
          onClick={(e) => {
            e.stopPropagation();
            setAddMenuOpen((v) => !v);
          }}
          className="flex h-5 w-5 items-center justify-center rounded-full border border-indigo-200 bg-indigo-50 text-indigo-600 shadow-xs hover:bg-indigo-600 hover:text-white cursor-pointer"
        >
          <Plus className="h-3 w-3" />
        </button>
        {addMenuOpen && (
          <div className="absolute left-6 top-1/2 z-30 w-36 -translate-y-1/2 rounded-xl border border-zinc-200 bg-white p-1 shadow-lg">
            {(
              [
                { kind: "agent", label: "AI Agent 节点", Icon: Bot },
                { kind: "shell", label: "Shell 命令节点", Icon: Terminal },
                { kind: "approval", label: "人工审批门控", Icon: ShieldCheck },
                { kind: "condition", label: "条件判断门控", Icon: GitBranch },
              ] as const
            ).map((opt) => (
              <button
                key={opt.kind}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setAddMenuOpen(false);
                  data.onQuickAddChild(data.nodeId, opt.kind);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-zinc-700 hover:bg-zinc-100 cursor-pointer"
              >
                <opt.Icon className="h-3.5 w-3.5 text-zinc-500" />
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
AcpRichNode.displayName = "AcpRichNode";

const NODE_TYPES = { acpRich: AcpRichNode };
const EDGE_TYPES = { deletable: DeletableEdge };

function getNodePreviewText(node: AcpWorkflowNode): string {
  const kind: NodeKind = node.kind ?? "agent";
  if (kind === "shell") return node.shellCommand || node.promptTemplate || "";
  if (kind === "approval") return node.approvalPrompt || "暂停并等待人工确认通过后继续";
  if (kind === "condition") {
    const modeLabel =
      node.conditionMode === "not_contains" ? "不包含" : node.conditionMode === "regex" ? "正则匹配" : "包含";
    return node.conditionPattern ? `上游输出 ${modeLabel} "${node.conditionPattern}"` : "未设置匹配规则（默认放行）";
  }
  return node.promptTemplate.replace(/\s+/g, " ").trim();
}

const AcpWorkflowStudioInner: React.FC = () => {
  const { fitView } = useReactFlow();
  const [agents, setAgents] = useState<AcpAgentStatus[]>([]);
  const [availableModels, setAvailableModels] = useState<AcpModelOption[]>([]);
  const [defaultModel, setDefaultModel] = useState<string>("");
  const [workflows, setWorkflows] = useState<AcpWorkflowDefinition[]>([]);
  const [draft, setDraft] = useState<AcpWorkflowDefinition>({
    id: "custom-workflow",
    name: "自定义多 Harness 编排",
    description: "",
    nodes: [
      {
        id: "design",
        name: "方案设计",
        kind: "agent",
        agent: "dancoder",
        permissionMode: "readonly",
        dependsOn: [],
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

  const [goal, setGoal] = useState("");
  const [mockUpstream, setMockUpstream] = useState("");
  const [running, setRunning] = useState(false);
  const [testingNodeId, setTestingNodeId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteWf, setConfirmDeleteWf] = useState(false);

  const [liveStates, setLiveStates] = useState<Record<string, LiveNodeState>>({});
  const [liveResults, setLiveResults] = useState<Record<string, AcpNodeRunResult>>({});
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalState | null>(null);
  const [approvalNote, setApprovalNote] = useState("");
  const [resolvingApproval, setResolvingApproval] = useState(false);

  const runAbortRef = useRef<AbortController | null>(null);
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node<AcpFlowNodeData>>([]);

  useEscapeKey(aiModalOpen, () => setAiModalOpen(false));
  useEscapeKey(addDockMenuOpen, () => setAddDockMenuOpen(false));

  const loadAll = useCallback(async () => {
    try {
      const [agRes, wfRes] = await Promise.all([
        fetch("/api/acp/agents").then((r) => r.json()),
        fetch("/api/acp/workflows").then((r) => r.json()),
      ]);
      const agList = Array.isArray(agRes.agents) ? (agRes.agents as AcpAgentStatus[]) : [];
      const modelList = Array.isArray(agRes.models) ? (agRes.models as AcpModelOption[]) : [];
      const wfList = Array.isArray(wfRes.workflows) ? (wfRes.workflows as AcpWorkflowDefinition[]) : [];
      setAgents(agList);
      setAvailableModels(modelList);
      setDefaultModel(typeof agRes.defaultModel === "string" ? agRes.defaultModel : "");
      setWorkflows(wfList);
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

  const autoLayout = useMemo(
    () => computeDagLayout(draft.nodes, { nodeWidth: NODE_WIDTH, nodeHeight: NODE_HEIGHT, gapX: 90, gapY: 44 }),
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

  const handleCreateNode = useCallback((kind: NodeKind, parentId?: string) => {
    setDraft((prev) => {
      const idx = prev.nodes.length + 1;
      const prefix = kind === "shell" ? "cmd" : kind === "approval" ? "approve" : kind === "condition" ? "cond" : "node";
      let nextId = `${prefix}_${idx}`;
      const existingIds = new Set(prev.nodes.map((n) => n.id));
      while (existingIds.has(nextId)) nextId = `${prefix}_${idx}_${Math.random().toString(36).slice(2, 4)}`;

      const parent = parentId ? prev.nodes.find((n) => n.id === parentId) : undefined;
      const basePos = parent?.position
        ? { x: parent.position.x + NODE_WIDTH + 90, y: parent.position.y }
        : undefined;

      const defaults: Record<NodeKind, Partial<AcpWorkflowNode>> = {
        agent: {
          name: `AI 节点 ${idx}`,
          agent: "dancoder",
          permissionMode: "workspace-write",
          promptTemplate: parentId
            ? `请基于上游产出继续推进目标：\n\n[原始目标]\n{{goal}}\n\n[上游产出]\n{{node.${parentId}.output}}`
            : "请完成以下目标：\n\n{{goal}}",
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
          name: `条件门控 ${idx}`,
          agent: "dancoder",
          promptTemplate: "",
          conditionMode: "contains",
          conditionPattern: "PASS",
        },
      };

      const newNode: AcpWorkflowNode = {
        id: nextId,
        kind,
        dependsOn: parentId ? [parentId] : [],
        position: basePos,
        ...(defaults[kind] as Pick<AcpWorkflowNode, "name" | "agent" | "promptTemplate">),
      };
      setSelectedNodeId(nextId);
      setInspectorTab("basic");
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
        .map((n) => ({
          ...n,
          dependsOn: (n.dependsOn ?? []).filter((d) => d !== nodeId),
        }));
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
    [draft.nodes, goal, mockUpstream, testingNodeId],
  );

  // Sync draft.nodes & live states into React Flow's controlled node state without resetting active drags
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
        const kind: NodeKind = node.kind ?? "agent";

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
            durationMs: res?.durationMs,
            previewText: getNodePreviewText(node),
            permissionMode: node.permissionMode,
            retries: node.retries,
            onQuickAddChild: (pid, k) => handleCreateNode(k, pid),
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
    liveResults,
    selectedNodeId,
    setRfNodes,
    handleCreateNode,
    handleTestNode,
    handleDuplicateNode,
    handleDeleteNode,
  ]);

  const handleDeleteEdgePair = useCallback((source: string, target: string) => {
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) =>
        n.id === target ? { ...n, dependsOn: (n.dependsOn ?? []).filter((d) => d !== source) } : n,
      ),
    }));
  }, []);

  const flowEdges = useMemo<Edge<DeletableEdgeData>[]>(() => {
    const edges: Edge<DeletableEdgeData>[] = [];
    for (const node of draft.nodes) {
      const targetState = liveStates[node.id] ?? liveResults[node.id]?.status ?? "idle";
      for (const depId of node.dependsOn ?? []) {
        const srcState = liveStates[depId] ?? liveResults[depId]?.status ?? "idle";
        const isActiveFlow = targetState === "running" || targetState === "waiting_approval";
        const isCompletedFlow = srcState === "done" && targetState === "done";
        const strokeColor = isActiveFlow ? "#2563eb" : isCompletedFlow ? "#10b981" : "#94a3b8";
        edges.push({
          id: `${depId}->${node.id}`,
          type: "deletable",
          source: depId,
          target: node.id,
          animated: isActiveFlow,
          style: { stroke: strokeColor, strokeWidth: isActiveFlow ? 2.4 : 1.75 },
          markerEnd: { type: MarkerType.ArrowClosed, color: strokeColor, width: 16, height: 16 },
          data: { onDeleteEdge: handleDeleteEdgePair },
        });
      }
    }
    return edges;
  }, [draft.nodes, liveStates, liveResults, handleDeleteEdgePair]);

  const resetRunVisuals = () => {
    setLiveStates({});
    setLiveResults({});
    setPendingApproval(null);
    setApprovalNote("");
  };

  const handleSelectWorkflow = (wfId: string) => {
    const found = workflows.find((w) => w.id === wfId);
    if (!found) return;
    setDraft(JSON.parse(JSON.stringify(found)) as AcpWorkflowDefinition);
    setSelectedNodeId(found.nodes[0]?.id ?? null);
    resetRunVisuals();
    setConfirmDeleteWf(false);
    setTimeout(() => void fitView({ padding: 0.2, duration: 240 }), 40);
  };

  const handleCreateBlank = () => {
    const newId = `workflow-${Date.now().toString(36).slice(-4)}`;
    setDraft({
      id: newId,
      name: "新建多 Harness 编排",
      description: "",
      builtin: false,
      nodes: [
        {
          id: "step_1",
          name: "阶段 1",
          kind: "agent",
          agent: "dancoder",
          permissionMode: "workspace-write",
          dependsOn: [],
          promptTemplate: "请完成以下任务：\n\n{{goal}}",
        },
      ],
    });
    setSelectedNodeId("step_1");
    setInspectorTab("basic");
    resetRunVisuals();
    setConfirmDeleteWf(false);
    setTimeout(() => void fitView({ padding: 0.28, duration: 220 }), 40);
  };

  const handleAutoArrange = () => {
    const fresh = computeDagLayout(draft.nodes, {
      nodeWidth: NODE_WIDTH,
      nodeHeight: NODE_HEIGHT,
      gapX: 90,
      gapY: 44,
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
      handleUpdateNode(node.id, { dependsOn: current.filter((d) => d !== depId) });
      return;
    }
    if (wouldCreateDagCycle(draft.nodes, node.id, depId)) {
      toast.error("该依赖会形成环路，已阻止");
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
        toast.error("连接会形成环路，已阻止");
        return;
      }
      setDraft((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => {
          if (n.id !== conn.target) return n;
          const deps = n.dependsOn ?? [];
          if (deps.includes(conn.source!)) return n;
          return { ...n, dependsOn: [...deps, conn.source!] };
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
        return { ...n, dependsOn: (n.dependsOn ?? []).filter((d) => !toRemove.has(d)) };
      }),
    }));
  }, []);

  // Persist coordinates ONLY on drag stop — during drag React Flow updates rfNodes at 60fps via onNodesChange!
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

  const handleRunPipeline = async () => {
    const cleanGoal = goal.trim();
    if (!cleanGoal || running) {
      if (!cleanGoal) toast.error("请先在底部输入本次流水线的任务目标");
      return;
    }
    runAbortRef.current?.abort();
    const ac = new AbortController();
    runAbortRef.current = ac;
    setRunning(true);
    resetRunVisuals();

    try {
      const res = await fetch("/api/acp/pipeline/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workflowName: draft.name,
          goal: cleanGoal,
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
              prompt?: string;
              upstreamPreview?: string;
              result?: AcpNodeRunResult;
              report?: AcpPipelineRunReport;
              error?: string;
            };
            if (ev.type === "node_start" && ev.nodeId) {
              setLiveStates((prev) => ({ ...prev, [ev.nodeId!]: "running" }));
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
        if (finalReport.ok) toast.success("流水线全部节点执行完成");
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

  const insertVariable = (token: string, field: "promptTemplate" | "shellCommand") => {
    if (!selectedNode) return;
    const cur = (selectedNode[field] ?? "") as string;
    handleUpdateNode(selectedNode.id, { [field]: cur ? `${cur}${cur.endsWith(" ") ? "" : " "}${token}` : token });
  };

  const selectedResult = selectedNode ? liveResults[selectedNode.id] : undefined;
  const selectedKind: NodeKind = selectedNode?.kind ?? "agent";

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#f8fafc]">
      {/* Single Minimal Header Bar (48px) */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-zinc-200/90 bg-white px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white">
            <Workflow className="h-4 w-4" />
          </div>
          <select
            value={workflows.some((w) => w.id === draft.id) ? draft.id : ""}
            onChange={(e) => handleSelectWorkflow(e.target.value)}
            className="max-w-[220px] rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[12px] font-medium text-zinc-700 outline-none focus:border-zinc-400"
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

      {/* Main Workspace: Full-bleed React Flow Canvas + Slide-out Right Inspector */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="relative min-h-0 flex-1">
          {/* Pending Human-in-the-Loop Approval Overlay Banner */}
          {pendingApproval && (
            <div className="absolute left-1/2 top-4 z-30 w-[560px] max-w-[92%] -translate-x-1/2 rounded-2xl border border-amber-300 bg-white/95 p-4 shadow-xl backdrop-blur-md">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500 text-white">
                    <ShieldCheck className="h-4 w-4" />
                  </span>
                  <div>
                    <div className="text-[13px] font-semibold text-zinc-900">
                      等待人工审批：{pendingApproval.name}
                    </div>
                    <div className="text-[11.5px] text-amber-800">{pendingApproval.prompt}</div>
                  </div>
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

          {/* AI Natural Language Graph Generator Popover */}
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
                placeholder="描述你想要的协作流程，例如：先让 Gemini 调研设计方案，再并行让 Claude Code 写后端、DanCoder 写前端，最后让 Codex 审查代码"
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

          {/* React Flow Infinite Canvas */}
          <ReactFlow
            nodes={rfNodes}
            edges={flowEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onNodeClick={(_ev, node) => setSelectedNodeId(node.id)}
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

          {/* Bottom Centered Floating Dock (Dify / Coze Style) */}
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
            <div className="pointer-events-auto flex w-full max-w-[820px] items-center gap-2 rounded-2xl border border-zinc-200/90 bg-white/95 p-2 shadow-xl backdrop-blur-md">
              {/* Add Node Dropdown */}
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
                  <div className="absolute bottom-11 left-0 z-30 w-44 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-xl">
                    {(
                      [
                        { kind: "agent", label: "AI Agent 节点", desc: "调用任意 ACP Harness", Icon: Bot },
                        { kind: "shell", label: "Shell 命令节点", desc: "直接跑测试/构建命令", Icon: Terminal },
                        { kind: "approval", label: "人工审批门控", desc: "暂停等待人工确认", Icon: ShieldCheck },
                        { kind: "condition", label: "条件判断门控", desc: "按上游输出放行/拦截", Icon: GitBranch },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.kind}
                        type="button"
                        onClick={() => {
                          setAddDockMenuOpen(false);
                          handleCreateNode(opt.kind, selectedNode?.id);
                        }}
                        className="flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-100 cursor-pointer"
                      >
                        <opt.Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-600" />
                        <div>
                          <div className="text-[12px] font-medium text-zinc-800">{opt.label}</div>
                          <div className="text-[10.5px] text-zinc-400">{opt.desc}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setAiModalOpen((v) => !v)}
                title="AI 一键生成编排图"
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
                  <span>运行流水线</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Slide-out Right Inspector Drawer (Only mounted when a node is selected) */}
        {selectedNode && (
          <div className="flex w-[380px] shrink-0 flex-col border-l border-zinc-200 bg-white shadow-lg">
            {/* Inspector Header */}
            <div className="flex items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold text-zinc-900">{selectedNode.name}</div>
                <div className="font-mono text-[10.5px] text-zinc-400">#{selectedNode.id}</div>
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
                  title="收起配置面板"
                  className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Inspector Tabs */}
            <div className="grid grid-cols-3 border-b border-zinc-200 bg-zinc-50/70 px-3 pt-2 text-[12px]">
              {(
                [
                  { id: "basic", label: "基础配置" },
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

            {/* Inspector Content */}
            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {inspectorTab === "basic" && (
                <>
                  {/* Node Kind Selector */}
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-zinc-500">节点类型</label>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(
                        [
                          { id: "agent", label: "Agent", Icon: Bot },
                          { id: "shell", label: "Shell", Icon: Terminal },
                          { id: "approval", label: "审批", Icon: ShieldCheck },
                          { id: "condition", label: "条件", Icon: GitBranch },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleUpdateNode(selectedNode.id, { kind: opt.id })}
                          className={`flex flex-col items-center gap-1 rounded-xl border py-2 text-[11px] font-medium cursor-pointer ${
                            selectedKind === opt.id
                              ? "border-zinc-900 bg-zinc-900 text-white"
                              : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                          }`}
                        >
                          <opt.Icon className="h-3.5 w-3.5" />
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Name */}
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-zinc-500">节点名称</label>
                    <input
                      type="text"
                      value={selectedNode.name}
                      onChange={(e) => handleUpdateNode(selectedNode.id, { name: e.target.value })}
                      className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 text-[12.5px] text-zinc-900 outline-none focus:border-zinc-400"
                    />
                  </div>

                  {/* Agent Specific */}
                  {selectedKind === "agent" && (
                    <>
                      <div className="space-y-1.5">
                        <label className="text-[11px] font-medium text-zinc-500">支配给哪一个 Harness 执行</label>
                        <select
                          value={selectedNode.agent}
                          onChange={(e) =>
                            handleUpdateNode(selectedNode.id, {
                              agent: e.target.value,
                              ...(e.target.value !== "dancoder" ? { provider: undefined, model: undefined } : {}),
                            })
                          }
                          className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-zinc-400"
                        >
                          {agents.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} ({a.available ? "可用" : "未检测到命令"})
                            </option>
                          ))}
                        </select>
                      </div>

                      {selectedNode.agent === "dancoder" && (
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-medium text-zinc-500">
                            独立模型指定（DanCoder Harness）
                          </label>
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
                            <option value="">
                              跟随主对话默认模型{defaultModel ? ` (${defaultModel})` : ""}
                            </option>
                            {availableModels.map((m) => (
                              <option key={`${m.providerId}::${m.model}`} value={`${m.providerId}::${m.model}`}>
                                [{m.providerName}] {m.model}
                              </option>
                            ))}
                          </select>
                          <p className="text-[10.5px] text-zinc-400">
                            可为不同节点分配不同厂商模型（如调研用轻模型、编码用强模型、审查用异构模型），无需外部 CLI。
                          </p>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-[11px] font-medium text-zinc-500">提示词模板</label>
                          <span className="text-[10.5px] text-zinc-400">点击下方标签插入变量</span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          <button
                            type="button"
                            onClick={() => insertVariable("{{goal}}", "promptTemplate")}
                            className="rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-mono text-[10.5px] text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                          >
                            + goal
                          </button>
                          <button
                            type="button"
                            onClick={() => insertVariable("{{prev_output}}", "promptTemplate")}
                            className="rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-mono text-[10.5px] text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                          >
                            + prev_output
                          </button>
                          {(selectedNode.dependsOn ?? []).map((depId) => (
                            <button
                              key={depId}
                              type="button"
                              onClick={() => insertVariable(`{{node.${depId}.output}}`, "promptTemplate")}
                              className="rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                            >
                              + {depId}.output
                            </button>
                          ))}
                        </div>
                        <textarea
                          rows={6}
                          value={selectedNode.promptTemplate}
                          onChange={(e) => handleUpdateNode(selectedNode.id, { promptTemplate: e.target.value })}
                          className="w-full rounded-xl border border-zinc-200 p-2.5 font-mono text-[11.5px] leading-relaxed text-zinc-800 outline-none focus:border-zinc-400"
                        />
                      </div>
                    </>
                  )}

                  {/* Shell Specific */}
                  {selectedKind === "shell" && (
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-zinc-500">要执行的终端命令（零 LLM 消耗）</label>
                      <textarea
                        rows={3}
                        value={selectedNode.shellCommand ?? ""}
                        onChange={(e) => handleUpdateNode(selectedNode.id, { shellCommand: e.target.value })}
                        placeholder="例如：npm run build 或 npm test 或 git diff --stat"
                        className="w-full rounded-xl border border-zinc-200 bg-zinc-900 p-2.5 font-mono text-[12px] text-emerald-300 outline-none focus:border-zinc-500"
                      />
                      <p className="text-[11px] text-zinc-400">
                        退出码为 0 时把 stdout/stderr 传给下游；非 0 则标记节点失败并阻断下游。
                      </p>
                    </div>
                  )}

                  {/* Approval Specific */}
                  {selectedKind === "approval" && (
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-zinc-500">审批提示说明</label>
                      <textarea
                        rows={4}
                        value={selectedNode.approvalPrompt ?? ""}
                        onChange={(e) => handleUpdateNode(selectedNode.id, { approvalPrompt: e.target.value })}
                        placeholder="例如：请确认上游技术方案和改动范围无误，再点击通过进入编码。"
                        className="w-full rounded-xl border border-zinc-200 p-2.5 text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                      />
                    </div>
                  )}

                  {/* Condition Specific */}
                  {selectedKind === "condition" && (
                    <div className="space-y-2.5">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-500">匹配模式</label>
                        <select
                          value={selectedNode.conditionMode ?? "contains"}
                          onChange={(e) =>
                            handleUpdateNode(selectedNode.id, {
                              conditionMode: e.target.value as "contains" | "not_contains" | "regex",
                            })
                          }
                          className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none"
                        >
                          <option value="contains">上游输出包含关键词</option>
                          <option value="not_contains">上游输出不包含关键词</option>
                          <option value="regex">匹配正则表达式</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-500">关键词 / 正则规则</label>
                        <input
                          type="text"
                          value={selectedNode.conditionPattern ?? ""}
                          onChange={(e) => handleUpdateNode(selectedNode.id, { conditionPattern: e.target.value })}
                          placeholder="例如：PASS 或 0 failed"
                          className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                        />
                      </div>
                    </div>
                  )}

                  {/* Upstream Dependencies */}
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-zinc-500">上游依赖（也可在画布直接连线）</label>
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
                              className={`rounded-lg border px-2 py-1 text-[11px] transition-colors cursor-pointer ${
                                checked
                                  ? "border-zinc-900 bg-zinc-900 text-white"
                                  : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100"
                              }`}
                            >
                              {other.name}
                            </button>
                          );
                        })}
                      {draft.nodes.length <= 1 && <span className="text-[11px] text-zinc-400">暂无其他节点</span>}
                    </div>
                  </div>
                </>
              )}

              {inspectorTab === "advanced" && (
                <div className="space-y-4">
                  {selectedKind === "agent" && (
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

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-zinc-500">工作目录覆盖（cwd，留空默认当前工作区）</label>
                    <input
                      type="text"
                      value={selectedNode.cwd ?? ""}
                      onChange={(e) => handleUpdateNode(selectedNode.id, { cwd: e.target.value })}
                      placeholder="例如：web 或 packages/api"
                      className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                    />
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
                        className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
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
                        className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                      />
                    </div>
                  </div>

                  <label className="flex items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2.5 text-[12px] text-zinc-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(selectedNode.continueOnError)}
                      onChange={(e) => handleUpdateNode(selectedNode.id, { continueOnError: e.target.checked })}
                    />
                    <span>此节点失败时仍允许下游继续执行</span>
                  </label>

                  <div className="pt-2 border-t border-zinc-100">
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
                      className="w-full rounded-xl border border-zinc-200 p-2 font-mono text-[11px] text-zinc-700 outline-none focus:border-zinc-400"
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
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-zinc-400">
                            {(selectedResult.durationMs / 1000).toFixed(2)}s
                          </span>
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
                      暂无运行产出，点击右上角「单步试跑」或底部「运行流水线」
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
