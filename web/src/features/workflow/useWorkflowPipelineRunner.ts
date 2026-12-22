import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { toast } from "sonner";
import {
  confirmResume,
  type AcpNodeRunResult,
  type AcpPipelineRunReport,
  type AcpWorkflowDefinition,
  type LiveNodeState,
  type PendingApprovalState,
} from "./index";

export function useWorkflowPipelineRunner(params: {
  draft: AcpWorkflowDefinition;
  goal: string;
  setGoal: React.Dispatch<React.SetStateAction<string>>;
  formInputs: Record<string, string>;
  setFormInputs: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  attachedFiles: string[];
  pinnedOutputs: Record<string, string>;
  pinnedStructuredOutputs: Record<string, Record<string, unknown>>;
  mockUpstream: string;
  setSelectedNodeId: React.Dispatch<React.SetStateAction<string | null>>;
  setInspectorTab: React.Dispatch<React.SetStateAction<"settings" | "last_run">>;
  setPreviewOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setHistoryOpen: React.Dispatch<React.SetStateAction<boolean>>;
  loadRunHistory: () => Promise<void>;
}) {
  const {
    draft, goal, setGoal, formInputs, setFormInputs, attachedFiles, pinnedOutputs,
    pinnedStructuredOutputs, mockUpstream, setSelectedNodeId, setInspectorTab,
    setPreviewOpen, setHistoryOpen, loadRunHistory,
  } = params;

  const [running, setRunning] = useState(false);
  const [testingNodeId, setTestingNodeId] = useState<string | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [liveStates, setLiveStates] = useState<Record<string, LiveNodeState>>({});
  const [liveProgress, setLiveProgress] = useState<Record<string, string>>({});
  const [liveProgressLogs, setLiveProgressLogs] = useState<Record<string, string[]>>({});
  const [liveResults, setLiveResults] = useState<Record<string, AcpNodeRunResult>>({});
  const [lastRunReport, setLastRunReport] = useState<AcpPipelineRunReport | null>(null);
  const [resultDrawerOpen, setResultDrawerOpen] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalState | null>(null);
  const [approvalNote, setApprovalNote] = useState("");
  const [resolvingApproval, setResolvingApproval] = useState(false);
  const runAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => { runAbortRef.current?.abort(); }, []);

  const resetRunVisuals = useCallback(() => {
    setLiveStates({});
    setLiveProgress({});
    setLiveProgressLogs({});
    setLiveResults({});
    setPendingApproval(null);
    setApprovalNote("");
  }, []);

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
        body: JSON.stringify({ name: file.name, mimeType: file.type || "application/octet-stream", dataBase64 }),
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

  const handleTestNode = useCallback(
    async (
      nodeId: string,
      overrides?: { mockUpstreamByNode?: Record<string, string>; mockStructuredByNode?: Record<string, Record<string, unknown>> },
    ) => {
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
            ...(overrides ?? {}),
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
    [draft.nodes, goal, formInputs, mockUpstream, testingNodeId, setSelectedNodeId, setInspectorTab],
  );

  const handleStopPipeline = useCallback(() => {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setRunning(false);
    setPendingApproval(null);
    toast.info("已中止流水线运行");
  }, []);

  const handleResolveApproval = useCallback(
    async (approved: boolean) => {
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
    },
    [pendingApproval, resolvingApproval, approvalNote],
  );

  const handleRunPipeline = async (
    overridePinned?: Record<string, string>,
    overrideParams?: {
      goal?: string;
      inputs?: Record<string, string>;
      resumeFromRunId?: string;
      rerunFromNodeId?: string;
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

    const effectivePinned = overridePinned ?? pinnedOutputs;
    const effectiveStructuredPinned = overrideParams?.pinnedStructuredOutputs ?? pinnedStructuredOutputs;

    try {
      const requestRun = (confirmRerun = false) =>
        fetch("/api/acp/pipeline/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            confirmRerun,
            resumeFromRunId: overrideParams?.resumeFromRunId,
            rerunFromNodeId: overrideParams?.rerunFromNodeId,
            workflowId: activeWf.id,
            workflowName: activeWf.name,
            goal: effectiveGoal,
            inputs: effectiveInputs,
            files: attachedFiles.length > 0 ? attachedFiles : undefined,
            pinnedOutputs: Object.keys(effectivePinned).length > 0 ? effectivePinned : undefined,
            pinnedStructuredOutputs:
              effectiveStructuredPinned && Object.keys(effectiveStructuredPinned).length > 0 ? effectiveStructuredPinned : undefined,
            nodes: activeWf.nodes,
          }),
          signal: ac.signal,
        });

      let res = await requestRun();
      if (res.status === 409 && overrideParams?.resumeFromRunId) {
        const confirmed = await confirmResume(res, ac.signal);
        if (!confirmed || ac.signal.aborted) return;
        res = await requestRun(true);
      }
      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => ({}));
        toast.error(errData.error || "流水线启动失败");
        return;
      }

      resetRunVisuals();
      setLastRunReport(null);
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
          const dataLine = block.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
          if (!dataLine) continue;
          try {
            const ev = JSON.parse(dataLine) as {
              type: string; runId?: string; nodeId?: string; name?: string; message?: string;
              prompt?: string; upstreamPreview?: string; result?: AcpNodeRunResult; report?: AcpPipelineRunReport; error?: string;
            };
            if (ev.type === "node_start" && ev.nodeId) {
              setLiveStates((prev) => ({ ...prev, [ev.nodeId!]: "running" }));
            } else if (ev.type === "node_progress" && ev.nodeId && ev.message) {
              const nid = ev.nodeId;
              const msg = ev.message;
              setLiveProgress((prev) => ({ ...prev, [nid]: msg }));
              setLiveProgressLogs((prev) => {
                const cur = prev[nid] ?? [];
                return { ...prev, [nid]: cur.length >= 40 ? [...cur.slice(-39), msg] : [...cur, msg] };
              });
            } else if (ev.type === "node_waiting_approval" && ev.runId && ev.nodeId) {
              setLiveStates((prev) => ({ ...prev, [ev.nodeId!]: "waiting_approval" }));
              setPendingApproval({ runId: ev.runId, nodeId: ev.nodeId, name: ev.name || ev.nodeId, prompt: ev.prompt || "", upstreamPreview: ev.upstreamPreview || "" });
            } else if ((ev.type === "node_done" || ev.type === "node_error" || ev.type === "node_skipped") && ev.result) {
              const r = ev.result;
              setLiveStates((prev) => ({ ...prev, [r.nodeId]: r.status }));
              setLiveResults((prev) => ({ ...prev, [r.nodeId]: r }));
              setLiveProgress((prev) => { const copy = { ...prev }; delete copy[r.nodeId]; return copy; });
            } else if (ev.type === "pipeline_done" && ev.report) {
              finalReport = ev.report;
            } else if (ev.type === "pipeline_error" && ev.error) {
              toast.error(ev.error);
            }
          } catch { /* ignore malformed SSE chunk */ }
        }
      }

      if (finalReport) {
        setLastRunReport(finalReport);
        if (overrideParams?.resumeFromRunId) toast.info(`本次续跑实际复用 ${finalReport.nodes.filter((n) => n.pinned).length} 个节点`);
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
      if ((err as Error).name !== "AbortError") toast.error(`运行失败：${(err as Error).message}`);
    } finally {
      if (runAbortRef.current === ac) runAbortRef.current = null;
      setRunning(false);
      setPendingApproval(null);
    }
  };

  const handleRunPipelineRef = useRef(handleRunPipeline);
  handleRunPipelineRef.current = handleRunPipeline;

  const handleResumeFromNode = useCallback(
    (startNodeId: string) => {
      if (!lastRunReport?.runId) {
        toast.error("请先选择可验证的历史运行报告，单步测试结果不能用于续跑。");
        return;
      }
      void handleRunPipelineRef.current({}, { resumeFromRunId: lastRunReport.runId, rerunFromNodeId: startNodeId });
    },
    [lastRunReport],
  );

  const handleReplayRun = useCallback(
    (rep: AcpPipelineRunReport, openReport = false) => {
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
      if (openReport) setResultDrawerOpen(true);
      else toast.success(`已回放历史运行（${rep.nodes.length} 节点），可点击节点查看产出、打开交付报告或从此续跑`);
    },
    [setGoal, setFormInputs, setHistoryOpen],
  );

  return {
    running, testingNodeId, uploadingFile, liveStates, liveProgress, liveProgressLogs, liveResults,
    lastRunReport, setLastRunReport, resultDrawerOpen, setResultDrawerOpen, pendingApproval,
    approvalNote, setApprovalNote, resolvingApproval, resetRunVisuals, uploadWorkflowFile,
    handleTestNode, handleStopPipeline, handleResolveApproval, handleRunPipeline, handleResumeFromNode, handleReplayRun,
  };
}
