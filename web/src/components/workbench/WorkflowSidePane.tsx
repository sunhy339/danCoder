import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  Circle,
  ExternalLink,
  Link2,
  Link2Off,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  Square,
  Trash2,
  Workflow,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Dropdown } from "../Dropdown";
import { isPlainEnter } from "../../lib/keyboard";
import {
  useWorkflowLiveStore,
  type WorkflowLiveNodeResult,
  type WorkflowLiveNodeState,
} from "../../stores/workflowLiveStore";

interface SideWorkflowNode {
  id: string;
  name: string;
  kind?: string;
  agent: string;
  model?: string;
  dependsOn?: string[];
  promptTemplate: string;
}

interface SideWorkflowDef {
  id: string;
  name: string;
  description?: string;
  nodes: SideWorkflowNode[];
  builtin?: boolean;
}

export const WorkflowSidePane: React.FC<{
  sessionId?: string;
  sessionGoalHint?: string;
  onSendToChat: (text: string) => void;
  onOpenFullStudio: () => void;
}> = ({ sessionId, sessionGoalHint, onSendToChat, onOpenFullStudio }) => {
  const {
    running: storeRunning,
    activeWorkflowId,
    liveStates,
    liveProgress,
    liveProgressLogs,
    liveResults,
    pendingApproval,
    boundWorkflowBySession,
    sessionVarsBySession,
    applyProgressEvent,
    clearPendingApproval,
    resetLive,
    setBoundWorkflow,
    setSessionVar,
    deleteSessionVar,
  } = useWorkflowLiveStore();

  const [workflows, setWorkflows] = useState<SideWorkflowDef[]>([]);
  const [selectedWfId, setSelectedWfId] = useState<string>("");
  const [goal, setGoal] = useState<string>("");
  const [localRunning, setLocalRunning] = useState(false);
  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);
  const [approvalNote, setApprovalNote] = useState("");
  const [showVars, setShowVars] = useState(false);
  const [newVarKey, setNewVarKey] = useState("");
  const [newVarVal, setNewVarVal] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const running = storeRunning || localRunning;

  const loadWorkflows = useCallback(async () => {
    try {
      const res = await fetch("/api/acp/workflows");
      const data = (await res.json()) as { workflows?: SideWorkflowDef[] };
      const list = Array.isArray(data.workflows) ? data.workflows : [];
      setWorkflows(list);
      setSelectedWfId((prev) => (prev && list.some((w) => w.id === prev) ? prev : list[0]?.id ?? ""));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadWorkflows();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadWorkflows]);

  // Automatically focus the workflow triggered from main chat (/wf or Workflow-as-a-Tool)
  useEffect(() => {
    if (activeWorkflowId && workflows.some((w) => w.id === activeWorkflowId)) {
      setSelectedWfId(activeWorkflowId);
    }
  }, [activeWorkflowId, workflows]);

  const activeWf = workflows.find((w) => w.id === selectedWfId) ?? workflows[0] ?? null;
  const boundWfId = sessionId ? boundWorkflowBySession[sessionId] : undefined;
  const isBoundToThis = Boolean(activeWf && boundWfId === activeWf.id);
  const sessionVars = (sessionId ? sessionVarsBySession[sessionId] : undefined) ?? {};

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLocalRunning(false);
    clearPendingApproval();
    void fetch("/api/acp/pipeline/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }).catch(() => {});
    toast.info("已发送中止编排指令");
  };

  const handleResolveApproval = async (approved: boolean) => {
    if (!pendingApproval) return;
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
      const d = await res.json();
      if (d.ok) {
        toast.success(approved ? "已批准继续" : "已驳回");
        clearPendingApproval();
        setApprovalNote("");
      }
    } catch {
      toast.error("审批响应失败");
    }
  };

  const handleRun = async () => {
    if (!activeWf || running) return;
    const effectiveGoal = goal.trim() || sessionGoalHint?.trim() || "";
    if (!effectiveGoal) {
      toast.error("请先输入任务目标，或在主对话发一条消息后再联动运行");
      return;
    }
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setLocalRunning(true);
    resetLive();

    try {
      const res = await fetch("/api/acp/pipeline/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workflowId: activeWf.id,
          workflowName: activeWf.name,
          goal: effectiveGoal,
          inputs: sessionVars,
          nodes: activeWf.nodes,
        }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) {
        toast.error("启动编排失败");
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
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
            const ev = JSON.parse(dataLine) as Record<string, unknown>;
            applyProgressEvent(ev);
            if (ev.type === "node_done" && ev.result && typeof ev.result === "object") {
              setExpandedNodeId((ev.result as WorkflowLiveNodeResult).nodeId);
            } else if (ev.type === "pipeline_done" && ev.report && typeof ev.report === "object") {
              const ok = Boolean((ev.report as { ok?: boolean }).ok);
              if (ok) toast.success("编排执行完成，可一键发回主对话");
              else toast.error("编排部分节点失败，点开节点查看详情");
            }
          } catch {
            // ignore
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        toast.error(`运行失败：${(err as Error).message}`);
      }
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setLocalRunning(false);
    }
  };

  const handleSendAllToChat = () => {
    if (!activeWf) return;
    const doneNodes = activeWf.nodes
      .map((n) => liveResults[n.id])
      .filter((r): r is WorkflowLiveNodeResult => Boolean(r && r.status === "done" && r.output));
    if (doneNodes.length === 0) {
      toast.error("暂无可发回主对话的节点产出");
      return;
    }
    const last = doneNodes[doneNodes.length - 1]!;
    onSendToChat(
      `请结合刚刚在节点编排「${activeWf.name}」中产出的结果继续推进：\n\n### [${last.name}]\n${last.output.slice(0, 3000)}`,
    );
    toast.success("已将编排产出发送至当前主对话");
  };

  const hasAnyDone = Object.values(liveResults).some((r) => r.status === "done");

  return (
    <div className="flex h-full flex-col bg-white">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-zinc-200/80 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Workflow className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
          <div className="min-w-0 flex-1">
            <Dropdown
              value={selectedWfId}
              searchable={workflows.length > 6}
              onChange={(wfId) => {
                setSelectedWfId(wfId);
                resetLive();
              }}
              maxWidthClass="max-w-[200px]"
              triggerClassName="rounded-lg border-zinc-200 bg-zinc-50 px-2 py-1 text-[11.5px] font-medium text-zinc-800 hover:bg-zinc-100"
              menuClassName="w-[300px]"
              options={workflows.map((w) => ({
                value: w.id,
                label: w.name,
                description: w.description?.slice(0, 50),
              }))}
            />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            title="刷新模板列表"
            onClick={() => void loadWorkflows()}
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onOpenFullStudio}
            className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            <span>全屏画布</span>
            <ExternalLink className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Dify Chatflow Mode Toggle + Session Variables Bar */}
      {sessionId && activeWf && (
        <div className="border-b border-zinc-100 bg-zinc-50/70 px-3 py-2 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                if (isBoundToThis) {
                  setBoundWorkflow(sessionId, null);
                  toast.info("已解除当前会话的 Chatflow 绑定");
                } else {
                  setBoundWorkflow(sessionId, activeWf.id);
                  toast.success(`已绑定「${activeWf.name}」：主对话发消息将自动走此编排`);
                }
              }}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium cursor-pointer ${
                isBoundToThis
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                  : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100"
              }`}
            >
              {isBoundToThis ? <Link2Off className="h-3 w-3" /> : <Link2 className="h-3 w-3" />}
              <span>{isBoundToThis ? "已绑定当前会话（Chatflow 中）" : "绑定当前会话（Chatflow）"}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowVars((v) => !v)}
              className="rounded-md px-1.5 py-0.5 text-[10.5px] text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 cursor-pointer"
            >
              会话变量 ({Object.keys(sessionVars).length})
            </button>
          </div>

          {showVars && (
            <div className="space-y-1.5 rounded-lg border border-zinc-200 bg-white p-2">
              {Object.entries(sessionVars).map(([k, v]) => (
                <div key={k} className="flex items-center gap-1 text-[11px]">
                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-700">
                    {k}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-zinc-700">{v}</span>
                  <button
                    type="button"
                    onClick={() => deleteSessionVar(sessionId, k)}
                    className="rounded p-0.5 text-zinc-400 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={newVarKey}
                  onChange={(e) => setNewVarKey(e.target.value.replace(/[^a-zA-Z0-9_-]/g, ""))}
                  placeholder="键 (如 scope)"
                  className="w-24 rounded border border-zinc-200 px-1.5 py-0.5 font-mono text-[10.5px] outline-none"
                />
                <input
                  type="text"
                  value={newVarVal}
                  onChange={(e) => setNewVarVal(e.target.value)}
                  placeholder="值"
                  className="min-w-0 flex-1 rounded border border-zinc-200 px-1.5 py-0.5 text-[10.5px] outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newVarKey.trim()) return;
                    setSessionVar(sessionId, newVarKey.trim(), newVarVal.trim());
                    setNewVarKey("");
                    setNewVarVal("");
                  }}
                  className="rounded border border-zinc-200 bg-zinc-50 p-1 text-zinc-600 hover:bg-zinc-100 cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Inline Human Approval Box */}
      {pendingApproval && (
        <div className="border-b border-amber-200 bg-amber-50/70 p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-amber-900">
            <ShieldCheck className="h-3.5 w-3.5 text-amber-600" />
            <span>等待人工审批：{pendingApproval.name}</span>
          </div>
          <p className="text-[11px] text-amber-800">{pendingApproval.prompt}</p>
          <input
            type="text"
            value={approvalNote}
            onChange={(e) => setApprovalNote(e.target.value)}
            placeholder="可选批注..."
            className="w-full rounded-md border border-amber-200 bg-white px-2 py-1 text-[11px] outline-none"
          />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleResolveApproval(true)}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-md bg-emerald-600 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
            >
              <Check className="h-3 w-3" />
              <span>通过继续</span>
            </button>
            <button
              type="button"
              onClick={() => void handleResolveApproval(false)}
              className="flex-1 rounded-md border border-rose-200 bg-rose-50 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
            >
              驳回中止
            </button>
          </div>
        </div>
      )}

      {/* Vertical Compact Node Timeline */}
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {!activeWf ? (
          <div className="py-10 text-center text-[12px] text-zinc-400">暂无编排模板</div>
        ) : (
          activeWf.nodes.map((node, idx) => {
            const st: WorkflowLiveNodeState = liveStates[node.id] ?? liveResults[node.id]?.status ?? "idle";
            const res = liveResults[node.id];
            const isExpanded = expandedNodeId === node.id;
            return (
              <div
                key={node.id}
                className={`rounded-xl border p-2.5 transition-colors ${
                  st === "running"
                    ? "border-blue-400 bg-blue-50/40"
                    : st === "waiting_approval"
                      ? "border-amber-400 bg-amber-50/40"
                      : st === "done"
                        ? "border-emerald-200 bg-white"
                        : st === "error"
                          ? "border-rose-200 bg-rose-50/30"
                          : "border-zinc-200/80 bg-zinc-50/40"
                }`}
              >
                <div
                  onClick={() => setExpandedNodeId(isExpanded ? null : node.id)}
                  className="flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-mono text-[10px] text-zinc-400">{idx + 1}.</span>
                    <div className="min-w-0">
                      <div className="truncate text-[12px] font-semibold text-zinc-900">{node.name}</div>
                      <div className="truncate text-[10.5px] text-zinc-500">
                        {node.kind && node.kind !== "agent" ? node.kind : node.agent}
                        {node.model ? ` · ${node.model}` : ""}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {res && (
                      <span className="font-mono text-[10px] text-zinc-400">
                        {(res.durationMs / 1000).toFixed(1)}s
                      </span>
                    )}
                    {st === "running" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                    ) : st === "waiting_approval" ? (
                      <ShieldAlert className="h-3.5 w-3.5 animate-pulse text-amber-600" />
                    ) : st === "done" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    ) : st === "error" ? (
                      <XCircle className="h-3.5 w-3.5 text-rose-600" />
                    ) : st === "skipped" ? (
                      <SkipForward className="h-3.5 w-3.5 text-zinc-400" />
                    ) : (
                      <Circle className="h-3 w-3 text-zinc-300" />
                    )}
                  </div>
                </div>

                {st === "running" && ((liveProgressLogs[node.id]?.length ?? 0) > 0 || liveProgress[node.id]) && (
                  <div className="mt-1.5 space-y-0.5 rounded-lg bg-blue-100/60 px-2 py-1 font-mono text-[10px] text-blue-800">
                    {(liveProgressLogs[node.id]?.length
                      ? liveProgressLogs[node.id]!.slice(-5)
                      : [liveProgress[node.id]!]
                    ).map((ln, i) => (
                      <div key={i} className="truncate">
                        › {ln}
                      </div>
                    ))}
                  </div>
                )}

                {isExpanded && res && (
                  <div className="mt-2 space-y-1.5 border-t border-zinc-100 pt-2">
                    {res.progressLogs && res.progressLogs.length > 0 && (
                      <div className="max-h-28 space-y-0.5 overflow-y-auto rounded-lg bg-indigo-50/50 p-2 font-mono text-[10px] text-indigo-900/80">
                        {res.progressLogs.map((ln, i) => (
                          <div key={i} className="truncate">
                            • {ln}
                          </div>
                        ))}
                      </div>
                    )}
                    <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-2 font-mono text-[10.5px] text-zinc-700">
                      {res.error || res.output || "(无输出)"}
                    </pre>
                    {res.status === "done" && res.output && (
                      <button
                        type="button"
                        onClick={() => {
                          onSendToChat(`请基于节点「${node.name}」的产出继续处理：\n\n${res.output.slice(0, 2500)}`);
                          toast.success(`已将「${node.name}」产出发送至主对话`);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                      >
                        <Send className="h-2.5 w-2.5" />
                        <span>引用此产出到主对话</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Bottom Chat-Linked Runner Bar */}
      <div className="space-y-2 border-t border-zinc-200/80 bg-zinc-50/70 p-3">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            onKeyDown={(e) => {
              if (isPlainEnter(e)) {
                e.preventDefault();
                void handleRun();
              }
            }}
            placeholder={sessionGoalHint ? `留空则沿用当前对话：${sessionGoalHint.slice(0, 22)}...` : "输入编排目标..."}
            className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11.5px] outline-none focus:border-indigo-400"
          />
          {running ? (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-rose-700 cursor-pointer"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>停止</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleRun()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>运行</span>
            </button>
          )}
        </div>
        {hasAnyDone && (
          <button
            type="button"
            onClick={handleSendAllToChat}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 py-1.5 text-[11.5px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
          >
            <Send className="h-3 w-3" />
            <span>将最终编排结果发回当前对话</span>
          </button>
        )}
      </div>
    </div>
  );
};
