import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { DeletableEdge } from "../workflow/canvas/DeletableEdge";
import { LeadPlanPreviewModal } from "./LeadPlanPreviewModal";
import { requestLeadPlan, type LeadPlan } from "./requestLeadPlan";
import { SpatialAgentNode } from "./SpatialAgentNode";
import { SpatialCanvasLegend } from "./SpatialCanvasLegend";
import { SpatialDeliveryDrawer } from "./SpatialDeliveryDrawer";
import { SpatialNoteNode } from "./SpatialNoteNode";
import { SpatialWorkspaceBanners } from "./SpatialWorkspaceBanners";
import {
  evaluateConvergence,
  getSpatialEdgeKind,
  toConvergenceBadge,
} from "./spatialConvergence";
import { readLegacySpatialScene } from "./spatialPersistence";
import { createSceneSync } from "./spatialSceneSync";
import {
  applyLeadPlanToScene,
  applyTemplateToScene,
  createPairRaceWindows,
  createSpatialWindow,
  exportSpatialCanvasAsWorkflow,
  type CanvasApplyMode,
  type PlannedLeadTask,
} from "./spatialSceneOps";
import { SpatialToolbar } from "./SpatialToolbar";
import { SPATIAL_TEMPLATES } from "./spatialTemplates";
import type { SpatialAgentNodeData, SpatialWindowState } from "./types";
import { useSpatialRunner } from "./useSpatialRunner";
import { useSpatialDispatch } from "./useSpatialDispatch";

const DEFAULT_AGENT_OPTIONS = [
  { value: "dancoder", label: "DanCoder", dotClass: "bg-zinc-900" },
  { value: "antigravity", label: "Antigravity", dotClass: "bg-blue-500" },
  { value: "codex", label: "Codex", dotClass: "bg-emerald-500" },
  { value: "gemini", label: "Gemini", dotClass: "bg-violet-500" },
];

const nodeTypes = { spatialAgent: SpatialAgentNode, spatialNote: SpatialNoteNode };
const edgeTypes = { deletable: DeletableEdge };

interface SpatialWorkspaceInnerProps {
  workspaceRoot?: string;
  onSwitchClassic: (workflowId?: string) => void;
}

const SpatialWorkspaceInner: React.FC<Required<SpatialWorkspaceInnerProps> & { onWorkspace: (root: string) => void }> =
({ workspaceRoot: effectiveWorkspace, onSwitchClassic, onWorkspace }) => {
  const [syncFailure, setSyncFailure] = useState<string | null>(null);
  const [sync] = useState(() => createSceneSync(effectiveWorkspace, localStorage, {
    apply: graph => {
      setWindows(graph.windows);
      setEdges(graph.edges);
      setLegacyImportPrompt(false);
    },
    warn: message => setBannerWarning(message),
    failure: setSyncFailure,
  }));
  const initialScene = sync.initial.scene;
  const [windows, setWindows] = useState<SpatialWindowState[]>(initialScene.windows);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialScene.edges);
  const [agentOptions, setAgentOptions] = useState(DEFAULT_AGENT_OPTIONS);
  const [available, setAvailable] = useState<Set<string> | null>(null);
  const [bannerWarning, setBannerWarning] = useState<string | null>(null);
  const [legacyImportPrompt, setLegacyImportPrompt] = useState(false);
  const [pendingLeadPlan, setPendingLeadPlan] = useState<LeadPlan | null>(null);
  const [pendingTemplateId, setPendingTemplateId] = useState<string | null>(null);
  const [deliveryOpen, setDeliveryOpen] = useState(false);

  const [switching, setSwitching] = useState(false);
  const { fitView } = useReactFlow();

  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;

  React.useLayoutEffect(() => {
    setLegacyImportPrompt(sync.initial.isFirstTimeForProject && sync.initial.hasLegacyCandidate);
    return sync.start();
  }, [sync]);
  React.useLayoutEffect(() => sync.edit({ windows, edges }), [sync, windows, edges]);

  // Load live ACP agent availability
  useEffect(() => {
    void fetch("/api/acp/agents")
      .then((r) => r.json())
      .then((data) => {
        if (!Array.isArray(data?.agents)) return;
        const opts = (data.agents as Array<{ id: string; name: string; available: boolean }>).map((a) => ({
          value: a.id,
          label: a.name || a.id,
          dotClass: a.available ? "bg-emerald-500" : "bg-zinc-300",
        }));
        const agents: Array<{ id: string; available: boolean }> = data.agents;
        setAvailable(new Set(agents.filter(a => a.available).map(a => a.id)));
        if (opts.length > 0) setAgentOptions(opts);
      })
      .catch(() => {});
  }, []);

  const updateWindow = useCallback((id: string, patch: Partial<SpatialWindowState>) => {
    setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, ...patch } : w)));
  }, []);

  const { runPromptInWindow, cancelRunInWindow } = useSpatialRunner({
    workspaceRoot: effectiveWorkspace,
    windowsRef,
    edgesRef,
    setWindows,
    onWarning: setBannerWarning,
  });

  const { handleHandoffToDownstream, handleRunCanvas, handleStopAll } = useSpatialDispatch({
    windowsRef,
    edgesRef,
    runPromptInWindow,
    cancelRunInWindow,
    validateAgents: nodes => {
      if (!available) return '尚未获取执行器状态，请稍后重试或重新打开画布。';
      const missing = nodes.filter(w => w.kind === 'agent' && !available.has(w.agent));
      if (missing.length) return `以下窗口的执行器不可用，请先更换：${missing.map(w => `${w.title}（${w.agent}）`).join('、')}`;
    },
    onWarning: setBannerWarning,
  });

  const handlePickWorkspace = useCallback(async () => {
    try {
      const desktop = (window as unknown as { dancoderDesktop?: { pickFolder?: () => Promise<string | null> } }).dancoderDesktop;
      let picked: string | null = null;
      if (desktop?.pickFolder) {
        picked = await desktop.pickFolder();
      } else {
        const res = await fetch("/api/workspaces/pick-folder", { method: "POST" });
        const json = await res.json();
        picked = typeof json?.path === "string" ? json.path : null;
      }
      if (!picked || !picked.trim()) return;
      setSwitching(true);
      if (!(await sync.beforeSwitch())) return;
      const sw = await fetch("/api/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: picked.trim() }),
      });
      const swJson = await sw.json();
      if (!sw.ok || swJson?.error) {
        setBannerWarning(swJson?.error || "切换项目目录失败");
        return;
      }
      onWorkspace(swJson.active || picked.trim());
    } catch (err) {
      setBannerWarning((err as Error).message || "无法打开目录选择器");
    } finally {
      setSwitching(false);
    }
  }, [sync, onWorkspace]);

  const handleAddWindow = (kind: "agent" | "terminal" | "note") => {
    setWindows((prev) => [...prev, createSpatialWindow(kind, prev.length)]);
  };

  const handleRequestApplyTemplate = (templateId: string) => {
    if (windowsRef.current.length === 0) {
      executeApplyTemplate(templateId, "replace");
      return;
    }
    setPendingTemplateId(templateId);
  };

  const executeApplyTemplate = (templateId: string, mode: CanvasApplyMode) => {
    const tpl = SPATIAL_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    const readyAgents = agentOptions.filter((a) => a.dotClass !== "bg-zinc-300").map((a) => a.value);
    const built = tpl.build(readyAgents.length > 0 ? readyAgents : ["dancoder"]);
    const res = applyTemplateToScene({
      existingWindows: windowsRef.current,
      existingEdges: edgesRef.current,
      templateWindows: built.windows,
      templateEdges: built.edges,
      mode,
    });
    if (!res.ok) {
      if ("error" in res) setBannerWarning(res.error);
      return;
    }
    setWindows(res.windows);
    setEdges(res.edges);
    setPendingTemplateId(null);
    setTimeout(() => fitView({ padding: 0.16, duration: 280 }), 60);
  };

  // P1-4: Generate plan first, open editable preview, NEVER mutate canvas or run before confirm
  const handleLeadDecompose = async (goal: string) => {
    try {
      setPendingLeadPlan(await requestLeadPlan(goal, agentOptions.map((a) => a.value)));
    } catch (error) {
      setBannerWarning(error instanceof Error ? error.message : "未能生成有效的拆解规划，请重试。");
    }
  };

  const handleConfirmLeadPlan = (opts: { tasks: PlannedLeadTask[]; mode: CanvasApplyMode; autoRun: boolean }) => {
    if (!pendingLeadPlan) return;
    const applied = applyLeadPlanToScene({
      existingWindows: windowsRef.current,
      existingEdges: edgesRef.current,
      goal: pendingLeadPlan.goal,
      tasks: opts.tasks,
      mode: opts.mode,
    });
    if (!applied.ok) {
      if ("error" in applied) setBannerWarning(applied.error);
      return;
    }
    const goalText = pendingLeadPlan.goal;
    setWindows(applied.windows);
    setEdges(applied.edges);
    setPendingLeadPlan(null);
    setTimeout(() => {
      fitView({ padding: 0.16, duration: 300 });
      if (opts.autoRun) {
        for (const item of applied.createdTasks) {
          void runPromptInWindow(item.windowId, item.prompt, {
            explicitUpstream: `### 总需求\n${goalText}`,
            bypassConvergenceGuard: true,
          });
        }
      }
    }, 90);
  };

  const handleImportLegacy = () => {
    const legacy = readLegacySpatialScene(localStorage);
    if (legacy) {
      setWindows(legacy.windows);
      setEdges(legacy.edges);
      setTimeout(() => fitView({ padding: 0.16, duration: 280 }), 60);
    }
    setLegacyImportPrompt(false);
  };

  const handleSpawnRaceSibling = useCallback((sourceId: string) => {
    const src = windowsRef.current.find((w) => w.id === sourceId);
    if (!src) return;
    const altAgent = src.agent === "codex" ? "antigravity" : src.agent === "antigravity" ? "codex" : "antigravity";
    const sibId = `win_race_${Date.now().toString(36)}`;
    const sibling: SpatialWindowState = {
      id: sibId,
      kind: "agent",
      title: `${src.title} · 赛马`,
      agent: altAgent,
      isolateWorktree: true,
      status: "idle",
      activeTab: "chat",
      messages: [],
      position: { x: src.position.x, y: src.position.y + 450 },
    };
    setWindows((prev) => [...prev.map((w) => (w.id === sourceId ? { ...w, isolateWorktree: true } : w)), sibling]);
  }, []);

  const handleLaunchPairRace = (prompt: string) => {
    if (!prompt) return;
    const [winA, winB] = createPairRaceWindows(windowsRef.current);
    setWindows((prev) => [...prev, winA, winB]);
    setTimeout(() => {
      void runPromptInWindow(winA.id, prompt);
      void runPromptInWindow(winB.id, prompt);
      fitView({ padding: 0.16, duration: 300 });
    }, 80);
  };

  const handleDeleteWindow = useCallback(
    (id: string) => {
      setWindows((prev) => prev.filter((w) => w.id !== id));
      setEdges((prev) => prev.filter((e) => e.source !== id && e.target !== id));
    },
    [setEdges],
  );

  const handleTidyLayout = () => {
    setWindows((prev) => {
      const layer = new Map<string, number>();
      for (const w of prev) layer.set(w.id, 0);
      const curEdges = edgesRef.current;
      for (let pass = 0; pass < prev.length; pass++) {
        let changed = false;
        for (const e of curEdges) {
          const sl = layer.get(e.source);
          const tl = layer.get(e.target);
          if (sl !== undefined && tl !== undefined && tl <= sl) {
            layer.set(e.target, sl + 1);
            changed = true;
          }
        }
        if (!changed) break;
      }
      const cols = new Map<number, SpatialWindowState[]>();
      for (const w of prev) {
        const col = layer.get(w.id) ?? 0;
        const list = cols.get(col) ?? [];
        list.push(w);
        cols.set(col, list);
      }
      const posMap = new Map<string, { x: number; y: number }>();
      let cursorX = 60;
      const sortedCols = [...cols.keys()].sort((a, b) => a - b);
      for (const col of sortedCols) {
        const items = cols.get(col) ?? [];
        const hasOnlyNote = items.every((w) => w.kind === "note");
        items.forEach((w, row) => {
          posMap.set(w.id, { x: cursorX, y: 60 + row * 480 });
        });
        cursorX += hasOnlyNote ? 420 : 540;
      }
      return prev.map((w) => ({
        ...w,
        position: posMap.get(w.id) ?? w.position,
      }));
    });
    setTimeout(() => fitView({ padding: 0.16, duration: 280 }), 50);
  };

  const handleNodeDragStop = useCallback((_evt: unknown, dragged: Node) => {
    setWindows((prev) =>
      prev.map((w) => (w.id === dragged.id ? { ...w, position: { x: dragged.position.x, y: dragged.position.y } } : w)),
    );
  }, []);

  const handleDeleteEdge = useCallback(
    (source: string, target: string) => {
      setEdges((eds) => eds.filter((e) => !(e.source === source && e.target === target)));
    },
    [setEdges],
  );

  const handleNodesDelete = useCallback(
    (deleted: Node[]) => {
      const ids = new Set(deleted.map((n) => n.id));
      if (ids.size === 0) return;
      setWindows((prev) => prev.filter((w) => !ids.has(w.id)));
      setEdges((eds) => eds.filter((e) => !ids.has(e.source) && !ids.has(e.target)));
    },
    [setEdges],
  );

  const handleToggleEdgeKind = useCallback(
    (edgeId: string) => {
      setEdges((eds) =>
        eds.map((e) => {
          if (e.id !== edgeId) return e;
          const nextKind = getSpatialEdgeKind(e) === "dependency" ? "context" : "dependency";
          return { ...e, data: { ...(e.data ?? {}), edgeKind: nextKind } };
        }),
      );
    },
    [setEdges],
  );

  const onConnect = useCallback(
    (conn: Connection) => {
      const srcWin = windowsRef.current.find((w) => w.id === conn.source);
      const defaultKind = srcWin?.kind === "note" ? "context" : "dependency";
      setEdges((eds) =>
        addEdge(
          {
            ...conn,
            type: "deletable",
            data: { edgeKind: defaultKind, onDeleteEdge: handleDeleteEdge, onToggleEdgeKind: handleToggleEdgeKind },
          },
          eds,
        ),
      );
    },
    [setEdges, handleDeleteEdge, handleToggleEdgeKind],
  );

  const decoratedEdges = useMemo(
    () =>
      edges.map((e) => {
        const edgeKind = getSpatialEdgeKind(e);
        return {
          ...e,
          type: "deletable",
          style:
            edgeKind === "dependency"
              ? { stroke: "#18181b", strokeWidth: 2 }
              : { stroke: "#38bdf8", strokeWidth: 1.7, strokeDasharray: "5 4" },
          data: {
            ...(e.data ?? {}),
            edgeKind,
            onDeleteEdge: handleDeleteEdge,
            onToggleEdgeKind: handleToggleEdgeKind,
          },
        };
      }),
    [edges, handleDeleteEdge, handleToggleEdgeKind],
  );

  const computedNodes: Node<SpatialAgentNodeData>[] = useMemo(
    () =>
      windows.map((win) => {
        const upstreamTitles = edges
          .filter((e) => e.target === win.id)
          .map((e) => windows.find((w) => w.id === e.source)?.title)
          .filter((t): t is string => Boolean(t));
        const downstreamCount = edges.filter((e) => e.source === win.id).length;
        const convergence =
          win.kind === "agent"
            ? toConvergenceBadge(evaluateConvergence({ targetId: win.id, windows, edges, mode: "manual" }))
            : undefined;
        return {
          id: win.id,
          type: win.kind === "note" ? "spatialNote" : "spatialAgent",
          position: win.position,
          dragHandle: ".dc-pane-header",
          data: {
            window: win,
            agentOptions,
            upstreamTitles,
            downstreamCount,
            convergence,
            onUpdateWindow: updateWindow,
            onRunPrompt: (id, prompt) => void runPromptInWindow(id, prompt),
            onCancelRun: cancelRunInWindow,
            onHandoffToDownstream: handleHandoffToDownstream,
            onSpawnRaceSibling: handleSpawnRaceSibling,
            onDeleteWindow: handleDeleteWindow,
          },
        };
      }),
    [
      windows,
      edges,
      agentOptions,
      updateWindow,
      runPromptInWindow,
      cancelRunInWindow,
      handleHandoffToDownstream,
      handleSpawnRaceSibling,
      handleDeleteWindow,
    ],
  );

  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node<SpatialAgentNodeData>>(computedNodes);
  useEffect(() => {
    setRfNodes(computedNodes);
  }, [computedNodes, setRfNodes]);

  const runningCount = windows.filter((w) => w.status === "running").length;
  const runningNow = runningCount > 0;
  const pendingTemplate = pendingTemplateId ? SPATIAL_TEMPLATES.find((t) => t.id === pendingTemplateId) : null;

  return (
    <div className="relative flex h-full w-full flex-col bg-[var(--dc-canvas-bg)]">
      <SpatialToolbar
        workspaceRoot={effectiveWorkspace}
        runningCount={runningCount}
        windowCount={windows.length}
        edgeCount={edges.length}
        onSaveAsWorkflow={async () => {
          if (!(await sync.beforeSwitch())) return;
          try {
            const result = await exportSpatialCanvasAsWorkflow(windowsRef.current, edgesRef.current);
            if (result.ok === false) setBannerWarning(result.error);
            else if (await sync.beforeSwitch()) onSwitchClassic(result.workflowId);
          } catch {
            setBannerWarning('保存流水线失败，请检查连接。');
          }
        }}
        onPickWorkspace={() => void handlePickWorkspace()}
        onRunCanvas={handleRunCanvas}
        onStopAll={handleStopAll}
        onAddWindow={handleAddWindow}
        onApplyTemplate={handleRequestApplyTemplate}
        onLaunchPairRace={handleLaunchPairRace}
        onLeadDecompose={handleLeadDecompose}
        onTidyLayout={handleTidyLayout}
        onOpenDelivery={() => setDeliveryOpen(true)}
        isolatedCount={windows.filter((w) => Boolean(w.worktreeBranch && w.worktreePath)).length}
        onSwitchClassic={() => void sync.beforeSwitch().then(ok => { if (ok) onSwitchClassic(); })}
      />
      <SpatialDeliveryDrawer open={deliveryOpen} windows={windows} onClose={() => setDeliveryOpen(false)} />
      {switching && <div className="absolute inset-0 z-50 grid place-items-center bg-white/70">正在保存并切换项目…</div>}
      {syncFailure && (
        <div role="alert" className="flex items-center gap-3 bg-amber-50 px-4 py-2 text-xs text-amber-950">
          <span className="break-all">{syncFailure}</span>
          <button className="shrink-0 underline" onClick={() => void sync.flush()}>重试同步</button>
          <button className="shrink-0 underline" onClick={() => void sync.restoreDisk()}>备份草稿并重新读取磁盘</button>
        </div>
      )}

      <SpatialWorkspaceBanners
        bannerWarning={bannerWarning}
        onDismissWarning={() => setBannerWarning(null)}
        legacyImportPrompt={legacyImportPrompt}
        onImportLegacy={handleImportLegacy}
        onDismissLegacy={() => setLegacyImportPrompt(false)}
        pendingTemplate={pendingTemplate}
        windowCount={windows.length}
        runningNow={runningNow}
        onApplyTemplate={executeApplyTemplate}
        onCancelTemplate={() => setPendingTemplateId(null)}
      />

      {/* Lead Plan Preview Modal */}
      {pendingLeadPlan && (
        <LeadPlanPreviewModal
          goal={pendingLeadPlan.goal}
          initialTasks={pendingLeadPlan.tasks}
          initialFallback={pendingLeadPlan.fallbackMessage}
          agentOptions={agentOptions}
          existingWindowCount={windows.length}
          hasRunningWindows={runningNow}
          onCancel={() => setPendingLeadPlan(null)}
          onConfirm={handleConfirmLeadPlan}
        />
      )}

      {/* Infinite Spatial Canvas */}
      <div className="min-h-0 flex-1">
        <ReactFlow
          nodes={rfNodes}
          edges={decoratedEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodesDelete={handleNodesDelete}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={handleNodeDragStop}
          onConnect={onConnect}
          connectionRadius={32}
          onlyRenderVisibleElements
          fitView
          fitViewOptions={{ padding: 0.18 }}
          minZoom={0.25}
          maxZoom={1.6}
          deleteKeyCode={["Backspace", "Delete"]}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="var(--dc-canvas-grid)" />
          <MiniMap
            pannable
            zoomable
            className="!rounded-xl !border !border-zinc-200/80 !bg-white/90 !shadow-xs"
            nodeColor="#d4d4d8"
          />
          <Controls className="!rounded-xl !border !border-zinc-200/80 !bg-white/95 !shadow-xs" />
        </ReactFlow>
        <SpatialCanvasLegend
          onAddAgent={() => handleAddWindow("agent")}
          onAddTerminal={() => handleAddWindow("terminal")}
          onTidyLayout={handleTidyLayout}
          onFitView={() => fitView({ padding: 0.16, duration: 260 })}
        />
      </div>
    </div>
  );
};

export const SpatialWorkspaceView: React.FC<SpatialWorkspaceInnerProps> = ({ workspaceRoot, onSwitchClassic }) => (
  <ProjectCanvas key={workspaceRoot} workspaceRoot={workspaceRoot} onSwitchClassic={onSwitchClassic} />
);

const ProjectCanvas: React.FC<SpatialWorkspaceInnerProps> = ({ workspaceRoot, onSwitchClassic }) => {
  const [root, setRoot] = useState(workspaceRoot);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (root || error) return;
    let active = true;
    void fetch("/api/state").then(r => r.json()).then(data => {
      if (!active) return;
      if (typeof data?.workspaceRoot === "string" && data.workspaceRoot.trim()) setRoot(data.workspaceRoot);
      else setError(true);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [root, error]);
  if (!root) return error ? <button onClick={() => setError(false)}>读取项目失败，点击重试</button> : <span>正在读取项目…</span>;
  return (
    <ReactFlowProvider key={root}>
      <SpatialWorkspaceInner workspaceRoot={root} onWorkspace={setRoot} onSwitchClassic={onSwitchClassic} />
    </ReactFlowProvider>
  );
};
