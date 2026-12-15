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
import { SpatialAgentNode } from "./SpatialAgentNode";
import { SpatialCanvasLegend } from "./SpatialCanvasLegend";
import { SpatialNoteNode } from "./SpatialNoteNode";
import { SpatialWorkspaceBanners } from "./SpatialWorkspaceBanners";
import {
  evaluateConvergence,
  getSpatialEdgeKind,
  toConvergenceBadge,
} from "./spatialConvergence";
import {
  buildSpatialStateUrl,
  enqueueSpatialDiskSave,
  loadProjectSpatialScene,
  normalizeWorkspaceIdentity,
  readLegacySpatialScene,
  saveProjectSpatialScene,
} from "./spatialPersistence";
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

const SpatialWorkspaceInner: React.FC<SpatialWorkspaceInnerProps> = ({ workspaceRoot, onSwitchClassic }) => {
  const [resolvedWorkspace, setResolvedWorkspace] = useState<string>(workspaceRoot ?? "");
  const effectiveWorkspace = workspaceRoot || resolvedWorkspace;
  const projectKey = normalizeWorkspaceIdentity(effectiveWorkspace);

  const initialScene = useMemo(() => loadProjectSpatialScene(localStorage, effectiveWorkspace).scene, []);
  const [windows, setWindows] = useState<SpatialWindowState[]>(initialScene.windows);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialScene.edges);
  const [agentOptions, setAgentOptions] = useState(DEFAULT_AGENT_OPTIONS);
  const [bannerWarning, setBannerWarning] = useState<string | null>(null);
  const [legacyImportPrompt, setLegacyImportPrompt] = useState(false);
  const [pendingLeadPlan, setPendingLeadPlan] = useState<{ goal: string; tasks: PlannedLeadTask[] } | null>(null);
  const [pendingTemplateId, setPendingTemplateId] = useState<string | null>(null);

  const loadedProjectRef = useRef<string>(projectKey);
  const skipNextSaveRef = useRef<boolean>(false);
  const { fitView } = useReactFlow();

  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;

  // Fallback fetch of workspaceRoot if not supplied via props
  useEffect(() => {
    if (workspaceRoot) {
      setResolvedWorkspace(workspaceRoot);
      return;
    }
    void fetch("/api/state")
      .then((r) => r.json())
      .then((data) => {
        if (typeof data?.workspaceRoot === "string" && data.workspaceRoot.trim()) {
          setResolvedWorkspace(data.workspaceRoot.trim());
        }
      })
      .catch(() => {});
  }, [workspaceRoot]);

  // Reload project-scoped canvas whenever active workspace changes (localStorage fast path + backend disk hydration)
  useEffect(() => {
    const loaded = loadProjectSpatialScene(localStorage, effectiveWorkspace);
    loadedProjectRef.current = projectKey;
    skipNextSaveRef.current = Boolean(loaded.corruptWarning);
    setWindows(loaded.scene.windows);
    setEdges(loaded.scene.edges);
    setBannerWarning(loaded.corruptWarning ?? null);
    setLegacyImportPrompt(loaded.isFirstTimeForProject && loaded.hasLegacyCandidate);
    setPendingLeadPlan(null);
    setPendingTemplateId(null);

    let active = true;
    void fetch(buildSpatialStateUrl(effectiveWorkspace))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || loadedProjectRef.current !== projectKey) return;
        if (data?.ok && data.found && data.scene && Array.isArray(data.scene.windows)) {
          setWindows(data.scene.windows as SpatialWindowState[]);
          setEdges((data.scene.edges ?? []) as Edge[]);
          setLegacyImportPrompt(false);
          if (typeof data.recoveredInterruptedCount === "number" && data.recoveredInterruptedCount > 0) {
            setBannerWarning(`已从磁盘恢复项目画布，并将 ${data.recoveredInterruptedCount} 个上次中断的窗口标记为已取消（可点击重试）。`);
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [effectiveWorkspace, projectKey, setEdges]);

  // Persist current project's canvas atomically to localStorage + debounced backend disk state
  useEffect(() => {
    if (loadedProjectRef.current !== projectKey) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    const res = saveProjectSpatialScene(localStorage, effectiveWorkspace, windows, edges);
    if (!res.ok && res.error) {
      setBannerWarning(res.error);
    }
    const timer = setTimeout(() => {
      enqueueSpatialDiskSave(effectiveWorkspace, { windows, edges }, () => {
        if (loadedProjectRef.current === projectKey) {
          setBannerWarning("项目画布磁盘同步失败，请检查磁盘空间后重试。");
        }
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [effectiveWorkspace, projectKey, windows, edges]);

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
        if (opts.length > 0) setAgentOptions(opts);
      })
      .catch(() => {});
  }, []);

  const updateWindow = useCallback((id: string, patch: Partial<SpatialWindowState>) => {
    setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, ...patch } : w)));
  }, []);

  const { runPromptInWindow, cancelRunInWindow } = useSpatialRunner({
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
      setResolvedWorkspace(picked.trim());
    } catch (err) {
      setBannerWarning((err as Error).message || "无法打开目录选择器");
    }
  }, []);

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
    const res = await fetch("/api/spatial/decompose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goal, availableAgents: agentOptions.map((a) => a.value) }),
    });
    const json = await res.json();
    const rawTasks: Array<{ title: string; agent: string; prompt: string; isolateWorktree?: boolean }> =
      Array.isArray(json.tasks) ? json.tasks : [];
    if (rawTasks.length === 0) {
      setBannerWarning(json.error || "未能生成有效的拆解规划，请重试。");
      return;
    }
    const stamp = Date.now().toString(36);
    setPendingLeadPlan({
      goal,
      tasks: rawTasks.map((t, idx) => ({
        id: `plan_${stamp}_${idx}`,
        title: t.title,
        agent: t.agent,
        prompt: t.prompt,
        isolateWorktree: t.isolateWorktree !== false,
      })),
    });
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
    setWindows((prev) =>
      prev.map((w, idx) => ({
        ...w,
        position: { x: 60 + (idx % 2) * 550, y: 80 + Math.floor(idx / 2) * 460 },
      })),
    );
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

  const handleSaveAsWorkflow = useCallback(async () => {
    const res = await exportSpatialCanvasAsWorkflow(windowsRef.current, edgesRef.current);
    if (res.ok === false) {
      setBannerWarning(res.error);
      return;
    }
    onSwitchClassic(res.workflowId);
  }, [onSwitchClassic]);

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
        onPickWorkspace={() => void handlePickWorkspace()}
        onRunCanvas={handleRunCanvas}
        onStopAll={handleStopAll}
        onAddWindow={handleAddWindow}
        onApplyTemplate={handleRequestApplyTemplate}
        onLaunchPairRace={handleLaunchPairRace}
        onLeadDecompose={handleLeadDecompose}
        onTidyLayout={handleTidyLayout}
        onSaveAsWorkflow={handleSaveAsWorkflow}
        onSwitchClassic={() => onSwitchClassic()}
      />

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
  <ReactFlowProvider>
    <SpatialWorkspaceInner workspaceRoot={workspaceRoot} onSwitchClassic={onSwitchClassic} />
  </ReactFlowProvider>
);
