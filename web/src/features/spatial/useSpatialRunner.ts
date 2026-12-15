import { useCallback, useLayoutEffect, useRef } from "react";
import type { Edge } from "@xyflow/react";
import {
  buildResultRecord,
  createSpatialRunId,
  evaluateConvergence,
  findAutoTriggerTargets,
  formatVersionedUpstreamContext,
  markDownstreamStale,
} from "./spatialConvergence";
import { acceptanceIssue } from './spatialSceneOps';
import type { SpatialResultRecord, SpatialWindowState } from "./types";

function rejection(rule: SpatialWindowState['acceptance'], output: string): string | undefined {
  if (!rule) return;
  if (rule.mode === 'exact') return output === rule.value.trim() ? undefined : '回复与期望文本不符，请重新核对输入、单位和计算过程。';
  const fields = rule.value.split(',').map(s => s.trim()).filter(Boolean);
  try {
    const parsed = JSON.parse(output);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && fields.every(k => Object.hasOwn(parsed, k))) return;
  } catch { /* Report the same requirement for malformed and incomplete objects. */ }
  return `请仅返回合法 JSON 对象${fields.length ? `，必须包含字段：${fields.join(', ')}` : ''}。`;
}

interface UseSpatialRunnerParams {
  workspaceRoot: string;
  windowsRef: React.MutableRefObject<SpatialWindowState[]>;
  edgesRef: React.MutableRefObject<Edge[]>;
  setWindows: React.Dispatch<React.SetStateAction<SpatialWindowState[]>>;
  onWarning: (message: string | null) => void;
}

export interface SpatialRunOptions {
  explicitUpstream?: string;
  consumedInputs?: SpatialResultRecord[];
  convergenceSignature?: string;
  bypassConvergenceGuard?: boolean;
  round?: { runIds: Record<string, string>; started: Set<string> };
}

export function useSpatialRunner({ workspaceRoot, windowsRef, edgesRef, setWindows, onWarning }: UseSpatialRunnerParams) {
  const controllers = useRef(new Map<string, AbortController>());
  useLayoutEffect(() => () => {
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
  }, [workspaceRoot]);

  // Subscribe to real-time SSE tool-call & thinking progress for running spatial windows
  useLayoutEffect(() => {
    const onProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<{ windowId?: string; runId?: string; line?: string }>).detail;
      if (!detail?.windowId || !detail?.line) return;
      setWindows((prev) =>
        prev.map((w) => {
          if (w.id !== detail.windowId || w.status !== "running") return w;
          if (detail.runId && w.currentRunId && detail.runId !== w.currentRunId && detail.runId !== `${w.currentRunId}_repair`) {
            return w;
          }
          const nextLogs = [...(w.liveToolLogs ?? []), detail.line!].slice(-40);
          return { ...w, liveToolLogs: nextLogs };
        }),
      );
    };
    const onStream = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          windowId?: string;
          runId?: string;
          event?:
            | { kind: "text_delta"; delta: string }
            | { kind: "reasoning_delta"; delta: string }
            | { kind: "tool_start"; step: NonNullable<SpatialWindowState["liveToolSteps"]>[number] }
            | { kind: "tool_end"; step: NonNullable<SpatialWindowState["liveToolSteps"]>[number] };
        }>
      ).detail;
      if (!detail?.windowId || !detail.event) return;
      const e = detail.event;
      setWindows((prev) =>
        prev.map((w) => {
          if (w.id !== detail.windowId || w.status !== "running") return w;
          if (detail.runId && w.currentRunId && detail.runId !== w.currentRunId && detail.runId !== `${w.currentRunId}_repair`) {
            return w;
          }
          if (e.kind === "text_delta") {
            return { ...w, liveStreamingText: (w.liveStreamingText ?? "") + e.delta };
          }
          if (e.kind === "reasoning_delta") {
            return { ...w, liveReasoning: (w.liveReasoning ?? "") + e.delta };
          }
          if (e.kind === "tool_start") {
            return { ...w, liveToolSteps: [...(w.liveToolSteps ?? []), e.step].slice(-30) };
          }
          if (e.kind === "tool_end") {
            const list = [...(w.liveToolSteps ?? [])];
            const idx = list.findIndex((s) => s.callId === e.step.callId);
            if (idx >= 0) list[idx] = e.step;
            else list.push(e.step);
            return { ...w, liveToolSteps: list.slice(-30) };
          }
          return w;
        }),
      );
    };
    window.addEventListener("dc-spatial-progress", onProgress);
    window.addEventListener("dc-spatial-stream", onStream);
    return () => {
      window.removeEventListener("dc-spatial-progress", onProgress);
      window.removeEventListener("dc-spatial-stream", onStream);
    };
  }, [setWindows]);

  // React may defer or replay state updaters. Publish the scheduling snapshot synchronously
  // and rebase the same pure patch if React has additional queued edits.
  const updateWindows = useCallback((patch: (prev: SpatialWindowState[]) => SpatialWindowState[]) => {
    const base = windowsRef.current;
    const next = patch(base);
    windowsRef.current = next;
    setWindows(prev => prev === base ? next : patch(prev));
    return next;
  }, [windowsRef, setWindows]);

  const cancelRunInWindow = useCallback((id: string) => {
    controllers.current.get(id)?.abort();
    controllers.current.delete(id);
    const target = windowsRef.current.find(w => w.id === id);
    if (target?.status !== "running") return;
    const attempt = target.attemptCount ?? 1;
    const runId = target.currentRunId || createSpatialRunId(id, attempt);
    const at = Date.now();
    updateWindows(prev => prev.map(w => {
      if (w.id !== id || w.status !== "running" || w.currentRunId !== target.currentRunId) return w;
      return {
        ...w,
        status: "cancelled",
        lastResult: buildResultRecord({ window: w, runId, attempt, status: "cancelled", output: "已手动取消执行", producedAt: at }),
        errorText: "已取消执行",
        messages: [...w.messages, { id: `m_${at}_c`, role: "system", content: "已手动取消本次执行。", at }],
      };
    }));
  }, [updateWindows, windowsRef]);

  const runPromptInWindow = useCallback(async (id: string, prompt: string, opts?: SpatialRunOptions) => {
    const target = windowsRef.current.find(w => w.id === id);
    if (!target || target.kind !== "agent" || target.status === "running" || controllers.current.has(id)) return;
    const invalid = acceptanceIssue(target);
    if (invalid) return onWarning(invalid);
    const round = opts?.round;
    if (round && (!Object.hasOwn(round.runIds, id) || round.started.has(id))) return;

    let upstreamContext = opts?.explicitUpstream;
    let consumedInputs = opts?.consumedInputs;
    let convergenceSignature = opts?.convergenceSignature;
    if (upstreamContext === undefined) {
      const ev = evaluateConvergence({ targetId: id, windows: windowsRef.current, edges: edgesRef.current, mode: "manual" });
      if (!opts?.bypassConvergenceGuard && ev.hasDependencyEdges && !ev.ready && !ev.alreadyTriggered) {
        onWarning(`「${target.title}」暂不可执行：${ev.reason}`);
        return;
      }
      consumedInputs = ev.consumedInputs;
      convergenceSignature = ev.signature || undefined;
      upstreamContext = formatVersionedUpstreamContext(ev.consumedInputs, ev.noteUpstreams);
    }

    const attempt = (target.attemptCount ?? 0) + 1;
    const runId = round?.runIds[id] ?? createSpatialRunId(id, attempt);
    const controller = new AbortController();
    controllers.current.set(id, controller);
    round?.started.add(id);
    const isCurrent = (w: SpatialWindowState) => w.id === id && w.currentRunId === runId && w.status === "running";
    const active = () => controllers.current.get(id) === controller && !controller.signal.aborted && windowsRef.current.some(isCurrent);
    const userMsg = { id: `m_${Date.now()}_u`, role: "user" as const, content: prompt, at: Date.now() };
    const startEdges = edgesRef.current;
    onWarning(null);
    updateWindows(prev => {
      const updated = prev.map(w => w.id !== id ? w : {
        ...w,
        status: "running" as const,
        currentRunId: runId,
        attemptCount: attempt,
        stale: false,
        staleReason: undefined,
        consumedInputs: consumedInputs ?? w.consumedInputs,
        lastTriggeredSignature: convergenceSignature,
        errorText: undefined,
        stuckReason: undefined,
        liveToolLogs: ["正在启动 Agent 与独立工作副本..."],
        liveToolSteps: [],
        liveStreamingText: "",
        liveReasoning: "",
        messages: [...w.messages, userMsg],
      });
      // Roots already invalidated the entire graph. A slower branch must not
      // invalidate a completed ANY join when its intermediate nodes start.
      if (round && convergenceSignature) return updated;
      return markDownstreamStale(updated, startEdges, id, `上游「${target.title}」已开始新轮次（attempt #${attempt}），当前结果已过期`);
    });

    const fail = (message: string, info?: { worktreePath?: string; worktreeBranch?: string }) => {
      const at = Date.now();
      updateWindows(prev => prev.map(w => !isCurrent(w) ? w : {
        ...w,
        status: "error",
        errorText: message,
        lastResult: buildResultRecord({ window: w, runId, attempt, status: "error", output: message, producedAt: at }),
        worktreePath: info?.worktreePath ?? w.worktreePath,
        worktreeBranch: info?.worktreeBranch ?? w.worktreeBranch,
        liveToolLogs: undefined,
        liveToolSteps: undefined,
        liveStreamingText: undefined,
        liveReasoning: undefined,
        messages: [...w.messages, { id: `m_${at}_e`, role: "system", content: message, at }],
      }));
    };
    try {
      const request = async (instruction: string, correction = false) => {
        const res = await fetch("/api/spatial/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            workspaceRoot, windowId: id, agent: target.agent, prompt: instruction, runId: correction ? `${runId}_repair` : runId, attempt, upstreamContext,
            isolateWorktree: target.isolateWorktree, worktreePath: target.worktreePath, worktreeBranch: target.worktreeBranch,
          }),
        });
        const data = await res.json();
        if (!active()) return;
        if (!res.ok || !data.ok) {
          fail(data.error || `执行失败 (HTTP ${res.status})`, data);
          return;
        }
        return data;
      };
      let json = await request(prompt);
      if (!json || !active()) return;
      const check = () => json.contractOutcome === 'stuck' ? undefined : rejection(target.acceptance, String(json.output ?? '').trim());
      let reason = check();
      if (reason && target.acceptance?.retry === true) {
        const at = Date.now();
        const content = `验收失败，正在重试（1/1）：${reason}\n首次回复：${String(json.output ?? '').slice(0, 1000)}`;
        const { worktreePath, worktreeBranch } = json;
        updateWindows(prev => prev.map(w => !isCurrent(w) ? w : {
          ...w, worktreePath: worktreePath ?? w.worktreePath, worktreeBranch: worktreeBranch ?? w.worktreeBranch,
          messages: [...w.messages, { id: `m_${at}_repair`, role: 'system', content, at }],
        }));
        json = await request(`${prompt}\n\n上一次验收失败：${reason}请检查已有成果，只修正错误，不重复已完成的操作。`, true);
        if (!json || !active()) return;
        reason = check();
      }
      if (reason) {
        fail(`输出验收失败：${reason}\n实际回复：${String(json.output ?? '').slice(0, 1000)}`, json);
        return;
      }
      const output = String(json.output ?? "").trim() || "(无文本输出)";
      const status = json.contractOutcome === "stuck" ? "stuck" : "done";
      const at = Date.now();
      const snapshot = updateWindows(prev => prev.map(w => !isCurrent(w) ? w : {
        ...w,
        status,
        stuckReason: json.stuckReason,
        lastOutput: output,
        lastResult: buildResultRecord({ window: w, runId, attempt, status, output, producedAt: at }),
        stale: false,
        staleReason: undefined,
        worktreePath: json.worktreePath ?? w.worktreePath,
        worktreeBranch: json.worktreeBranch ?? w.worktreeBranch,
        changedFilesCount: typeof json.changedFilesCount === "number" ? json.changedFilesCount : w.changedFilesCount,
        lastUsage: json.usage ?? w.lastUsage,
        lastCostUsd: typeof json.costUsd === "number" ? json.costUsd : w.lastCostUsd,
        lastTtftMs: typeof json.ttftMs === "number" ? json.ttftMs : w.lastTtftMs,
        liveToolLogs: undefined,
        liveToolSteps: undefined,
        liveStreamingText: undefined,
        liveReasoning: undefined,
        messages: [
          ...w.messages,
          {
            id: `m_${at}_a`,
            role: "assistant",
            content: output,
            at,
            durationMs: json.durationMs,
            toolLogs: Array.isArray(json.toolLogs) && json.toolLogs.length > 0 ? json.toolLogs : w.liveToolLogs,
            toolSteps: Array.isArray(json.toolSteps) && json.toolSteps.length > 0 ? json.toolSteps : w.liveToolSteps,
            reasoning: typeof json.reasoning === "string" && json.reasoning ? json.reasoning : w.liveReasoning || undefined,
          },
        ],
      }));
      if (status !== "done") return;
      const ready = findAutoTriggerTargets({
        sourceId: id, windows: snapshot, edges: edgesRef.current, expectedRoundRunIds: round?.runIds,
      });
      for (const { target: downstream, evaluation } of ready) {
        const autoPrompt = downstream.autoRunPrompt?.trim() ||
          `上游依赖已按 ${evaluation.policy} 策略完成汇合，请基于本轮上游产出继续推进并完成你的部分。`;
        void runPromptInWindow(downstream.id, autoPrompt, {
          explicitUpstream: formatVersionedUpstreamContext(evaluation.consumedInputs, evaluation.noteUpstreams),
          consumedInputs: evaluation.consumedInputs,
          convergenceSignature: evaluation.signature,
          round,
        });
      }
    } catch (err) {
      if (active()) fail((err as Error)?.message || "网络请求失败");
    } finally {
      if (controllers.current.get(id) === controller) controllers.current.delete(id);
    }
  }, [workspaceRoot, windowsRef, edgesRef, onWarning, updateWindows]);

  return { runPromptInWindow, cancelRunInWindow };
}
