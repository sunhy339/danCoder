import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { WorkflowNodeKind } from "../../lib/workflowPresets";
import {
  getNodePreviewText,
  NODE_HEIGHT,
  NODE_WIDTH,
  type AcpAgentStatus,
  type AcpFlowNodeData,
  type AcpNodeRunResult,
  type AcpWorkflowDefinition,
  type AcpWorkflowNode,
  type DeletableEdgeData,
  type LiveNodeState,
} from "./index";

export function createNewWorkflowNode(
  prevNodes: AcpWorkflowNode[],
  kind: WorkflowNodeKind,
  parentId?: string,
): AcpWorkflowNode {
  const idx = prevNodes.length + 1;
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
  const existingIds = new Set(prevNodes.map((n) => n.id));
  while (existingIds.has(nextId)) nextId = `${prefix}_${idx}_${Math.random().toString(36).slice(2, 4)}`;

  const parent = parentId ? prevNodes.find((n) => n.id === parentId) : undefined;
  const basePos = parent?.position ? { x: parent.position.x + NODE_WIDTH + 96, y: parent.position.y } : undefined;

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
    shell: { name: `Shell 命令 ${idx}`, agent: "dancoder", shellCommand: "npm test", promptTemplate: "", timeoutMs: 120_000 },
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
    merge: { name: `合并汇总 ${idx}`, agent: "dancoder", promptTemplate: "", mergeStrategy: "concat" },
    end: { name: "汇总交付", agent: "dancoder", promptTemplate: "# 执行结果汇总\n\n目标：{{goal}}\n\n{{prev_output}}" },
    tool: { name: `工具调用 ${idx}`, agent: "dancoder", promptTemplate: "", toolName: "codebase_search", toolArgsJson: '{\n  "query": "{{goal}}"\n}' },
    review: { name: `对抗代码审查 ${idx}`, agent: "dancoder", promptTemplate: "", reviewStaged: false },
    iteration: {
      name: `批量迭代 ${idx}`,
      agent: "dancoder",
      permissionMode: "readonly",
      iterationSplit: "lines",
      iterationConcurrency: 3,
      iterationMaxItems: 10,
      promptTemplate: "请针对第 {{iter.index}} 项条目完成分析与处理：\n\n{{iter.item}}",
    },
    image_gen: { name: `图片生成 ${idx}`, agent: "dancoder", imageSize: "1024x1024", imageOutputPath: "", promptTemplate: "{{prev_output}}" },
    http: {
      name: `HTTP 通知 ${idx}`,
      agent: "dancoder",
      httpMethod: "POST",
      httpUrl: "",
      httpBodyTemplate: '{\n  "msg_type": "text",\n  "content": { "text": "{{prev_output}}" }\n}',
      promptTemplate: "",
    },
  };

  return {
    id: nextId,
    kind,
    dependsOn: kind === "start" ? [] : parentId ? [parentId] : [],
    position: basePos,
    ...(defaults[kind] as Pick<AcpWorkflowNode, "name" | "agent" | "promptTemplate">),
  };
}

export function createParallelBranchNode(prevNodes: AcpWorkflowNode[], siblingId: string): AcpWorkflowNode | null {
  const sibling = prevNodes.find((n) => n.id === siblingId);
  if (!sibling) return null;
  const idx = prevNodes.length + 1;
  let nextId = `parallel_${idx}`;
  const existing = new Set(prevNodes.map((n) => n.id));
  while (existing.has(nextId)) nextId = `parallel_${idx}_${Math.random().toString(36).slice(2, 4)}`;
  return {
    id: nextId,
    name: `并行分支 ${idx}`,
    kind: "agent",
    agent: "dancoder",
    permissionMode: sibling.permissionMode ?? "readonly",
    dependsOn: [...(sibling.dependsOn ?? [])],
    dependsOnBranches: sibling.dependsOnBranches ? { ...sibling.dependsOnBranches } : undefined,
    promptTemplate: "请与同级节点并行完成独立视角分析或任务：\n\n[目标]\n{{goal}}\n\n[上游]\n{{prev_output}}",
    position: sibling.position ? { x: sibling.position.x, y: sibling.position.y + NODE_HEIGHT + 44 } : undefined,
  };
}

export function duplicateWorkflowNode(prevNodes: AcpWorkflowNode[], nodeId: string): AcpWorkflowNode | null {
  const src = prevNodes.find((n) => n.id === nodeId);
  if (!src) return null;
  let nextId = `${src.id}_copy`;
  const existing = new Set(prevNodes.map((n) => n.id));
  let n = 2;
  while (existing.has(nextId)) nextId = `${src.id}_copy_${n++}`;
  return {
    ...JSON.parse(JSON.stringify(src)),
    id: nextId,
    name: `${src.name} (副本)`,
    position: src.position ? { x: src.position.x + 32, y: src.position.y + 44 } : undefined,
  };
}

export function buildBlankWorkflowDefinition(): AcpWorkflowDefinition {
  return {
    id: `workflow-${Date.now().toString(36).slice(-4)}`,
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
      { id: "end", name: "汇总交付", kind: "end", agent: "dancoder", dependsOn: ["step_1"], promptTemplate: "{{prev_output}}" },
    ],
  };
}

export function computeInputKeyRefs(nodes: AcpWorkflowNode[]): Record<string, AcpWorkflowNode[]> {
  const map: Record<string, AcpWorkflowNode[]> = {};
  for (const n of nodes) {
    if (n.kind === "start") continue;
    const blob = [n.promptTemplate, n.shellCommand, n.toolArgsJson, n.loopVerifyCommand, n.approvalPrompt].filter(Boolean).join("\n");
    const seen = new Set<string>();
    for (const m of blob.matchAll(/\{\{\s*input\.([a-zA-Z0-9_-]+)\s*\}\}/g)) {
      const key = m[1];
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (!map[key]) map[key] = [];
      map[key].push(n);
    }
  }
  return map;
}

export function buildWorkflowFlowEdges(params: {
  nodes: AcpWorkflowNode[];
  liveStates: Record<string, LiveNodeState>;
  liveResults: Record<string, AcpNodeRunResult>;
  selectedNodeId: string | null;
  onDeleteEdgePair: (source: string, target: string) => void;
  onClearLoopback: (nodeId: string) => void;
}): Edge<DeletableEdgeData>[] {
  const { nodes, liveStates, liveResults, selectedNodeId, onDeleteEdgePair, onClearLoopback } = params;
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const edges: Edge<DeletableEdgeData>[] = [];
  for (const node of nodes) {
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
          onDeleteEdge: onDeleteEdgePair,
        },
      });
    }
    if (node.kind === "condition" && node.loopbackTargetNodeId && nodeById.has(node.loopbackTargetNodeId)) {
      edges.push({
        id: `loopback:${node.id}->${node.loopbackTargetNodeId}`,
        source: node.id,
        sourceHandle: node.loopbackBranch ?? "false",
        target: node.loopbackTargetNodeId,
        type: "deletable",
        animated: true,
        style: { stroke: "#ea580c", strokeWidth: 2, strokeDasharray: "6 4" },
        markerEnd: { type: MarkerType.ArrowClosed, color: "#ea580c", width: 15, height: 15 },
        data: { branchLabel: `打回≤${node.loopbackMaxRounds ?? 2}轮`, onDeleteEdge: () => onClearLoopback(node.id) },
      });
    }
  }
  return edges;
}

export function buildWorkflowRfNodes(params: {
  nodes: AcpWorkflowNode[];
  prevRfNodes: Node<AcpFlowNodeData>[];
  autoLayoutPositions: Record<string, { x: number; y: number }>;
  agentMap: ReadonlyMap<string, AcpAgentStatus>;
  liveStates: Record<string, LiveNodeState>;
  liveProgress: Record<string, string>;
  liveResults: Record<string, AcpNodeRunResult>;
  pinnedOutputs: Record<string, string>;
  selectedNodeId: string | null;
  onQuickAddChild: (pid: string, k: WorkflowNodeKind) => void;
  onQuickAddParallel: (siblingId: string) => void;
  onQuickResumeFrom: (nodeId: string) => void;
  onQuickTest: (nid: string) => void;
  onQuickDuplicate: (nodeId: string) => void;
  onQuickDelete: (nodeId: string) => void;
}): Node<AcpFlowNodeData>[] {
  const prevMap = new Map(params.prevRfNodes.map((n) => [n.id, n]));
  return params.nodes.map((node) => {
    const existing = prevMap.get(node.id);
    const fallbackPos = params.autoLayoutPositions[node.id] ?? { x: 40, y: 40 };
    const pos = node.position ?? existing?.position ?? { x: fallbackPos.x, y: fallbackPos.y };
    const ag = params.agentMap.get(node.agent);
    const res = params.liveResults[node.id];
    const liveState: LiveNodeState = params.liveStates[node.id] ?? (res ? res.status : "idle");
    const kind: WorkflowNodeKind = node.kind ?? "agent";
    return {
      id: node.id,
      type: "acpRich",
      position: pos,
      selected: params.selectedNodeId === node.id,
      data: {
        nodeId: node.id,
        name: node.name,
        kind,
        agent: node.agent,
        modelLabel: node.model || undefined,
        available: ag ? ag.available : true,
        liveState,
        liveProgressText: params.liveProgress[node.id],
        branchResult: res?.branchResult,
        durationMs: res?.durationMs,
        output: res?.output,
        worktreePath: res?.worktreePath,
        worktreeBranch: res?.worktreeBranch,
        contractOutcome: res?.contractOutcome,
        stuckReason: res?.stuckReason,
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
        isPinned: Object.prototype.hasOwnProperty.call(params.pinnedOutputs, node.id),
        onQuickAddChild: params.onQuickAddChild,
        onQuickAddParallel: params.onQuickAddParallel,
        onQuickResumeFrom: params.onQuickResumeFrom,
        onQuickTest: params.onQuickTest,
        onQuickDuplicate: params.onQuickDuplicate,
        onQuickDelete: params.onQuickDelete,
      },
    };
  });
}
