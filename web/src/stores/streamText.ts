import type { TimelineItem } from "../types";

export function appendStreamText(items: TimelineItem[], id: string, kind: "assistant" | "thinking", delta: string): TimelineItem[] {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.id !== id || item.kind !== kind) continue;
    const next = items.slice();
    next[i] = { ...item, text: item.text + delta };
    return next;
  }
  return items;
}
