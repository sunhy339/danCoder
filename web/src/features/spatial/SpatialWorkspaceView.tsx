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
import { SpatialAgentNode } from "./SpatialAgentNode";
import { SpatialNoteNode } from "./SpatialNoteNode";
import { SpatialToolbar } from "./SpatialToolbar";
import { SPATIAL_TEMPLATES } from "./spatialTemplates";
import type { SpatialAgentNodeData, SpatialWindowState } from "./types";

const STORAGE_KEY = "dancoder:spatial-workspace:v1";

interface PersistedScene {
  windows: SpatialWindowState[];
  edges: Edge[];
}

const DEFAULT_AGENT_OPTIONS = [
  { value: "dancoder", label: "DanCoder", dotClass: "bg-zinc-900" },
  { value: "antigravity", label: "Antigravity", dotClass: "bg-blue-500" },
  { value: "codex", label: "Codex", dotClass: "bg-emerald-500" },
  { value: "gemini", label: "Gemini", dotClass: "bg-violet-500" },
];

function createInitialScene(): PersistedScene {
  const w1: SpatialWindowState = {
    id: "win_plan",
    kind: "agent",
    title: "方案设计",
    agent: "antigravity",
    isolateWorktree: false,
    status: "idle",
    activeTab: "chat",
    messages: [],
    position: { x: 60, y: 80 },
  };
  const w2: SpatialWindowState = {
    id: "win_build",
    kind: "agent",
    title: "编码实现",
    agent: "dancoder",
    isolateWorktree: true,
    status: "idle",
    activeTab: "chat",
    messages: [],
    position: { x: 600, y: 80 },
  };
  return {
    windows: [w1, w2],
    edges: [
      {
        id: "e_plan_build",
        source: w1.id,
        target: w2.id,
        animated: false,
        style: { stroke: "#71717a", strokeWidth: 1.8 },
      },
    ],
  };
}

function loadScene(): PersistedScene {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialScene();
    const parsed = JSON.parse(raw) as Partial<PersistedScene>;
    if (Array.isArray(parsed.windows) && parsed.windows.length > 0) {
      return {
        windows: parsed.windows.map((w) => ({
          ...w,
          status: w.status === "running" ? "idle" : w.status,
        })),
        edges: Array.isArray(parsed.edges) ? parsed.edges : [],
      };
    }
  } catch {
    // ignore corrupted cache
  }
  return createInitialScene();
}

const nodeTypes = { spatialAgent: SpatialAgentNode, spatialNote: SpatialNoteNode };
const edgeTypes = { deletable: DeletableEdge };

interface SpatialWorkspaceInnerProps {
  onSwitchClassic: () => void;
}

const SpatialWorkspaceInner: React.FC<SpatialWorkspaceInnerProps> = ({ onSwitchClassic }) => {
  const initial = useMemo(() => loadScene(), []);
  const [windows, setWindows] = useState<SpatialWindowState[]>(initial.windows);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initial.edges);
  const [agentOptions, setAgentOptions] = useState(DEFAULT_AGENT_OPTIONS);
  const { fitView } = useReactFlow();

  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;

  // Persist scene layout & window conversations
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ windows, edges }));
    } catch {
      // ignore quota errors
    }
  }, [windows, edges]);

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

  const runPromptInWindow = useCallback(async (id: string, prompt: string, explicitUpstream?: string) => {
    const target = windowsRef.current.find((w) => w.id === id);
    if (!target) return;

    // Collect upstream handoff context from connected source windows
    const upstreamIds = edgesRef.current.filter((e) => e.target === id).map((e) => e.source);
    const upstreamParts = upstreamIds
      .map((uid) => windowsRef.current.find((w) => w.id === uid))
      .filter((u): u is SpatialWindowState => Boolean(u && (u.lastOutput || u.noteContent)))
      .map((u) => `### 来自上游「${u.title}」(${u.kind === "note" ? "需求便签" : u.agent})\n${u.kind === "note" ? u.noteContent : u.lastOutput}`);
    const upstreamContext = explicitUpstream ?? upstreamParts.join("\n\n");

    const userMsg = {
      id: `m_${Date.now()}_u`,
      role: "user" as const,
      content: prompt,
      at: Date.now(),
    };

    setWindows((prev) =>
      prev.map((w) =>
        w.id === id
          ? {
              ...w,
              status: "running",
              errorText: undefined,
              stuckReason: undefined,
              messages: [...w.messages, userMsg],
            }
          : w,
      ),
    );

    try {
      const res = await fetch("/api/spatial/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          windowId: id,
          agent: target.agent,
          prompt,
          upstreamContext,
          isolateWorktree: target.isolateWorktree,
          worktreePath: target.worktreePath,
          worktreeBranch: target.worktreeBranch,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        const errMsg = json.error || `执行失败 (HTTP ${res.status})`;
        setWindows((prev) =>
          prev.map((w) =>
            w.id === id
              ? {
                  ...w,
                  status: "error",
                  errorText: errMsg,
                  worktreePath: json.worktreePath ?? w.worktreePath,
                  worktreeBranch: json.worktreeBranch ?? w.worktreeBranch,
                  messages: [
                    ...w.messages,
                    { id: `m_${Date.now()}_e`, role: "system", content: errMsg, at: Date.now() },
                  ],
                }
              : w,
          ),
        );
        return;
      }

      const output = String(json.output ?? "").trim() || "(无文本输出)";
      const nextStatus = json.contractOutcome === "stuck" ? "stuck" : "done";
      setWindows((prev) =>
        prev.map((w) =>
          w.id === id
            ? {
                ...w,
                status: nextStatus,
                stuckReason: json.stuckReason,
                lastOutput: output,
                worktreePath: json.worktreePath ?? w.worktreePath,
                worktreeBranch: json.worktreeBranch ?? w.worktreeBranch,
                changedFilesCount: typeof json.changedFilesCount === "number" ? json.changedFilesCount : w.changedFilesCount,
                messages: [
                  ...w.messages,
                  {
                    id: `m_${Date.now()}_a`,
                    role: "assistant",
                    content: output,
                    at: Date.now(),
                    durationMs: json.durationMs,
                  },
                ],
              }
            : w,
        ),
      );
    } catch (err) {
      const errMsg = (err as Error).message || "网络请求失败";
      setWindows((prev) =>
        prev.map((w) =>
          w.id === id
            ? {
                ...w,
                status: "error",
                errorText: errMsg,
                messages: [...w.messages, { id: `m_${Date.now()}_e`, role: "system", content: errMsg, at: Date.now() }],
              }
            : w,
        ),
      );
    }
  }, []);

  const handleHandoffToDownstream = useCallback(
    (sourceId: string) => {
      const source = windowsRef.current.find((w) => w.id === sourceId);
      if (!source?.lastOutput) return;
      const targets = edgesRef.current.filter((e) => e.source === sourceId).map((e) => e.target);
      for (const tid of targets) {
        void runPromptInWindow(
          tid,
          `请承接上游窗口「${source.title}」的产出继续推进并完成你的部分。`,
          `### 上游窗口「${source.title}」(${source.agent})\n${source.lastOutput}`,
        );
      }
    },
    [runPromptInWindow],
  );

  const handleAddWindow = (kind: "agent" | "terminal" | "note") => {
    const count = windowsRef.current.length;
    const col = count % 3;
    const row = Math.floor(count / 3);
    const id = `win_${Date.now().toString(36)}`;
    const next: SpatialWindowState = {
      id,
      kind,
      title: kind === "terminal" ? `终端 ${count + 1}` : kind === "note" ? `需求便签 ${count + 1}` : `Agent 窗口 ${count + 1}`,
      agent: kind === "terminal" ? "shell" : kind === "note" ? "note" : "dancoder",
      isolateWorktree: kind === "agent",
      status: "idle",
      activeTab: kind === "terminal" ? "terminal" : "chat",
      messages: [],
      noteContent: kind === "note" ? "" : undefined,
      position: { x: 60 + col * 540, y: 80 + row * 460 },
    };
    setWindows((prev) => [...prev, next]);
  };

  const handleApplyTemplate = (templateId: string) => {
    const tpl = SPATIAL_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    const built = tpl.build();
    setWindows(built.windows);
    setEdges(built.edges);
    setTimeout(() => fitView({ padding: 0.16, duration: 280 }), 60);
  };

  const handleLeadDecompose = async (goal: string) => {
    const res = await fetch("/api/spatial/decompose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goal, availableAgents: agentOptions.map((a) => a.value) }),
    });
    const json = await res.json();
    const tasks: Array<{ title: string; agent: string; prompt: string; isolateWorktree?: boolean }> =
      Array.isArray(json.tasks) ? json.tasks : [];
    if (tasks.length === 0) return;

    const stamp = Date.now().toString(36);
    const noteId = `lead_prd_${stamp}`;
    const noteWin: SpatialWindowState = {
      id: noteId,
      kind: "note",
      title: "Lead 总需求",
      agent: "note",
      isolateWorktree: false,
      status: "idle",
      activeTab: "chat",
      messages: [],
      noteContent: goal,
      lastOutput: goal,
      position: { x: 40, y: 180 },
    };
    const childWins: SpatialWindowState[] = tasks.map((t, idx) => ({
      id: `lead_w_${stamp}_${idx}`,
      kind: "agent",
      title: t.title,
      agent: t.agent,
      isolateWorktree: t.isolateWorktree !== false,
      status: "idle",
      activeTab: "chat",
      messages: [],
      position: { x: 450 + Math.floor(idx / 2) * 550, y: 40 + (idx % 2) * 460 },
    }));
    const newEdges: Edge[] = childWins.map((cw) => ({
      id: `e_${noteId}_${cw.id}`,
      source: noteId,
      target: cw.id,
      style: { stroke: "#71717a", strokeWidth: 1.8 },
    }));

    setWindows([noteWin, ...childWins]);
    setEdges(newEdges);
    setTimeout(() => {
      fitView({ padding: 0.16, duration: 300 });
      childWins.forEach((cw, idx) => {
        void runPromptInWindow(cw.id, tasks[idx].prompt, `### 总需求\n${goal}`);
      });
    }, 90);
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
    setWindows((prev) => [
      ...prev.map((w) => (w.id === sourceId ? { ...w, isolateWorktree: true } : w)),
      sibling,
    ]);
  }, []);

  const handleLaunchPairRace = (prompt: string) => {
    if (!prompt) return;
    const idA = `race_a_${Date.now().toString(36)}`;
    const idB = `race_b_${(Date.now() + 1).toString(36)}`;
    const baseY = windowsRef.current.length > 0 ? Math.max(...windowsRef.current.map((w) => w.position.y)) + 450 : 80;
    const winA: SpatialWindowState = {
      id: idA,
      kind: "agent",
      title: "赛马 A · Codex",
      agent: "codex",
      isolateWorktree: true,
      status: "idle",
      activeTab: "chat",
      messages: [],
      position: { x: 60, y: baseY },
    };
    const winB: SpatialWindowState = {
      id: idB,
      kind: "agent",
      title: "赛马 B · Antigravity",
      agent: "antigravity",
      isolateWorktree: true,
      status: "idle",
      activeTab: "chat",
      messages: [],
      position: { x: 600, y: baseY },
    };
    setWindows((prev) => [...prev, winA, winB]);
    setTimeout(() => {
      void runPromptInWindow(idA, prompt);
      void runPromptInWindow(idB, prompt);
      fitView({ padding: 0.16, duration: 300 });
    }, 80);
  };

  const handleDeleteWindow = useCallback((id: string) => {
    setWindows((prev) => prev.filter((w) => w.id !== id));
    setEdges((prev) => prev.filter((e) => e.source !== id && e.target !== id));
  }, []);

  const handleTidyLayout = () => {
    setWindows((prev) =>
      prev.map((w, idx) => ({
        ...w,
        position: { x: 60 + (idx % 2) * 530, y: 80 + Math.floor(idx / 2) * 460 },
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

  const onConnect = useCallback((conn: Connection) => {
    setEdges((eds) =>
      addEdge(
        {
          ...conn,
          type: "deletable",
          style: { stroke: "#71717a", strokeWidth: 1.8 },
          data: { onDeleteEdge: handleDeleteEdge },
        },
        eds,
      ),
    );
  }, [setEdges, handleDeleteEdge]);

  const decoratedEdges = useMemo(
    () =>
      edges.map((e) => ({
        ...e,
        type: "deletable",
        style: e.style ?? { stroke: "#71717a", strokeWidth: 1.8 },
        data: { ...(e.data ?? {}), onDeleteEdge: handleDeleteEdge },
      })),
    [edges, handleDeleteEdge],
  );

  const computedNodes: Node<SpatialAgentNodeData>[] = useMemo(
    () =>
      windows.map((win) => {
        const upstreamTitles = edges
          .filter((e) => e.target === win.id)
          .map((e) => windows.find((w) => w.id === e.source)?.title)
          .filter((t): t is string => Boolean(t));
        const downstreamCount = edges.filter((e) => e.source === win.id).length;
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
            onUpdateWindow: updateWindow,
            onRunPrompt: (id, prompt) => void runPromptInWindow(id, prompt),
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
      handleHandoffToDownstream,
      handleSpawnRaceSibling,
      handleDeleteWindow,
    ],
  );

  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node<SpatialAgentNodeData>>(computedNodes);
  useEffect(() => {
    setRfNodes(computedNodes);
  }, [computedNodes, setRfNodes]);

  return (
    <div className="relative flex h-full w-full flex-col bg-[var(--dc-canvas-bg)]">
      <SpatialToolbar
        onAddWindow={handleAddWindow}
        onApplyTemplate={handleApplyTemplate}
        onLaunchPairRace={handleLaunchPairRace}
        onLeadDecompose={handleLeadDecompose}
        onTidyLayout={handleTidyLayout}
        onSwitchClassic={onSwitchClassic}
      />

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
      </div>
    </div>
  );
};

export const SpatialWorkspaceView: React.FC<SpatialWorkspaceInnerProps> = ({ onSwitchClassic }) => (
  <ReactFlowProvider>
    <SpatialWorkspaceInner onSwitchClassic={onSwitchClassic} />
  </ReactFlowProvider>
);
