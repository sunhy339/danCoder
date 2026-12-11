export type PetMood = "idle" | "thinking" | "busy" | "happy" | "alert";
export type PetTab = "quick" | "tools" | "workflows";
export type QuickMode = "ask" | "translate" | "explain_error" | "summarize" | "polish" | "ocr";

export interface PetConfig {
  enabled: boolean;
  skinType: "orange-cat" | "sprite" | "custom";
  skinPath?: string;
  skinName?: string;
  hotkey: string;
  pomodoroMinutes: number;
}

export const CAT_MOOD_GIFS: Record<PetMood, string> = {
  idle: "/pet-cat/idle.gif",
  thinking: "/pet-cat/thinking.gif",
  busy: "/pet-cat/busy.gif",
  happy: "/pet-cat/happy.gif",
  alert: "/pet-cat/alert.gif",
};

export interface QuickImage {
  path: string;
  mimeType: string;
  dataUrl: string;
}

export interface WorkflowSummary {
  id: string;
  name: string;
  description?: string;
}

export interface ClipPreviewState {
  kind: "text" | "image" | "empty";
  summary: string;
}

export function playSoftChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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

export function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
