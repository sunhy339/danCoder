export interface GeneralPrefsConfig {
  globalProxyUrl: string;
  sendKey: "enter" | "ctrl-enter";
  chatFontSize: "compact" | "normal" | "comfortable";
  desktopNotify: boolean;
  soundNotify: boolean;
  defaultEditor: "vscode" | "cursor" | "windsurf" | "explorer";
  keepAwake: boolean;
  autoLaunch: boolean;
  tavilyApiKey: string;
  braveApiKey: string;
  searxngUrl: string;
}

export function playSoftNotificationTone(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
    setTimeout(() => void ctx.close().catch(() => {}), 400);
  } catch {
    // ignore audio autoplay restrictions
  }
}

export function applyGeneralPrefsToDom(cfg: Partial<GeneralPrefsConfig>): void {
  if (cfg.chatFontSize) {
    const px = cfg.chatFontSize === "compact" ? "13px" : cfg.chatFontSize === "comfortable" ? "15px" : "14px";
    document.documentElement.style.setProperty("--dc-chat-font-size", px);
  }
  if (cfg.sendKey) {
    try {
      localStorage.setItem("dc_send_key", cfg.sendKey);
    } catch {
      // ignore
    }
  }
  if (typeof cfg.desktopNotify === "boolean") {
    try {
      localStorage.setItem("dc_desktop_notify", cfg.desktopNotify ? "1" : "0");
    } catch {
      // ignore
    }
  }
  if (typeof cfg.soundNotify === "boolean") {
    try {
      localStorage.setItem("dc_sound_notify", cfg.soundNotify ? "1" : "0");
    } catch {
      // ignore
    }
  }
  if (cfg.defaultEditor) {
    try {
      localStorage.setItem("dc_default_editor", cfg.defaultEditor);
    } catch {
      // ignore
    }
  }
  if (typeof cfg.keepAwake === "boolean") {
    const desktopBridge = window.dancoderDesktop;
    void desktopBridge?.setPreventSleep?.(cfg.keepAwake, "general")?.catch?.(() => {});
  }
  if (typeof cfg.autoLaunch === "boolean") {
    const desktopBridge = (
      window as unknown as {
        dancoderDesktop?: { setAutoLaunch?: (v: boolean) => Promise<unknown> };
      }
    ).dancoderDesktop;
    void desktopBridge?.setAutoLaunch?.(cfg.autoLaunch)?.catch?.(() => {});
  }
  window.dispatchEvent(new CustomEvent("dc-general-config-changed", { detail: cfg }));
}
