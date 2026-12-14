import { useCallback, type MutableRefObject } from "react";
import type { Edge } from "@xyflow/react";
import { evaluateConvergence, formatVersionedUpstreamContext } from "./spatialConvergence";
import { findCanvasEntryRunTargets, findNoteDispatchTargets } from "./spatialSceneOps";
import type { SpatialResultRecord, SpatialWindowState } from "./types";

export function useSpatialDispatch(opts: {
  windowsRef: MutableRefObject<SpatialWindowState[]>;
  edgesRef: MutableRefObject<Edge[]>;
  runPromptInWindow: (
    id: string,
    prompt: string,
    runOpts?: {
      explicitUpstream?: string;
      consumedInputs?: SpatialResultRecord[];
      convergenceSignature?: string;
      bypassConvergenceGuard?: boolean;
    },
  ) => Promise<void>;
  cancelRunInWindow: (id: string) => void;
  onWarning: (msg: string) => void;
}) {
  const { windowsRef, edgesRef, runPromptInWindow, cancelRunInWindow, onWarning } = opts;

  const handleHandoffToDownstream = useCallback(
    (sourceId: string) => {
      const source = windowsRef.current.find((w) => w.id === sourceId);
      if (!source) return;
      if (source.kind === "note") {
        const noteText = (source.noteContent ?? source.lastOutput ?? "").trim();
        if (!noteText) {
          onWarning("请先在便签中输入需求内容，再点击派发给下游。");
          return;
        }
        const dispatches = findNoteDispatchTargets(sourceId, windowsRef.current, edgesRef.current);
        if (dispatches.length === 0) {
          onWarning("没有可启动的下游 Agent 窗口（可能正在运行或尚未连线）。");
          return;
        }
        for (const item of dispatches) {
          void runPromptInWindow(item.windowId, item.prompt, {
            explicitUpstream: `### 共享需求便签「${source.title}」\n${noteText}`,
            bypassConvergenceGuard: true,
          });
        }
        return;
      }
      if (!source.lastOutput) return;
      const targets = edgesRef.current.filter((e) => e.source === sourceId).map((e) => e.target);
      for (const tid of targets) {
        const ev = evaluateConvergence({
          targetId: tid,
          windows: windowsRef.current,
          edges: edgesRef.current,
          mode: "manual",
        });
        if (ev.hasDependencyEdges && !ev.ready && !ev.alreadyTriggered) {
          const targetWin = windowsRef.current.find((w) => w.id === tid);
          onWarning(`「${targetWin?.title || tid}」未满足 ${ev.policy} 汇合条件：${ev.reason}`);
          continue;
        }
        const ctx =
          ev.consumedInputs.length > 0 || ev.noteUpstreams.length > 0
            ? formatVersionedUpstreamContext(ev.consumedInputs, ev.noteUpstreams)
            : `### 上游窗口「${source.title}」(${source.agent})\n${source.lastOutput}`;
        void runPromptInWindow(tid, `请承接上游窗口「${source.title}」的产出继续推进并完成你的部分。`, {
          explicitUpstream: ctx,
          consumedInputs: ev.consumedInputs,
          convergenceSignature: ev.signature || undefined,
          bypassConvergenceGuard: true,
        });
      }
    },
    [windowsRef, edgesRef, runPromptInWindow, onWarning],
  );

  const handleRunCanvas = useCallback(() => {
    const entries = findCanvasEntryRunTargets(windowsRef.current, edgesRef.current);
    if (entries.length === 0) {
      onWarning("当前画布没有可启动的入口 Agent 窗口（请先添加 Agent 窗口或套用模板）。");
      return;
    }
    for (const item of entries) {
      void runPromptInWindow(item.windowId, item.prompt, { bypassConvergenceGuard: true });
    }
  }, [windowsRef, edgesRef, runPromptInWindow, onWarning]);

  const handleStopAll = useCallback(() => {
    for (const w of windowsRef.current) {
      if (w.status === "running") cancelRunInWindow(w.id);
    }
  }, [windowsRef, cancelRunInWindow]);

  return { handleHandoffToDownstream, handleRunCanvas, handleStopAll };
}
