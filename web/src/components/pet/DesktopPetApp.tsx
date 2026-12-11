import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Bell,
  BookmarkPlus,
  Check,
  Clipboard,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Languages,
  Loader2,
  Pause,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Timer,
  Upload,
  Wand2,
  Workflow,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { Dropdown } from "../Dropdown";
import { isPlainEnter } from "../../lib/keyboard";

type PetMood = "idle" | "thinking" | "busy" | "happy" | "alert";
type PetTab = "quick" | "tools" | "workflows";
type QuickMode = "ask" | "translate" | "explain_error" | "summarize" | "polish" | "ocr";

interface PetConfig {
  enabled: boolean;
  skinType: "orange-cat" | "sprite" | "custom";
  skinPath?: string;
  skinName?: string;
  hotkey: string;
  pomodoroMinutes: number;
}

const CAT_MOOD_GIFS: Record<PetMood, string> = {
  idle: "/pet-cat/idle.gif",
  thinking: "/pet-cat/thinking.gif",
  busy: "/pet-cat/busy.gif",
  happy: "/pet-cat/happy.gif",
  alert: "/pet-cat/alert.gif",
};

interface QuickImage {
  path: string;
  mimeType: string;
  dataUrl: string;
}

interface WorkflowSummary {
  id: string;
  name: string;
  description?: string;
}

function playSoftChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const freqs = [659.25, 880];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, now + idx * 0.14);
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.38);
    });
  } catch {
    // ignore audio restrictions
  }
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const SpriteAvatar: React.FC<{ mood: PetMood; blinking: boolean; dragOver: boolean }> = ({
  mood,
  blinking,
  dragOver,
}) => {
  const glowColor =
    dragOver
      ? "#10b981"
      : mood === "thinking"
        ? "#6366f1"
        : mood === "busy"
          ? "#0ea5e9"
          : mood === "alert"
            ? "#f59e0b"
            : mood === "happy"
              ? "#22c55e"
              : "#3b82f6";

  return (
    <svg
      viewBox="0 0 100 100"
      className={`h-[82px] w-[82px] select-none drop-shadow-[0_8px_16px_rgba(15,23,42,0.22)] transition-transform duration-200 ${
        mood === "alert" ? "animate-bounce" : mood === "thinking" ? "scale-105" : "hover:scale-105"
      }`}
    >
      <defs>
        <linearGradient id="petBodyGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="65%" stopColor="#f1f5f9" />
          <stop offset="100%" stopColor="#e2e8f0" />
        </linearGradient>
        <linearGradient id="petVisorGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#1e293b" />
          <stop offset="100%" stopColor="#0f172a" />
        </linearGradient>
      </defs>

      {/* Soft ambient aura */}
      <circle cx="50" cy="54" r="38" fill={glowColor} opacity={dragOver ? 0.28 : 0.14} />

      {/* Antenna */}
      <line x1="50" y1="18" x2="50" y2="10" stroke="#94a3b8" strokeWidth="3" strokeLinecap="round" />
      <circle cx="50" cy="8" r="4.5" fill={glowColor} />

      {/* Ears */}
      <rect x="13" y="42" width="8" height="18" rx="4" fill="#cbd5e1" />
      <rect x="79" y="42" width="8" height="18" rx="4" fill="#cbd5e1" />

      {/* Main rounded body */}
      <rect
        x="18"
        y="18"
        width="64"
        height="64"
        rx="26"
        fill="url(#petBodyGrad)"
        stroke={dragOver ? "#10b981" : "#cbd5e1"}
        strokeWidth={dragOver ? "3" : "1.8"}
      />

      {/* Visor screen */}
      <rect x="26" y="32" width="48" height="32" rx="14" fill="url(#petVisorGrad)" />

      {/* Eyes */}
      {mood === "happy" ? (
        <>
          <path d="M35 48 Q40 42 45 48" stroke="#34d399" strokeWidth="3.2" fill="none" strokeLinecap="round" />
          <path d="M55 48 Q60 42 65 48" stroke="#34d399" strokeWidth="3.2" fill="none" strokeLinecap="round" />
        </>
      ) : mood === "thinking" ? (
        <>
          <circle cx="40" cy="47" r="4.2" fill="#818cf8" />
          <circle cx="60" cy="47" r="4.2" fill="#38bdf8" />
          <circle cx="41.5" cy="45.5" r="1.4" fill="#ffffff" />
          <circle cx="61.5" cy="45.5" r="1.4" fill="#ffffff" />
        </>
      ) : blinking ? (
        <>
          <line x1="35" y1="47" x2="45" y2="47" stroke="#60a5fa" strokeWidth="3" strokeLinecap="round" />
          <line x1="55" y1="47" x2="65" y2="47" stroke="#60a5fa" strokeWidth="3" strokeLinecap="round" />
        </>
      ) : (
        <>
          <ellipse cx="40" cy="47" rx="4.2" ry="5.2" fill="#60a5fa" />
          <ellipse cx="60" cy="47" rx="4.2" ry="5.2" fill="#60a5fa" />
          <circle cx="41.5" cy="45" r="1.5" fill="#ffffff" />
          <circle cx="61.5" cy="45" r="1.5" fill="#ffffff" />
        </>
      )}

      {/* Cheek blush */}
      <circle cx="32" cy="54" r="2.3" fill="#f472b6" opacity="0.45" />
      <circle cx="68" cy="54" r="2.3" fill="#f472b6" opacity="0.45" />

      {/* Mouth */}
      {mood === "alert" ? (
        <circle cx="50" cy="56" r="2.8" fill="#fbbf24" />
      ) : (
        <path d="M45 55 Q50 59 55 55" stroke="#93c5fd" strokeWidth="2.2" fill="none" strokeLinecap="round" />
      )}

      {/* Little feet */}
      <ellipse cx="38" cy="86" rx="7" ry="3.5" fill="#cbd5e1" />
      <ellipse cx="62" cy="86" rx="7" ry="3.5" fill="#cbd5e1" />
    </svg>
  );
};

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
  const [clipPreview, setClipPreview] = useState<{ kind: "text" | "image" | "empty"; summary: string }>({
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
              window.setTimeout(() => setMood((p) => (p === "happy" ? "idle" : p)), 2200);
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
  }, []);

  const flashNotice = useCallback(
    (text: string, kind: "info" | "warn" | "error" | "success" = "info", ms = 3200) => {
      setBubbleNotice(text);
      setPanelAlert({ kind, text });
      window.setTimeout(() => {
        setBubbleNotice((cur) => (cur === text ? "" : cur));
        setPanelAlert((cur) => (cur?.text === text ? null : cur));
      }, ms);
    },
    [],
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
        window.setTimeout(() => inputRef.current?.focus(), 70);
      }
    },
    [refreshClipboardPreview],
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
      window.setTimeout(() => inputRef.current?.focus(), 60);
    });
    return () => {
      off?.();
    };
  }, [refreshClipboardPreview]);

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

  // Pomodoro countdown tick
  useEffect(() => {
    if (!timerRunning || timerSec <= 0) return;
    const id = window.setInterval(() => {
      setTimerSec((prev) => {
        if (prev <= 1) {
          setTimerRunning(false);
          setMood("alert");
          playSoftChime();
          flashNotice(`⏰ ${timerLabel}时间到！`, "warn", 8000);
          window.setTimeout(() => setMood((m) => (m === "alert" ? "idle" : m)), 8000);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [timerRunning, timerSec, timerLabel, flashNotice]);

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
        window.setTimeout(() => setMood((m) => (m === "happy" ? "idle" : m)), 2000);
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
    [prompt, attachedImage, fastModelLabel, flashNotice],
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
        window.setTimeout(() => {
          setMemoSavedMsg("");
          setMood((m) => (m === "happy" ? "idle" : m));
        }, 2200);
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
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
              {/* Live Clipboard Preview Strip */}
              <div className="flex items-center justify-between gap-1.5 rounded-lg border border-zinc-200/70 bg-zinc-50/80 px-2 py-1 text-[10.5px] text-zinc-500">
                <span className="truncate">
                  {clipPreview.kind === "text"
                    ? `📋 剪贴板：${clipPreview.summary}`
                    : clipPreview.kind === "image"
                      ? `🖼️ 剪贴板：${clipPreview.summary}`
                      : "📋 剪贴板暂无内容（复制文字/截屏后点下方按钮）"}
                </span>
                <button
                  type="button"
                  title="刷新剪贴板状态"
                  onClick={() => void refreshClipboardPreview()}
                  className="shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                </button>
              </div>

              {/* Single-row compact 5 action pills */}
              <div className="grid grid-cols-5 gap-1">
                <button
                  type="button"
                  disabled={streaming}
                  onClick={() => void runClipboardAction("translate")}
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  <Languages className="h-3 w-3 shrink-0" />
                  <span>翻译</span>
                </button>
                <button
                  type="button"
                  disabled={streaming}
                  onClick={() => void runClipboardAction("explain_error")}
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 cursor-pointer"
                >
                  <Wrench className="h-3 w-3 shrink-0" />
                  <span>排错</span>
                </button>
                <button
                  type="button"
                  disabled={streaming}
                  onClick={() => void runClipboardAction("summarize")}
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700 disabled:opacity-50 cursor-pointer"
                >
                  <Clipboard className="h-3 w-3 shrink-0" />
                  <span>总结</span>
                </button>
                <button
                  type="button"
                  disabled={streaming}
                  onClick={() => void runClipboardAction("polish")}
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-700 disabled:opacity-50 cursor-pointer"
                >
                  <Wand2 className="h-3 w-3 shrink-0" />
                  <span>润色</span>
                </button>
                <button
                  type="button"
                  disabled={streaming}
                  onClick={() => void attachClipboardImage()}
                  title="读取剪贴板截屏图片"
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700 disabled:opacity-50 cursor-pointer"
                >
                  <ImageIcon className="h-3 w-3 shrink-0" />
                  <span>截屏</span>
                </button>
              </div>

              {attachedFileRel && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5">
                  <span className="min-w-0 truncate font-mono text-[10.5px] text-emerald-800" title={attachedFileRel}>
                    📎 {attachedFileRel}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleDispatchToMain(prompt.trim() || `请分析处理文件：${attachedFileRel}`, { agentId: "dancoder" })}
                      className="rounded-md bg-emerald-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
                    >
                      交给 Agent
                    </button>
                    <button
                      type="button"
                      title="移除已添加的文件"
                      onClick={clearAttachedFile}
                      className="rounded p-0.5 text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              )}

              {attachedImage && (
                <div className="flex items-center justify-between rounded-xl border border-sky-200 bg-sky-50/60 px-2.5 py-1.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <img src={attachedImage.dataUrl} alt="" className="h-7 w-7 rounded object-cover" />
                    <span className="truncate text-[11px] text-sky-900">{attachedImage.path}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAttachedImage(null)}
                    className="rounded p-0.5 text-sky-600 hover:bg-sky-100 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}

              {/* Input Row */}
              <div className="flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 focus-within:border-indigo-400">
                <input
                  ref={inputRef}
                  type="text"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onPaste={(e) => {
                    const items = e.clipboardData?.items;
                    if (!items) return;
                    for (const item of Array.from(items)) {
                      if (item.type.startsWith("image/")) {
                        e.preventDefault();
                        const file = item.getAsFile();
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = () => {
                          setAttachedImage({
                            path: file.name || "pasted-screenshot.png",
                            mimeType: file.type || "image/png",
                            dataUrl: String(reader.result || ""),
                          });
                          flashNotice("已粘贴剪贴板截图", "success", 2000);
                        };
                        reader.readAsDataURL(file);
                        return;
                      }
                    }
                  }}
                  onKeyDown={(e) => {
                    if (isPlainEnter(e) && !streaming) {
                      e.preventDefault();
                      void runQuick();
                    }
                  }}
                  placeholder="快速问一句，或拖入图片/文件..."
                  className="min-w-0 flex-1 bg-transparent text-[12px] text-zinc-800 placeholder:text-zinc-400 outline-none"
                />
                {streaming ? (
                  <button
                    type="button"
                    onClick={() => quickAbortRef.current?.abort()}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-rose-500 text-white hover:bg-rose-600 cursor-pointer"
                    title="停止"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!prompt.trim() && !attachedImage}
                    onClick={() => void runQuick()}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-zinc-900 text-white hover:bg-zinc-700 disabled:opacity-40 cursor-pointer"
                    title="发送 (Enter)"
                  >
                    <Send className="h-3 w-3" />
                  </button>
                )}
              </div>

              {/* Streaming Answer Area */}
              {(answer || streaming) && (
                <div className="flex min-h-0 flex-1 flex-col rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5">
                  <div className="max-h-[155px] overflow-y-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-zinc-800 select-text">
                    {answer || (
                      <span className="inline-flex items-center gap-1.5 text-zinc-500">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                        <span>{fastModelLabel || "快模型"} 处理中 {streamElapsedSec.toFixed(1)}s...</span>
                      </span>
                    )}
                  </div>
                  <div className="mt-2 flex items-center justify-between border-t border-zinc-200/70 pt-1.5">
                    <span className="text-[10px] text-zinc-400">{answerMeta || "快模型通道"}</span>
                    <div className="flex items-center gap-1.5">
                      {answer && (
                        <button
                          type="button"
                          onClick={async () => {
                            if (window.dancoderDesktop?.writeClipboardText) {
                              await window.dancoderDesktop.writeClipboardText(answer);
                            } else {
                              await navigator.clipboard.writeText(answer);
                            }
                            setCopied(true);
                            window.setTimeout(() => setCopied(false), 1500);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] text-zinc-600 hover:bg-zinc-100 cursor-pointer"
                        >
                          {copied ? <Check className="h-2.5 w-2.5 text-emerald-600" /> : <Copy className="h-2.5 w-2.5" />}
                          <span>{copied ? "已复制" : "复制"}</span>
                        </button>
                      )}
                      {prompt.trim() && (
                        <button
                          type="button"
                          onClick={() => void handleDispatchToMain(prompt.trim())}
                          className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                        >
                          <ExternalLink className="h-2.5 w-2.5" />
                          <span>转交主窗口</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: L0 Pomodoro & Instant Memo */}
          {tab === "tools" && (
            <div className="space-y-3 overflow-y-auto p-3">
              {/* Pomodoro card */}
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-800">
                    <Bell className="h-3.5 w-3.5 text-amber-500" />
                    <span>番茄钟 / 倒计时提醒</span>
                  </div>
                  <span className="font-mono text-[15px] font-bold text-zinc-900">
                    {formatTimer(timerSec)}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setTimerLabel("专注番茄钟");
                      setTimerSec(25 * 60);
                      setTimerRunning(true);
                    }}
                    className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                  >
                    25m 专注
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTimerLabel("短暂休息");
                      setTimerSec(5 * 60);
                      setTimerRunning(true);
                    }}
                    className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                  >
                    5m 休息
                  </button>
                  <div className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-0.5">
                    <input
                      type="number"
                      min={1}
                      max={180}
                      value={customMinutes}
                      onChange={(e) => setCustomMinutes(e.target.value)}
                      className="w-9 bg-transparent text-center font-mono text-[11px] outline-none"
                    />
                    <span className="text-[10.5px] text-zinc-400">分</span>
                    <button
                      type="button"
                      onClick={() => {
                        const mins = Math.min(180, Math.max(1, Number(customMinutes) || 15));
                        setTimerLabel(`${mins}分钟提醒`);
                        setTimerSec(mins * 60);
                        setTimerRunning(true);
                      }}
                      className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-white hover:bg-zinc-700 cursor-pointer"
                    >
                      开始
                    </button>
                  </div>
                  {timerSec > 0 && (
                    <button
                      type="button"
                      onClick={() => setTimerRunning((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                    >
                      {timerRunning ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                      <span>{timerRunning ? "暂停" : "继续"}</span>
                    </button>
                  )}
                  {timerSec > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setTimerRunning(false);
                        setTimerSec(0);
                      }}
                      className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
                      title="重置"
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>

              {/* Instant Memo -> Global Memory */}
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
                <div className="mb-1.5 flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-800">
                    <BookmarkPlus className="h-3.5 w-3.5 text-emerald-600" />
                    <span>快捷记备忘（直写 DanCoder 记忆库）</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={memoText}
                    onChange={(e) => setMemoText(e.target.value)}
                    onKeyDown={(e) => {
                      if (isPlainEnter(e)) {
                        e.preventDefault();
                        void handleSaveMemo();
                      }
                    }}
                    placeholder="记一条灵感、待办或决策，回车秒存..."
                    className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11.5px] outline-none focus:border-emerald-400"
                  />
                  <button
                    type="button"
                    disabled={!memoText.trim()}
                    onClick={() => void handleSaveMemo()}
                    className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:opacity-40 cursor-pointer"
                  >
                    存入
                  </button>
                </div>
                {memoSavedMsg && <p className="mt-1.5 text-[10.5px] text-emerald-700">{memoSavedMsg}</p>}
              </div>
            </div>
          )}

          {/* Tab 3: L2 Single Agent / Workflow Dispatch & Custom Skin */}
          {tab === "workflows" && (
            <div className="space-y-2.5 overflow-y-auto p-3">
              {/* Target Input & Removable Attached File */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-semibold text-zinc-700">直接派发给单个 Agent 或工作流</span>
                  {attachedFileRel && (
                    <span className="inline-flex max-w-[165px] items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700">
                      <span className="truncate" title={attachedFileRel}>📎 {attachedFileRel.split("/").pop()}</span>
                      <button
                        type="button"
                        title="移除已添加的文件"
                        onClick={clearAttachedFile}
                        className="shrink-0 rounded hover:bg-emerald-200/70 cursor-pointer"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={wfGoal}
                  onChange={(e) => setWfGoal(e.target.value)}
                  placeholder="输入任务要求，点下方任意 Agent 或工作流开跑..."
                  className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11.5px] outline-none focus:border-indigo-400"
                />
                {/* Single Agent 1-click pills */}
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      { id: "dancoder", label: "DanCoder" },
                      { id: "claude-code", label: "Claude Code" },
                      { id: "codex", label: "Codex" },
                      { id: "gemini", label: "Gemini" },
                      { id: "antigravity", label: "Antigravity" },
                    ] as const
                  ).map((ag) => (
                    <button
                      key={ag.id}
                      type="button"
                      onClick={() =>
                        void handleDispatchToMain(wfGoal.trim() || "请处理当前任务", {
                          agentId: ag.id,
                          openMain: true,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                    >
                      <Play className="h-2.5 w-2.5 text-indigo-500" />
                      <span>{ag.label}</span>
                    </button>
                  ))}
                </div>
                {/* Optional Workflows */}
                <div className="max-h-[82px] space-y-1 overflow-y-auto pt-0.5">
                  {workflows.slice(0, 8).map((wf) => (
                    <button
                      key={wf.id}
                      type="button"
                      onClick={() =>
                        void handleDispatchToMain(wfGoal.trim() || "请执行此工作流", {
                          workflowId: wf.id,
                          openMain: true,
                        })
                      }
                      className="flex w-full items-center justify-between rounded-lg border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-1 text-left hover:border-indigo-300 hover:bg-indigo-50/60 cursor-pointer"
                    >
                      <span className="truncate text-[11px] font-medium text-zinc-700">工作流：{wf.name}</span>
                      <Play className="h-2.5 w-2.5 shrink-0 text-indigo-600" />
                    </button>
                  ))}
                </div>
              </div>

              {/* Skin Switcher */}
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-zinc-700">桌宠外观与多状态皮肤</span>
                  <button
                    type="button"
                    onClick={() => void handlePickSkin()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                  >
                    <Upload className="h-2.5 w-2.5" />
                    <span>自定义图片</span>
                  </button>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleSelectSkinPreset("orange-cat")}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium cursor-pointer ${
                      petConfig.skinType === "orange-cat"
                        ? "border-amber-400 bg-amber-50 text-amber-900"
                        : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100"
                    }`}
                  >
                    🐱 橘猫动态 (5态)
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSelectSkinPreset("sprite")}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium cursor-pointer ${
                      petConfig.skinType === "sprite"
                        ? "border-indigo-400 bg-indigo-50 text-indigo-900"
                        : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100"
                    }`}
                  >
                    🤖 极简小精灵
                  </button>
                </div>
                {petConfig.skinType === "orange-cat" && (
                  <div className="mt-2 flex items-center justify-between gap-1">
                    {(
                      [
                        { id: "idle", label: "揣手" },
                        { id: "thinking", label: "思考" },
                        { id: "busy", label: "敲代码" },
                        { id: "happy", label: "开心" },
                        { id: "alert", label: "摇铃" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setMood(m.id)}
                        className={`flex-1 rounded-md border px-1 py-0.5 text-[10px] cursor-pointer ${
                          mood === m.id
                            ? "border-amber-400 bg-amber-100/80 font-semibold text-amber-900"
                            : "border-zinc-200 bg-white text-zinc-500 hover:bg-zinc-100"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* App Controls */}
              <div className="flex items-center justify-between border-t border-zinc-100 pt-2">
                <button
                  type="button"
                  onClick={() => void window.dancoderDesktop?.showMainWindow?.()}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span>打开主窗口</span>
                </button>
                <button
                  type="button"
                  onClick={() => void window.dancoderDesktop?.quitApp?.()}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                >
                  <Power className="h-3 w-3" />
                  <span>彻底退出</span>
                </button>
              </div>
            </div>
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
