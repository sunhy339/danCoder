import type { Terminal } from "@xterm/xterm";

export interface TerminalDrawerProps {
  workspaceRoot: string;
  termId?: string;
  embedded?: boolean;
  onClose: () => void;
}

export type TermMode = "connecting" | "pty" | "pipe";

export interface TerminalTabItem {
  id: string;
  label: string;
  title: string;
  mode: TermMode;
}

export interface TerminalInstanceHandle {
  focus: () => void;
  pasteFromClipboard: () => void;
  clear: () => void;
  interrupt: () => void;
  reset: () => void;
  fit: () => void;
}

export const URL_REGEX = /https?:\/\/[^\s"'<>()[\]{}]+/g;

export async function readSystemClipboardText(): Promise<string> {
  const desktop = (window as unknown as {
    dancoderDesktop?: { readClipboardText?: () => Promise<string> };
  }).dancoderDesktop;
  if (desktop?.readClipboardText) {
    try {
      return (await desktop.readClipboardText()) || "";
    } catch {
      // fall through to navigator.clipboard
    }
  }
  try {
    return (await navigator.clipboard?.readText()) || "";
  } catch {
    return "";
  }
}

export async function writeSystemClipboardText(text: string): Promise<void> {
  const desktop = (window as unknown as {
    dancoderDesktop?: { writeClipboardText?: (val: string) => Promise<boolean> };
  }).dancoderDesktop;
  if (desktop?.writeClipboardText) {
    try {
      await desktop.writeClipboardText(text);
      return;
    } catch {
      // fall through to navigator.clipboard
    }
  }
  try {
    await navigator.clipboard?.writeText(text);
  } catch {
    // ignore clipboard permission failure
  }
}

export function buildXtermTheme(isDark: boolean) {
  return isDark
    ? {
        background: "#121215",
        foreground: "#e4e4e7",
        cursor: "#60a5fa",
        cursorAccent: "#121215",
        selectionBackground: "rgba(96,165,250,0.32)",
        black: "#27272a",
        red: "#f87171",
        green: "#4ade80",
        yellow: "#facc15",
        blue: "#60a5fa",
        magenta: "#c084fc",
        cyan: "#22d3ee",
        white: "#e4e4e7",
      }
    : {
        background: "#ffffff",
        foreground: "#18181b",
        cursor: "#18181b",
        cursorAccent: "#ffffff",
        selectionBackground: "rgba(37,99,235,0.18)",
        black: "#18181b",
        red: "#dc2626",
        green: "#16a34a",
        yellow: "#ca8a04",
        blue: "#2563eb",
        magenta: "#9333ea",
        cyan: "#0891b2",
        white: "#71717a",
      };
}

export function registerTerminalUrlLinks(term: Terminal) {
  return term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const line = term.buffer.active.getLine(bufferLineNumber - 1);
      if (!line) {
        callback(undefined);
        return;
      }
      const text = line.translateToString(true);
      const links: Array<{
        range: { start: { x: number; y: number }; end: { x: number; y: number } };
        text: string;
        activate: () => void;
      }> = [];
      URL_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = URL_REGEX.exec(text)) !== null) {
        const url = match[0].replace(/[.,;:!?]+$/, "");
        const startX = match.index + 1;
        const endX = match.index + url.length;
        links.push({
          range: { start: { x: startX, y: bufferLineNumber }, end: { x: endX, y: bufferLineNumber } },
          text: url,
          activate: () => {
            window.open(url, "_blank", "noopener,noreferrer");
          },
        });
      }
      callback(links.length > 0 ? links : undefined);
    },
  });
}
