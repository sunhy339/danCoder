import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Circle,
  Loader2,
  Play,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Workflow,
  XCircle,
  SkipForward,
} from "lucide-react";
import { toast } from "sonner";
import { computeDagLayout, wouldCreateDagCycle } from "../lib/dagLayout";
import { isPlainEnter } from "../lib/keyboard";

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

interface AcpWorkflowNode {
  id: string;
  name: string;
  agent: string;
  promptTemplate: string;
  dependsOn?: string[];
  continueOnError?: boolean;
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

function getHarnessBadgeStyle(agentId: string): { bg: string; text: string; dot: string } {
  const id = agentId.toLowerCase();
  if (id === "claude-code") return { bg: "bg-amber-50 border-amber-200", text: "text-amber-800", dot: "bg-amber-500" };
  if (id === "codex") return { bg: "bg-emerald-50 border-emerald-200", text: "text-emerald-800", dot: "bg-emerald-500" };
  if (id === "gemini") return { bg: "bg-indigo-50 border-indigo-200", text: "text-indigo-800", dot: "bg-indigo-500" };
  if (id === "antigravity") return { bg: "bg-cyan-50 border-cyan-200", text: "text-cyan-800", dot: "bg-cyan-500" };
  if (id === "dancoder") return { bg: "bg-zinc-100 border-zinc-200", text: "text-zinc-800", dot: "bg-zinc-600" };
  return { bg: "bg-purple-50 border-purple-200", text: "text-purple-800", dot: "bg-purple-500" };
}

export const AcpWorkflowStudio: React.FC = () => {
  const [agents, setAgents] = useState<AcpAgentStatus[]>([]);
  const [workflows, setWorkflows] = useState<AcpWorkflowDefinition[]>([]);
  const [draft, setDraft] = useState<AcpWorkflowDefinition>({
    id: "custom-workflow",
    name: "自定义多 Harness 编排",
    description: "",
    nodes: [
      {
        id: "design",
        name: "方案设计",
        agent: "dancoder",
        dependsOn: [],
        promptTemplate: "请针对目标输出技术方案：\n\n{{goal}}",
      },
    ],
  });
  const [selectedNodeId, setSelectedNodeId] = useState<string>("design");
  const [aiPrompt, setAiPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [goal, setGoal] = useState("");
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteWf, setConfirmDeleteWf] = useState(false);
  const [runReport, setRunReport] = useState<AcpPipelineRunReport | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [agRes, wfRes] = await Promise.all([
        fetch("/api/acp/agents").then((r) => r.json()),
        fetch("/api/acp/workflows").then((r) => r.json()),
      ]);
      const agList = Array.isArray(agRes.agents) ? (agRes.agents as AcpAgentStatus[]) : [];
      const wfList = Array.isArray(wfRes.workflows) ? (wfRes.workflows as AcpWorkflowDefinition[]) : [];
      setAgents(agList);
      setWorkflows(wfList);
      if (wfList.length > 0) {
        setDraft((prev) => {
          const matched = wfList.find((w) => w.id === prev.id);
          if (matched) return matched;
          const first = wfList[0];
          setSelectedNodeId(first.nodes[0]?.id ?? "");
          return first;
        });
      }
    } catch {
      toast.error("加载 ACP 工作流配置失败");
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const layout = useMemo(() => computeDagLayout(draft.nodes), [draft.nodes]);
  const selectedNode = useMemo(
    () => draft.nodes.find((n) => n.id === selectedNodeId) ?? draft.nodes[0] ?? null,
    [draft.nodes, selectedNodeId],
  );
  const agentMap = useMemo(() => {
    const m = new Map<string, AcpAgentStatus>();
    for (const a of agents) m.set(a.id, a);
    return m;
  }, [agents]);

  const resultByNodeId = useMemo(() => {
    const m = new Map<string, AcpNodeRunResult>();
    for (const r of runReport?.nodes ?? []) m.set(r.nodeId, r);
    return m;
  }, [runReport]);

  const handleSelectWorkflow = (wfId: string) => {
    const found = workflows.find((w) => w.id === wfId);
    if (!found) return;
    setDraft(JSON.parse(JSON.stringify(found)) as AcpWorkflowDefinition);
    setSelectedNodeId(found.nodes[0]?.id ?? "");
    setRunReport(null);
    setConfirmDeleteWf(false);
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
          agent: "dancoder",
          dependsOn: [],
          promptTemplate: "请完成以下任务：\n\n{{goal}}",
        },
      ],
    });
    setSelectedNodeId("step_1");
    setRunReport(null);
    setConfirmDeleteWf(false);
  };

  const handleAddNode = () => {
    const idx = draft.nodes.length + 1;
    let nextId = `node_${idx}`;
    const existingIds = new Set(draft.nodes.map((n) => n.id));
    while (existingIds.has(nextId)) nextId = `${nextId}_${Math.random().toString(36).slice(2, 4)}`;

    const parentId = selectedNode?.id;
    const newNode: AcpWorkflowNode = {
      id: nextId,
      name: `节点 ${idx}`,
      agent: "dancoder",
      dependsOn: parentId ? [parentId] : [],
      promptTemplate: parentId
        ? `请基于上游产出继续推进目标：\n\n[原始目标]\n{{goal}}\n\n[上游产出]\n{{node.${parentId}.output}}`
        : "请完成以下目标：\n\n{{goal}}",
    };
    setDraft((prev) => ({ ...prev, nodes: [...prev.nodes, newNode] }));
    setSelectedNodeId(nextId);
  };

  const handleUpdateNode = (nodeId: string, patch: Partial<AcpWorkflowNode>) => {
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)),
    }));
  };

  const handleDeleteNode = (nodeId: string) => {
    if (draft.nodes.length <= 1) {
      toast.error("编排图至少保留 1 个节点");
      return;
    }
    const nextNodes = draft.nodes
      .filter((n) => n.id !== nodeId)
      .map((n) => ({
        ...n,
        dependsOn: (n.dependsOn ?? []).filter((d) => d !== nodeId),
      }));
    setDraft((prev) => ({ ...prev, nodes: nextNodes }));
    setSelectedNodeId(nextNodes[0]?.id ?? "");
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
      setSelectedNodeId(data.workflow.nodes?.[0]?.id ?? "");
      setRunReport(null);
      toast.success(`已生成 ${data.workflow.nodes.length} 个节点的 DAG 编排图`);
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
        setSelectedNodeId(nextList[0].nodes[0]?.id ?? "");
      }
      toast.success("已删除自定义模板");
    } catch (err) {
      toast.error(`删除失败：${(err as Error).message}`);
    }
  };

  const handleRunPipeline = async () => {
    const cleanGoal = goal.trim();
    if (!cleanGoal || running) {
      if (!cleanGoal) toast.error("请先输入本次流水线的任务目标");
      return;
    }
    setRunning(true);
    setRunReport(null);
    try {
      const res = await fetch("/api/acp/pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workflowName: draft.name,
          goal: cleanGoal,
          nodes: draft.nodes,
        }),
      });
      const data = await res.json();
      if (data.report) {
        setRunReport(data.report as AcpPipelineRunReport);
        if (data.report.ok) toast.success("流水线全部节点执行完成");
        else toast.error("流水线部分节点失败，请点击节点查看详情");
      } else {
        toast.error(data.error || "运行失败");
      }
    } catch (err) {
      toast.error(`运行失败：${(err as Error).message}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--dc-surface)]">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] px-5 py-3">
        <div className="flex items-center gap-2.5">
          <Workflow className="h-4.5 w-4.5 text-zinc-700" />
          <h2 className="text-[14px] font-semibold text-zinc-900">ACP 多 Harness 节点编排</h2>
          <select
            value={workflows.some((w) => w.id === draft.id) ? draft.id : ""}
            onChange={(e) => handleSelectWorkflow(e.target.value)}
            className="rounded-lg border border-[var(--dc-border)] bg-white px-2.5 py-1 text-[12px] text-zinc-700 outline-none focus:border-zinc-400"
          >
            {!workflows.some((w) => w.id === draft.id) && (
              <option value="">{draft.name}（未保存）</option>
            )}
            {workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} {w.builtin ? "（内置）" : ""}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleCreateBlank}
            className="rounded-lg border border-[var(--dc-border)] bg-white px-2.5 py-1 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
          >
            新建空白
          </button>
          <button
            type="button"
            onClick={handleAddNode}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-white px-2.5 py-1 text-[12px] text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新增节点</span>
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
                  : "border-[var(--dc-border)] bg-white text-zinc-500 hover:text-rose-600"
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{confirmDeleteWf ? "确认删除" : "删除"}</span>
            </button>
          )}
        </div>
      </div>

      {/* AI Natural-Language Graph Generator Bar */}
      <div className="flex items-center gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-5 py-2.5">
        <Sparkles className="h-4 w-4 shrink-0 text-indigo-500" />
        <input
          type="text"
          value={aiPrompt}
          onChange={(e) => setAiPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (isPlainEnter(e)) {
              e.preventDefault();
              void handleAiGenerate();
            }
          }}
          placeholder="用自然语言描述你想要的多 Harness 流程，例如：先让 Gemini 调研设计，再并行让 Claude Code 写后端和 DanCoder 写前端，最后让 Codex 审查"
          className="flex-1 rounded-lg border border-[var(--dc-border)] bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 placeholder:text-zinc-400 outline-none focus:border-indigo-400"
        />
        <button
          type="button"
          onClick={() => void handleAiGenerate()}
          disabled={generating || !aiPrompt.trim()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
        >
          {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          <span>{generating ? "生成中..." : "AI 生成编排图"}</span>
        </button>
      </div>

      {/* Main Split: Interactive DAG Canvas + Node Assignment Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left/Center Canvas */}
        <div className="relative flex-1 overflow-auto bg-[#fafafa] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={draft.name}
              onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
              className="rounded-md bg-transparent px-1.5 py-0.5 text-[13px] font-semibold text-zinc-800 outline-none focus:bg-white focus:ring-1 focus:ring-zinc-300"
            />
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
              {agents.map((a) => (
                <span key={a.id} className="inline-flex items-center gap-1">
                  <span className={`h-1.5 w-1.5 rounded-full ${a.available ? "bg-emerald-500" : "bg-zinc-300"}`} />
                  <span>{a.id}</span>
                </span>
              ))}
            </div>
          </div>

          <div
            className="relative rounded-xl border border-zinc-200/80 bg-white shadow-xs"
            style={{ width: layout.canvasWidth, height: layout.canvasHeight }}
          >
            {/* SVG Edges */}
            <svg
              className="pointer-events-none absolute inset-0"
              width={layout.canvasWidth}
              height={layout.canvasHeight}
            >
              <defs>
                <marker
                  id="dag-arrow"
                  markerWidth="8"
                  markerHeight="8"
                  refX="7"
                  refY="4"
                  orient="auto"
                >
                  <path d="M 0 1 L 7 4 L 0 7 z" fill="#a1a1aa" />
                </marker>
              </defs>
              {layout.edges.map((edge) => (
                <path
                  key={edge.id}
                  d={edge.path}
                  fill="none"
                  stroke="#a1a1aa"
                  strokeWidth={1.6}
                  markerEnd="url(#dag-arrow)"
                />
              ))}
            </svg>

            {/* Positioned Node Cards */}
            {draft.nodes.map((node) => {
              const pos = layout.positions[node.id];
              if (!pos) return null;
              const isSelected = selectedNode?.id === node.id;
              const badge = getHarnessBadgeStyle(node.agent);
              const ag = agentMap.get(node.agent);
              const runRes = resultByNodeId.get(node.id);

              return (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => setSelectedNodeId(node.id)}
                  style={{
                    left: pos.x,
                    top: pos.y,
                    width: pos.width,
                    height: pos.height,
                  }}
                  className={`absolute flex flex-col justify-between rounded-xl border p-3 text-left transition-all cursor-pointer ${
                    isSelected
                      ? "border-zinc-900 bg-white ring-2 ring-zinc-900/10 shadow-sm"
                      : "border-zinc-200 bg-white hover:border-zinc-300 shadow-2xs"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="truncate text-[12.5px] font-semibold text-zinc-900">{node.name}</span>
                    {running ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-500" />
                    ) : runRes?.status === "done" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    ) : runRes?.status === "error" ? (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                    ) : runRes?.status === "skipped" ? (
                      <SkipForward className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    ) : (
                      <Circle className="h-3 w-3 shrink-0 text-zinc-300" />
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium ${badge.bg} ${badge.text}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${ag?.available === false ? "bg-zinc-400" : badge.dot}`} />
                      <span className="truncate max-w-[110px]">{node.agent}</span>
                    </span>
                    <span className="font-mono text-[10px] text-zinc-400">
                      {runRes ? `${(runRes.durationMs / 1000).toFixed(1)}s` : `#${node.id}`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Node Configuration & Output Inspector */}
        <div className="flex w-[340px] shrink-0 flex-col border-l border-[var(--dc-border)] bg-white">
          {selectedNode ? (
            <div className="flex-1 space-y-3.5 overflow-y-auto p-4">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-zinc-800">节点支配配置</span>
                <button
                  type="button"
                  onClick={() => handleDeleteNode(selectedNode.id)}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>移除节点</span>
                </button>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-zinc-500">节点名称</label>
                <input
                  type="text"
                  value={selectedNode.name}
                  onChange={(e) => handleUpdateNode(selectedNode.id, { name: e.target.value })}
                  className="w-full rounded-lg border border-[var(--dc-border)] px-2.5 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-zinc-400"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-zinc-500">支配给哪个 Harness</label>
                <select
                  value={selectedNode.agent}
                  onChange={(e) => handleUpdateNode(selectedNode.id, { agent: e.target.value })}
                  className="w-full rounded-lg border border-[var(--dc-border)] bg-white px-2.5 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-zinc-400"
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.available ? "✅" : "⚪"} {a.name} ({a.id})
                    </option>
                  ))}
                  {!agentMap.has(selectedNode.agent) && (
                    <option value={selectedNode.agent}>{selectedNode.agent}（自定义）</option>
                  )}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-medium text-zinc-500">上游依赖节点（无依赖则同层并行）</label>
                <div className="flex flex-wrap gap-1.5">
                  {draft.nodes
                    .filter((other) => other.id !== selectedNode.id)
                    .map((other) => {
                      const checked = (selectedNode.dependsOn ?? []).includes(other.id);
                      const cyclic = !checked && wouldCreateDagCycle(draft.nodes, selectedNode.id, other.id);
                      return (
                        <button
                          key={other.id}
                          type="button"
                          disabled={cyclic}
                          onClick={() => handleToggleDep(selectedNode, other.id)}
                          className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                            checked
                              ? "border-zinc-900 bg-zinc-900 text-white cursor-pointer"
                              : cyclic
                                ? "border-zinc-200 bg-zinc-50 text-zinc-300 cursor-not-allowed"
                                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                          }`}
                        >
                          {other.name}
                        </button>
                      );
                    })}
                  {draft.nodes.length <= 1 && (
                    <span className="text-[11px] text-zinc-400">添加更多节点后可配置上下游依赖</span>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-medium text-zinc-500">节点提示词模板</label>
                  <div className="flex gap-1">
                    {["{{goal}}", "{{prev_output}}"].map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() =>
                          handleUpdateNode(selectedNode.id, {
                            promptTemplate: `${selectedNode.promptTemplate}\n${v}`,
                          })
                        }
                        className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 hover:bg-zinc-200 cursor-pointer"
                      >
                        +{v}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  rows={5}
                  value={selectedNode.promptTemplate}
                  onChange={(e) => handleUpdateNode(selectedNode.id, { promptTemplate: e.target.value })}
                  className="w-full resize-y rounded-lg border border-[var(--dc-border)] p-2.5 font-mono text-[11.5px] leading-relaxed text-zinc-800 outline-none focus:border-zinc-400"
                />
              </div>

              <label className="flex items-center gap-2 text-[11.5px] text-zinc-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(selectedNode.continueOnError)}
                  onChange={(e) => handleUpdateNode(selectedNode.id, { continueOnError: e.target.checked })}
                  className="rounded border-zinc-300"
                />
                <span>本节点出错时仍继续下游节点</span>
              </label>

              {/* Selected Node Run Output */}
              {resultByNodeId.has(selectedNode.id) && (
                <div className="space-y-1.5 border-t border-[var(--dc-border)] pt-3">
                  <div className="flex items-center justify-between text-[11px] font-medium text-zinc-600">
                    <span>最近一次运行输出</span>
                    <span className="font-mono text-zinc-400">
                      {(resultByNodeId.get(selectedNode.id)!.durationMs / 1000).toFixed(1)}s
                    </span>
                  </div>
                  <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-zinc-200 bg-zinc-50 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-700">
                    {resultByNodeId.get(selectedNode.id)!.status === "done"
                      ? resultByNodeId.get(selectedNode.id)!.output || "(无文本输出)"
                      : resultByNodeId.get(selectedNode.id)!.error || "未执行"}
                  </pre>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center p-6 text-[12px] text-zinc-400">
              点击左侧画布节点以配置支配的 Harness
            </div>
          )}
        </div>
      </div>

      {/* Bottom Execution Bar */}
      <div className="flex items-center gap-2 border-t border-[var(--dc-border)] bg-white px-5 py-3">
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
          placeholder="输入本次流水线任务目标（将自动注入 {{goal}}）..."
          className="flex-1 rounded-lg border border-[var(--dc-border)] px-3 py-1.5 text-[12.5px] text-zinc-800 placeholder:text-zinc-400 outline-none focus:border-zinc-400"
        />
        <button
          type="button"
          onClick={() => void handleRunPipeline()}
          disabled={running || !goal.trim()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
        >
          {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
          <span>{running ? "流水线运行中..." : "运行流水线"}</span>
        </button>
      </div>
    </div>
  );
};
