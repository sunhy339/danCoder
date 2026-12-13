import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { chatStore } from "../../stores/chatStore";

const useScrollLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function HistoryButton({ sid, box, syncTop }: {
  sid: string;
  box: React.RefObject<HTMLDivElement | null>;
  syncTop: (top: number) => void;
}) {
  const before = chatStore.history.before(sid);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const anchor = useRef<{ height: number; top: number } | null>(null);

  // Native anchoring is disabled by the virtual list. Measure only once the page is ready.
  useScrollLayout(() => {
    const el = box.current;
    const old = anchor.current;
    anchor.current = null;
    if (!el || !old) return;
    el.scrollTop = old.top + el.scrollHeight - old.height;
    syncTop(el.scrollTop);
  }, [before, box, syncTop]);

  if (!before) return null;
  async function load() {
    if (!before) return;
    setStatus("loading");
    try {
      await chatStore.history.load(sid, before, () => {
        const el = box.current;
        if (el) anchor.current = { height: el.scrollHeight, top: el.scrollTop };
      });
      setStatus("idle");
    } catch {
      setStatus("error");
    }
  }
  return (
    <button type="button" disabled={status === "loading"} onClick={load}
      className="mx-auto block pb-4 text-xs text-[var(--dc-text-2)] hover:underline disabled:opacity-60">
      {status === "loading" ? "正在加载…" : status === "error" ? "加载失败，点击重试" : "加载更早的消息"}
    </button>
  );
}
