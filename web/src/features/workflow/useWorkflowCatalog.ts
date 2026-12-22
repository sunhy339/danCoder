import { useCallback, useEffect, useState } from "react";
import type React from "react";
import { toast } from "sonner";
import type {
  AcpAgentStatus,
  AcpModelOption,
  AcpPipelineRunReport,
  AcpToolOption,
  AcpWorkflowDefinition,
  WorkspaceHints,
} from "./index";

export function useWorkflowCatalog(params: {
  initialWorkflowId?: string;
  onConsumedInitialWorkflow?: () => void;
  draft: AcpWorkflowDefinition;
  setDraft: React.Dispatch<React.SetStateAction<AcpWorkflowDefinition>>;
  setSelectedNodeId: React.Dispatch<React.SetStateAction<string | null>>;
  resetRunVisuals: () => void;
  fitView: (opts?: { padding?: number; duration?: number }) => Promise<boolean> | boolean | void;
}) {
  const { initialWorkflowId, onConsumedInitialWorkflow, draft, setDraft, setSelectedNodeId, resetRunVisuals, fitView } = params;
  const [agents, setAgents] = useState<AcpAgentStatus[]>([]);
  const [availableModels, setAvailableModels] = useState<AcpModelOption[]>([]);
  const [availableTools, setAvailableTools] = useState<AcpToolOption[]>([]);
  const [defaultModel, setDefaultModel] = useState<string>("");
  const [hints, setHints] = useState<WorkspaceHints>({ workspaceRoot: "", scripts: [], dirs: [""] });
  const [workflows, setWorkflows] = useState<AcpWorkflowDefinition[]>([]);
  const [runHistory, setRunHistory] = useState<AcpPipelineRunReport[]>([]);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteWf, setConfirmDeleteWf] = useState(false);

  const loadRunHistory = useCallback(async () => {
    try {
      const r = await fetch("/api/acp/runs");
      const d = (await r.json()) as { runs?: AcpPipelineRunReport[] };
      if (Array.isArray(d.runs)) setRunHistory(d.runs);
    } catch { /* ignore */ }
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [agRes, wfRes, hintRes] = await Promise.all([
        fetch("/api/acp/agents").then((r) => r.json()),
        fetch("/api/acp/workflows").then((r) => r.json()),
        fetch("/api/acp/workspace-hints").then((r) => r.json()).catch(() => ({ scripts: [], dirs: [""] })),
      ]);
      setAgents(Array.isArray(agRes.agents) ? (agRes.agents as AcpAgentStatus[]) : []);
      setAvailableModels(Array.isArray(agRes.models) ? (agRes.models as AcpModelOption[]) : []);
      setAvailableTools(Array.isArray(agRes.tools) ? (agRes.tools as AcpToolOption[]) : []);
      setDefaultModel(typeof agRes.defaultModel === "string" ? agRes.defaultModel : "");
      setHints({
        workspaceRoot: typeof hintRes.workspaceRoot === "string" ? hintRes.workspaceRoot : "",
        scripts: Array.isArray(hintRes.scripts) ? hintRes.scripts : [],
        dirs: Array.isArray(hintRes.dirs) ? hintRes.dirs : [""],
      });
      const wfList = Array.isArray(wfRes.workflows) ? (wfRes.workflows as AcpWorkflowDefinition[]) : [];
      setWorkflows(wfList);
      void loadRunHistory();
      if (wfList.length > 0) {
        setDraft((prev) => {
          const wanted = initialWorkflowId ? wfList.find((w) => w.id === initialWorkflowId) : undefined;
          if (wanted) { setSelectedNodeId(wanted.nodes[0]?.id ?? null); onConsumedInitialWorkflow?.(); return wanted; }
          const matched = wfList.find((w) => w.id === prev.id);
          if (matched) return matched;
          setSelectedNodeId(wfList[0].nodes[0]?.id ?? null);
          return wfList[0];
        });
      }
    } catch {
      toast.error("加载 ACP 工作流配置失败");
    }
  }, [initialWorkflowId, loadRunHistory, onConsumedInitialWorkflow, setDraft, setSelectedNodeId]);

  useEffect(() => { void loadAll(); }, [loadAll]);

  const handleAiGenerate = async (aiPrompt: string, onSuccessClose: () => void) => {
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
      if (!data.ok || !data.workflow) { toast.error(data.error || "AI 生成编排图失败"); return; }
      setDraft(data.workflow as AcpWorkflowDefinition);
      setSelectedNodeId(data.workflow.nodes?.[0]?.id ?? null);
      onSuccessClose();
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
      if (!data.ok) { toast.error(data.error || "保存失败"); return; }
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
    if (!confirmDeleteWf) { setConfirmDeleteWf(true); return; }
    setConfirmDeleteWf(false);
    try {
      const res = await fetch(`/api/acp/workflows/${encodeURIComponent(draft.id)}`, { method: "DELETE" });
      const data = await res.json();
      if (!data.ok) { toast.error(data.error || "删除失败"); return; }
      const nextList = Array.isArray(data.workflows) ? (data.workflows as AcpWorkflowDefinition[]) : [];
      setWorkflows(nextList);
      if (nextList[0]) { setDraft(nextList[0]); setSelectedNodeId(nextList[0].nodes[0]?.id ?? null); }
      toast.success("已删除自定义模板");
    } catch (err) {
      toast.error(`删除失败：${(err as Error).message}`);
    }
  };

  return {
    agents, availableModels, availableTools, defaultModel, hints, workflows, runHistory,
    generating, saving, confirmDeleteWf, setConfirmDeleteWf, loadRunHistory,
    handleAiGenerate, handleSaveWorkflow, handleDeleteWorkflow,
  };
}
