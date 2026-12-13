import { describe, expect, it } from "vitest";
import {
  activeTurnAt,
  buildLayoutOffsets,
  computeVirtualWindow,
  DisclosureMemory,
  estimateEntryHeight,
  SessionHeightStore,
} from "./virtualHeightCache";
import type { GroupedTimelineEntry } from "./activityModel";

it("tracks the last user turn at or above the scroll marker across grouped entries", () => {
  const turns = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const indices = new Map([["a", 1], ["b", 3], ["c", 4]]);
  const offsets = [0, 100, 220, 400, 560, 800];
  expect(activeTurnAt([], indices, offsets, 0)).toBeNull();
  expect([99, 100, 399, 400, 559, 560, 900].map(y => activeTurnAt(turns, indices, offsets, y)))
    .toEqual([null, "a", "a", "b", "b", "c", "c"]);
});

function makeSyntheticEntries(count: number): GroupedTimelineEntry[] {
  const out: GroupedTimelineEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (i % 2 === 0) {
      out.push({ kind: "single", item: { id: `u_${i}`, kind: "user", text: `Prompt number ${i}` } });
    } else {
      out.push({
        kind: "single",
        item: {
          id: `a_${i}`,
          kind: "assistant",
          text: `Response ${i}\n\n\`\`\`ts\nexport const n = ${i};\n\`\`\`\nDone.`,
        },
      });
    }
  }
  return out;
}

describe("Block 11: Virtual Height Cache & O(log N) Windowing", () => {
  it("evicts oldest sessions beyond LRU limit (16) and invalidates heights on width bucket change", () => {
    const store = new SessionHeightStore();
    for (let i = 0; i < 18; i++) {
      const m = store.getMap(`sess_${i}`, 20);
      m.set("row_1", 100 + i);
    }
    expect(store.size()).toBe(16);
    // sess_0 and sess_1 were evicted; sess_2 survives
    expect(store.getMap("sess_2", 20).get("row_1")).toBe(102);
    // Width bucket change clears cached measurements cleanly
    expect(store.getMap("sess_2", 25).size).toBe(0);
    // Fresh session sess_0 has empty map
    expect(store.getMap("sess_0", 20).size).toBe(0);
  });

  it("computes bounded visible windows and exact spacer heights for 500-entry transcripts", () => {
    const entries = makeSyntheticEntries(500);
    const measured = new Map<string, number>();
    measured.set("u_0", 60);
    measured.set("a_1", 240);

    const layout = buildLayoutOffsets(entries, measured, 20);
    expect(layout.offsets.length).toBe(501);
    expect(layout.heights[0]).toBe(60);
    expect(layout.heights[1]).toBe(240);
    expect(layout.offsets[1]).toBe(80); // 60 + 20 gap
    expect(layout.offsets[2]).toBe(340); // 80 + 240 + 20 gap

    // Scroll to the middle of the 500-entry conversation
    const midScroll = Math.floor(layout.totalHeight / 2);
    const win = computeVirtualWindow(layout.offsets, midScroll, 800, 400);
    const renderedCount = win.endIndex - win.startIndex + 1;

    // Must render only a small viewport + overscan slice, NOT all 500 rows!
    expect(renderedCount).toBeGreaterThan(3);
    expect(renderedCount).toBeLessThan(35);
    expect(win.topSpacerPx).toBeGreaterThan(0);
    expect(win.bottomSpacerPx).toBeGreaterThan(0);

    // Top spacer + rendered slice + bottom spacer must equal totalHeight exactly
    const renderedSpan = layout.offsets[win.endIndex + 1] - layout.offsets[win.startIndex];
    expect(win.topSpacerPx + renderedSpan + win.bottomSpacerPx).toBe(layout.totalHeight);
  });

  it("estimates higher heights for multi-line code responses than collapsed activity groups", () => {
    const collapsedGroup: GroupedTimelineEntry = {
      kind: "activity_group",
      id: "grp_1",
      items: [{ id: "t1", kind: "tool", callId: "c1", toolName: "read_file", args: {}, status: "ok", output: "" }],
    };
    const longAssistant: GroupedTimelineEntry = {
      kind: "single",
      item: {
        id: "a1",
        kind: "assistant",
        text: "Line\n".repeat(15) + "```ts\nconst x = 1;\n```",
      },
    };
    expect(estimateEntryHeight(longAssistant)).toBeGreaterThan(estimateEntryHeight(collapsedGroup) * 4);
  });

  it("remembers user-toggled disclosure states with LRU eviction across virtualization remounts (F16-2)", () => {
    const mem = new DisclosureMemory();
    mem.set("grp:g1", true);
    mem.set("row:r1", false);
    expect(mem.get("grp:g1")).toBe(true);
    expect(mem.get("row:r1")).toBe(false);
    expect(mem.get("row:missing")).toBeUndefined();

    // Fill beyond cap (256) -> oldest entries evicted while recently accessed survive
    for (let i = 0; i < 270; i++) {
      mem.set(`k_${i}`, i % 2 === 0);
    }
    expect(mem.size()).toBe(256);
    expect(mem.get("grp:g1")).toBeUndefined();
    expect(mem.get("k_269")).toBe(false);
  });
});
