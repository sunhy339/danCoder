import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ExternalLink, Sparkles, Timer, Workflow, X, Zap } from "lucide-react";
import { Dropdown } from "../Dropdown";
import {
  CAT_MOOD_GIFS,
  PetDispatchTab,
  PetQuickTab,
  PetToolsTab,
  SpriteAvatar,
  formatTimer,
  playSoftChime,
  type ClipPreviewState,
  type PetConfig,
  type PetMood,
  type PetTab,
  type QuickImage,
  type QuickMode,
  type WorkflowSummary,
} from "../../features/pet";

export const DesktopPetApp: React.FC = () => {
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<PetTab>("quick");
  const [mood, setMood] = useState<PetMood>("idle");
  const [blinking, setBlinking] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [bubbleNotice, setBubbleNotice] = useState("");

  // Config & skin
  const [petConfig, setPetConfig] = useState<PetConfig>({
    enabled: true,
    skinType: "orange-cat",
    hotkey: "Alt+Space",
    pomodoroMinutes: 25,
  });
  const [skinVer, setSkinVer] = useState(0);
  const [fastModelLabel, setFastModelLabel] = useState("");
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [panelAlert, setPanelAlert] = useState<{ kind: "info" | "warn" | "error" | "success"; text: string } | null>(null);
  const [clipPreview, setClipPreview] = useState<ClipPreviewState>({
    kind: "empty",
    summary: "",
  });

  // Quick L1 chat state
  const [prompt, setPrompt] = useState("");
  const [attachedImage, setAttachedImage] = useState<QuickImage | null>(null);
  const [attachedFileRel, setAttachedFileRel] = useState<string>("");
  const [answer, setAnswer] = useState("");
  const [answerMeta, setAnswerMeta] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamElapsedSec, setStreamElapsedSec] = useState(0);
  const [copied, setCopied] = useState(false);
  const quickAbortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const timersRef = useRef<Set<number>>(new Set());
  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => { timersRef.current.delete(id); fn(); }, ms);
    timersRef.current.add(id);
    return id;
  }, []);
  useEffect(() => () => { for (const id of timersRef.current) window.clearTimeout(id); timersRef.current.clear(); }, []);

  // L0 Pomodoro & Reminder
  const [timerSec, setTimerSec] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);
  const [timerLabel, setTimerLabel] = useState("专注中");
  const [customMinutes, setCustomMinutes] = useState("15");

  // L0 Memo
  const [memoText, setMemoText] = useState("");
  const [memoSavedMsg, setMemoSavedMsg] = useState("");

  // L2 Workflows
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [wfGoal, setWfGoal] = useState("");

  // Make html/body transparent in pet mode
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    document.body.style.overflow = "hidden";
    return () => {
      document.documentElement.style.background = "";
      document.body.style.background = "";
      document.body.style.overflow = "";
    };
  }, []);

  // Periodic natural blink
  useEffect(() => {
    let t1: number | undefined;
    let t2: number | undefined;
    const schedule = () => {
      t1 = window.setTimeout(() => {
        setBlinking(true);
        t2 = window.setTimeout(() => {
          setBlinking(false);
          schedule();
        }, 160);
      }, 3200 + Math.random() * 2800);
    };
    schedule();
    return () => {
      if (t1) clearTimeout(t1);
      if (t2) clearTimeout(t2);
    };
  }, []);

  // Load pet config & workflows
  const loadMeta = useCallback(async () => {
    try {
      const [cfgRes, wfRes] = await Promise.all([
        fetch("/api/pet/config"),
        fetch("/api/acp/workflows"),
      ]);
      if (cfgRes.ok) {
        const data = (await cfgRes.json()) as {
          ok?: boolean;
          config?: PetConfig;
          fastModel?: string;
          availableModels?: string[];
        };
        if (data.config) setPetConfig(data.config);
        if (data.fastModel) setFastModelLabel(data.fastModel);
        if (Array.isArray(data.availableModels)) setAvailableModels(data.availableModels);
      }
      if (wfRes.ok) {
        const data = (await wfRes.json()) as { workflows?: WorkflowSummary[] };
        if (Array.isArray(data.workflows)) setWorkflows(data.workflows);
      }
    } catch {
      // ignore transient startup errors
    }
  }, []);

  useEffect(() => {
    void loadMeta();
    // Preload all 5 orange cat state GIFs for 0ms instant mood transitions
    Object.values(CAT_MOOD_GIFS).forEach((src) => {
      const img = new Image();
      img.src = src;
    });
  }, [loadMeta]);

  // Listen to main Harness SSE status so pet reflects background work
  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource("/api/events");
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type?: string; state?: string; message?: string };
          if (msg.type === "agent_status") {
            if (msg.state && msg.state !== "idle") {
              setMood((prev) => (prev === "alert" ? prev : "busy"));
            } else {
              setMood((prev) => (prev === "busy" ? "happy" : prev));
              scheduleTimeout(() => setMood((p) => (p === "happy" ? "idle" : p)), 2200);
            }
          }
        } catch {
          // ignore non-json
        }
      };
    } catch {
      // ignore
    }
    return () => {
      es?.close();
    };
  }, [scheduleTimeout]);

  const flashNotice = useCallback(
    (text: string, kind: "info" | "warn" | "error" | "success" = "info", ms = 3200) => {
      setBubbleNotice(text);
      setPanelAlert({ kind, text });
      scheduleTimeout(() => {
        setBubbleNotice((cur) => (cur === text ? "" : cur));
        setPanelAlert((cur) => (cur?.text === text ? null : cur));
      }, ms);
    },
    [scheduleTimeout],
  );

  const refreshClipboardPreview = useCallback(async () => {
    const applyNext = (next: { kind: "text" | "image" | "empty"; summary: string }) => {
      setClipPreview((prev) =>
        prev.kind === next.kind && prev.summary === next.summary ? prev : next,
      );
    };
    try {
      // Fast zero-encoding IPC preview (checks image formats first without PNG base64 encoding)
      if (window.dancoderDesktop?.readClipboardPreview) {
        const next = await window.dancoderDesktop.readClipboardPreview();
        if (next) {
          applyNext(next);
          return;
        }
      }
      // Fallback for older preload
      const img = await window.dancoderDesktop?.readClipboardImage?.();
      if (img?.dataUrl) {
        applyNext({ kind: "image", summary: `截屏图片 (${img.width}×${img.height})` });
        return;
      }
      const text = (await window.dancoderDesktop?.readClipboardText?.())?.trim() || "";
      if (text) {
        const oneLine = text.replace(/\s+/g, " ");
        applyNext({ kind: "text", summary: oneLine.length > 42 ? `${oneLine.slice(0, 42)}…` : oneLine });
        return;
      }
      applyNext({ kind: "empty", summary: "" });
    } catch {
      applyNext({ kind: "empty", summary: "" });
    }
  }, []);

  const toggleExpanded = useCallback(
    async (next: boolean, focusTab?: PetTab) => {
      if (focusTab) setTab(focusTab);
      setExpanded(next);
      try {
        await window.dancoderDesktop?.setPetExpanded?.(next, 396, 500);
      } catch {
        // ignore in browser preview
      }
      if (next) {
        void refreshClipboardPreview();
        scheduleTimeout(() => inputRef.current?.focus(), 70);
      }
    },
    [refreshClipboardPreview, scheduleTimeout],
  );

  // Live-sync clipboard preview while expanded on the quick tab (600ms lightweight polling + instant focus refresh)
  useEffect(() => {
    if (!expanded || tab !== "quick") return;
    void refreshClipboardPreview();
    const onFocus = () => void refreshClipboardPreview();
    window.addEventListener("focus", onFocus);
    const id = window.setInterval(() => {
      void refreshClipboardPreview();
    }, 600);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(id);
    };
  }, [expanded, tab, refreshClipboardPreview]);

  // Live elapsed timer while waiting for first token
  useEffect(() => {
    if (!streaming) {
      setStreamElapsedSec(0);
      return;
    }
    const started = performance.now();
    const id = window.setInterval(() => {
      setStreamElapsedSec(Number(((performance.now() - started) / 1000).toFixed(1)));
    }, 100);
    return () => window.clearInterval(id);
  }, [streaming]);

  // Global hotkey summon listener (Alt+Space)
  useEffect(() => {
    const off = window.dancoderDesktop?.onPetSummon?.((payload) => {
      const nextTab = payload?.tab === "tools" || payload?.tab === "workflows" ? payload.tab : "quick";
      setExpanded(true);
      setTab(nextTab);
      void refreshClipboardPreview();
      scheduleTimeout(() => inputRef.current?.focus(), 60);
    });
    return () => {
      off?.();
    };
  }, [refreshClipboardPreview, scheduleTimeout]);

  // Escape collapses expanded panel
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && expanded) {
        void toggleExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expanded, toggleExpanded]);

  // Pomodoro countdown tick (interval independent of timerSec; completion side-effects run outside state updater)
  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => setTimerSec((prev) => (prev > 0 ? prev - 1 : 0)), 1000);
    return () => clearInterval(id);
  }, [timerRunning]);
  useEffect(() => {
    if (!timerRunning || timerSec > 0) return;
    setTimerRunning(false);
    setMood("alert");
    playSoftChime();
    flashNotice(`⏰ ${timerLabel}时间到！`, "warn", 8000);
    scheduleTimeout(() => setMood((m) => (m === "alert" ? "idle" : m)), 8000);
  }, [timerRunning, timerSec, timerLabel, flashNotice, scheduleTimeout]);

  // L1 Fast-path streaming call
  const runQuick = useCallback(
    async (overridePrompt?: string, mode: QuickMode = "ask", overrideImage?: QuickImage | null) => {
      const q = (overridePrompt !== undefined ? overridePrompt : prompt).trim();
      const img = overrideImage !== undefined ? overrideImage : attachedImage;
      if (!q && !img) return;

      quickAbortRef.current?.abort();
      const abort = new AbortController();
      quickAbortRef.current = abort;
      setPanelAlert(null);
      setStreaming(true);
      setAnswer("");
      setAnswerMeta("");
      setMood("thinking");

      const t0 = performance.now();
      let firstTokenMs: number | null = null;

      try {
        const res = await fetch("/api/pet/quick", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: q,
            mode,
            model: fastModelLabel || undefined,
            images: img ? [img] : undefined,
          }),
          signal: abort.signal,
        });
        if (!res.ok || !res.body) {
          let errMsg = `HTTP ${res.status}`;
          try {
            const j = (await res.json()) as { error?: string };
            if (j?.error) errMsg = j.error;
          } catch {
            const t = await res.text().catch(() => "");
            if (t) errMsg = t;
          }
          throw new Error(errMsg);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let modelUsed = fastModelLabel;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const frames = buf.split("\n\n");
          buf = frames.pop() ?? "";
          for (const frame of frames) {
            let evType = "message";
            let dataStr = "";
            for (const line of frame.split(/\r?\n/)) {
              if (line.startsWith("event:")) evType = line.slice(6).trim();
              else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
            }
            if (!dataStr) continue;
            try {
              const payload = JSON.parse(dataStr) as { text?: string; model?: string; durationMs?: number; message?: string };
              if (evType === "meta" && payload.model) {
                modelUsed = payload.model;
                setFastModelLabel(payload.model);
              } else if (evType === "delta" && payload.text) {
                if (firstTokenMs === null) firstTokenMs = Math.round(performance.now() - t0);
                setAnswer((prev) => prev + payload.text);
              } else if (evType === "done") {
                const totalS = ((payload.durationMs ?? performance.now() - t0) / 1000).toFixed(1);
                const ttft = firstTokenMs !== null ? `首字 ${(firstTokenMs / 1000).toFixed(1)}s · ` : "";
                setAnswerMeta(`${modelUsed || "快模型"} · ${ttft}共 ${totalS}s`);
              } else if (evType === "error") {
                const msg = payload.message || "请求失败";
                setAnswer(`❌ ${msg}`);
                flashNotice(msg, "error", 5000);
              }
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
        setMood("happy");
        scheduleTimeout(() => setMood((m) => (m === "happy" ? "idle" : m)), 2000);
      } catch (err) {
        if (!abort.signal.aborted) {
          const msg = err instanceof Error ? err.message : String(err);
          setAnswer(`❌ ${msg}`);
          flashNotice(msg, "error", 5000);
          setMood("idle");
        }
      } finally {
        setStreaming(false);
      }
    },
    [prompt, attachedImage, fastModelLabel, flashNotice, scheduleTimeout],
  );

  // Clipboard or input quick action (prefers typed input/attached image, otherwise checks clipboard image FIRST then text)
  const runClipboardAction = useCallback(
    async (mode: QuickMode) => {
      const typed = prompt.trim();
      if (typed || attachedImage) {
        void runQuick(typed, mode, attachedImage);
        return;
      }
      const imgData = await window.dancoderDesktop?.readClipboardImage?.();
      if (imgData?.dataUrl) {
        const img: QuickImage = { path: "clipboard-screenshot.png", mimeType: "image/png", dataUrl: imgData.dataUrl };
        setAttachedImage(img);
        const autoPrompt =
          mode === "translate"
            ? "请翻译图片中的文字。"
            : mode === "explain_error"
              ? "请识别图片中的报错信息并给出原因和修复方案。"
              : mode === "summarize"
                ? "请精炼总结这张图片的核心内容。"
                : "请提取并解析图片中的内容。";
        setPrompt(autoPrompt);
        void runQuick(autoPrompt, mode === "translate" ? "translate" : mode === "explain_error" ? "explain_error" : "ocr", img);
        return;
      }
      const text = (await window.dancoderDesktop?.readClipboardText?.())?.trim() || "";
      if (!text) {
        flashNotice("剪贴板为空：请先复制文字/截屏，或在下方输入内容", "warn", 3500);
        inputRef.current?.focus();
        return;
      }
      setPrompt(text.length > 180 ? `${text.slice(0, 180)}...` : text);
      void runQuick(text, mode, null);
    },
    [prompt, attachedImage, runQuick, flashNotice],
  );

  const attachClipboardImage = useCallback(async () => {
    const imgData = await window.dancoderDesktop?.readClipboardImage?.();
    if (!imgData?.dataUrl) {
      flashNotice("剪贴板里没有截屏图片（先用 Win+Shift+S 截屏后再点）", "warn", 3500);
      return;
    }
    setAttachedImage({ path: "clipboard-screenshot.png", mimeType: "image/png", dataUrl: imgData.dataUrl });
    flashNotice(`已读取截屏图 (${imgData.width}×${imgData.height})`, "success", 2400);
  }, [flashNotice]);

  // L0 Save Memo
  const handleSaveMemo = useCallback(async () => {
    const text = memoText.trim();
    if (!text) return;
    try {
      const res = await fetch("/api/pet/memo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (data.ok) {
        setMemoText("");
        setMemoSavedMsg("已写入全局记忆库 (pet-memos)");
        setMood("happy");
        scheduleTimeout(() => { setMemoSavedMsg(""); setMood((m) => (m === "happy" ? "idle" : m)); }, 2200);
      } else {
        setMemoSavedMsg(`失败：${data.error || "未知错误"}`);
      }
    } catch (err) {
      setMemoSavedMsg(`失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [memoText]);

  // L2 Dispatch to main Harness, single ACP Agent, or Workflow
  const handleDispatchToMain = useCallback(
    async (text: string, opts?: { workflowId?: string; agentId?: string; openMain?: boolean }) => {
      const payloadText = attachedFileRel ? `${text}\n\n[附带文件: ${attachedFileRel}]` : text;
      const workflowId = opts?.workflowId;
      const agentId = opts?.agentId;
      const openMain = opts?.openMain ?? true;
      try {
        const res = await fetch("/api/pet/dispatch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: payloadText,
            workflowId,
            agentId,
            images: attachedImage ? [attachedImage] : undefined,
          }),
        });
        if (res.ok) {
          setMood("busy");
          flashNotice(
            workflowId
              ? `已派发工作流 ${workflowId}`
              : agentId
                ? `已交给 ${agentId} 执行`
                : "已转交主窗口处理",
            "success",
          );
          if (openMain) {
            await window.dancoderDesktop?.showMainWindow?.();
          }
        }
      } catch {
        flashNotice("派发失败，请检查主服务", "error");
      }
    },
    [attachedFileRel, attachedImage, flashNotice],
  );

  const clearAttachedFile = useCallback(() => {
    setAttachedFileRel("");
    setWfGoal((prev) => (prev.startsWith("请处理拖入的文件：") ? "" : prev));
  }, []);

  // Drag & Drop files onto the pet
  const handleDropFile = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;

      await toggleExpanded(true, "quick");

      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = String(reader.result || "");
        if (file.type.startsWith("image/")) {
          const img: QuickImage = { path: file.name, mimeType: file.type, dataUrl };
          setAttachedImage(img);
          setPrompt(`请分析这张图片：${file.name}`);
          flashNotice(`已拖入图片：${file.name}`);
          return;
        }
        // Upload non-image file to workspace .dancoder/uploads/ for workflows
        try {
          const res = await fetch("/api/acp/upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: file.name,
              mimeType: file.type || "application/octet-stream",
              dataBase64: dataUrl,
            }),
          });
          const data = (await res.json()) as { ok?: boolean; path?: string; error?: string };
          if (data.ok && data.path) {
            setAttachedFileRel(data.path);
            setWfGoal(`请处理拖入的文件：${data.path}`);
            setPrompt((prev) => prev || `请分析处理这个文件：${file.name}`);
            flashNotice(`已上传至工作区：${file.name}（可交给任意 Agent 或工作流）`, "success");
          } else {
            flashNotice(data.error || "文件上传失败", "error");
          }
        } catch {
          flashNotice("文件上传失败", "error");
        }
      };
      reader.readAsDataURL(file);
    },
    [toggleExpanded, flashNotice],
  );

  // Pick custom skin
  const handlePickSkin = useCallback(async () => {
    if (window.dancoderDesktop?.pickPetSkin) {
      const picked = await window.dancoderDesktop.pickPetSkin();
      if (picked) {
        setPetConfig((prev) => ({ ...prev, skinType: "custom", skinPath: picked.path, skinName: picked.name }));
        setSkinVer((v) => v + 1);
        flashNotice(`已换肤：${picked.name}`);
      }
      return;
    }
    flashNotice("请在桌面端选择本地皮肤图片");
  }, [flashNotice]);

  const handleSelectSkinPreset = useCallback(
    async (skinType: "orange-cat" | "sprite") => {
      const res = await fetch("/api/pet/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skinType }),
      });
      if (res.ok) {
        setPetConfig((prev) => ({ ...prev, skinType }));
        flashNotice(skinType === "orange-cat" ? "已切换为橘猫动态助手" : "已切换为极简小精灵", "success");
      }
    },
    [flashNotice],
  );

  // Smooth main-process cursor-tracked drag (immune to Windows DPI scaling & fast-move drop)
  const onAvatarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const targetEl = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      targetEl.setPointerCapture(pointerId);
    } catch {
      // ignore if capture is unavailable
    }

    if (window.dancoderDesktop?.startPetDrag && window.dancoderDesktop?.stopPetDrag) {
      let ended = false;
      void window.dancoderDesktop.startPetDrag();
      const finish = async () => {
        if (ended) return;
        ended = true;
        try {
          if (targetEl.hasPointerCapture(pointerId)) {
            targetEl.releasePointerCapture(pointerId);
          }
        } catch {
          // ignore
        }
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        window.removeEventListener("mouseup", onEnd);
        window.removeEventListener("blur", onEnd);
        const res = await window.dancoderDesktop?.stopPetDrag?.().catch(() => ({ moved: false }));
        if (!res?.moved) {
          void toggleExpanded(!expanded);
        }
      };
      const onEnd = () => {
        void finish();
      };
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
      window.addEventListener("mouseup", onEnd);
      window.addEventListener("blur", onEnd);
      return;
    }

    // Fallback for browser preview
    void toggleExpanded(!expanded);
  };

  return (
    <div
      className="flex h-screen w-screen flex-col items-end justify-end select-none bg-transparent p-1.5"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => void handleDropFile(e)}
    >
      {/* Expanded Glass Panel */}
      {expanded && (
        <div className="mb-2 flex w-[376px] max-h-[364px] flex-col overflow-hidden rounded-2xl border border-zinc-200/90 bg-white/95 text-zinc-800 shadow-[0_16px_44px_rgba(15,23,42,0.22)] backdrop-blur-xl">
          {/* Header */}
          <div className="flex items-center justify-between gap-1.5 border-b border-zinc-100 px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                <Sparkles className="h-3 w-3" />
              </span>
              <span className="shrink-0 text-[12px] font-semibold text-zinc-900">桌面助手</span>
              {availableModels.length > 0 && (
                <Dropdown
                  value={fastModelLabel}
                  onChange={async (nextModel) => {
                    setFastModelLabel(nextModel);
                    await fetch("/api/pet/config", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ model: nextModel }),
                    }).catch(() => {});
                    flashNotice(`已切换桌宠模型：${nextModel}`, "success", 2000);
                  }}
                  maxWidthClass="max-w-[140px]"
                  triggerClassName="rounded-full border-zinc-200/80 bg-zinc-50 px-2 py-0.5 font-mono text-[10px] text-zinc-600 hover:bg-zinc-100"
                  menuClassName="w-[220px]"
                  options={availableModels.map((m) => ({ value: m, label: m }))}
                />
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title="打开 DanCoder 主窗口"
                onClick={() => void window.dancoderDesktop?.showMainWindow?.()}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="收起 (Esc)"
                onClick={() => void toggleExpanded(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Inline Visible Status / Error Banner */}
          {panelAlert && (
            <div
              className={`flex items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] ${
                panelAlert.kind === "error"
                  ? "border-rose-200 bg-rose-50 text-rose-700"
                  : panelAlert.kind === "warn"
                    ? "border-amber-200 bg-amber-50 text-amber-800"
                    : panelAlert.kind === "success"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-indigo-200 bg-indigo-50 text-indigo-700"
              }`}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{panelAlert.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setPanelAlert(null)}
                className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Tab Strip */}
          <div className="flex items-center gap-1 border-b border-zinc-100 bg-zinc-50/70 px-2.5 py-1.5">
            {(
              [
                { id: "quick", label: "极速问答", icon: Zap },
                { id: "tools", label: "番茄钟 / 备忘", icon: Timer },
                { id: "workflows", label: "派发 / 换肤", icon: Workflow },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-white text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                      : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {/* Tab 1: L1 Ultra-fast Quick Chat & Clipboard */}
          {tab === "quick" && (
            <PetQuickTab
              clipPreview={clipPreview}
              refreshClipboardPreview={refreshClipboardPreview}
              streaming={streaming}
              runClipboardAction={runClipboardAction}
              attachClipboardImage={attachClipboardImage}
              attachedFileRel={attachedFileRel}
              clearAttachedFile={clearAttachedFile}
              attachedImage={attachedImage}
              setAttachedImage={setAttachedImage}
              prompt={prompt}
              setPrompt={setPrompt}
              inputRef={inputRef}
              runQuick={runQuick}
              abortQuick={() => quickAbortRef.current?.abort()}
              answer={answer}
              answerMeta={answerMeta}
              fastModelLabel={fastModelLabel}
              streamElapsedSec={streamElapsedSec}
              copied={copied}
              onCopyAnswer={async () => {
                if (window.dancoderDesktop?.writeClipboardText) {
                  await window.dancoderDesktop.writeClipboardText(answer);
                } else {
                  await navigator.clipboard.writeText(answer);
                }
                setCopied(true);
                scheduleTimeout(() => setCopied(false), 1500);
              }}
              onDispatchToMain={handleDispatchToMain}
              flashNotice={flashNotice}
            />
          )}

          {/* Tab 2: L0 Pomodoro & Instant Memo */}
          {tab === "tools" && (
            <PetToolsTab
              timerSec={timerSec}
              timerRunning={timerRunning}
              customMinutes={customMinutes}
              setCustomMinutes={setCustomMinutes}
              onStartTimer={(label, sec) => {
                setTimerLabel(label);
                setTimerSec(sec);
                setTimerRunning(true);
              }}
              onToggleTimerRunning={() => setTimerRunning((v) => !v)}
              onResetTimer={() => {
                setTimerRunning(false);
                setTimerSec(0);
              }}
              memoText={memoText}
              setMemoText={setMemoText}
              memoSavedMsg={memoSavedMsg}
              onSaveMemo={handleSaveMemo}
            />
          )}

          {/* Tab 3: L2 Single Agent / Workflow Dispatch & Custom Skin */}
          {tab === "workflows" && (
            <PetDispatchTab
              attachedFileRel={attachedFileRel}
              clearAttachedFile={clearAttachedFile}
              wfGoal={wfGoal}
              setWfGoal={setWfGoal}
              workflows={workflows}
              onDispatchToMain={handleDispatchToMain}
              petConfig={petConfig}
              mood={mood}
              setMood={setMood}
              onPickSkin={handlePickSkin}
              onSelectSkinPreset={handleSelectSkinPreset}
            />
          )}
        </div>
      )}

      {/* Floating Mini Status / Timer Pill above Avatar */}
      {!expanded && (bubbleNotice || timerSec > 0 || mood === "busy") && (
        <div
          onClick={() => void toggleExpanded(true, timerSec > 0 ? "tools" : "quick")}
          className="mb-1 max-w-[120px] truncate rounded-full border border-zinc-200/90 bg-white/95 px-2.5 py-0.5 text-[10.5px] font-medium text-zinc-700 shadow-md cursor-pointer"
        >
          {bubbleNotice
            ? bubbleNotice
            : timerSec > 0
              ? `🍅 ${formatTimer(timerSec)}`
              : "⚡ 执行中..."}
        </div>
      )}

      {/* Pet Avatar (Click to toggle, Drag to move, Drop file/image to process) */}
      <div
        onPointerDown={onAvatarPointerDown}
        title="点击展开/收起 · 按住拖动位置 · 拖入文件/图片秒处理 · Alt+Space 呼出"
        className="relative flex h-[106px] w-[106px] cursor-grab items-center justify-center active:cursor-grabbing"
      >
        {petConfig.skinType === "custom" && petConfig.skinPath ? (
          <img
            src={`/api/pet/skin?v=${skinVer}`}
            alt="DanCoder Pet"
            draggable={false}
            className={`h-[96px] w-[96px] select-none rounded-2xl object-contain drop-shadow-[0_8px_16px_rgba(15,23,42,0.22)] transition-transform duration-200 ${
              mood === "alert" ? "animate-bounce" : dragOver ? "scale-110 ring-2 ring-emerald-400" : "hover:scale-105"
            }`}
          />
        ) : petConfig.skinType === "sprite" ? (
          <SpriteAvatar mood={mood} blinking={blinking} dragOver={dragOver} />
        ) : (
          <img
            src={CAT_MOOD_GIFS[mood]}
            alt={`橘猫助手 (${mood})`}
            draggable={false}
            className={`h-[104px] w-[104px] select-none object-contain drop-shadow-[0_6px_14px_rgba(15,23,42,0.24)] transition-transform duration-200 ${
              dragOver ? "scale-110" : "hover:scale-105"
            }`}
          />
        )}
      </div>
    </div>
  );
};
