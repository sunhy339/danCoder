import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { toast } from "sonner";
import { computeDagLayout, wouldCreateDagCycle } from "../lib/dagLayout";
import { useEscapeKey } from "../lib/keyboard";
import { buildAvailableVariables, type WorkflowNodeKind } from "../lib/workflowPresets";
import type { DropdownOption } from "./Dropdown";
import {
  AcpRichNode,
  DeletableEdge,
  getHarnessBadgeStyle,
  getKindMeta,
  NODE_HEIGHT,
  NODE_WIDTH,
  ResultReportDrawer,
  RunHistoryDrawer,
  TrialRunDrawer,
  WorkflowCanvasDock,
  WorkflowCanvasOverlays,
  WorkflowEdgeLegend,
  type AcpFlowNodeData,
  type AcpStartInputField,
  type AcpWorkflowDefinition,
  type AcpWorkflowNode,
  type AcpWorkflowStudioProps,
} from "../features/workflow";
import {
  buildBlankWorkflowDefinition,
  buildWorkflowFlowEdges,
  buildWorkflowRfNodes,
  computeInputKeyRefs,
  createNewWorkflowNode,
  createParallelBranchNode,
  duplicateWorkflowNode,
} from "../features/workflow/workflowNodeFactory";
import { WorkflowStudioHeader } from "../features/workflow/WorkflowStudioHeader";
import { WorkflowFailureBanner, WorkflowInspectorDrawer } from "../features/workflow/WorkflowInspectorDrawer";
import { useWorkflowPipelineRunner } from "../features/workflow/useWorkflowPipelineRunner";
import { useWorkflowCatalog } from "../features/workflow/useWorkflowCatalog";

export type { AcpWorkflowStudioProps };

const NODE_TYPES = { acpRich: AcpRichNode };
const EDGE_TYPES = { deletable: DeletableEdge };

const AcpWorkflowStudioInner: React.FC<AcpWorkflowStudioProps> = ({
  initialWorkflowId,
  onConsumedInitialWorkflow,
  onSendToChat,
}) => {
  const { fitView } = useReactFlow();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pinnedOutputs, setPinnedOutputs] = useState<Record<string, string>>({});
  const [pinnedStructuredOutputs, setPinnedStructuredOutputs] = useState<Record<string, Record<string, unknown>>>({});
  const [draft, setDraft] = useState<AcpWorkflowDefinition>({
    id: "custom-workflow",
    name: "自定义多 Harness 编排",
    description: "",
    nodes: [
      { id: "start", name: "开始输入", kind: "start", agent: "dancoder", dependsOn: [], promptTemplate: "" },
      { id: "design", name: "方案设计", kind: "agent", agent: "dancoder", permissionMode: "readonly", dependsOn: ["start"], promptTemplate: "请针对目标输出技术方案：\n\n{{goal}}" },
    ],
  });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>("design");
  const [inspectorTab, setInspectorTab] = useState<"settings" | "last_run">("settings");
  const [showOutputSchema, setShowOutputSchema] = useState(false);
  const [showAdvancedSection, setShowAdvancedSection] = useState(false);
  const [showNodeHelp, setShowNodeHelp] = useState(false);
  const [showAdvancedNodes, setShowAdvancedNodes] = useState(false);
  const [nextStepMenuOpen, setNextStepMenuOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [addDockMenuOpen, setAddDockMenuOpen] = useState(false);
  const [formInputs, setFormInputs] = useState<Record<string, string>>({});
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [goal, setGoal] = useState("");
  const [mockUpstream, setMockUpstream] = useState("");
  const [outputViewMode, setOutputViewMode] = useState<"markdown" | "raw">("markdown");
  const [showRenderedInput, setShowRenderedInput] = useState(false);
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node<AcpFlowNodeData>>([]);

  const resetVisualsRef = React.useRef<() => void>(() => {});
  const catalog = useWorkflowCatalog({
    initialWorkflowId,
    onConsumedInitialWorkflow,
    draft,
    setDraft,
    setSelectedNodeId,
    resetRunVisuals: () => resetVisualsRef.current(),
    fitView,
  });
  const { agents, availableModels, availableTools, defaultModel, hints, workflows, runHistory, generating, saving, confirmDeleteWf, setConfirmDeleteWf, loadRunHistory } = catalog;

  const runner = useWorkflowPipelineRunner({
    draft, goal, setGoal, formInputs, setFormInputs, attachedFiles, pinnedOutputs,
    pinnedStructuredOutputs, mockUpstream, setSelectedNodeId, setInspectorTab,
    setPreviewOpen, setHistoryOpen, loadRunHistory,
  });
  resetVisualsRef.current = runner.resetRunVisuals;

  useEscapeKey(aiModalOpen, () => setAiModalOpen(false));
  useEscapeKey(addDockMenuOpen, () => setAddDockMenuOpen(false));
  useEscapeKey(historyOpen, () => setHistoryOpen(false));
  useEscapeKey(runner.resultDrawerOpen, () => runner.setResultDrawerOpen(false));
  useEscapeKey(previewOpen, () => setPreviewOpen(false));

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
  }, [initialWorkflowId, workflows, onConsumedInitialWorkflow, draft.id, fitView]);

  const startFields = useMemo<AcpStartInputField[]>(() => {
    const out: AcpStartInputField[] = [];
    for (const n of draft.nodes) if (n.kind === "start" && Array.isArray(n.inputSchema)) out.push(...n.inputSchema);
    return out;
  }, [draft.nodes]);

  useEffect(() => {
    if (startFields.length === 0) return;
    setFormInputs((prev) => {
      const next = { ...prev };
      for (const f of startFields) if (f.key && next[f.key] === undefined && f.defaultValue !== undefined) next[f.key] = f.defaultValue;
      return next;
    });
  }, [startFields]);

  const autoLayout = useMemo(() => computeDagLayout(draft.nodes, { nodeWidth: NODE_WIDTH, nodeHeight: NODE_HEIGHT, gapX: 96, gapY: 48 }), [draft.nodes]);
  const selectedNode = useMemo(() => (selectedNodeId ? draft.nodes.find((n) => n.id === selectedNodeId) ?? null : null), [draft.nodes, selectedNodeId]);
  const agentMap = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  const handleUpdateNode = useCallback((nodeId: string, patch: Partial<AcpWorkflowNode>) => {
    setDraft((prev) => ({ ...prev, nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)) }));
  }, []);

  const handleCreateNode = useCallback((kind: WorkflowNodeKind, parentId?: string) => {
    setDraft((prev) => {
      const newNode = createNewWorkflowNode(prev.nodes, kind, parentId);
      setSelectedNodeId(newNode.id);
      setInspectorTab("settings");
      return { ...prev, nodes: [...prev.nodes, newNode] };
    });
  }, []);

  const handleAddParallelBranch = useCallback((siblingId: string) => {
    setDraft((prev) => {
      const newNode = createParallelBranchNode(prev.nodes, siblingId);
      if (!newNode) return prev;
      setSelectedNodeId(newNode.id);
      setInspectorTab("settings");
      toast.success("已添加同波次并行分支节点");
      return { ...prev, nodes: [...prev.nodes, newNode] };
    });
  }, []);

  const handleDuplicateNode = useCallback((nodeId: string) => {
    setDraft((prev) => {
      const copy = duplicateWorkflowNode(prev.nodes, nodeId);
      if (!copy) return prev;
      setSelectedNodeId(copy.id);
      return { ...prev, nodes: [...prev.nodes, copy] };
    });
  }, []);

  const handleDeleteNode = useCallback((nodeId: string) => {
    setDraft((prev) => {
      if (prev.nodes.length <= 1) { toast.error("编排图至少保留 1 个节点"); return prev; }
      const nextNodes = prev.nodes
        .filter((n) => n.id !== nodeId)
        .map((n) => {
          const nextBranches = n.dependsOnBranches ? { ...n.dependsOnBranches } : undefined;
          if (nextBranches) delete nextBranches[nodeId];
          return { ...n, dependsOn: (n.dependsOn ?? []).filter((d) => d !== nodeId), dependsOnBranches: nextBranches, ...(n.loopbackTargetNodeId === nodeId ? { loopbackTargetNodeId: undefined } : {}) };
        });
      setSelectedNodeId((cur) => (cur === nodeId ? nextNodes[0]?.id ?? null : cur));
      return { ...prev, nodes: nextNodes };
    });
  }, []);

  useEffect(() => {
    setRfNodes((prevRfNodes) =>
      buildWorkflowRfNodes({
        nodes: draft.nodes,
        prevRfNodes,
        autoLayoutPositions: autoLayout.positions,
        agentMap,
        liveStates: runner.liveStates,
        liveProgress: runner.liveProgress,
        liveResults: runner.liveResults,
        pinnedOutputs,
        selectedNodeId,
        onQuickAddChild: (pid, k) => handleCreateNode(k, pid),
        onQuickAddParallel: handleAddParallelBranch,
        onQuickResumeFrom: runner.handleResumeFromNode,
        onQuickTest: (nid) => void runner.handleTestNode(nid),
        onQuickDuplicate: handleDuplicateNode,
        onQuickDelete: handleDeleteNode,
      }),
    );
  }, [draft.nodes, autoLayout, agentMap, runner.liveStates, runner.liveProgress, runner.liveResults, pinnedOutputs, selectedNodeId, setRfNodes, handleCreateNode, handleAddParallelBranch, runner.handleResumeFromNode, runner.handleTestNode, handleDuplicateNode, handleDeleteNode]);

  const handleDeleteEdgePair = useCallback((source: string, target: string) => {
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => {
        if (n.id !== target) return n;
        const nextBranches = n.dependsOnBranches ? { ...n.dependsOnBranches } : undefined;
        if (nextBranches) delete nextBranches[source];
        return { ...n, dependsOn: (n.dependsOn ?? []).filter((d) => d !== source), dependsOnBranches: nextBranches };
      }),
    }));
  }, []);

  const flowEdges = useMemo(
    () =>
      buildWorkflowFlowEdges({
        nodes: draft.nodes,
        liveStates: runner.liveStates,
        liveResults: runner.liveResults,
        selectedNodeId,
        onDeleteEdgePair: handleDeleteEdgePair,
        onClearLoopback: (nid) => handleUpdateNode(nid, { loopbackTargetNodeId: undefined }),
      }),
    [draft.nodes, runner.liveStates, runner.liveResults, selectedNodeId, handleDeleteEdgePair, handleUpdateNode],
  );

  const handleSelectWorkflow = (wfId: string) => {
    const found = workflows.find((w) => w.id === wfId);
    if (!found) return;
    setDraft(JSON.parse(JSON.stringify(found)) as AcpWorkflowDefinition);
    setSelectedNodeId(found.nodes[0]?.id ?? null);
    setPinnedOutputs({});
    runner.resetRunVisuals();
    setConfirmDeleteWf(false);
    setTimeout(() => void fitView({ padding: 0.2, duration: 240 }), 40);
  };

  const handleCreateBlank = () => {
    setPinnedOutputs({});
    setDraft(buildBlankWorkflowDefinition());
    setSelectedNodeId("step_1");
    setInspectorTab("settings");
    runner.resetRunVisuals();
    setConfirmDeleteWf(false);
    setTimeout(() => void fitView({ padding: 0.24, duration: 220 }), 40);
  };

  const handleAutoArrange = () => {
    const fresh = computeDagLayout(draft.nodes, { nodeWidth: NODE_WIDTH, nodeHeight: NODE_HEIGHT, gapX: 96, gapY: 48 });
    setDraft((prev) => ({ ...prev, nodes: prev.nodes.map((n) => (fresh.positions[n.id] ? { ...n, position: { x: fresh.positions[n.id]!.x, y: fresh.positions[n.id]!.y } } : n)) }));
    setTimeout(() => void fitView({ padding: 0.2, duration: 260 }), 30);
  };

  const handleToggleDep = (node: AcpWorkflowNode, depId: string) => {
    const current = node.dependsOn ?? [];
    if (current.includes(depId)) {
      const nextBranches = node.dependsOnBranches ? { ...node.dependsOnBranches } : undefined;
      if (nextBranches) delete nextBranches[depId];
      handleUpdateNode(node.id, { dependsOn: current.filter((d) => d !== depId), dependsOnBranches: nextBranches });
      return;
    }
    if (wouldCreateDagCycle(draft.nodes, node.id, depId)) { toast.error("该依赖会形成环路，已阻止（循环逻辑请使用 Loop 节点）"); return; }
    handleUpdateNode(node.id, { dependsOn: [...current, depId] });
  };

  const handleIsValidConnection = useCallback((conn: Edge | Connection) => Boolean(conn.source && conn.target && conn.source !== conn.target && !wouldCreateDagCycle(draft.nodes, conn.target, conn.source)), [draft.nodes]);

  const handleConnect = useCallback((conn: Connection) => {
    if (!conn.source || !conn.target) return;
    if (wouldCreateDagCycle(draft.nodes, conn.target, conn.source)) { toast.error("连接会形成环路，已阻止（循环逻辑请使用自愈 Loop 节点）"); return; }
    const branch: "true" | "false" | undefined = conn.sourceHandle === "true" || conn.sourceHandle === "false" ? conn.sourceHandle : undefined;
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n): AcpWorkflowNode => {
        if (n.id !== conn.target) return n;
        const deps = n.dependsOn ?? [];
        const nextDeps = deps.includes(conn.source!) ? deps : [...deps, conn.source!];
        const nextBranches = branch ? { ...(n.dependsOnBranches ?? {}), [conn.source!]: branch } : n.dependsOnBranches;
        return { ...n, dependsOn: nextDeps, dependsOnBranches: nextBranches };
      }),
    }));
  }, [draft.nodes]);

  const handleEdgesDelete = useCallback((deleted: Edge[]) => {
    if (deleted.length === 0) return;
    const deletedLoopbackSources = new Set(deleted.filter((e) => e.id.startsWith("loopback:")).map((e) => e.source));
    const normalDeleted = deleted.filter((e) => !e.id.startsWith("loopback:"));
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => {
        const toRemove = new Set(normalDeleted.filter((e) => e.target === n.id).map((e) => e.source));
        const clearLoopback = deletedLoopbackSources.has(n.id);
        if (toRemove.size === 0 && !clearLoopback) return n;
        const nextBranches = n.dependsOnBranches ? { ...n.dependsOnBranches } : undefined;
        if (nextBranches) for (const sid of toRemove) delete nextBranches[sid];
        return { ...n, dependsOn: (n.dependsOn ?? []).filter((d) => !toRemove.has(d)), dependsOnBranches: nextBranches, ...(clearLoopback ? { loopbackTargetNodeId: undefined } : {}) };
      }),
    }));
  }, []);

  const handleNodeDragStop = useCallback((_ev: unknown, dragged: Node) => {
    setDraft((prev) => ({ ...prev, nodes: prev.nodes.map((n) => (n.id === dragged.id ? { ...n, position: { x: Math.round(dragged.position.x), y: Math.round(dragged.position.y) } } : n)) }));
  }, []);

  const selectedResult = selectedNode ? runner.liveResults[selectedNode.id] : undefined;
  const selectedKind: WorkflowNodeKind = selectedNode?.kind ?? "agent";
  const downstreamNodes = useMemo(() => (selectedNode ? draft.nodes.filter((n) => (n.dependsOn ?? []).includes(selectedNode.id)) : []), [draft.nodes, selectedNode]);
  const inputKeyRefs = useMemo(() => computeInputKeyRefs(draft.nodes), [draft.nodes]);
  const failedNodes = useMemo(() => Object.values(runner.liveResults).filter((r) => r.status === "error"), [runner.liveResults]);
  const doneNodesCount = useMemo(() => Object.values(runner.liveResults).filter((r) => r.status === "done").length, [runner.liveResults]);
  const resolvedFinalOutput = useMemo(() => {
    if (!runner.lastRunReport) return "";
    if (runner.lastRunReport.finalOutput) return runner.lastRunReport.finalOutput;
    const endDone = [...runner.lastRunReport.nodes].reverse().find((n) => n.agent === "end" && n.status === "done");
    const lastDone = [...runner.lastRunReport.nodes].reverse().find((n) => n.status === "done");
    return (endDone ?? lastDone)?.output ?? "";
  }, [runner.lastRunReport]);
  const resolvedOutputFilePath = useMemo(() => (runner.lastRunReport ? [...runner.lastRunReport.nodes].reverse().find((n) => n.outputFilePath)?.outputFilePath : undefined), [runner.lastRunReport]);
  const availableVars = useMemo(() => (selectedNode ? buildAvailableVariables({ selectedKind, allNodes: draft.nodes, selectedNodeId: selectedNode.id, dependsOn: selectedNode.dependsOn ?? [] }) : []), [selectedNode, selectedKind, draft.nodes]);
  const workflowDropdownOptions = useMemo<DropdownOption[]>(() => {
    const opts: DropdownOption[] = [];
    if (!workflows.some((w) => w.id === draft.id)) opts.push({ value: "__unsaved__", label: `${draft.name || "未命名编排"}（未保存）`, dotClass: "bg-amber-400" });
    for (const w of workflows) opts.push({ value: w.id, label: w.name, description: `${w.builtin ? "内置模板" : "自定义"} · ${w.nodes.length} 节点${w.description ? ` · ${w.description}` : ""}`, dotClass: w.builtin ? "bg-indigo-500" : "bg-emerald-500" });
    return opts;
  }, [workflows, draft.id, draft.name]);
  const availableAgentsCount = useMemo(() => agents.filter((a) => a.available).length, [agents]);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#f8fafc]">
      <WorkflowStudioHeader
        draft={draft}
        workflows={workflows}
        workflowDropdownOptions={workflowDropdownOptions}
        agents={agents}
        availableAgentsCount={availableAgentsCount}
        previewOpen={previewOpen}
        running={runner.running}
        lastRunReport={runner.lastRunReport}
        resultDrawerOpen={runner.resultDrawerOpen}
        historyOpen={historyOpen}
        runHistoryCount={runHistory.length}
        saving={saving}
        confirmDeleteWf={confirmDeleteWf}
        onSelectWorkflow={handleSelectWorkflow}
        onChangeName={(name) => setDraft((prev) => ({ ...prev, name }))}
        onTogglePreview={() => { setSelectedNodeId(null); setPreviewOpen((v) => !v); }}
        onToggleResultDrawer={() => runner.setResultDrawerOpen((v) => !v)}
        onToggleHistory={() => { setHistoryOpen((v) => !v); void loadRunHistory(); }}
        onImportWorkflow={(wf) => {
          setDraft(wf);
          setSelectedNodeId(wf.nodes[0]?.id ?? null);
          runner.resetRunVisuals();
          setTimeout(() => void fitView({ padding: 0.2, duration: 240 }), 40);
        }}
        onCreateBlank={handleCreateBlank}
        onSaveWorkflow={() => void catalog.handleSaveWorkflow()}
        onDeleteWorkflow={() => void catalog.handleDeleteWorkflow()}
        onResetConfirmDelete={() => setConfirmDeleteWf(false)}
      />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {historyOpen && (
          <RunHistoryDrawer
            runHistory={runHistory}
            onClose={() => setHistoryOpen(false)}
            onReplayRun={runner.handleReplayRun}
            onResumeFromCheckpoint={(rep) => {
              const matchedWf = (rep.workflowId ? workflows.find((w) => w.id === rep.workflowId) : undefined) ?? workflows.find((w) => w.name === rep.workflowName);
              if (matchedWf && matchedWf.id !== draft.id) {
                setDraft(JSON.parse(JSON.stringify(matchedWf)) as AcpWorkflowDefinition);
                setSelectedNodeId(matchedWf.nodes[0]?.id ?? null);
              }
              const pinMap: Record<string, string> = {};
              const structMap: Record<string, Record<string, unknown>> = {};
              for (const n of rep.nodes) if (n.status === "done") { pinMap[n.nodeId] = n.output; if (n.outputs) structMap[n.nodeId] = n.outputs; }
              setHistoryOpen(false);
              toast.info(`已从历史检查点恢复（复用 ${Object.keys(pinMap).length} 个已完成节点）`);
              void runner.handleRunPipeline(pinMap, { goal: rep.goal, inputs: rep.inputs ?? {}, pinnedStructuredOutputs: structMap, overrideWorkflow: matchedWf });
            }}
            onRerunWithInputs={(rep) => {
              const matchedWf = (rep.workflowId ? workflows.find((w) => w.id === rep.workflowId) : undefined) ?? workflows.find((w) => w.name === rep.workflowName);
              if (matchedWf && matchedWf.id !== draft.id) {
                setDraft(JSON.parse(JSON.stringify(matchedWf)) as AcpWorkflowDefinition);
                setSelectedNodeId(matchedWf.nodes[0]?.id ?? null);
              }
              setHistoryOpen(false);
              void runner.handleRunPipeline(undefined, { goal: rep.goal, inputs: rep.inputs ?? {}, overrideWorkflow: matchedWf });
            }}
          />
        )}

        <div className="relative min-h-0 flex-1">
          {!runner.running && !runner.pendingApproval && failedNodes.length > 0 && (
            <WorkflowFailureBanner
              failedNode={failedNodes[0]!}
              doneNodesCount={doneNodesCount}
              onRetryNode={(nid) => void runner.handleTestNode(nid)}
              onResumeFromNode={runner.handleResumeFromNode}
              onInspectError={(nid) => { setSelectedNodeId(nid); setInspectorTab("last_run"); }}
            />
          )}

          <WorkflowCanvasOverlays
            pendingApproval={runner.pendingApproval}
            approvalNote={runner.approvalNote}
            onChangeApprovalNote={runner.setApprovalNote}
            resolvingApproval={runner.resolvingApproval}
            onResolveApproval={(approved) => void runner.handleResolveApproval(approved)}
            aiModalOpen={aiModalOpen}
            onCloseAiModal={() => setAiModalOpen(false)}
            aiPrompt={aiPrompt}
            onChangeAiPrompt={setAiPrompt}
            generating={generating}
            onAiGenerate={() => void catalog.handleAiGenerate(aiPrompt, () => setAiModalOpen(false))}
          />

          <ReactFlow
            nodes={rfNodes}
            edges={flowEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onNodeClick={(_ev, node) => { setPreviewOpen(false); setSelectedNodeId(node.id); }}
            onPaneClick={() => { setSelectedNodeId(null); setAddDockMenuOpen(false); }}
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
            <Controls showInteractive={false} position="bottom-left" className="!mb-20 !rounded-xl !border !border-zinc-200 !bg-white !shadow-sm" />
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
          <WorkflowEdgeLegend />
          <WorkflowCanvasDock
            addDockMenuOpen={addDockMenuOpen}
            onToggleAddDockMenu={() => setAddDockMenuOpen((v) => !v)}
            showAdvancedNodes={showAdvancedNodes}
            onToggleAdvancedNodes={() => setShowAdvancedNodes((v) => !v)}
            selectedNodeId={selectedNode?.id}
            onCreateNode={handleCreateNode}
            onToggleAiModal={() => setAiModalOpen((v) => !v)}
            onAutoArrange={handleAutoArrange}
          />
        </div>

        {selectedNode && !previewOpen && (
          <WorkflowInspectorDrawer
            draft={draft}
            selectedNode={selectedNode}
            selectedKind={selectedKind}
            selectedResult={selectedResult}
            downstreamNodes={downstreamNodes}
            inputKeyRefs={inputKeyRefs}
            agents={agents}
            availableModels={availableModels}
            availableTools={availableTools}
            defaultModel={defaultModel}
            hints={hints}
            availableVars={availableVars}
            liveResults={runner.liveResults}
            liveStates={runner.liveStates}
            liveProgress={runner.liveProgress}
            liveProgressLogs={runner.liveProgressLogs}
            goal={goal}
            formInputs={formInputs}
            testingNodeId={runner.testingNodeId}
            inspectorTab={inspectorTab}
            showNodeHelp={showNodeHelp}
            showOutputSchema={showOutputSchema}
            showAdvancedSection={showAdvancedSection}
            nextStepMenuOpen={nextStepMenuOpen}
            mockUpstream={mockUpstream}
            showRenderedInput={showRenderedInput}
            outputViewMode={outputViewMode}
            isPinned={Object.prototype.hasOwnProperty.call(pinnedOutputs, selectedNode.id)}
            onSetInspectorTab={setInspectorTab}
            onToggleNodeHelp={() => setShowNodeHelp((v) => !v)}
            onToggleOutputSchema={() => setShowOutputSchema((v) => !v)}
            onToggleAdvancedSection={() => setShowAdvancedSection((v) => !v)}
            onOpenAdvancedRetry={() => { setInspectorTab("settings"); setShowAdvancedSection(true); }}
            onToggleNextStepMenu={() => setNextStepMenuOpen((v) => !v)}
            onCloseNextStepMenu={() => setNextStepMenuOpen(false)}
            onClose={() => setSelectedNodeId(null)}
            onSelectNode={setSelectedNodeId}
            onUpdateNode={handleUpdateNode}
            onToggleDep={handleToggleDep}
            onDeleteNode={handleDeleteNode}
            onCreateNode={handleCreateNode}
            onTestNode={(id, ov) => void runner.handleTestNode(id, ov)}
            onResumeFromNode={runner.handleResumeFromNode}
            onChangeMockUpstream={setMockUpstream}
            onToggleRenderedInput={() => setShowRenderedInput((v) => !v)}
            onToggleOutputViewMode={() => setOutputViewMode((m) => (m === "markdown" ? "raw" : "markdown"))}
            onTogglePin={() => {
              const isPinned = Object.prototype.hasOwnProperty.call(pinnedOutputs, selectedNode.id);
              if (isPinned) {
                setPinnedOutputs((prev) => { const next = { ...prev }; delete next[selectedNode.id]; return next; });
                setPinnedStructuredOutputs((prev) => { const next = { ...prev }; delete next[selectedNode.id]; return next; });
                toast.info("已取消固定产出");
              } else if (selectedResult) {
                setPinnedOutputs((prev) => ({ ...prev, [selectedNode.id]: selectedResult.output || "" }));
                if (selectedResult.outputs) setPinnedStructuredOutputs((prev) => ({ ...prev, [selectedNode.id]: selectedResult.outputs! }));
                toast.success("已固定此产出，下次运行直接复用零消耗");
              }
            }}
          />
        )}

        {previewOpen && (
          <TrialRunDrawer
            draft={draft}
            startFields={startFields}
            formInputs={formInputs}
            onChangeFormInput={(key, val) => setFormInputs((prev) => ({ ...prev, [key]: val }))}
            attachedFiles={attachedFiles}
            onAddAttachedFile={(fp) => setAttachedFiles((prev) => (prev.includes(fp) ? prev : [...prev, fp]))}
            onRemoveAttachedFile={(fp) => setAttachedFiles((prev) => prev.filter((x) => x !== fp))}
            uploadingFile={runner.uploadingFile}
            onUploadFile={runner.uploadWorkflowFile}
            goal={goal}
            onChangeGoal={setGoal}
            running={runner.running}
            onRun={() => void runner.handleRunPipeline()}
            onStop={runner.handleStopPipeline}
            onReset={() => { runner.resetRunVisuals(); runner.setLastRunReport(null); }}
            onClose={() => setPreviewOpen(false)}
            liveStates={runner.liveStates}
            liveResults={runner.liveResults}
            liveProgress={runner.liveProgress}
            liveProgressLogs={runner.liveProgressLogs}
            lastRunReport={runner.lastRunReport}
            resolvedFinalOutput={resolvedFinalOutput}
            failedNodes={failedNodes}
            onInspectNodeResult={(nodeId) => { setPreviewOpen(false); setSelectedNodeId(nodeId); setInspectorTab("last_run"); }}
            onSendToChat={onSendToChat}
          />
        )}

        {runner.resultDrawerOpen && runner.lastRunReport && (
          <ResultReportDrawer
            report={runner.lastRunReport}
            resolvedFinalOutput={resolvedFinalOutput}
            resolvedOutputFilePath={resolvedOutputFilePath}
            onClose={() => runner.setResultDrawerOpen(false)}
            onInspectNodeResult={(nodeId) => { setSelectedNodeId(nodeId); setInspectorTab("last_run"); runner.setResultDrawerOpen(false); }}
            onRerunWithInputs={() => {
              runner.setResultDrawerOpen(false);
              void runner.handleRunPipeline(undefined, { goal: runner.lastRunReport!.goal, inputs: runner.lastRunReport!.inputs ?? {} });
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
