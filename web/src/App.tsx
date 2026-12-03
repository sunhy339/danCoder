import React, { useEffect, useRef, useState } from "react";
import { PanelLeft, PanelRight, TerminalSquare, X } from "lucide-react";
import type { AppState, ImageChip, TimelineItem } from "./types";
import { Sidebar } from "./components/Sidebar";
import { ChatArea } from "./components/ChatArea";
import { Inspector } from "./components/Inspector";
import { DiffView } from "./components/MarkdownView";

export const App: React.FC = () => {
  const [state, setState] = useState<AppState | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [agentStatus, setAgentStatus] = useState<{ state: string; step: number }>({ state: "idle", step: 0 });
  const [input, setInput] = useState("");
  const [images, setImages] = useState<ImageChip[]>([]);
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);
  const [modal, setModal] = useState<{ title: string; content: string; isDiff?: boolean } | null>(null);

  const idSeq = useRef(0);
  const nextId = () => `t_${++idSeq.current}`;
  const activeAssistantId = useRef<string | null>(null);
  const activeThinkingId = useRef<string | null>(null);

  const refreshState = async () => {
    const res = await fetch("/api/state");
    const data = (await res.json()) as AppState;
    setState(data);
    return data;
  };

  useEffect(() => {
    void refreshState().then((s) => {
      if (s.recentMessages.length > 0) {
        setTimeline(
          s.recentMessages.map((m) =>
            m.role === "user"
              ? { id: nextId(), kind: "user", text: m.content }
              : { id: nextId(), kind: "assistant", text: m.content },
          ),
        );
      }
    });
    void fetch("/api/models")
      .then((r) => r.json())
      .then((d: { models?: string[] }) => {
        if (d.models) setModels(d.models);
      })
      .catch(() => {});

    const es = new EventSource("/api/events");
    es.onmessage = (e) => {
      const ev = JSON.parse(e.data);
      switch (ev.type) {
        case "thinking_delta": {
          const curId = activeThinkingId.current;
          if (!curId) {
            const id = nextId();
            activeThinkingId.current = id;
            setTimeline((prev) => [...prev, { id, kind: "thinking", text: ev.delta, streaming: true }]);
          } else {
            setTimeline((prev) =>
              prev.map((it) => (it.id === curId && it.kind === "thinking" ? { ...it, text: it.text + ev.delta } : it)),
            );
          }
          break;
        }
        case "text_delta": {
          if (activeThinkingId.current) {
            const tid = activeThinkingId.current;
            activeThinkingId.current = null;
            setTimeline((prev) =>
              prev.map((it) => (it.id === tid && it.kind === "thinking" ? { ...it, streaming: false } : it)),
            );
          }
          const curId = activeAssistantId.current;
          if (!curId) {
            const id = nextId();
            activeAssistantId.current = id;
            setTimeline((prev) => [...prev, { id, kind: "assistant", text: ev.delta }]);
          } else {
            setTimeline((prev) =>
              prev.map((it) => (it.id === curId && it.kind === "assistant" ? { ...it, text: it.text + ev.delta } : it)),
            );
          }
          break;
        }
        case "tool_start": {
          activeAssistantId.current = null;
          activeThinkingId.current = null;
          setTimeline((prev) => [
            ...prev,
            {
              id: nextId(),
              kind: "tool",
              callId: ev.callId,
              toolName: ev.toolName,
              args: ev.args ?? {},
              status: "running",
              output: "",
            },
          ]);
          break;
        }
        case "tool_output_delta": {
          setTimeline((prev) =>
            prev.map((it) =>
              it.kind === "tool" && it.callId === ev.callId ? { ...it, output: it.output + ev.chunk } : it,
            ),
          );
          break;
        }
        case "tool_end": {
          setTimeline((prev) =>
            prev.map((it) =>
              it.kind === "tool" && it.callId === ev.callId
                ? {
                    ...it,
                    status: ev.isError ? "error" : "ok",
                    output: ev.summary,
                    diff: ev.diff,
                    durationMs: ev.durationMs,
                  }
                : it,
            ),
          );
          void refreshState();
          break;
        }
        case "ask_approval": {
          setTimeline((prev) => [...prev, { id: nextId(), kind: "approval", request: ev.request }]);
          break;
        }
        case "ask_user_question": {
          setTimeline((prev) => [
            ...prev,
            { id: nextId(), kind: "question", questionId: ev.id, request: ev.request },
          ]);
          break;
        }
        case "ask_plan_approval": {
          setTimeline((prev) => [
            ...prev,
            { id: nextId(), kind: "plan_approval", planId: ev.id, plan: ev.plan },
          ]);
          break;
        }
        case "status_update": {
          setAgentStatus({ state: ev.state, step: ev.step });
          setState((prev) =>
            prev
              ? {
                  ...prev,
                  contextTokens: ev.contextTokens,
                  maxContextTokens: ev.maxContextTokens,
                  usage: ev.usage,
                }
              : prev,
          );
          break;
        }
        case "system_notice": {
          setTimeline((prev) => [
            ...prev,
            { id: nextId(), kind: "notice", text: ev.message, isError: ev.level === "error" },
          ]);
          break;
        }
        case "error": {
          setTimeline((prev) => [...prev, { id: nextId(), kind: "notice", text: ev.message, isError: true }]);
          break;
        }
        case "turn_end": {
          activeAssistantId.current = null;
          activeThinkingId.current = null;
          void refreshState();
          break;
        }
      }
    };
    return () => es.close();
  }, []);

  const handleQuickCommand = async (command: string) => {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command }),
    });
    const data = (await res.json()) as { output?: string; state?: AppState };
    if (data.output) {
      setTimeline((prev) => [...prev, { id: nextId(), kind: "notice", text: data.output! }]);
    }
    if (data.state) setState(data.state);
  };

  const handleNewSession = async () => {
    await handleQuickCommand("/clear");
    setTimeline([]);
    activeAssistantId.current = null;
    activeThinkingId.current = null;
  };

  const handleResumeSession = async (id: string) => {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: `/resume ${id}` }),
    });
    const data = (await res.json()) as { state?: AppState };
    activeAssistantId.current = null;
    activeThinkingId.current = null;
    if (data.state) {
      setState(data.state);
      setTimeline(
        data.state.recentMessages.map((m) =>
          m.role === "user"
            ? { id: nextId(), kind: "user", text: m.content }
            : { id: nextId(), kind: "assistant", text: m.content },
        ),
      );
    }
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text && images.length === 0) return;
    if (!overrideText) setInput("");
    const imgs = overrideText ? [] : [...images];
    if (!overrideText) setImages([]);

    setTimeline((prev) => [...prev, { id: nextId(), kind: "user", text, imagesCount: imgs.length }]);
    await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text || "Describe the attached image(s).", images: imgs }),
    });
  };

  const handleResolveApproval = async (callId: string, decision: string, reason?: string) => {
    setTimeline((prev) =>
      prev.map((it) => (it.kind === "approval" && it.request.callId === callId ? { ...it, resolved: decision } : it)),
    );
    await fetch("/api/approval", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callId, decision, reason }),
    });
  };

  const handleResolveQuestion = async (
    id: string,
    selected: string[],
    customText?: string,
    cancelled?: boolean,
  ) => {
    setTimeline((prev) =>
      prev.map((it) =>
        it.kind === "question" && it.questionId === id
          ? { ...it, resolved: cancelled ? "cancelled" : [...selected, customText].filter(Boolean).join(", ") }
          : it,
      ),
    );
    await fetch("/api/question", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, selected, customText, cancelled }),
    });
  };

  const handleResolvePlan = async (id: string, decision: string) => {
    setTimeline((prev) =>
      prev.map((it) => (it.kind === "plan_approval" && it.planId === id ? { ...it, resolved: decision } : it)),
    );
    await fetch("/api/plan-approval", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, decision }),
    });
    void refreshState();
  };

  const handlePreviewFile = async (relPath: string) => {
    const res = await fetch(`/api/file?path=${encodeURIComponent(relPath)}`);
    const data = (await res.json()) as { content?: string; error?: string };
    setModal({ title: relPath, content: data.content ?? data.error ?? "(empty)" });
  };

  const handleInspectDiff = async (relPath: string) => {
    const res = await fetch(`/api/git-diff?path=${encodeURIComponent(relPath)}`);
    const data = (await res.json()) as { diff?: string };
    setModal({
      title: relPath ? `Diff · ${relPath}` : "Workspace Git Diff",
      content: data.diff?.trim() || "(No unstaged diff for this path)",
      isDiff: Boolean(data.diff?.trim()),
    });
  };

  if (!state) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-950 text-sm text-zinc-400">
        Connecting to DanCoder Harness...
      </div>
    );
  }

  const busy = agentStatus.state !== "idle";

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Slim IDE Topbar */}
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-800/80 bg-zinc-950 px-3">
        <div className="flex items-center gap-2.5">
          <button
            onClick={() => setShowLeft((v) => !v)}
            className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
            title="Toggle Sidebar"
          >
            <PanelLeft className="h-4 w-4" />
          </button>
          <div className="flex items-center gap-2 font-semibold tracking-tight text-zinc-100">
            <TerminalSquare className="h-4 w-4 text-sky-400" />
            <span>DanCoder</span>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-mono text-[11px] ${
              busy
                ? "bg-sky-500/15 text-sky-300"
                : "bg-emerald-500/10 text-emerald-400"
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${busy ? "animate-pulse bg-sky-400" : "bg-emerald-400"}`} />
            {agentStatus.state}
            {agentStatus.step > 0 ? ` · s${agentStatus.step}` : ""}
          </span>
        </div>

        <div className="flex items-center gap-2 font-mono text-[11.5px] text-zinc-400">
          <span className="hidden sm:inline">{state.model}</span>
          <span className="text-zinc-700">|</span>
          <span className="text-emerald-400">cache {state.cacheHitRate}%</span>
          <span className="text-zinc-700">|</span>
          <span className="text-sky-400">${state.estimatedCostUsd.toFixed(4)}</span>
          <button
            onClick={() => setShowRight((v) => !v)}
            className="ml-1 rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
            title="Toggle Inspector"
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* 3-Column Workspace */}
      <div className="flex flex-1 overflow-hidden">
        {showLeft && (
          <Sidebar
            workspaceRoot={state.workspaceRoot}
            activeSessionId={state.sessionId}
            sessions={state.sessions}
            onNewSession={() => void handleNewSession()}
            onResumeSession={(id) => void handleResumeSession(id)}
            onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
            onPreviewFile={(p) => void handlePreviewFile(p)}
            onAttachFile={(p) => setInput((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}@${p} `)}
          />
        )}

        <ChatArea
          state={state}
          models={models}
          timeline={timeline}
          busy={busy}
          input={input}
          setInput={setInput}
          images={images}
          setImages={setImages}
          onSend={(t) => void handleSend(t)}
          onStop={() => void fetch("/api/interrupt", { method: "POST" })}
          onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
          onResolveApproval={(c, d, r) => void handleResolveApproval(c, d, r)}
          onResolveQuestion={(id, s, c, x) => void handleResolveQuestion(id, s, c, x)}
          onResolvePlan={(id, d) => void handleResolvePlan(id, d)}
        />

        {showRight && (
          <Inspector
            state={state}
            onRefresh={() => void refreshState()}
            onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
            onInspectDiff={(p) => void handleInspectDiff(p)}
          />
        )}
      </div>

      {/* File / Diff Preview Modal */}
      {modal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6 backdrop-blur-xs"
          onClick={() => setModal(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-zinc-700 bg-zinc-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
              <span className="font-mono text-[13px] font-semibold text-zinc-100">{modal.title}</span>
              <button
                onClick={() => setModal(null)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto p-4">
              {modal.isDiff ? (
                <DiffView diff={modal.content} maxLines={400} />
              ) : (
                <pre className="whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-zinc-200">
                  {modal.content}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
