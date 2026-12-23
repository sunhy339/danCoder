import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CAT_MOOD_GIFS,
  playSoftChime,
  type ClipPreviewState,
  type PetConfig,
  type PetMood,
  type PetTab,
  type QuickImage,
  type QuickMode,
  type WorkflowSummary,
} from "../../features/pet";
import { streamPetQuickRequest, uploadDroppedPetFile } from "../../features/pet/petQuickStream";
import { DesktopPetExpandedPanel } from "./DesktopPetExpandedPanel";
import { DesktopPetAvatar } from "./DesktopPetAvatar";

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
        await streamPetQuickRequest({
          prompt: q,
          mode,
          model: fastModelLabel || undefined,
          image: img,
          signal: abort.signal,
          onModel: (m) => setFastModelLabel(m),
          onDelta: (t) => setAnswer((prev) => prev + t),
          onDone: ({ modelUsed, firstTokenMs, totalSec }) => {
            const ttft = firstTokenMs !== null ? `首字 ${(firstTokenMs / 1000).toFixed(1)}s · ` : "";
            setAnswerMeta(`${modelUsed || "快模型"} · ${ttft}共 ${totalSec}s`);
          },
          onErrorEvent: (msg) => {
            setAnswer(`❌ ${msg}`);
            flashNotice(msg, "error", 5000);
          },
        });
        setMood("happy");
        scheduleTimeout(() => setMood((m) => (m === "happy" ? "idle" : m)), 2000);
      } catch (err) {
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
      const uploaded = await uploadDroppedPetFile(file);
      if (uploaded.kind === "image") {
        setAttachedImage(uploaded.image);
        setPrompt(`请分析这张图片：${file.name}`);
        flashNotice(`已拖入图片：${file.name}`);
      } else if (uploaded.kind === "file") {
        setAttachedFileRel(uploaded.path);
        setWfGoal(`请处理拖入的文件：${uploaded.path}`);
        setPrompt((prev) => prev || `请分析处理这个文件：${file.name}`);
        flashNotice(`已上传至工作区：${file.name}（可交给任意 Agent 或工作流）`, "success");
      } else {
        flashNotice(uploaded.error, "error");
      }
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
      <DesktopPetExpandedPanel
        expanded={expanded}
        tab={tab}
        setTab={setTab}
        mood={mood}
        setMood={setMood}
        petConfig={petConfig}
        fastModelLabel={fastModelLabel}
        setFastModelLabel={setFastModelLabel}
        availableModels={availableModels}
        panelAlert={panelAlert}
        setPanelAlert={setPanelAlert}
        clipPreview={clipPreview}
        prompt={prompt}
        setPrompt={setPrompt}
        attachedImage={attachedImage}
        setAttachedImage={setAttachedImage}
        attachedFileRel={attachedFileRel}
        answer={answer}
        answerMeta={answerMeta}
        streaming={streaming}
        streamElapsedSec={streamElapsedSec}
        copied={copied}
        setCopied={setCopied}
        quickAbortRef={quickAbortRef}
        inputRef={inputRef}
        timerSec={timerSec}
        setTimerSec={setTimerSec}
        timerRunning={timerRunning}
        setTimerRunning={setTimerRunning}
        setTimerLabel={setTimerLabel}
        customMinutes={customMinutes}
        setCustomMinutes={setCustomMinutes}
        memoText={memoText}
        setMemoText={setMemoText}
        memoSavedMsg={memoSavedMsg}
        workflows={workflows}
        wfGoal={wfGoal}
        setWfGoal={setWfGoal}
        toggleExpanded={toggleExpanded}
        flashNotice={flashNotice}
        scheduleTimeout={scheduleTimeout}
        refreshClipboardPreview={refreshClipboardPreview}
        runClipboardAction={runClipboardAction}
        runQuick={runQuick}
        attachClipboardImage={attachClipboardImage}
        handleSaveMemo={handleSaveMemo}
        handleDispatchToMain={handleDispatchToMain}
        clearAttachedFile={clearAttachedFile}
        handlePickSkin={handlePickSkin}
        handleSelectSkinPreset={handleSelectSkinPreset}
      />
      <DesktopPetAvatar
        expanded={expanded}
        bubbleNotice={bubbleNotice}
        timerSec={timerSec}
        mood={mood}
        blinking={blinking}
        dragOver={dragOver}
        skinVer={skinVer}
        petConfig={petConfig}
        toggleExpanded={toggleExpanded}
      />
    </div>
  );
};
