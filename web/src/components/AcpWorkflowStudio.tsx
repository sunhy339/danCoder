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
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  Download,
  FastForward,
  FileText,
  Flag,
  FolderOpen,
  GitBranch,
  GitFork,
  GitMerge,
  Globe,
  HelpCircle,
  History,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Loader2,
  MessageSquare,
  Pin,
  PinOff,
  Play,
  PlayCircle,
  Plus,
  Repeat,
  RotateCcw,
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
  NODE_OUTPUT_SCHEMA,
  SYSTEM_OUTPUT_SCHEMA,
  type NodePermissionMode,
  type WorkflowNodeKind,
} from "../lib/workflowPresets";
import { Dropdown, type DropdownOption } from "./Dropdown";
import { MarkdownView } from "./MarkdownView";
import {
  buildDefaultToolArgsJson,
  ToolArgsFormEditor,
  type ToolOptionWithSchema,
} from "./ui/ToolArgsFormEditor";
import { VariablePromptEditor } from "./ui/VariablePromptEditor";
import { VariableSelector } from "./ui/VariableSelector";

import {
  AcpRichNode,
  ADVANCED_NODE_MENU,
  CORE_NODE_MENU,
  DeletableEdge,
  getHarnessBadgeStyle,
  getKindMeta,
  getNodePreviewText,
  IMAGE_SIZE_PRESET_SET,
  IMAGE_SIZE_PRESETS,
  NODE_CONTRACT_GUIDE,
  NODE_HEIGHT,
  NODE_KIND_MENU,
  NODE_WIDTH,
  PERMISSION_LABEL,
  ResultReportDrawer,
  RunHistoryDrawer,
  TrialRunDrawer,
  type AcpAgentStatus,
  type AcpFlowNodeData,
  type AcpModelOption,
  type AcpNodeRunResult,
  type AcpPipelineRunReport,
  type AcpStartInputField,
  type AcpToolOption,
  type AcpWorkflowDefinition,
  type AcpWorkflowNode,
  type AcpWorkflowStudioProps,
  type DeletableEdgeData,
  type LiveNodeState,
  type PendingApprovalState,
  type WorkspaceHints,
} from "../features/workflow";

export type { AcpWorkflowStudioProps };

const NODE_TYPES = { acpRich: AcpRichNode };
const EDGE_TYPES = { deletable: DeletableEdge };

const AcpWorkflowStudioInner: React.FC<AcpWorkflowStudioProps> = ({
  initialWorkflowId,
  onConsumedInitialWorkflow,
  onSendToChat,
}) => {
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
  const [pinnedStructuredOutputs, setPinnedStructuredOutputs] = useState<Record<string, Record<string, unknown>>>({});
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
  const [inspectorTab, setInspectorTab] = useState<"settings" | "last_run">("settings");
  const [showOutputSchema, setShowOutputSchema] = useState(true);
  const [showAdvancedSection, setShowAdvancedSection] = useState(false);
  const [showNodeHelp, setShowNodeHelp] = useState(false);
  const [showAdvancedNodes, setShowAdvancedNodes] = useState(false);
  const [nextStepMenuOpen, setNextStepMenuOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [addDockMenuOpen, setAddDockMenuOpen] = useState(false);
  const [formInputs, setFormInputs] = useState<Record<string, string>>({});
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const dockFileInputRef = useRef<HTMLInputElement | null>(null);

  const uploadWorkflowFile = useCallback(async (file: File): Promise<string | null> => {
    if (file.size > 15 * 1024 * 1024) {
      toast.error(`文件「${file.name}」超过 15 MB 上限`);
      return null;
    }
    setUploadingFile(true);
    try {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(new Error("读取本地文件失败"));
        reader.readAsDataURL(file);
      });
      const res = await fetch("/api/acp/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: file.name,
          mimeType: file.type || "application/octet-stream",
          dataBase64,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.path) {
        toast.error(data.error || "文件上传失败");
        return null;
      }
      toast.success(`已上传到工作区：${data.path}`);
      return String(data.path);
    } catch (err) {
      toast.error((err as Error).message || "文件上传失败");
      return null;
    } finally {
      setUploadingFile(false);
    }
  }, []);

  const [goal, setGoal] = useState("");
  const [mockUpstream, setMockUpstream] = useState("");
  const [running, setRunning] = useState(false);
  const [testingNodeId, setTestingNodeId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteWf, setConfirmDeleteWf] = useState(false);

  const [liveStates, setLiveStates] = useState<Record<string, LiveNodeState>>({});
  const [liveProgress, setLiveProgress] = useState<Record<string, string>>({});
  const [liveProgressLogs, setLiveProgressLogs] = useState<Record<string, string[]>>({});
  const [liveResults, setLiveResults] = useState<Record<string, AcpNodeRunResult>>({});
  const [lastRunReport, setLastRunReport] = useState<AcpPipelineRunReport | null>(null);
  const [resultDrawerOpen, setResultDrawerOpen] = useState(false);
  const [outputViewMode, setOutputViewMode] = useState<"markdown" | "raw">("markdown");
  const [showRenderedInput, setShowRenderedInput] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalState | null>(null);
  const [approvalNote, setApprovalNote] = useState("");
  const [resolvingApproval, setResolvingApproval] = useState(false);

  const runAbortRef = useRef<AbortController | null>(null);
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node<AcpFlowNodeData>>([]);

  useEscapeKey(aiModalOpen, () => setAiModalOpen(false));
  useEscapeKey(addDockMenuOpen, () => setAddDockMenuOpen(false));
  useEscapeKey(historyOpen, () => setHistoryOpen(false));
  useEscapeKey(resultDrawerOpen, () => setResultDrawerOpen(false));
  useEscapeKey(previewOpen, () => setPreviewOpen(false));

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
          const wanted = initialWorkflowId ? wfList.find((w) => w.id === initialWorkflowId) : undefined;
          if (wanted) {
            setSelectedNodeId(wanted.nodes[0]?.id ?? null);
            onConsumedInitialWorkflow?.();
            return wanted;
          }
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
  }, [initialWorkflowId]);

  useEffect(() => {
    void loadAll();
    return () => {
      runAbortRef.current?.abort();
    };
  }, [loadAll]);

  // Jump directly to requested workflow when navigated from Chat "去画布编辑" (consume once so later saves don't yank back)
  useEffect(() => {
    if (!initialWorkflowId || workflows.length === 0) return;
    const target = workflows.find((w) => w.id === initialWorkflowId);
    onConsumedInitialWorkflow?.();
    if (!target || draft.id === target.id) return;
    setDraft(JSON.parse(JSON.stringify(target)) as AcpWorkflowDefinition);
    setSelectedNodeId(target.nodes[0]?.id ?? null);
    setConfirmDeleteWf(false);
    setPinnedOutputs({});
    setPinnedStructuredOutputs({});
    setTimeout(() => void fitView({ padding: 0.2, duration: 240 }), 40);
  }, [initialWorkflowId, workflows, onConsumedInitialWorkflow]);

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
        image_gen: {
          name: `图片生成 ${idx}`,
          agent: "dancoder",
          imageSize: "1024x1024",
          imageOutputPath: "",
          promptTemplate: "{{prev_output}}",
        },
        http: {
          name: `HTTP 通知 ${idx}`,
          agent: "dancoder",
          httpMethod: "POST",
          httpUrl: "",
          httpBodyTemplate: '{\n  "msg_type": "text",\n  "content": { "text": "{{prev_output}}" }\n}',
          promptTemplate: "",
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
      setInspectorTab("settings");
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
      setInspectorTab("settings");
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
            ...(n.loopbackTargetNodeId === nodeId ? { loopbackTargetNodeId: undefined } : {}),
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
          setInspectorTab("last_run");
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

  const handleRunPipelineRef = useRef<
    (
      overridePinned?: Record<string, string>,
      overrideParams?: {
        goal?: string;
        inputs?: Record<string, string>;
        pinnedStructuredOutputs?: Record<string, Record<string, unknown>>;
      },
    ) => Promise<void>
  >(async () => {});

  const handleResumeFromNode = useCallback(
    (startNodeId: string) => {
      // Collect downstream closure of startNodeId (including startNodeId itself) so they will re-run,
      // while all other already-done nodes reuse their cached outputs (including structured fields!) via pinnedOutputs!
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
      const resumeStructured: Record<string, Record<string, unknown>> = { ...pinnedStructuredOutputs };
      // Ensure downstream nodes (including startNodeId) are NOT pinned so they actually re-run
      for (const did of downstream) {
        delete resumePinned[did];
        delete resumeStructured[did];
      }
      let reusedCount = 0;
      for (const [nid, res] of Object.entries(liveResults)) {
        if (!downstream.has(nid) && res.status === "done") {
          resumePinned[nid] = res.output;
          if (res.outputs) resumeStructured[nid] = res.outputs;
          reusedCount += 1;
        }
      }
      toast.info(`从「${draft.nodes.find((n) => n.id === startNodeId)?.name ?? startNodeId}」断点续跑（复用 ${reusedCount} 个上游缓存）`);
      void handleRunPipelineRef.current(resumePinned, { pinnedStructuredOutputs: resumeStructured });
    },
    [draft.nodes, liveResults, pinnedOutputs, pinnedStructuredOutputs],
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
            modelLabel: node.model ? node.model : undefined,
            available: ag ? ag.available : true,
            liveState,
            liveProgressText: liveProgress[node.id],
            branchResult: res?.branchResult,
            durationMs: res?.durationMs,
            previewText: getNodePreviewText(node),
            ioBinding:
              node.kind === "condition" && node.conditionVariable
                ? { label: "判断", token: node.conditionVariable }
                : node.kind === "end" && node.contextVariable
                  ? { label: "回复", token: node.contextVariable }
                  : (node.kind === "agent" || node.kind === "loop" || !node.kind) && node.contextVariable
                    ? { label: "上下文", token: node.contextVariable }
                    : undefined,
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
        const isIncomingToSelected = Boolean(selectedNodeId) && node.id === selectedNodeId;
        const isOutgoingFromSelected = Boolean(selectedNodeId) && depId === selectedNodeId;
        const isRelatedToSelected = isIncomingToSelected || isOutgoingFromSelected;
        const strokeColor = isActiveFlow
          ? "#2563eb"
          : isIncomingToSelected
            ? "#2563eb"
            : isOutgoingFromSelected
              ? "#059669"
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
          animated: isActiveFlow || isRelatedToSelected,
          style: {
            stroke: strokeColor,
            strokeWidth: isActiveFlow || isRelatedToSelected ? 2.4 : 1.75,
            opacity: selectedNodeId && !isRelatedToSelected && !isActiveFlow ? 0.42 : 1,
          },
          markerEnd: { type: MarkerType.ArrowClosed, color: strokeColor, width: 16, height: 16 },
          data: {
            branchLabel: branch === "true" ? "通过" : branch === "false" ? "未通过" : undefined,
            onDeleteEdge: handleDeleteEdgePair,
          },
        });
      }
      // Dashed orange loopback edge for condition nodes with bounded cross-node loopback
      if (node.kind === "condition" && node.loopbackTargetNodeId && nodeById.has(node.loopbackTargetNodeId)) {
        edges.push({
          id: `loopback:${node.id}->${node.loopbackTargetNodeId}`,
          source: node.id,
          sourceHandle: node.loopbackBranch ?? "false",
          target: node.loopbackTargetNodeId,
          type: "deletable",
          animated: true,
          style: {
            stroke: "#ea580c",
            strokeWidth: 2,
            strokeDasharray: "6 4",
          },
          markerEnd: { type: MarkerType.ArrowClosed, color: "#ea580c", width: 15, height: 15 },
          data: {
            branchLabel: `打回≤${node.loopbackMaxRounds ?? 2}轮`,
            onDeleteEdge: () => handleUpdateNode(node.id, { loopbackTargetNodeId: undefined }),
          },
        });
      }
    }
    return edges;
  }, [draft.nodes, liveStates, liveResults, selectedNodeId, handleDeleteEdgePair]);

  const resetRunVisuals = () => {
    setLiveStates({});
    setLiveProgress({});
    setLiveProgressLogs({});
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
    setInspectorTab("settings");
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
    const deletedLoopbackSources = new Set(
      deleted.filter((e) => e.id.startsWith("loopback:")).map((e) => e.source),
    );
    const normalDeleted = deleted.filter((e) => !e.id.startsWith("loopback:"));
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => {
        const toRemove = new Set(normalDeleted.filter((e) => e.target === n.id).map((e) => e.source));
        const clearLoopback = deletedLoopbackSources.has(n.id);
        if (toRemove.size === 0 && !clearLoopback) return n;
        const nextBranches = n.dependsOnBranches ? { ...n.dependsOnBranches } : undefined;
        if (nextBranches) {
          for (const sid of toRemove) delete nextBranches[sid];
        }
        return {
          ...n,
          dependsOn: (n.dependsOn ?? []).filter((d) => !toRemove.has(d)),
          dependsOnBranches: nextBranches,
          ...(clearLoopback ? { loopbackTargetNodeId: undefined } : {}),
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

  const handleRunPipeline = async (
    overridePinned?: Record<string, string>,
    overrideParams?: {
      goal?: string;
      inputs?: Record<string, string>;
      pinnedStructuredOutputs?: Record<string, Record<string, unknown>>;
      overrideWorkflow?: AcpWorkflowDefinition;
    },
  ) => {
    const activeWf = overrideParams?.overrideWorkflow ?? draft;
    const effectiveGoal = (overrideParams?.goal ?? goal).trim();
    const effectiveInputs = overrideParams?.inputs ?? formInputs;
    if (!effectiveGoal || running) {
      if (!effectiveGoal) {
        setPreviewOpen(true);
        toast.error("请先在右侧「试运行」中输入本次任务目标");
      }
      return;
    }
    if (overrideParams?.goal !== undefined) setGoal(overrideParams.goal);
    if (overrideParams?.inputs !== undefined) setFormInputs(overrideParams.inputs);
    runAbortRef.current?.abort();
    const ac = new AbortController();
    runAbortRef.current = ac;
    setRunning(true);
    setResultDrawerOpen(false);
    resetRunVisuals();

    const effectivePinned = overridePinned ?? pinnedOutputs;
    const effectiveStructuredPinned = overrideParams?.pinnedStructuredOutputs ?? pinnedStructuredOutputs;

    try {
      const res = await fetch("/api/acp/pipeline/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workflowId: activeWf.id,
          workflowName: activeWf.name,
          goal: effectiveGoal,
          inputs: effectiveInputs,
          files: attachedFiles.length > 0 ? attachedFiles : undefined,
          pinnedOutputs: Object.keys(effectivePinned).length > 0 ? effectivePinned : undefined,
          pinnedStructuredOutputs:
            effectiveStructuredPinned && Object.keys(effectiveStructuredPinned).length > 0
              ? effectiveStructuredPinned
              : undefined,
          nodes: activeWf.nodes,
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
              const nid = ev.nodeId;
              const msg = ev.message;
              setLiveProgress((prev) => ({ ...prev, [nid]: msg }));
              setLiveProgressLogs((prev) => {
                const cur = prev[nid] ?? [];
                const next = cur.length >= 40 ? [...cur.slice(-39), msg] : [...cur, msg];
                return { ...prev, [nid]: next };
              });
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
        setLastRunReport(finalReport);
        void loadRunHistory();
        if (finalReport.ok) {
          toast.success("流水线执行完成，已生成交付结果");
          setResultDrawerOpen(true);
        } else {
          const firstErr = finalReport.nodes.find((n) => n.status === "error");
          if (firstErr) {
            setSelectedNodeId(firstErr.nodeId);
            setInspectorTab("last_run");
          }
          toast.error("流水线部分节点失败，已保留上游缓存结果，可直接续跑");
        }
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

  const handleReplayRun = (rep: AcpPipelineRunReport, openReport = false) => {
    const nextStates: Record<string, LiveNodeState> = {};
    const nextResults: Record<string, AcpNodeRunResult> = {};
    for (const n of rep.nodes) {
      nextStates[n.nodeId] = n.status;
      nextResults[n.nodeId] = n;
    }
    setLiveStates(nextStates);
    setLiveResults(nextResults);
    setLastRunReport(rep);
    if (rep.goal) setGoal(rep.goal);
    if (rep.inputs) setFormInputs(rep.inputs);
    setHistoryOpen(false);
    if (openReport) {
      setResultDrawerOpen(true);
    } else {
      toast.success(`已回放历史运行（${rep.nodes.length} 节点），可点击节点查看产出、打开交付报告或从此续跑`);
    }
  };

  const selectedResult = selectedNode ? liveResults[selectedNode.id] : undefined;
  const selectedKind: WorkflowNodeKind = selectedNode?.kind ?? "agent";

  const downstreamNodes = useMemo(() => {
    if (!selectedNode) return [];
    return draft.nodes.filter((n) => (n.dependsOn ?? []).includes(selectedNode.id));
  }, [draft.nodes, selectedNode]);

  const inputKeyRefs = useMemo(() => {
    const map: Record<string, AcpWorkflowNode[]> = {};
    for (const n of draft.nodes) {
      if (n.kind === "start") continue;
      const blob = [n.promptTemplate, n.shellCommand, n.toolArgsJson, n.loopVerifyCommand, n.approvalPrompt]
        .filter(Boolean)
        .join("\n");
      const matches = blob.matchAll(/\{\{\s*input\.([a-zA-Z0-9_-]+)\s*\}\}/g);
      const seen = new Set<string>();
      for (const m of matches) {
        const key = m[1];
        if (!key || seen.has(key)) continue;
        seen.add(key);
        if (!map[key]) map[key] = [];
        map[key].push(n);
      }
    }
    return map;
  }, [draft.nodes]);

  const failedNodes = useMemo(
    () => Object.values(liveResults).filter((r) => r.status === "error"),
    [liveResults],
  );
  const doneNodesCount = useMemo(
    () => Object.values(liveResults).filter((r) => r.status === "done").length,
    [liveResults],
  );

  const resolvedFinalOutput = useMemo(() => {
    if (!lastRunReport) return "";
    if (lastRunReport.finalOutput) return lastRunReport.finalOutput;
    const endDone = [...lastRunReport.nodes].reverse().find((n) => n.agent === "end" && n.status === "done");
    const lastDone = [...lastRunReport.nodes].reverse().find((n) => n.status === "done");
    return (endDone ?? lastDone)?.output ?? "";
  }, [lastRunReport]);

  const resolvedOutputFilePath = useMemo(() => {
    if (!lastRunReport) return undefined;
    return [...lastRunReport.nodes].reverse().find((n) => n.outputFilePath)?.outputFilePath;
  }, [lastRunReport]);

  const availableVars = useMemo(() => {
    if (!selectedNode) return [];
    return buildAvailableVariables({
      selectedKind,
      allNodes: draft.nodes,
      selectedNodeId: selectedNode.id,
      dependsOn: selectedNode.dependsOn ?? [],
    });
  }, [selectedNode, selectedKind, draft.nodes]);

  const workflowDropdownOptions = useMemo<DropdownOption[]>(() => {
    const opts: DropdownOption[] = [];
    const exists = workflows.some((w) => w.id === draft.id);
    if (!exists) {
      opts.push({
        value: "__unsaved__",
        label: `${draft.name || "未命名编排"}（未保存）`,
        dotClass: "bg-amber-400",
      });
    }
    for (const w of workflows) {
      opts.push({
        value: w.id,
        label: w.name,
        description: `${w.builtin ? "内置模板" : "自定义"} · ${w.nodes.length} 节点${w.description ? ` · ${w.description}` : ""}`,
        dotClass: w.builtin ? "bg-indigo-500" : "bg-emerald-500",
      });
    }
    return opts;
  }, [workflows, draft.id, draft.name]);

  const availableAgentsCount = useMemo(() => agents.filter((a) => a.available).length, [agents]);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#f8fafc]">
      {/* Minimal Single Header Bar (48px) — unified Dropdown + compact status pill + breathable right actions */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-zinc-200/90 bg-white px-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white">
            <Workflow className="h-4 w-4" />
          </div>
          <Dropdown
            searchable
            maxWidthClass="max-w-[230px]"
            value={workflows.some((w) => w.id === draft.id) ? draft.id : "__unsaved__"}
            options={workflowDropdownOptions}
            onChange={(val) => {
              if (val && val !== "__unsaved__") handleSelectWorkflow(val);
            }}
          />
          <input
            type="text"
            value={draft.name}
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
            title="点击修改当前工作流名称"
            className="min-w-[110px] max-w-[210px] flex-1 truncate rounded-lg border border-transparent bg-transparent px-2 py-1 text-[12.5px] font-semibold text-zinc-900 outline-none hover:border-zinc-200 focus:border-zinc-300 focus:bg-white"
          />
          {agents.length > 0 && (
            <span
              title={agents.map((a) => `${a.available ? "●" : "○"} ${a.id} (${a.name})`).join("\n")}
              className="hidden shrink-0 items-center gap-1.5 rounded-full border border-zinc-200/80 bg-zinc-50 px-2.5 py-0.5 text-[11px] font-medium text-zinc-600 lg:inline-flex"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${availableAgentsCount > 0 ? "bg-emerald-500" : "bg-zinc-300"}`}
              />
              <span>
                {availableAgentsCount}/{agents.length} 底座
              </span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <button
            type="button"
            onClick={() => {
              setSelectedNodeId(null);
              setPreviewOpen((v) => !v);
            }}
            className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 text-[12px] font-medium cursor-pointer transition-colors ${
              previewOpen
                ? "border border-emerald-300 bg-emerald-50 text-emerald-700"
                : "bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs"
            }`}
          >
            {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            <span>{running ? "运行中..." : "试运行"}</span>
          </button>
          {lastRunReport && (
            <button
              type="button"
              onClick={() => setResultDrawerOpen((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-medium cursor-pointer ${
                resultDrawerOpen
                  ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                  : lastRunReport.ok
                    ? "border-emerald-200 bg-emerald-50/70 text-emerald-700 hover:bg-emerald-50"
                    : "border-rose-200 bg-rose-50/70 text-rose-700 hover:bg-rose-50"
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>结果</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setHistoryOpen((v) => !v);
              void loadRunHistory();
            }}
            title={`运行历史 (${runHistory.length})`}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] cursor-pointer ${
              historyOpen
                ? "border-indigo-300 bg-indigo-50 font-medium text-indigo-700"
                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span>历史 ({runHistory.length})</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(JSON.stringify(draft, null, 2));
              toast.success("已复制当前编排图 JSON 到剪贴板");
            }}
            title="导出当前编排图为 JSON"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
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
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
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
          <RunHistoryDrawer
            runHistory={runHistory}
            onClose={() => setHistoryOpen(false)}
            onReplayRun={handleReplayRun}
            onResumeFromCheckpoint={(rep) => {
              const matchedWf =
                (rep.workflowId ? workflows.find((w) => w.id === rep.workflowId) : undefined) ??
                workflows.find((w) => w.name === rep.workflowName);
              if (matchedWf && matchedWf.id !== draft.id) {
                setDraft(JSON.parse(JSON.stringify(matchedWf)) as AcpWorkflowDefinition);
                setSelectedNodeId(matchedWf.nodes[0]?.id ?? null);
              }
              const pinMap: Record<string, string> = {};
              const structMap: Record<string, Record<string, unknown>> = {};
              for (const n of rep.nodes) {
                if (n.status === "done") {
                  pinMap[n.nodeId] = n.output;
                  if (n.outputs) structMap[n.nodeId] = n.outputs;
                }
              }
              setHistoryOpen(false);
              toast.info(`已从历史检查点恢复（复用 ${Object.keys(pinMap).length} 个已完成节点）`);
              void handleRunPipeline(pinMap, {
                goal: rep.goal,
                inputs: rep.inputs ?? {},
                pinnedStructuredOutputs: structMap,
                overrideWorkflow: matchedWf,
              });
            }}
            onRerunWithInputs={(rep) => {
              const matchedWf =
                (rep.workflowId ? workflows.find((w) => w.id === rep.workflowId) : undefined) ??
                workflows.find((w) => w.name === rep.workflowName);
              if (matchedWf && matchedWf.id !== draft.id) {
                setDraft(JSON.parse(JSON.stringify(matchedWf)) as AcpWorkflowDefinition);
                setSelectedNodeId(matchedWf.nodes[0]?.id ?? null);
              }
              setHistoryOpen(false);
              void handleRunPipeline(undefined, {
                goal: rep.goal,
                inputs: rep.inputs ?? {},
                overrideWorkflow: matchedWf,
              });
            }}
          />
        )}
        <div className="relative min-h-0 flex-1">
          {/* n8n-style Failure Recovery Banner (makes checkpoint resume obvious) */}
          {!running && !pendingApproval && failedNodes.length > 0 && (
            <div className="absolute left-1/2 top-3 z-20 flex w-[640px] max-w-[94%] -translate-x-1/2 flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-white/95 px-4 py-2.5 shadow-lg backdrop-blur-md">
              <div className="flex min-w-0 items-center gap-2">
                <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
                <div className="min-w-0 text-[12px]">
                  <span className="font-semibold text-rose-700">「{failedNodes[0]!.name}」执行失败</span>
                  <span className="ml-1.5 text-zinc-500">
                    {doneNodesCount > 0
                      ? `上游 ${doneNodesCount} 个已成功节点的结果已保留，无需从头重跑`
                      : "可检查报错或调整参数后单独重试"}
                  </span>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleTestNode(failedNodes[0]!.nodeId)}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>仅重跑此节点</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleResumeFromNode(failedNodes[0]!.nodeId)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
                >
                  <FastForward className="h-3 w-3" />
                  <span>从此继续跑完后续</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedNodeId(failedNodes[0]!.nodeId);
                    setInspectorTab("last_run");
                  }}
                  className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                >
                  看报错
                </button>
              </div>
            </div>
          )}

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

          <ReactFlow
            nodes={rfNodes}
            edges={flowEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onNodeClick={(_ev, node) => {
              setPreviewOpen(false);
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

          {/* Bottom Compact Canvas Toolbar (Canvas editing only; running is unified in right "试运行" drawer) */}
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
            <div className="pointer-events-auto flex items-center gap-1.5 rounded-2xl border border-zinc-200/90 bg-white/95 px-2.5 py-1.5 shadow-lg backdrop-blur-md">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setAddDockMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>添加节点</span>
                </button>
                {addDockMenuOpen && (
                  <div className="absolute bottom-11 left-0 z-30 w-[332px] rounded-2xl border border-zinc-200 bg-white p-2.5 shadow-2xl">
                    <div className="mb-1.5 px-1 text-[10.5px] font-semibold text-zinc-400">常用节点</div>
                    <div className="grid grid-cols-2 gap-1">
                      {CORE_NODE_MENU.map((opt) => (
                        <button
                          key={opt.kind}
                          type="button"
                          onClick={() => {
                            setAddDockMenuOpen(false);
                            handleCreateNode(opt.kind, selectedNode?.id);
                          }}
                          className="flex items-start gap-2 rounded-xl px-2.5 py-2 text-left hover:bg-zinc-100 cursor-pointer"
                        >
                          <opt.Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-700" />
                          <div className="min-w-0">
                            <div className="truncate text-[11.5px] font-medium text-zinc-900">{opt.label}</div>
                            <div className="truncate text-[10px] text-zinc-400">{opt.desc}</div>
                          </div>
                        </button>
                      ))}
                    </div>

                    <div className="mt-2 border-t border-zinc-100 pt-1.5">
                      <button
                        type="button"
                        onClick={() => setShowAdvancedNodes((v) => !v)}
                        className="flex w-full items-center justify-between rounded-lg px-1.5 py-1 text-[11px] font-medium text-zinc-500 hover:bg-zinc-50 hover:text-zinc-800 cursor-pointer"
                      >
                        <span>更多进阶节点 ({ADVANCED_NODE_MENU.length})</span>
                        {showAdvancedNodes ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      </button>
                      {showAdvancedNodes && (
                        <div className="mt-1 grid grid-cols-2 gap-1">
                          {ADVANCED_NODE_MENU.map((opt) => (
                            <button
                              key={opt.kind}
                              type="button"
                              onClick={() => {
                                setAddDockMenuOpen(false);
                                handleCreateNode(opt.kind, selectedNode?.id);
                              }}
                              className="flex items-start gap-2 rounded-xl px-2.5 py-2 text-left hover:bg-zinc-100 cursor-pointer"
                            >
                              <opt.Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                              <div className="min-w-0">
                                <div className="truncate text-[11.5px] font-medium text-zinc-800">{opt.label}</div>
                                <div className="truncate text-[10px] text-zinc-400">{opt.desc}</div>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setAiModalOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[12px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>AI 生成流程</span>
              </button>

              <button
                type="button"
                onClick={handleAutoArrange}
                title="一键对齐整理画布布局"
                className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>自动整理</span>
              </button>
            </div>
          </div>
        </div>

        {/* Slide-out Right Inspector Drawer (Dify 2-Tab: 设置 | 上次运行) */}
        {selectedNode && !previewOpen && (
          <div className="flex w-[408px] shrink-0 flex-col border-l border-zinc-200 bg-white shadow-lg">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold text-zinc-900">{selectedNode.name}</div>
                <div className="font-mono text-[10.5px] text-zinc-400">{getKindMeta(selectedKind).label}</div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title="查看节点说明"
                  onClick={() => setShowNodeHelp((v) => !v)}
                  className={`rounded-lg p-1 cursor-pointer ${
                    showNodeHelp
                      ? "bg-blue-50 text-blue-600"
                      : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
                  }`}
                >
                  <HelpCircle className="h-4 w-4" />
                </button>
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

            <div className="flex items-center gap-5 border-b border-zinc-200 bg-white px-4 pt-2.5 text-[12.5px]">
              {(
                [
                  { id: "settings", label: "设置" },
                  { id: "last_run", label: selectedResult ? "上次运行 ●" : "上次运行" },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setInspectorTab(t.id)}
                  className={`border-b-2 pb-2 font-semibold transition-colors cursor-pointer ${
                    inspectorTab === t.id
                      ? "border-blue-600 text-zinc-900"
                      : "border-transparent text-zinc-400 hover:text-zinc-700"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {inspectorTab === "settings" && (
                <>
                  {/* Optional On-Demand Help Card (toggled by ? button in header) */}
                  {showNodeHelp && (
                    <div className="space-y-1.5 rounded-xl border border-blue-100 bg-blue-50/50 p-2.5 text-[11px] leading-relaxed text-zinc-600">
                      <div>
                        <span className="mr-1.5 rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-zinc-700">
                          说明
                        </span>
                        {NODE_CONTRACT_GUIDE[selectedKind].what}
                      </div>
                      <div>
                        <span className="mr-1.5 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                          输入
                        </span>
                        {NODE_CONTRACT_GUIDE[selectedKind].input}
                      </div>
                      <div>
                        <span className="mr-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                          输出
                        </span>
                        {NODE_CONTRACT_GUIDE[selectedKind].output}
                      </div>
                    </div>
                  )}

                  {/* Compact 1-line Upstream / Downstream Flow Chips */}
                  {((selectedNode.dependsOn?.length ?? 0) > 0 || downstreamNodes.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-zinc-100 bg-zinc-50/70 px-2.5 py-1.5 text-[10.5px]">
                      {(selectedNode.dependsOn?.length ?? 0) > 0 && (
                        <>
                          <span className="text-zinc-400">来自</span>
                          {selectedNode.dependsOn!.map((depId) => {
                            const depNode = draft.nodes.find((n) => n.id === depId);
                            return (
                              <button
                                key={depId}
                                type="button"
                                onClick={() => setSelectedNodeId(depId)}
                                className="rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 font-medium text-zinc-700 hover:border-indigo-300 hover:text-indigo-700 cursor-pointer"
                              >
                                {depNode?.name ?? depId}
                              </button>
                            );
                          })}
                        </>
                      )}
                      {downstreamNodes.length > 0 && (
                        <>
                          <span className="text-zinc-400">→ 流向</span>
                          {downstreamNodes.map((dn) => (
                            <button
                              key={dn.id}
                              type="button"
                              onClick={() => setSelectedNodeId(dn.id)}
                              className="rounded-md border border-emerald-200 bg-emerald-50/60 px-1.5 py-0.5 font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                            >
                              {dn.name}
                            </button>
                          ))}
                        </>
                      )}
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

                  {/* START Node: System Built-in Fields + Structured Input Schema Editor (Dify style) */}
                  {selectedKind === "start" && (
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold text-zinc-700">系统自动提供（无需手填）</span>
                          <span className="text-[10px] text-zinc-400">下游直接引用</span>
                        </div>
                        <div className="space-y-1">
                          {SYSTEM_OUTPUT_SCHEMA.map((sf) => (
                            <button
                              key={sf.key}
                              type="button"
                              title={`${sf.desc}（点击复制引用）`}
                              onClick={() => {
                                const tok = sf.key === "sys.goal" ? "{{goal}}" : `{{${sf.key}}}`;
                                void navigator.clipboard.writeText(tok);
                                toast.success(`已复制 ${tok}`);
                              }}
                              className="flex w-full items-center justify-between rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-1.5 text-left text-[11.5px] hover:border-blue-300 hover:bg-blue-50/40 cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-1.5 font-mono font-medium text-zinc-800">
                                <span className="font-semibold text-blue-600">{`{x}`}</span>
                                <span>{sf.key}</span>
                              </span>
                              <span className="inline-flex items-center gap-1.5">
                                <span className="rounded bg-white px-1.5 py-0.5 text-[9.5px] text-zinc-500">
                                  {sf.sourceHint}
                                </span>
                                <span className="font-mono text-[10px] text-zinc-400">{sf.type}</span>
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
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
                      {(selectedNode.inputSchema ?? []).map((f, idx) => {
                        const refs = f.key ? inputKeyRefs[f.key] ?? [] : [];
                        return (
                          <div key={idx} className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[10px] text-zinc-400">
                                引用名：{`{{input.${f.key || "key"}}}`}
                              </span>
                              {refs.length > 0 ? (
                                <button
                                  type="button"
                                  title={`引用节点：${refs.map((r) => r.name).join("、")}（点击跳转）`}
                                  onClick={() => setSelectedNodeId(refs[0]!.id)}
                                  className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                                >
                                  <span>已被 {refs.length} 个下游引用</span>
                                  <ArrowRight className="h-2.5 w-2.5" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const tok = `{{input.${f.key || "key"}}}`;
                                    void navigator.clipboard.writeText(tok);
                                    toast.success(`已复制 ${tok}，可粘贴到下游节点指令中`);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] text-zinc-500 hover:border-indigo-200 hover:text-indigo-600 cursor-pointer"
                                >
                                  <Copy className="h-2.5 w-2.5" />
                                  <span>暂未引用 · 点复制</span>
                                </button>
                              )}
                            </div>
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
                            <div className="grid grid-cols-2 gap-1.5">
                              <div className="space-y-1">
                                <span className="block text-[10px] font-medium text-zinc-500">字段类型</span>
                                <Dropdown
                                  value={f.type || "text"}
                                  onChange={(v) => {
                                    const list = [...(selectedNode.inputSchema ?? [])];
                                    const nextType = v as AcpStartInputField["type"];
                                    list[idx] = {
                                      ...f,
                                      type: nextType,
                                      options: nextType === "select" && (!f.options || f.options.length === 0) ? ["选项1", "选项2"] : f.options,
                                    };
                                    handleUpdateNode(selectedNode.id, { inputSchema: list });
                                  }}
                                  maxWidthClass="max-w-none"
                                  triggerClassName="rounded-lg border-zinc-200 bg-white px-2 py-1 text-[11px] font-normal"
                                  menuClassName="w-[180px]"
                                  options={[
                                    { value: "text", label: "单行文本" },
                                    { value: "textarea", label: "多行文本" },
                                    { value: "select", label: "下拉选项" },
                                    { value: "boolean", label: "开关 (是/否)" },
                                    { value: "file", label: "文件上传 (File)" },
                                  ]}
                                />
                              </div>
                              <div className="space-y-1">
                                <span className="block text-[10px] font-medium text-zinc-500">默认值（可选）</span>
                                <input
                                  type="text"
                                  value={f.defaultValue ?? ""}
                                  onChange={(e) => {
                                    const list = [...(selectedNode.inputSchema ?? [])];
                                    list[idx] = { ...f, defaultValue: e.target.value };
                                    handleUpdateNode(selectedNode.id, { inputSchema: list });
                                  }}
                                  placeholder="留空无默认值"
                                  className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px]"
                                />
                              </div>
                            </div>
                            {f.type === "select" && (
                              <div className="space-y-1">
                                <span className="block text-[10px] font-medium text-zinc-500">下拉选项（用逗号分隔）</span>
                                <input
                                  type="text"
                                  value={(f.options ?? []).join(", ")}
                                  onChange={(e) => {
                                    const list = [...(selectedNode.inputSchema ?? [])];
                                    list[idx] = {
                                      ...f,
                                      options: e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
                                    };
                                    handleUpdateNode(selectedNode.id, { inputSchema: list });
                                  }}
                                  placeholder="例如：最小改动, 彻底重构, 仅补测试"
                                  className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px]"
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {(selectedNode.inputSchema ?? []).length === 0 && (
                        <p className="rounded-xl border border-dashed border-zinc-200 py-4 text-center text-[11.5px] text-zinc-400">
                          暂无自定义表单字段，默认接收底部「任务目标」
                        </p>
                      )}
                      {/* How to invoke this workflow in Chat */}
                      <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-2.5 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-emerald-900">在日常对话中怎么调用？</span>
                          <button
                            type="button"
                            onClick={() => {
                              const cmd = `/wf ${draft.id} 你的任务描述`;
                              void navigator.clipboard.writeText(cmd);
                              toast.success("已复制聊天调用命令");
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                          >
                            <Copy className="h-2.5 w-2.5" />
                            <span>复制命令</span>
                          </button>
                        </div>
                        <code className="mt-1 block rounded-lg bg-white/90 px-2 py-1 font-mono text-[10.5px] text-emerald-800">
                          /wf {draft.id} &lt;任务目标&gt;
                        </code>
                        <p className="mt-1 text-[10px] text-emerald-800/80">
                          也可以直接在下方输入框填目标、点「参数」填完表单后点击「运行」实时调试。
                        </p>
                      </div>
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
                          <Dropdown
                            value={selectedNode.agent}
                            onChange={(nextAgent) => {
                              handleUpdateNode(selectedNode.id, {
                                agent: nextAgent,
                                ...(nextAgent === "antigravity" ? { provider: undefined, model: undefined } : {}),
                                ...(selectedNode.fallbackAgent === nextAgent ? { fallbackAgent: undefined } : {}),
                              });
                            }}
                            maxWidthClass="max-w-none"
                            triggerClassName="rounded-xl border-zinc-200 bg-white px-3 py-1.5 text-[12px] text-zinc-800 font-normal"
                            menuClassName="w-[290px]"
                            options={agents.map((a) => ({
                              value: a.id,
                              label: a.name,
                              description: a.available ? "已就绪" : "未检测到命令",
                              dotClass: a.available ? "bg-emerald-500" : "bg-zinc-300",
                            }))}
                          />
                        </div>

                        {selectedNode.agent !== "antigravity" && (
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-zinc-500">
                              {selectedNode.agent === "dancoder"
                                ? "独立模型选择（可按节点分厂商）"
                                : "绑定模型驱动（留空走本机登录态，选定则免 /login 注入 Key）"}
                            </label>
                            <Dropdown
                              value={
                                selectedNode.provider && selectedNode.model
                                  ? `${selectedNode.provider}::${selectedNode.model}`
                                  : ""
                              }
                              searchable={availableModels.length > 6}
                              onChange={(raw) => {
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
                              maxWidthClass="max-w-none"
                              triggerClassName="rounded-xl border-zinc-200 bg-white px-3 py-1.5 text-[12px] text-zinc-800 font-normal"
                              menuClassName="w-[300px]"
                              options={[
                                {
                                  value: "",
                                  label:
                                    selectedNode.agent === "dancoder"
                                      ? `跟随默认模型${defaultModel ? ` (${defaultModel})` : ""}`
                                      : `使用 ${selectedNode.agent} 本机登录态（默认）`,
                                },
                                ...availableModels.map((m) => ({
                                  value: `${m.providerId}::${m.model}`,
                                  label: `[${m.providerName}] ${m.model}`,
                                })),
                              ]}
                            />
                            {selectedNode.agent !== "dancoder" && selectedNode.provider && selectedNode.model && (
                              <p className="text-[10px] text-emerald-700">
                                将自动注入 [{selectedNode.provider}] 的 API Key 与 BaseURL，使用 {selectedNode.model} 驱动 {selectedNode.agent}（不修改全局环境）。
                              </p>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Loop Specific Controls */}
                      {selectedKind === "loop" && (
                        <div className="space-y-2.5 rounded-xl border border-violet-200 bg-violet-50/40 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-[11px] font-semibold text-violet-900">最大重试轮数</label>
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
                          <div className="space-y-1.5">
                            <label className="text-[11px] font-medium text-violet-900">
                              每轮验收命令（通过即结束，报错自动交给下一轮修）
                            </label>
                            <div className="flex flex-wrap gap-1">
                              {(() => {
                                const verifyHints = hints.scripts
                                  .map((sc) => sc.command)
                                  .filter((cmd) => !/^git\s+(status|diff|log)/i.test(cmd));
                                const defaults = ["npm run build", "npm test", "mvn test", "pytest"];
                                const merged = Array.from(new Set([...verifyHints, ...defaults])).slice(0, 5);
                                return merged.map((cmd) => (
                                  <button
                                    key={cmd}
                                    type="button"
                                    onClick={() => handleUpdateNode(selectedNode.id, { loopVerifyCommand: cmd })}
                                    className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                                      selectedNode.loopVerifyCommand === cmd
                                        ? "border-violet-600 bg-violet-600 text-white"
                                        : "border-violet-200 bg-white text-violet-700 hover:bg-violet-100"
                                    }`}
                                  >
                                    {cmd}
                                  </button>
                                ));
                              })()}
                            </div>
                            <input
                              type="text"
                              value={selectedNode.loopVerifyCommand ?? ""}
                              onChange={(e) => handleUpdateNode(selectedNode.id, { loopVerifyCommand: e.target.value })}
                              placeholder="留空则不做命令验收；例如 npm test / mvn test"
                              className="w-full rounded-lg border border-violet-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
                            />
                          </div>
                        </div>
                      )}

                      {/* Rich Chinese Pill Variable Prompt Editor (Single unified way to reference upstream) */}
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

                  {/* CONDITION Node (Dify/Coze style Typed Variable + Operator) */}
                  {selectedKind === "condition" && (
                    <div className="space-y-2.5">
                      <div className="rounded-xl border border-cyan-200 bg-cyan-50/50 p-2.5 text-[11px] text-cyan-900">
                        右侧 <b>绿色圆点（通过）</b> 连满足条件的下游，<b>红色圆点（未通过）</b> 连兜底/修复下游。
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-600">输入判断变量（留空默认判断上游主输出）</label>
                        <VariableSelector
                          value={selectedNode.conditionVariable}
                          onChange={(next) => handleUpdateNode(selectedNode.id, { conditionVariable: next || undefined })}
                          variables={availableVars}
                          placeholder="例如选择 Shell / exit_code 或 审查 / issue_count"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-500">判断条件</label>
                        <Dropdown
                          value={selectedNode.conditionMode ?? "contains"}
                          onChange={(v) =>
                            handleUpdateNode(selectedNode.id, {
                              conditionMode: v as NonNullable<AcpWorkflowNode["conditionMode"]>,
                            })
                          }
                          maxWidthClass="max-w-none"
                          triggerClassName="rounded-xl border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-normal"
                          menuClassName="w-[270px]"
                          options={[
                            { value: "equals", label: "等于（如 exit_code == 0）" },
                            { value: "not_equals", label: "不等于" },
                            { value: "gt", label: "数值大于 (>)" },
                            { value: "lt", label: "数值小于 (<)" },
                            { value: "is_true", label: "布尔值为真 (true / PASS)" },
                            { value: "is_false", label: "布尔值为假 (false / 0 / 空)" },
                            { value: "contains", label: "文本包含关键词" },
                            { value: "not_contains", label: "文本不包含关键词" },
                            { value: "non_empty", label: "文本非空" },
                            { value: "regex", label: "匹配正则表达式" },
                          ]}
                        />
                      </div>
                      {selectedNode.conditionMode !== "non_empty" &&
                        selectedNode.conditionMode !== "is_true" &&
                        selectedNode.conditionMode !== "is_false" && (
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-zinc-500">对比目标值 / 关键词</label>
                            <input
                              type="text"
                              value={selectedNode.conditionPattern ?? ""}
                              onChange={(e) => handleUpdateNode(selectedNode.id, { conditionPattern: e.target.value })}
                              placeholder="例如：0 或 PASS 或 FAIL"
                              className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] outline-none"
                            />
                          </div>
                        )}
                      <div className="space-y-2 rounded-xl border border-orange-200/80 bg-orange-50/40 p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-[11px] font-semibold text-orange-900">未通过时打回上游节点（有界循环）</div>
                            <div className="text-[10px] text-orange-700/80">命中未通过分支时自动回到上游重跑，并注入评审反馈至 {`{{loop.last_error}}`}</div>
                          </div>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5">
                          <div className="col-span-2">
                            <Dropdown
                              value={selectedNode.loopbackTargetNodeId ?? ""}
                              onChange={(v) =>
                                handleUpdateNode(selectedNode.id, {
                                  loopbackTargetNodeId: v || undefined,
                                  loopbackBranch: "false",
                                })
                              }
                              maxWidthClass="max-w-none"
                              triggerClassName="rounded-lg border-orange-200 bg-white px-2 py-1 text-[11px] text-zinc-700 font-normal"
                              menuClassName="w-[240px]"
                              options={[
                                { value: "", label: "不打回（仅走下方分支）" },
                                ...draft.nodes
                                  .filter((n) => n.id !== selectedNode.id && n.kind !== "start" && n.kind !== "end")
                                  .map((n) => ({ value: n.id, label: `回到：${n.name}` })),
                              ]}
                            />
                          </div>
                          <Dropdown
                            value={String(selectedNode.loopbackMaxRounds ?? 2)}
                            disabled={!selectedNode.loopbackTargetNodeId}
                            onChange={(v) =>
                              handleUpdateNode(selectedNode.id, {
                                loopbackMaxRounds: Math.min(3, Math.max(1, Number(v) || 2)),
                              })
                            }
                            align="right"
                            maxWidthClass="max-w-none"
                            triggerClassName="rounded-lg border-orange-200 bg-white px-2 py-1 text-[11px] text-zinc-700 font-normal"
                            menuClassName="w-[130px]"
                            options={[
                              { value: "1", label: "最多 1 轮" },
                              { value: "2", label: "最多 2 轮" },
                              { value: "3", label: "最多 3 轮" },
                            ]}
                          />
                        </div>
                      </div>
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
                      <Dropdown
                        value={selectedNode.mergeStrategy ?? "concat"}
                        onChange={(v) =>
                          handleUpdateNode(selectedNode.id, {
                            mergeStrategy: v as NonNullable<AcpWorkflowNode["mergeStrategy"]>,
                          })
                        }
                        maxWidthClass="max-w-none"
                        triggerClassName="rounded-xl border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-normal"
                        menuClassName="w-[280px]"
                        options={[
                          { value: "concat", label: "按分节拼接全部已完成上游（推荐）" },
                          { value: "first_success", label: "取第一个成功分支的输出" },
                          { value: "json", label: "合并为结构化 JSON 对象" },
                        ]}
                      />
                    </div>
                  )}

                  {/* END Node */}
                  {selectedKind === "end" && (
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-600">直接回复来源变量（可选，优先于下方模板）</label>
                        <VariableSelector
                          value={selectedNode.contextVariable}
                          onChange={(next) =>
                            handleUpdateNode(selectedNode.id, {
                              contextVariable: next || undefined,
                              ...(next ? { promptTemplate: next } : {}),
                            })
                          }
                          variables={availableVars}
                          placeholder="选择某个上游节点的输出作为最终交付内容"
                        />
                      </div>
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
                        <Dropdown
                          value={selectedNode.toolName ?? ""}
                          searchable={availableTools.length > 6}
                          onChange={(v) => {
                            const nextTool = availableTools.find((t) => t.name === v);
                            const nextPatch: Partial<AcpWorkflowNode> = { toolName: v };
                            const curJson = (selectedNode.toolArgsJson ?? "").trim();
                            if (nextTool && (!curJson || curJson === "{}" || selectedNode.toolName !== v)) {
                              nextPatch.toolArgsJson = buildDefaultToolArgsJson(nextTool);
                            }
                            handleUpdateNode(selectedNode.id, nextPatch);
                          }}
                          maxWidthClass="max-w-none"
                          triggerClassName="rounded-xl border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] font-normal"
                          menuClassName="w-[300px]"
                          options={[
                            { value: "", label: "-- 请选择工具 --" },
                            ...availableTools.map((t) => ({
                              value: t.name,
                              label: `${t.isMcp ? "[MCP] " : ""}${t.name}`,
                              description: t.description.slice(0, 60),
                            })),
                          ]}
                        />
                      </div>
                      <ToolArgsFormEditor
                        tool={availableTools.find((t) => t.name === selectedNode.toolName)}
                        valueJson={selectedNode.toolArgsJson ?? "{}"}
                        onChangeJson={(next) => handleUpdateNode(selectedNode.id, { toolArgsJson: next })}
                        variables={availableVars}
                      />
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

                  {/* HTTP / WEBHOOK Node */}
                  {selectedKind === "http" && (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-2.5 text-[11px] text-sky-900">
                        发送 HTTP / Webhook 请求（支持飞书、钉钉、企业微信机器人或外部 API），默认拦截内网地址防 SSRF。
                      </div>
                      <div className="grid grid-cols-4 gap-2">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-zinc-500">方法</label>
                          <Dropdown
                            value={selectedNode.httpMethod ?? "POST"}
                            onChange={(v) =>
                              handleUpdateNode(selectedNode.id, {
                                httpMethod: v as NonNullable<AcpWorkflowNode["httpMethod"]>,
                              })
                            }
                            maxWidthClass="max-w-none"
                            triggerClassName="rounded-xl border-zinc-200 bg-white px-2 py-1.5 text-[12px] font-normal"
                            menuClassName="w-[120px]"
                            options={[
                              { value: "POST", label: "POST" },
                              { value: "GET", label: "GET" },
                              { value: "PUT", label: "PUT" },
                              { value: "PATCH", label: "PATCH" },
                              { value: "DELETE", label: "DELETE" },
                            ]}
                          />
                        </div>
                        <div className="col-span-3 space-y-1">
                          <label className="text-[11px] font-medium text-zinc-500">请求 URL</label>
                          <input
                            type="text"
                            value={selectedNode.httpUrl ?? ""}
                            onChange={(e) => handleUpdateNode(selectedNode.id, { httpUrl: e.target.value })}
                            placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                            className="w-full rounded-xl border border-zinc-200 px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
                          />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-500">请求头 Headers JSON（可选）</label>
                        <textarea
                          rows={2}
                          value={selectedNode.httpHeadersJson ?? ""}
                          onChange={(e) => handleUpdateNode(selectedNode.id, { httpHeadersJson: e.target.value })}
                          placeholder='{"Authorization": "Bearer ..."}'
                          className="w-full rounded-xl border border-zinc-200 p-2 font-mono text-[11px] outline-none"
                        />
                      </div>
                      {(selectedNode.httpMethod ?? "POST") !== "GET" && (
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-zinc-500">请求体 Body 模板（按 / 插入变量）</label>
                          <VariablePromptEditor
                            value={selectedNode.httpBodyTemplate ?? ""}
                            onChange={(next) => handleUpdateNode(selectedNode.id, { httpBodyTemplate: next })}
                            variables={availableVars}
                            placeholder='{"msg_type":"text","content":{"text":"{{prev_output}}"}}'
                            minRows={4}
                          />
                        </div>
                      )}
                      <label className="flex items-center gap-2 text-[11px] text-zinc-600 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedNode.httpAllowLocal)}
                          onChange={(e) => handleUpdateNode(selectedNode.id, { httpAllowLocal: e.target.checked })}
                        />
                        <span>允许访问本机 / 内网地址（本地调试 Webhook 时开启）</span>
                      </label>
                    </div>
                  )}

                  {/* IMAGE_GEN Node */}
                  {selectedKind === "image_gen" && (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-pink-200 bg-pink-50/50 p-2.5 text-[11px] text-pink-900">
                        调用「设置 → 模型配置」中已开启的图片生成接口；生成的图片路径 <code className="font-mono">image_path</code> 与预览 <code className="font-mono">markdown</code> 可直接被下游节点引用。
                      </div>
                      {(() => {
                        const curSize = (selectedNode.imageSize ?? "1024x1024").trim() || "1024x1024";
                        const isCustomSize = !IMAGE_SIZE_PRESET_SET.has(curSize);
                        const dimMatch = /^(\d+)\s*[xX×*]\s*(\d+)$/.exec(curSize);
                        const customW = dimMatch ? dimMatch[1] : "";
                        const customH = dimMatch ? dimMatch[2] : "";
                        return (
                          <div className="space-y-2">
                            <div className="grid grid-cols-2 gap-2">
                              <div className="space-y-1">
                                <label className="text-[11px] font-medium text-zinc-500">图片尺寸</label>
                                <Dropdown
                                  value={isCustomSize ? "__custom__" : curSize}
                                  onChange={(v) => {
                                    if (v === "__custom__") {
                                      handleUpdateNode(selectedNode.id, {
                                        imageSize: isCustomSize ? curSize : "1200x800",
                                      });
                                    } else {
                                      handleUpdateNode(selectedNode.id, { imageSize: v });
                                    }
                                  }}
                                  maxWidthClass="max-w-none"
                                  triggerClassName="rounded-xl border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] font-normal"
                                  menuClassName="w-[235px]"
                                  options={[
                                    ...IMAGE_SIZE_PRESETS,
                                    { value: "__custom__", label: "自定义尺寸（宽 × 高 / 变量）..." },
                                  ]}
                                />
                              </div>
                              <div className="space-y-1">
                                <label className="text-[11px] font-medium text-zinc-500">保存路径（可选）</label>
                                <input
                                  type="text"
                                  spellCheck={false}
                                  value={selectedNode.imageOutputPath ?? ""}
                                  onChange={(e) => handleUpdateNode(selectedNode.id, { imageOutputPath: e.target.value })}
                                  placeholder="留空自动保存到 assets/"
                                  className="w-full rounded-xl border border-zinc-200 px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
                                />
                              </div>
                            </div>
                            {isCustomSize && (
                              <div className="space-y-1.5 rounded-xl border border-pink-200/70 bg-pink-50/30 p-2">
                                <div className="flex items-center justify-between text-[10.5px] text-zinc-600">
                                  <span className="font-medium">自定义像素尺寸（或填比例 / 上游变量）</span>
                                  <span className="font-mono text-[10px] text-pink-700">{curSize}</span>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    min={128}
                                    max={4096}
                                    value={customW}
                                    placeholder="宽(如1200)"
                                    onChange={(e) => {
                                      const w = e.target.value.trim();
                                      const h = customH || "800";
                                      if (w) handleUpdateNode(selectedNode.id, { imageSize: `${w}x${h}` });
                                    }}
                                    className="w-24 rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11.5px] outline-none focus:border-pink-400"
                                  />
                                  <span className="text-[11px] text-zinc-400">×</span>
                                  <input
                                    type="number"
                                    min={128}
                                    max={4096}
                                    value={customH}
                                    placeholder="高(如800)"
                                    onChange={(e) => {
                                      const h = e.target.value.trim();
                                      const w = customW || "1200";
                                      if (h) handleUpdateNode(selectedNode.id, { imageSize: `${w}x${h}` });
                                    }}
                                    className="w-24 rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11.5px] outline-none focus:border-pink-400"
                                  />
                                  <input
                                    type="text"
                                    spellCheck={false}
                                    value={curSize}
                                    onChange={(e) => handleUpdateNode(selectedNode.id, { imageSize: e.target.value })}
                                    placeholder="或 {{input.size}}"
                                    className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11px] outline-none focus:border-pink-400"
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-500">画面提示词（按 / 可引用上游扩写结果）</label>
                        <VariablePromptEditor
                          value={selectedNode.promptTemplate}
                          onChange={(next) => handleUpdateNode(selectedNode.id, { promptTemplate: next })}
                          variables={availableVars}
                          placeholder="输入画面描述，或按 / 引用上游提示词节点输出..."
                          minRows={4}
                        />
                      </div>
                    </div>
                  )}

                  {/* ITERATION (Map) Node */}
                  {selectedKind === "iteration" && (
                    <div className="space-y-3">
                      <div className="grid grid-cols-3 gap-2">
                        <div className="space-y-1">
                          <label className="text-[10.5px] font-medium text-zinc-500">拆分方式</label>
                          <Dropdown
                            value={selectedNode.iterationSplit ?? "lines"}
                            onChange={(v) =>
                              handleUpdateNode(selectedNode.id, {
                                iterationSplit: v as "lines" | "json_array" | "comma",
                              })
                            }
                            maxWidthClass="max-w-none"
                            triggerClassName="rounded-lg border-zinc-200 bg-white px-2 py-1 text-[11.5px] font-normal"
                            menuClassName="w-[150px]"
                            options={[
                              { value: "lines", label: "按行拆分" },
                              { value: "comma", label: "按逗号拆分" },
                              { value: "json_array", label: "JSON 数组" },
                            ]}
                          />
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
                  {/* Dify-style Typed Output Variables Tree (hidden on Start node to avoid duplicating inputs) */}
                  {selectedKind !== "start" && (
                    <div className="border-t border-zinc-100 pt-3">
                      <button
                        type="button"
                        onClick={() => setShowOutputSchema((v) => !v)}
                        className="flex w-full items-center justify-between text-left text-[12px] font-semibold text-zinc-800 cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-1">
                          <span>输出变量</span>
                          {showOutputSchema ? <ChevronDown className="h-3.5 w-3.5 text-zinc-400" /> : <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />}
                        </span>
                        <span className="text-[10px] font-normal text-zinc-400">点击任意字段复制引用</span>
                      </button>
                      {showOutputSchema && (
                        <div className="mt-2 space-y-1.5 border-l-2 border-zinc-100 pl-2.5">
                          {(NODE_OUTPUT_SCHEMA[selectedKind] ?? []).map((field) => {
                            const refTok = `{{node.${selectedNode.id}.${field.key}}}`;
                            const usedByDownstream = draft.nodes.filter((other) => {
                              if (other.id === selectedNode.id) return false;
                              const blob = [
                                other.promptTemplate,
                                other.shellCommand,
                                other.toolArgsJson,
                                other.conditionVariable,
                                other.contextVariable,
                                other.httpUrl,
                                other.httpBodyTemplate,
                                other.imageSize,
                                other.imageOutputPath,
                              ]
                                .filter(Boolean)
                                .join("\n");
                              return blob.includes(refTok);
                            });
                            return (
                              <button
                                key={field.key}
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(refTok);
                                  toast.success(`已复制 ${refTok}`);
                                }}
                                className="block w-full rounded-lg px-2 py-1 text-left transition-colors hover:bg-blue-50/70 cursor-pointer"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="font-mono text-[11.5px] font-semibold text-zinc-800">{field.key}</span>
                                    <span className="font-mono text-[10px] text-zinc-400">{field.type}</span>
                                  </div>
                                  {usedByDownstream.length > 0 && (
                                    <span className="shrink-0 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-700">
                                      已接 {usedByDownstream.length} 个下游 →
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10.5px] text-zinc-500">{field.desc}</div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Collapsible Advanced Settings (all secondary options tucked cleanly away) */}
                  <div className="border-t border-zinc-100 pt-3">
                    <button
                      type="button"
                      onClick={() => setShowAdvancedSection((v) => !v)}
                      className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] font-semibold text-zinc-600 hover:text-zinc-900 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1">
                        <span>高级设置</span>
                        {showAdvancedSection ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      </span>
                      <span className="truncate text-[10px] font-normal text-zinc-400">
                        {(selectedKind === "agent" || selectedKind === "loop")
                          ? `${PERMISSION_LABEL[selectedNode.permissionMode ?? "workspace-write"]} · `
                          : ""}
                        {selectedNode.continueOnError ? "失败继续" : "失败中止"}
                        {(selectedNode.retries ?? 0) > 0 ? ` · 重试${selectedNode.retries}次` : ""}
                      </span>
                    </button>
                    {showAdvancedSection && (
                      <div className="mt-3 space-y-3.5 rounded-xl border border-zinc-100 bg-zinc-50/50 p-3">
                        {(selectedKind === "agent" || selectedKind === "loop") && (
                          <div className="space-y-1.5">
                            <label className="text-[11px] font-medium text-zinc-600">文件读写权限</label>
                            <div className="grid grid-cols-4 gap-1">
                              {(
                                [
                                  { id: "chat", label: "纯推理", hint: "不读文件" },
                                  { id: "readonly", label: "只读", hint: "仅查代码" },
                                  { id: "workspace-write", label: "可写", hint: "改代码" },
                                  { id: "auto", label: "全自动", hint: "免确认" },
                                ] as const
                              ).map((m) => (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => handleUpdateNode(selectedNode.id, { permissionMode: m.id })}
                                  className={`rounded-lg border px-1 py-1.5 text-center transition-colors cursor-pointer ${
                                    (selectedNode.permissionMode ?? "workspace-write") === m.id
                                      ? "border-zinc-900 bg-zinc-900 text-white"
                                      : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                                  }`}
                                >
                                  <div className="text-[11px] font-semibold leading-tight">{m.label}</div>
                                  <div
                                    className={`mt-0.5 text-[9px] leading-tight ${
                                      (selectedNode.permissionMode ?? "workspace-write") === m.id
                                        ? "text-zinc-300"
                                        : "text-zinc-400"
                                    }`}
                                  >
                                    {m.hint}
                                  </div>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {selectedKind !== "start" && selectedKind !== "end" && (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <div>
                                <div className="text-[11px] font-medium text-zinc-700">失败时自动重试</div>
                                <div className="text-[10px] text-zinc-400">超时或出错时重试（0-3 次）</div>
                              </div>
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
                                className="w-16 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-center font-mono text-[12px] outline-none"
                              />
                            </div>

                            <div className="flex items-center justify-between gap-2">
                              <div>
                                <div className="text-[11px] font-medium text-zinc-700">出错后怎么处理</div>
                                <div className="text-[10px] text-zinc-400">
                                  {selectedNode.continueOnError ? "把报错传给下游继续跑" : "停在这里（可断点续跑）"}
                                </div>
                              </div>
                              <Dropdown
                                value={selectedNode.continueOnError ? "continue" : "stop"}
                                onChange={(v) =>
                                  handleUpdateNode(selectedNode.id, { continueOnError: v === "continue" })
                                }
                                align="right"
                                maxWidthClass="max-w-[150px]"
                                triggerClassName="rounded-lg border-zinc-200 bg-white px-2.5 py-1 text-[11px] text-zinc-700 font-normal"
                                menuClassName="w-[180px]"
                                options={[
                                  { value: "stop", label: "中止（默认）" },
                                  { value: "continue", label: "继续并传报错" },
                                ]}
                              />
                            </div>
                          </>
                        )}

                        {selectedKind === "agent" && (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <div>
                                <div className="text-[11px] font-medium text-zinc-700">视觉读图</div>
                                <div className="text-[10px] text-zinc-400">自动把引用的本地图片发给模型看</div>
                              </div>
                              <input
                                type="checkbox"
                                checked={selectedNode.visionEnabled !== false}
                                onChange={(e) =>
                                  handleUpdateNode(selectedNode.id, { visionEnabled: e.target.checked })
                                }
                                className="h-4 w-4 accent-indigo-600 cursor-pointer"
                              />
                            </div>

                            <div className="flex items-center justify-between gap-2">
                              <div>
                                <div className="text-[11px] font-medium text-zinc-700">备用兜底底座</div>
                                <div className="text-[10px] text-zinc-400">主底座失败时自动切换</div>
                              </div>
                              <Dropdown
                                value={selectedNode.fallbackAgent ?? ""}
                                onChange={(v) =>
                                  handleUpdateNode(selectedNode.id, { fallbackAgent: v || undefined })
                                }
                                align="right"
                                maxWidthClass="max-w-[150px]"
                                triggerClassName="rounded-lg border-zinc-200 bg-white px-2.5 py-1 text-[11px] text-zinc-700 font-normal"
                                menuClassName="w-[200px]"
                                options={[
                                  { value: "", label: "不启用" },
                                  ...agents
                                    .filter((a) => a.id !== selectedNode.agent)
                                    .map((a) => ({ value: a.id, label: a.name })),
                                ]}
                              />
                            </div>
                          </>
                        )}

                        {(selectedKind === "agent" || selectedKind === "loop") && selectedNode.contextVariable && (
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-zinc-600">额外上下文变量（旧配置兼容）</label>
                            <VariableSelector
                              value={selectedNode.contextVariable}
                              onChange={(next) => handleUpdateNode(selectedNode.id, { contextVariable: next || undefined })}
                              variables={availableVars}
                              placeholder="清空后直接在上方任务指令中引用即可"
                            />
                          </div>
                        )}

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-[11px] font-medium text-zinc-500">执行目录（留空跟随当前工作区）</label>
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
                            placeholder={hints.workspaceRoot ? `动态跟随当前项目（当前：${hints.workspaceRoot}）` : "留空动态跟随当前打开的项目根目录"}
                            className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[11.5px] text-zinc-800 outline-none focus:border-zinc-400"
                          />
                          <p className="text-[10px] leading-relaxed text-zinc-400">
                            留空或填相对路径（如 <code className="font-mono">./CardGame</code>）会动态跟随当前打开的工作区，切换项目自动生效；仅填绝对路径时才固定目录。
                          </p>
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

                        <div className="pt-1">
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
                  </div>

                  {/* Dify-style "下一步" Direct Downstream Card */}
                  {selectedKind !== "end" && (
                    <div className="space-y-2 border-t border-zinc-100 pt-3">
                      <div>
                        <div className="text-[12px] font-semibold text-zinc-800">下一步</div>
                        <div className="text-[10.5px] text-zinc-400">查看或添加此工作流中的下一个节点</div>
                      </div>
                      <div className="space-y-1.5">
                        {downstreamNodes.map((dn) => (
                          <button
                            key={dn.id}
                            type="button"
                            onClick={() => setSelectedNodeId(dn.id)}
                            className="flex w-full items-center justify-between rounded-xl border border-zinc-200 bg-white px-3 py-2 text-left text-[12px] font-medium text-zinc-800 shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:border-blue-300 hover:bg-blue-50/30 cursor-pointer"
                          >
                            <span className="truncate">{dn.name}</span>
                            <span className="font-mono text-[10px] text-zinc-400">{getKindMeta(dn.kind ?? "agent").label}</span>
                          </button>
                        ))}
                        <div className="relative">
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => setNextStepMenuOpen((v) => !v)}
                              className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 py-2 text-[11.5px] font-medium text-zinc-600 hover:border-blue-400 hover:bg-blue-50/40 hover:text-blue-700 cursor-pointer"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              <span>{downstreamNodes.length > 0 ? "添加并行下游节点" : "选择下一个节点"}</span>
                            </button>
                          </div>
                          {nextStepMenuOpen && (
                            <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-lg">
                              {NODE_KIND_MENU.filter((x) => x.kind !== "start").map((opt) => (
                                <button
                                  key={opt.kind}
                                  type="button"
                                  onClick={() => {
                                    setNextStepMenuOpen(false);
                                    handleCreateNode(opt.kind, selectedNode.id);
                                  }}
                                  className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11px] text-zinc-700 hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
                                >
                                  <opt.Icon className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                                  <span className="truncate">{opt.label}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}

              {inspectorTab === "last_run" && (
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
                    <div className="space-y-2.5">
                      {/* Inline failure recovery helper */}
                      {selectedResult.status === "error" && (
                        <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50/70 p-2.5 text-[11px] text-rose-900">
                          <div className="font-semibold">本节点失败后不需要从头重跑</div>
                          <p className="text-rose-800/85">
                            前面已完成节点的结果已缓存，修改指令或环境后可直接点击下方按钮重试或续跑。
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleTestNode(selectedNode.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-50 cursor-pointer"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>仅重跑此节点</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleResumeFromNode(selectedNode.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[10.5px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
                            >
                              <FastForward className="h-3 w-3" />
                              <span>从此继续跑完后续</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setInspectorTab("settings");
                                setShowAdvancedSection(true);
                              }}
                              className="rounded-lg border border-rose-200 bg-white px-2 py-1 text-[10.5px] text-rose-700 hover:bg-rose-100 cursor-pointer"
                            >
                              调重试/兜底策略
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Collapsible actual rendered input (Input vs Output transparency) */}
                      {selectedResult.renderedInput && (
                        <div className="rounded-xl border border-blue-100 bg-blue-50/40">
                          <button
                            type="button"
                            onClick={() => setShowRenderedInput((v) => !v)}
                            className="flex w-full items-center justify-between px-2.5 py-2 text-left text-[11px] font-semibold text-blue-900 cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-1">
                              {showRenderedInput ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                              <span>本节点实际收到的输入（变量已替换）</span>
                            </span>
                            <span className="font-mono text-[10px] font-normal text-blue-600">
                              {selectedResult.renderedInput.length} 字
                            </span>
                          </button>
                          {showRenderedInput && (
                            <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap border-t border-blue-100 bg-white/80 p-2.5 font-mono text-[10.5px] leading-relaxed text-zinc-700">
                              {selectedResult.renderedInput}
                            </pre>
                          )}
                        </div>
                      )}

                      {/* End-node saved file badge */}
                      {selectedResult.outputFilePath && (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-2.5 py-1.5 text-[11px] text-emerald-900">
                          <span className="truncate font-mono">已写入：{selectedResult.outputFilePath}</span>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard.writeText(selectedResult.outputFilePath!);
                              toast.success("已复制文件路径");
                            }}
                            className="shrink-0 rounded border border-emerald-200 bg-white px-1.5 py-0.5 text-[10px] text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                          >
                            复制路径
                          </button>
                        </div>
                      )}

                      {/* Real-time / Historical Step Progress Logs */}
                      {((liveProgressLogs[selectedNode.id]?.length ?? 0) > 0 || (selectedResult.progressLogs?.length ?? 0) > 0) && (
                        <div className="space-y-1 rounded-xl border border-indigo-100 bg-indigo-50/40 p-2.5">
                          <div className="text-[11px] font-semibold text-indigo-900">单步执行进展过程</div>
                          <div className="max-h-36 space-y-0.5 overflow-y-auto font-mono text-[10.5px] text-indigo-950/80">
                            {(selectedResult.progressLogs ?? liveProgressLogs[selectedNode.id] ?? []).map((line, idx) => (
                              <div key={idx} className="truncate">
                                • {line}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Coze/Dify-style Structured Output Fields Table (deduping main text/report body) */}
                      {selectedResult.outputs &&
                        Object.entries(selectedResult.outputs).filter(([k]) => k !== "text" && k !== "report").length > 0 && (
                        <div className="space-y-1.5 rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
                          <div className="text-[11px] font-semibold text-zinc-700">附加结构化字段（下游可按字段引用）</div>
                          <div className="space-y-1">
                            {Object.entries(selectedResult.outputs)
                              .filter(([k]) => k !== "text" && k !== "report")
                              .map(([k, v]) => {
                                const isArr = Array.isArray(v);
                                const strVal = isArr
                                  ? (v as unknown[]).length > 0
                                    ? (v as unknown[]).join(", ")
                                    : "(空列表)"
                                  : typeof v === "boolean"
                                    ? v
                                      ? "true"
                                      : "false"
                                    : String(v ?? "");
                                return (
                                  <div
                                    key={k}
                                    className="flex items-start justify-between gap-2 rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-[10.5px]"
                                  >
                                    <span className="shrink-0 font-mono font-semibold text-blue-700">{k}</span>
                                    <span className="line-clamp-2 break-all text-right font-mono text-zinc-600">
                                      {strVal || "(空)"}
                                    </span>
                                  </div>
                                );
                              })}
                          </div>
                        </div>
                      )}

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
                        <div className="flex items-center gap-1">
                          <span className="font-mono text-[10.5px] text-zinc-400">
                            {selectedResult.pinned ? "PIN" : `${(selectedResult.durationMs / 1000).toFixed(2)}s`}
                          </span>
                          <button
                            type="button"
                            onClick={() => setOutputViewMode((m) => (m === "markdown" ? "raw" : "markdown"))}
                            className="rounded-md border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                          >
                            {outputViewMode === "markdown" ? "原文" : "预览"}
                          </button>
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
                                setPinnedStructuredOutputs((prev) => {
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
                                if (selectedResult.outputs) {
                                  setPinnedStructuredOutputs((prev) => ({
                                    ...prev,
                                    [selectedNode.id]: selectedResult.outputs!,
                                  }));
                                }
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
                            <span>续跑</span>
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
                      {outputViewMode === "markdown" && !selectedResult.error ? (
                        <div className="max-h-[420px] overflow-y-auto rounded-xl border border-zinc-200 bg-white p-3 text-[12px]">
                          <MarkdownView content={selectedResult.output || "(无文本输出)"} />
                        </div>
                      ) : (
                        <pre className="max-h-[420px] overflow-y-auto whitespace-pre-wrap rounded-xl border border-zinc-200 bg-zinc-50 p-3 font-mono text-[11px] leading-relaxed text-zinc-800">
                          {selectedResult.error || selectedResult.output || "(无文本输出)"}
                        </pre>
                      )}
                    </div>
                  ) : liveStates[selectedNode.id] === "running" ? (
                    <div className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/50 p-3">
                      <div className="flex items-center gap-2 text-[12px] font-semibold text-blue-700">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>节点正在运行...</span>
                      </div>
                      <div className="max-h-60 space-y-1 overflow-y-auto font-mono text-[11px] text-blue-900/80">
                        {(liveProgressLogs[selectedNode.id] ?? [liveProgress[selectedNode.id] || "正在初始化..."]).map(
                          (line, idx) => (
                            <div key={idx}>• {line}</div>
                          ),
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50/70 py-10 text-center text-[12px] text-zinc-400">
                      暂无运行产出，点击右上角「单步试跑」或顶部「预览」
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        {/* Right Trial Run Drawer */}
        {previewOpen && (
          <TrialRunDrawer
            draft={draft}
            startFields={startFields}
            formInputs={formInputs}
            onChangeFormInput={(key, val) => setFormInputs((prev) => ({ ...prev, [key]: val }))}
            attachedFiles={attachedFiles}
            onAddAttachedFile={(fp) => setAttachedFiles((prev) => (prev.includes(fp) ? prev : [...prev, fp]))}
            onRemoveAttachedFile={(fp) => setAttachedFiles((prev) => prev.filter((x) => x !== fp))}
            uploadingFile={uploadingFile}
            onUploadFile={uploadWorkflowFile}
            goal={goal}
            onChangeGoal={setGoal}
            running={running}
            onRun={() => void handleRunPipeline()}
            onStop={handleStopPipeline}
            onReset={() => {
              resetRunVisuals();
              setLastRunReport(null);
            }}
            onClose={() => setPreviewOpen(false)}
            liveStates={liveStates}
            liveResults={liveResults}
            liveProgress={liveProgress}
            liveProgressLogs={liveProgressLogs}
            lastRunReport={lastRunReport}
            resolvedFinalOutput={resolvedFinalOutput}
            failedNodes={failedNodes}
            onInspectNodeResult={(nodeId) => {
              setPreviewOpen(false);
              setSelectedNodeId(nodeId);
              setInspectorTab("last_run");
            }}
            onSendToChat={onSendToChat}
          />
        )}
        {/* Final Deliverable Result Modal */}
        {resultDrawerOpen && lastRunReport && (
          <ResultReportDrawer
            report={lastRunReport}
            resolvedFinalOutput={resolvedFinalOutput}
            resolvedOutputFilePath={resolvedOutputFilePath}
            onClose={() => setResultDrawerOpen(false)}
            onInspectNodeResult={(nodeId) => {
              setSelectedNodeId(nodeId);
              setInspectorTab("last_run");
              setResultDrawerOpen(false);
            }}
            onRerunWithInputs={() => {
              setResultDrawerOpen(false);
              void handleRunPipeline(undefined, {
                goal: lastRunReport.goal,
                inputs: lastRunReport.inputs ?? {},
              });
            }}
            onSendToChat={onSendToChat}
          />
        )}
      </div>
    </div>
  );
};

export const AcpWorkflowStudio: React.FC<AcpWorkflowStudioProps> = (props) => (
  <ReactFlowProvider>
    <AcpWorkflowStudioInner {...props} />
  </ReactFlowProvider>
);
