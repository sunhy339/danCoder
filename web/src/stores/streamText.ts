import type { TimelineItem } from "../types";

type ToolItem = Extract<TimelineItem, { kind: "tool" }>;

export function updateTool(items: TimelineItem[], callId: string, update: (item: ToolItem) => ToolItem): TimelineItem[] {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind !== "tool" || item.callId !== callId) continue;
    const next = items.slice();
    next[i] = update(item);
    return next;
  }
  return items;
}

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
