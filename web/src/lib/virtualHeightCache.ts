import type { GroupedTimelineEntry } from "./activityModel";

export const VIRTUALIZATION_THRESHOLD = 40;
export const DEFAULT_OVERSCAN_PX = 700;
export const DEFAULT_ROW_GAP_PX = 20;

const MAX_CACHED_SESSIONS = 16;

interface SessionHeightBucket {
  widthBucket: number;
  heights: Map<string, number>;
}

/**
 * Module-level LRU cache of measured timeline row heights keyed by sessionId.
 * Allows switching between long sessions without estimate->measure layout thrash
 * while invalidating measurements automatically if viewport width changes meaningfully.
 */
export class SessionHeightStore {
  private sessions = new Map<string, SessionHeightBucket>();

  getMap(sessionId: string, widthBucket: number): Map<string, number> {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      // Refresh LRU recency
      this.sessions.delete(sessionId);
      this.sessions.set(sessionId, existing);
      if (existing.widthBucket !== widthBucket) {
        existing.widthBucket = widthBucket;
        existing.heights.clear();
      }
      return existing.heights;
    }

    const bucket: SessionHeightBucket = { widthBucket, heights: new Map() };
    this.sessions.set(sessionId, bucket);
    while (this.sessions.size > MAX_CACHED_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
    return bucket.heights;
  }

  drop(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  size(): number {
    return this.sessions.size;
  }

  clear(): void {
    this.sessions.clear();
  }
}

export const sessionHeightStore = new SessionHeightStore();

const MAX_DISCLOSURE_ENTRIES = 256;

/**
 * Lightweight module-level LRU memory for user-toggled disclosure states
 * (ActivityGroup open/collapsed & individual tool row open/collapsed),
 * ensuring virtualization unmount/remount preserves user intent.
 */
export class DisclosureMemory {
  private map = new Map<string, boolean>();

  get(key: string): boolean | undefined {
    const val = this.map.get(key);
    if (val !== undefined) {
      this.map.delete(key);
      this.map.set(key, val);
    }
    return val;
  }

  set(key: string, open: boolean): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, open);
    while (this.map.size > MAX_DISCLOSURE_ENTRIES) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
  }

  size(): number {
    return this.map.size;
  }
}

export const disclosureMemory = new DisclosureMemory();

/**
 * Estimates initial pixel height for an unmeasured timeline entry so scrollbars
 * and offscreen turn-scrubber jumps stay accurate before ResizeObserver measures it.
 */
export function estimateEntryHeight(entry: GroupedTimelineEntry): number {
  if (entry.kind === "activity_group") {
    const anyRunning = entry.items.some(
      (it) => (it.kind === "thinking" && it.streaming) || (it.kind === "tool" && it.status === "running"),
    );
    return anyRunning ? Math.min(360, 44 + entry.items.length * 34) : 40;
  }

  const item = entry.item;
  if (item.kind === "user") {
    const lines = Math.max(1, Math.ceil(item.text.length / 56) + (item.text.match(/\n/g)?.length ?? 0));
    const imgExtra = item.images && item.images.length > 0 ? 180 : 0;
    return Math.min(480, 46 + lines * 24 + imgExtra);
  }
  if (item.kind === "assistant") {
    const len = item.text.length;
    const newlines = item.text.match(/\n/g)?.length ?? 0;
    const codeFences = Math.floor((item.text.match(/```/g)?.length ?? 0) / 2);
    const estLines = Math.max(2, Math.ceil(len / 72) + Math.round(newlines * 0.7));
    return Math.min(1200, 36 + estLines * 24 + codeFences * 90);
  }
  if (item.kind === "notice") {
    const lines = Math.max(1, (item.text.match(/\n/g)?.length ?? 0) + 1);
    return Math.min(320, 36 + lines * 20);
  }
  if (item.kind === "approval" || item.kind === "question") {
    return item.resolved ? 36 : 120;
  }
  if (item.kind === "plan_approval") {
    return item.resolved ? 34 : 112;
  }
  return 64;
}

export interface LayoutMetrics {
  /** Cumulative top offsets; length = entries.length + 1; offsets[N] = totalHeight */
  offsets: number[];
  heights: number[];
  totalHeight: number;
}

export function buildLayoutOffsets(
  entries: readonly GroupedTimelineEntry[],
  measured: ReadonlyMap<string, number>,
  gapPx = DEFAULT_ROW_GAP_PX,
): LayoutMetrics {
  const n = entries.length;
  const offsets = new Array<number>(n + 1);
  const heights = new Array<number>(n);
  let y = 0;

  for (let i = 0; i < n; i++) {
    offsets[i] = y;
    const entry = entries[i];
    const id = entry.kind === "activity_group" ? entry.id : entry.item.id;
    const rawH = measured.get(id);
    const h = rawH !== undefined && Number.isFinite(rawH) && rawH > 0 ? rawH : estimateEntryHeight(entry);
    heights[i] = h;
    y += h + (i < n - 1 ? gapPx : 0);
  }
  offsets[n] = y;

  return { offsets, heights, totalHeight: y };
}

// User turns follow the same order as the layout, even with grouped tools between them.
export function activeTurnAt(turns: readonly { id: string }[], indices: ReadonlyMap<string, number>, offsets: readonly number[], y: number) {
  let lo = 0, hi = turns.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[indices.get(turns[mid].id)!] <= y) lo = mid + 1;
    else hi = mid;
  }
  return turns[lo - 1]?.id ?? null;
}

export interface VirtualWindow {
  startIndex: number;
  endIndex: number; // inclusive
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
}

/**
 * O(log N) binary-search window calculation over prefix-sum offsets.
 */
export function computeVirtualWindow(
  offsets: readonly number[],
  scrollTop: number,
  viewportHeight: number,
  overscanPx = DEFAULT_OVERSCAN_PX,
  pinTail = false,
): VirtualWindow {
  const n = Math.max(0, offsets.length - 1);
  if (n === 0) {
    return { startIndex: 0, endIndex: -1, topSpacerPx: 0, bottomSpacerPx: 0, totalHeightPx: 0 };
  }

  const totalHeightPx = offsets[n];
  const minY = Math.max(0, scrollTop - overscanPx);
  const maxY = Math.max(viewportHeight, scrollTop + viewportHeight + overscanPx);

  // Binary search first index whose bottom (offsets[i + 1]) >= minY
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1] < minY) lo = mid + 1;
    else hi = mid;
  }
  const startIndex = lo;

  // Binary search last index whose top (offsets[i]) <= maxY
  lo = startIndex;
  hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (offsets[mid] <= maxY) lo = mid;
    else hi = mid - 1;
  }
  const endIndex = pinTail ? n - 1 : lo;

  const topSpacerPx = offsets[startIndex];
  const bottomSpacerPx = Math.max(0, totalHeightPx - offsets[endIndex + 1]);

  return {
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx,
  };
}
