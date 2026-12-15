import { useCallback, useRef } from "react";
import type { Edge } from "@xyflow/react";
import {
  buildResultRecord,
  createSpatialRunId,
  evaluateConvergence,
  findAutoTriggerTargets,
  formatVersionedUpstreamContext,
  markDownstreamStale,
} from "./spatialConvergence";
import type { SpatialResultRecord, SpatialWindowState } from "./types";

interface UseSpatialRunnerParams {
  windowsRef: React.MutableRefObject<SpatialWindowState[]>;
  edgesRef: React.MutableRefObject<Edge[]>;
  setWindows: React.Dispatch<React.SetStateAction<SpatialWindowState[]>>;
  onWarning: (message: string | null) => void;
}

export function useSpatialRunner({ windowsRef, edgesRef, setWindows, onWarning }: UseSpatialRunnerParams) {
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const inFlightSignaturesRef = useRef<Map<string, string>>(new Map());

  const cancelRunInWindow = useCallback(
    (id: string) => {
      const ctrl = abortControllersRef.current.get(id);
      if (ctrl) {
        ctrl.abort();
        abortControllersRef.current.delete(id);
      }
      setWindows((prev) => {
        const next = prev.map((w) => {
          if (w.id !== id || w.status !== "running") return w;
          const runId = w.currentRunId || createSpatialRunId(id, w.attemptCount ?? 1);
          const attempt = w.attemptCount ?? 1;
          const cancelledRec = buildResultRecord({
            window: w,
            runId,
            attempt,
            status: "cancelled",
            output: "已手动取消执行",
          });
          return {
            ...w,
            status: "cancelled" as const,
            lastResult: cancelledRec,
            errorText: "已取消执行",
            messages: [
              ...w.messages,
              { id: `m_${Date.now()}_c`, role: "system" as const, content: "已手动取消本次执行。", at: Date.now() },
            ],
          };
        });
        windowsRef.current = next;
        return next;
      });
    },
    [setWindows, windowsRef],
  );

  const runPromptInWindow = useCallback(
    async (
      id: string,
      prompt: string,
      opts?: {
        explicitUpstream?: string;
        consumedInputs?: SpatialResultRecord[];
        convergenceSignature?: string;
        bypassConvergenceGuard?: boolean;
      },
    ) => {
      const target = windowsRef.current.find((w) => w.id === id);
      if (!target || target.status === "running") return;

      let upstreamContext = opts?.explicitUpstream;
      let consumedInputs = opts?.consumedInputs;
      let convergenceSignature = opts?.convergenceSignature;

      if (upstreamContext === undefined) {
        const ev = evaluateConvergence({
          targetId: id,
          windows: windowsRef.current,
          edges: edgesRef.current,
          mode: "manual",
        });
        if (!opts?.bypassConvergenceGuard && ev.hasDependencyEdges && !ev.ready && !ev.alreadyTriggered) {
          onWarning(`「${target.title}」暂不可执行：${ev.reason}`);
          return;
        }
        consumedInputs = ev.consumedInputs;
        convergenceSignature = ev.signature || undefined;
        upstreamContext = formatVersionedUpstreamContext(ev.consumedInputs, ev.noteUpstreams);
      }

      const attempt = (target.attemptCount ?? 0) + 1;
      const runId = createSpatialRunId(id, attempt);
      const userMsg = { id: `m_${Date.now()}_u`, role: "user" as const, content: prompt, at: Date.now() };
      const staleNotice = `上游「${target.title}」已开始新轮次（attempt #${attempt}），当前结果已过期`;

      onWarning(null);
      setWindows((prev) => {
        const updated = prev.map((w) =>
          w.id === id
            ? {
                ...w,
                status: "running" as const,
                currentRunId: runId,
                attemptCount: attempt,
                stale: false,
                staleReason: undefined,
                consumedInputs: consumedInputs ?? w.consumedInputs,
                lastTriggeredSignature: convergenceSignature ?? w.lastTriggeredSignature,
                errorText: undefined,
                stuckReason: undefined,
                messages: [...w.messages, userMsg],
              }
            : w,
        );
        const withStale = markDownstreamStale(updated, edgesRef.current, id, staleNotice);
        windowsRef.current = withStale;
        return withStale;
      });

      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);

      try {
        const res = await fetch("/api/spatial/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            windowId: id,
            agent: target.agent,
            prompt,
            runId,
            attempt,
            upstreamContext,
            isolateWorktree: target.isolateWorktree,
            worktreePath: target.worktreePath,
            worktreeBranch: target.worktreeBranch,
          }),
        });
        const json = await res.json();
        abortControllersRef.current.delete(id);

        if (!res.ok || !json.ok) {
          const errMsg = json.error || `执行失败 (HTTP ${res.status})`;
          setWindows((prev) => {
            const next = prev.map((w) => {
              if (w.id !== id) return w;
              const rec = buildResultRecord({ window: w, runId, attempt, status: "error", output: errMsg });
              return {
                ...w,
                status: "error" as const,
                errorText: errMsg,
                lastResult: rec,
                worktreePath: json.worktreePath ?? w.worktreePath,
                worktreeBranch: json.worktreeBranch ?? w.worktreeBranch,
                messages: [...w.messages, { id: `m_${Date.now()}_e`, role: "system" as const, content: errMsg, at: Date.now() }],
              };
            });
            windowsRef.current = next;
            return next;
          });
          return;
        }

        const output = String(json.output ?? "").trim() || "(无文本输出)";
        if (typeof json.worktreeFallbackNotice === "string" && json.worktreeFallbackNotice.trim()) {
          onWarning?.(json.worktreeFallbackNotice.trim());
        }
        const nextStatus = json.contractOutcome === "stuck" ? ("stuck" as const) : ("done" as const);
        let nextSnapshot: SpatialWindowState[] = windowsRef.current;

        setWindows((prev) => {
          const next = prev.map((w) => {
            if (w.id !== id) return w;
            const rec = buildResultRecord({ window: w, runId, attempt, status: nextStatus, output });
            return {
              ...w,
              status: nextStatus,
              stuckReason: json.stuckReason,
              lastOutput: output,
              lastResult: rec,
              stale: false,
              staleReason: undefined,
              worktreePath: json.worktreePath ?? w.worktreePath,
              worktreeBranch: json.worktreeBranch ?? w.worktreeBranch,
              changedFilesCount: typeof json.changedFilesCount === "number" ? json.changedFilesCount : w.changedFilesCount,
              lastUsage: json.usage ?? w.lastUsage,
              lastCostUsd: typeof json.costUsd === "number" ? json.costUsd : w.lastCostUsd,
              lastTtftMs: typeof json.ttftMs === "number" ? json.ttftMs : w.lastTtftMs,
              messages: [
                ...w.messages,
                { id: `m_${Date.now()}_a`, role: "assistant" as const, content: output, at: Date.now(), durationMs: json.durationMs },
              ],
            };
          });
          nextSnapshot = next;
          windowsRef.current = next;
          return next;
        });

        // Auto-trigger downstream dependency fan-in targets that just converged (deduplicated)
        if (nextStatus === "done") {
          const readyTargets = findAutoTriggerTargets({
            sourceId: id,
            windows: nextSnapshot,
            edges: edgesRef.current,
          });
          for (const { target: downstream, evaluation } of readyTargets) {
            if (inFlightSignaturesRef.current.get(downstream.id) === evaluation.signature) continue;
            inFlightSignaturesRef.current.set(downstream.id, evaluation.signature);
            const autoPrompt =
              downstream.autoRunPrompt?.trim() ||
              `上游依赖已按 ${evaluation.policy} 策略完成汇合，请基于本轮上游产出继续推进并完成你的部分。`;
            const ctx = formatVersionedUpstreamContext(evaluation.consumedInputs, evaluation.noteUpstreams);
            void runPromptInWindow(downstream.id, autoPrompt, {
              explicitUpstream: ctx,
              consumedInputs: evaluation.consumedInputs,
              convergenceSignature: evaluation.signature,
              bypassConvergenceGuard: true,
            });
          }
        }
      } catch (err) {
        abortControllersRef.current.delete(id);
        if ((err as Error)?.name === "AbortError") return;
        const errMsg = (err as Error).message || "网络请求失败";
        setWindows((prev) => {
          const next = prev.map((w) => {
            if (w.id !== id) return w;
            const rec = buildResultRecord({ window: w, runId, attempt, status: "error", output: errMsg });
            return {
              ...w,
              status: "error" as const,
              errorText: errMsg,
              lastResult: rec,
              messages: [...w.messages, { id: `m_${Date.now()}_e`, role: "system" as const, content: errMsg, at: Date.now() }],
            };
          });
          windowsRef.current = next;
          return next;
        });
      }
    },
    [edgesRef, onWarning, setWindows, windowsRef],
  );

  return { runPromptInWindow, cancelRunInWindow };
}
