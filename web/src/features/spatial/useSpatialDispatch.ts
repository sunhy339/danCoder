import { useCallback, type MutableRefObject } from "react";
import type { Edge } from "@xyflow/react";
import { createSpatialRunId, evaluateConvergence, formatVersionedUpstreamContext } from "./spatialConvergence";
import { preflightSpatialCanvas, findNoteDispatchTargets } from "./spatialSceneOps";
import type { SpatialWindowState } from "./types";
import type { SpatialRunOptions } from "./useSpatialRunner";

const LEGACY_NOTE_PREFIXES = [
  "在这里写下核心需求、接口约定或注意事项",
  "把需要解决的 Bug 现象、报错日志或性能瓶颈粘贴在这里",
];

function cleanNoteText(raw?: string): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  return LEGACY_NOTE_PREFIXES.some((p) => s.startsWith(p)) ? "" : s;
}

export function useSpatialDispatch(opts: {
  windowsRef: MutableRefObject<SpatialWindowState[]>;
  edgesRef: MutableRefObject<Edge[]>;
  validateAgents?: (windows: SpatialWindowState[]) => string | undefined;
  runPromptInWindow: (id: string, prompt: string, runOpts?: SpatialRunOptions) => Promise<void>;
  cancelRunInWindow: (id: string) => void;
  onWarning: (msg: string) => void;
}) {
  const { windowsRef, edgesRef, runPromptInWindow, cancelRunInWindow, onWarning } = opts;

  const handleHandoffToDownstream = useCallback(
    (sourceId: string) => {
      const source = windowsRef.current.find((w) => w.id === sourceId);
      if (!source) return;
      if (source.kind === "note") {
        const noteText = cleanNoteText(source.noteContent ?? source.lastOutput);
        if (!noteText) {
          onWarning("请先在便签中输入具体需求内容，再点击派发给下游。");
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
      if (!source.lastOutput || source.status !== 'done' || source.stale) return;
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

  const { validateAgents } = opts;
  const handleRunCanvas = useCallback(() => {
    const windows = windowsRef.current;
    const emptyConnectedNote = windows.find(
      (w) =>
        w.kind === "note" &&
        edgesRef.current.some((e) => e.source === w.id) &&
        !cleanNoteText(w.noteContent ?? w.lastOutput),
    );
    if (emptyConnectedNote) {
      onWarning(`请先在「${emptyConnectedNote.title}」便签中填写具体需求，再点击运行全图。`);
      return;
    }
    const { entries, issues } = preflightSpatialCanvas(windows, edgesRef.current);
    const warning = issues.map(issue => issue.message).join("；") || validateAgents?.(windows);
    if (warning) {
      onWarning(warning);
      return;
    }
    // Reserve even the not-yet-started intermediate nodes before any request can finish.
    const runIds = Object.fromEntries(windows.filter(w => w.kind === "agent").map(w =>
      [w.id, createSpatialRunId(w.id, (w.attemptCount ?? 0) + 1)]));
    const round = { runIds, started: new Set<string>() };
    for (const item of entries) {
      void runPromptInWindow(item.windowId, item.prompt, { round });
    }
  }, [windowsRef, edgesRef, runPromptInWindow, onWarning, validateAgents]);

  const handleStopAll = useCallback(() => {
    for (const w of windowsRef.current) {
      if (w.status === "running") cancelRunInWindow(w.id);
    }
  }, [windowsRef, cancelRunInWindow]);

  return { handleHandoffToDownstream, handleRunCanvas, handleStopAll };
}
