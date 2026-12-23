import { useEffect, useRef } from "react";
import type { AppState, ImageChip, TimelineItem } from "../../types";
import { chatStore, type QueuedSteerItem } from "../../stores/chatStore";
import { useWorkflowLiveStore } from "../../stores/workflowLiveStore";
import type { MainView } from "../../stores/uiStore";

export interface SendMessageOptions {
  agentTeam?: boolean;
  forceImmediate?: boolean;
  images?: Array<{ path: string; mimeType: string; dataUrl: string }>;
  acpEngine?: { agentId: string; model?: string; effort?: string };
}

export function useChatDispatch(params: {
  state: AppState | null;
  agentStatus: { state: string; step: number; sessionId?: string };
  queuedSteers: QueuedSteerItem[];
  activeView: MainView;
  input: string;
  images: ImageChip[];
  setInput: React.Dispatch<React.SetStateAction<string>>;
  setImages: React.Dispatch<React.SetStateAction<ImageChip[]>>;
  draftsBySessionRef: React.MutableRefObject<Record<string, { text: string; images: ImageChip[] }>>;
  setActiveView: (v: MainView) => void;
  setShellError: (err: string | null) => void;
  refreshWorkspaces: () => Promise<void>;
}) {
  const {
    state,
    agentStatus,
    queuedSteers,
    activeView,
    input,
    images,
    setInput,
    setImages,
    draftsBySessionRef,
    setActiveView,
    setShellError,
    refreshWorkspaces,
  } = params;

  const quickCmdSeqRef = useRef(0);
  const setTimeline = (updater: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[])) =>
    chatStore.setActiveTimeline(updater);
  const setQueuedSteers = (updater: QueuedSteerItem[] | ((prev: QueuedSteerItem[]) => QueuedSteerItem[])) =>
    chatStore.setQueuedSteers(updater);
  const nextId = () => chatStore.nextId();

  const handleQuickCommand = async (command: string) => {
    const seq = ++quickCmdSeqRef.current;
    try {
      const res = await fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command }),
      });
      const data = (await res.json().catch(() => ({}))) as { output?: string; state?: AppState; error?: string };
      if (!res.ok) {
        if (seq === quickCmdSeqRef.current) setShellError(data.error || `执行命令失败 (HTTP ${res.status})`);
        return;
      }
      const isSessionMutatingCmd = /^\/(rewind|undo|branch|fork|handoff)\b/i.test(command.trim());
      const isSilentStateCmd = /^\/(mode|model|effort|sandbox|status|compact|rewind|config|resume)\b/.test(command.trim());
      if (data.state && seq === quickCmdSeqRef.current) {
        chatStore.applyAuthoritativeState(data.state, { forceHydrate: isSessionMutatingCmd });
      }
      if (data.output && activeView === "chat" && !isSilentStateCmd) {
        setTimeline((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.kind === "notice" && last.text === data.output) return prev;
          return [...prev, { id: nextId(), kind: "notice", text: data.output! }];
        });
      }
    } catch (err) {
      if (seq === quickCmdSeqRef.current) setShellError(`执行命令失败：${(err as Error).message}`);
    }
  };

  const handleSend = async (overrideText?: string, options?: SendMessageOptions) => {
    const text = (overrideText ?? input).trim();
    const imgs = options?.images ?? (overrideText !== undefined ? [] : [...images]);
    if (!text && imgs.length === 0) return;
    if (overrideText === undefined) {
      setInput("");
      setImages([]);
      if (state?.sessionId) delete draftsBySessionRef.current[state.sessionId];
    }

    setActiveView("chat");

    if (/^\/btw(?:\s+|$)/i.test(text)) {
      const q = text.replace(/^\/btw\s*/i, "").trim();
      if (!q) {
        setTimeline((prev) => [
          ...prev,
          { id: nextId(), kind: "notice", text: "用法：`/btw <顺便问的问题>` — 即使主任务正在运行，也可并发秒问且不写入主上下文。" },
        ]);
        return;
      }
      const placeholderId = nextId();
      setTimeline((prev) => [
        ...prev,
        { id: placeholderId, kind: "notice", text: `### 💬 旁路快问（/btw）\n> ${q}\n\n正在基于当前上下文快速回答...` },
      ]);
      void fetch("/api/btw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q }),
      })
        .then((r) => r.json() as Promise<{ ok?: boolean; output?: string; error?: string }>)
        .then((d) => {
          const finalText = d.output || d.error || "旁路快问失败";
          setTimeline((prev) =>
            prev.map((it) => (it.id === placeholderId ? { ...it, text: finalText, isError: Boolean(d.error) } : it)),
          );
        })
        .catch((err) => {
          setTimeline((prev) =>
            prev.map((it) =>
              it.id === placeholderId ? { ...it, text: `旁路快问失败：${(err as Error).message}`, isError: true } : it,
            ),
          );
        });
      return;
    }

    const liveSnap = chatStore.getSnapshot();
    const liveSessionId = liveSnap.appState?.sessionId ?? state?.sessionId;
    const boundWfId = liveSessionId ? useWorkflowLiveStore.getState().boundWorkflowBySession[liveSessionId] : undefined;
    const sessionVars = liveSessionId ? useWorkflowLiveStore.getState().sessionVarsBySession[liveSessionId] : undefined;
    let outboundText = text;
    if (boundWfId && text && !text.startsWith("/")) {
      const varLines = Object.entries(sessionVars ?? {})
        .filter(([k, v]) => k.trim() && v.trim())
        .map(([k, v]) => `${k}=${v}`);
      const ctxSuffix = varLines.length > 0 ? `\n[会话变量: ${varLines.join("; ")}]` : "";
      outboundText = `/wf ${boundWfId} ${text}${ctxSuffix}`;
    }
    const isCurrentlyBusy = !options?.forceImmediate && liveSnap.agentStatus.state !== "idle";
    const isLocalInstantCmd = /^\/(lsp|cost|diff|status|help|permissions|mode|model|effort|sandbox|plugins|clear|rewind|repomap|agents)\b/i.test(
      text,
    );
    if (isCurrentlyBusy && !isLocalInstantCmd) {
      setQueuedSteers((prev) => [
        ...prev,
        {
          id: nextId(),
          sessionId: liveSessionId,
          text,
          images: imgs.length > 0 ? imgs : undefined,
          agentTeam: options?.agentTeam,
          acpEngine: options?.acpEngine,
        },
      ]);
      return;
    }
    if (!isLocalInstantCmd) {
      chatStore.applyServerEvent({ type: "agent_status", state: "thinking", step: 1, sessionId: liveSessionId });
    }
    setTimeline((prev) => [
      ...prev,
      { id: nextId(), kind: "user", text, timestamp: Date.now(), imagesCount: imgs.length, images: imgs.map((i) => i.dataUrl) },
    ]);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: outboundText || "Describe the attached image(s).",
          images: imgs,
          agentTeam: Boolean(options?.agentTeam),
          ...(options?.acpEngine ? { acpEngine: options.acpEngine } : {}),
        }),
      });
      if (res.ok) {
        void refreshWorkspaces();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: liveSessionId });
        chatStore.applyServerEvent({ type: "error", sessionId: liveSessionId, message: errData.error || `请求失败 (HTTP ${res.status})` });
      }
    } catch (err) {
      chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: liveSessionId });
      chatStore.applyServerEvent({
        type: "error",
        sessionId: liveSessionId,
        message: `无法连接到本地 DanCoder 服务: ${(err as Error).message}`,
      });
    }
  };

  const handleRetry = async (
    mode: "continue" | "regenerate" = "continue",
    acpEngine?: { agentId: string; model?: string; effort?: string },
  ) => {
    const liveSnap = chatStore.getSnapshot();
    const liveSessionId = liveSnap.appState?.sessionId ?? state?.sessionId;
    if (liveSnap.agentStatus.state !== "idle") return;
    setActiveView("chat");
    setTimeline((prev) => {
      const next = [...prev];
      while (next.length > 0 && next[next.length - 1]?.kind === "notice") next.pop();
      if (mode === "regenerate") {
        if (acpEngine) {
          while (next.length > 0 && next[next.length - 1]?.kind !== "user") next.pop();
        } else if (next.length > 0 && next[next.length - 1]?.kind === "assistant") {
          next.pop();
        }
      }
      return next;
    });
    chatStore.applyServerEvent({ type: "agent_status", state: "thinking", step: 1, sessionId: liveSessionId });
    try {
      const res = await fetch("/api/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, ...(acpEngine ? { acpEngine } : {}) }),
      });
      if (res.ok) {
        void refreshWorkspaces();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: liveSessionId });
        chatStore.applyServerEvent({ type: "error", sessionId: liveSessionId, message: errData.error || `重试失败 (HTTP ${res.status})` });
      }
    } catch (err) {
      chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: liveSessionId });
      chatStore.applyServerEvent({
        type: "error",
        sessionId: liveSessionId,
        message: `无法连接到本地 DanCoder 服务: ${(err as Error).message}`,
      });
    }
  };

  const handleSteerNow = (id: string, text: string, imgs?: ImageChip[]) => {
    const queuedItem = queuedSteers.find((q) => q.id === id);
    setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
    const liveSnap = chatStore.getSnapshot();
    const steerImgs = imgs ?? [];
    if (liveSnap.agentStatus.state === "idle") {
      void handleSend(text, { forceImmediate: true, images: steerImgs, agentTeam: queuedItem?.agentTeam, acpEngine: queuedItem?.acpEngine });
      return;
    }
    if (queuedItem?.acpEngine) {
      setQueuedSteers((prev) => [queuedItem, ...prev.filter((q) => q.id !== id)]);
      void fetch("/api/interrupt", { method: "POST" });
      return;
    }
    setTimeline((prev) => [
      ...prev,
      { id: nextId(), kind: "user", text, timestamp: Date.now(), imagesCount: steerImgs.length, images: steerImgs.map((i) => i.dataUrl) },
    ]);
    void fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text || "Describe the attached image(s).", images: steerImgs }),
    }).catch((err) => {
      chatStore.applyServerEvent({
        type: "error",
        sessionId: liveSnap.appState?.sessionId ?? state?.sessionId,
        message: `发送引导失败: ${(err as Error).message}`,
      });
    });
  };

  useEffect(() => {
    const activeSid = state?.sessionId;
    if (!activeSid) return;
    const activeBusy = agentStatus.state !== "idle" && (!agentStatus.sessionId || agentStatus.sessionId === activeSid);
    if (activeBusy) return;
    const nextItem = queuedSteers.find((q) => !q.sessionId || q.sessionId === activeSid);
    if (!nextItem) return;
    setQueuedSteers((prev) => prev.filter((q) => q.id !== nextItem.id));
    void handleSend(nextItem.text, {
      forceImmediate: true,
      images: nextItem.images,
      agentTeam: nextItem.agentTeam,
      acpEngine: nextItem.acpEngine,
    });
  }, [agentStatus.state, agentStatus.sessionId, state?.sessionId, queuedSteers]);

  return { handleQuickCommand, handleSend, handleRetry, handleSteerNow };
}
