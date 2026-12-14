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
import { GitFork, LayoutGrid, Plus, Sparkles, Terminal, Workflow } from "lucide-react";
import { SpatialAgentNode } from "./SpatialAgentNode";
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

const nodeTypes = { spatialAgent: SpatialAgentNode };

interface SpatialWorkspaceInnerProps {
  onSwitchClassic: () => void;
}

const SpatialWorkspaceInner: React.FC<SpatialWorkspaceInnerProps> = ({ onSwitchClassic }) => {
  const initial = useMemo(() => loadScene(), []);
  const [windows, setWindows] = useState<SpatialWindowState[]>(initial.windows);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initial.edges);
  const [agentOptions, setAgentOptions] = useState(DEFAULT_AGENT_OPTIONS);
  const [racePrompt, setRacePrompt] = useState("");
  const [raceDialogOpen, setRaceDialogOpen] = useState(false);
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
      .filter((u): u is SpatialWindowState => Boolean(u?.lastOutput))
      .map((u) => `### 来自上游窗口「${u.title}」(${u.agent})\n${u.lastOutput}`);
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

  const handleAddWindow = (kind: "agent" | "terminal") => {
    const count = windowsRef.current.length;
    const col = count % 3;
    const row = Math.floor(count / 3);
    const id = `win_${Date.now().toString(36)}`;
    const next: SpatialWindowState = {
      id,
      kind,
      title: kind === "terminal" ? `终端 ${count + 1}` : `Agent 窗口 ${count + 1}`,
      agent: kind === "terminal" ? "shell" : "dancoder",
      isolateWorktree: kind === "agent",
      status: "idle",
      activeTab: kind === "terminal" ? "terminal" : "chat",
      messages: [],
      position: { x: 60 + col * 520, y: 80 + row * 460 },
    };
    setWindows((prev) => [...prev, next]);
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

  const handleLaunchPairRace = () => {
    const prompt = racePrompt.trim();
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
      position: { x: 580, y: baseY },
    };
    setWindows((prev) => [...prev, winA, winB]);
    setRaceDialogOpen(false);
    setRacePrompt("");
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

  const onConnect = useCallback((conn: Connection) => {
    setEdges((eds) =>
      addEdge({ ...conn, style: { stroke: "#71717a", strokeWidth: 1.8 } }, eds),
    );
  }, [setEdges]);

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
          type: "spatialAgent",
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
      {/* Top Floating Quiet Toolbar */}
      <div className="pointer-events-none absolute left-4 right-4 top-3 z-20 flex flex-wrap items-center justify-between gap-2">
        <div
          className="pointer-events-auto flex items-center gap-1.5 rounded-xl bg-[var(--dc-pane-surface)]/95 px-2.5 py-1.5 backdrop-blur-sm"
          style={{ boxShadow: "var(--dc-elev-floating)" }}
        >
          <span className="inline-flex items-center gap-1.5 px-1.5 text-[12.5px] font-semibold text-zinc-900">
            <Sparkles className="h-3.5 w-3.5 text-zinc-700" />
            Agent 空间工作台
          </span>
          <span className="h-4 w-px bg-zinc-200" />
          <button
            type="button"
            onClick={() => handleAddWindow("agent")}
            className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" /> Agent 窗口
          </button>
          <button
            type="button"
            onClick={() => handleAddWindow("terminal")}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            <Terminal className="h-3.5 w-3.5" /> 终端窗口
          </button>
          <button
            type="button"
            onClick={() => setRaceDialogOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            <GitFork className="h-3.5 w-3.5" /> 并行赛马
          </button>
          <button
            type="button"
            onClick={handleTidyLayout}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] text-zinc-600 hover:bg-zinc-100 cursor-pointer"
            title="自动整齐排列所有窗口"
          >
            <LayoutGrid className="h-3.5 w-3.5" /> 整理
          </button>
        </div>

        <button
          type="button"
          onClick={onSwitchClassic}
          className="pointer-events-auto inline-flex items-center gap-1.5 rounded-xl bg-[var(--dc-pane-surface)]/95 px-3 py-1.5 text-[11.5px] font-medium text-zinc-600 hover:text-zinc-900 cursor-pointer"
          style={{ boxShadow: "var(--dc-elev-card)" }}
        >
          <Workflow className="h-3.5 w-3.5" /> 经典 DAG 流水线
        </button>
      </div>

      {/* Quick Parallel Racing Prompt Popover */}
      {raceDialogOpen && (
        <div
          className="absolute left-4 top-16 z-30 w-[440px] max-w-[calc(100%-2rem)] rounded-2xl bg-[var(--dc-pane-surface)] p-3.5"
          style={{ boxShadow: "var(--dc-elev-floating)" }}
        >
          <div className="mb-1.5 text-[12.5px] font-semibold text-zinc-900">
            多 Agent 并行赛马（自动独立 Git Worktree 隔离）
          </div>
          <p className="mb-2.5 text-[11.5px] text-zinc-500">
            同一份需求同时发给 2 个不同底座并行实现，跑完直接并排对比 Diff，一键合并胜出分支。
          </p>
          <textarea
            rows={3}
            value={racePrompt}
            onChange={(e) => setRacePrompt(e.target.value)}
            placeholder="例如：给登录接口增加速率限制并补齐单元测试..."
            className="w-full resize-none rounded-lg border border-zinc-200 bg-zinc-50/70 p-2 text-[12px] text-zinc-800 outline-none focus:border-zinc-400 focus:bg-white"
          />
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRaceDialogOpen(false)}
              className="rounded-lg px-2.5 py-1 text-[11.5px] text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleLaunchPairRace}
              disabled={!racePrompt.trim()}
              className="rounded-lg bg-zinc-900 px-3 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              同时开跑
            </button>
          </div>
        </div>
      )}

      {/* Infinite Spatial Canvas */}
      <div className="min-h-0 flex-1">
        <ReactFlow
          nodes={rfNodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={handleNodeDragStop}
          onConnect={onConnect}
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
