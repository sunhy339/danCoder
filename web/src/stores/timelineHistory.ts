import type { AppState, TimelineItem } from "../types";
import type { ChatStore } from "./chatStore";

// Keep pagination separate from SSE cursors. Capture the boundary before notice filtering.
export class TimelineHistory {
  private cursors = new Map<string, string>();
  private pending?: AbortController;

  constructor(private store: ChatStore, private visible: (item: TimelineItem) => boolean) {}

  reset(state: AppState, hydrate: boolean) {
    const previous = this.store.getSnapshot().appState;
    const changedRoot = previous?.workspaceRoot !== state.workspaceRoot;
    if (changedRoot || previous?.sessionId !== state.sessionId || hydrate) {
      this.pending?.abort();
      this.pending = undefined;
    }
    if (changedRoot) this.cursors.clear();
    if (hydrate) this.setCursor(state.sessionId, state.timeline?.[0]?.id);
  }

  forget(sid: string) {
    this.cursors.delete(sid);
  }

  private setCursor(sid: string, cursor?: string | null) {
    if (cursor && /^hist_[1-9]\d*$/.test(cursor) && cursor !== "hist_1") this.cursors.set(sid, cursor);
    else this.cursors.delete(sid);
  }

  before(sid: string) {
    return this.store.getSnapshot().appState?.sessionId === sid ? this.cursors.get(sid) : undefined;
  }

  async load(sid: string, before: string, onPrepend?: () => void) {
    const { appState } = this.store.getSnapshot();
    if (!appState || this.pending || !before || before !== this.before(sid)) return;
    const request = this.pending = new AbortController();
    const workspaceRoot = appState.workspaceRoot;
    try {
      const params = new URLSearchParams({ sessionId: sid, workspaceRoot, before });
      const res = await fetch(`/api/sessions/timeline?${params}`, { signal: request.signal, cache: "no-store" });
      if (!res.ok) throw new Error(`Timeline HTTP ${res.status}`);
      const page = await res.json();
      if (request.signal.aborted || this.before(sid) !== before) return;
      if (page.sessionId !== sid || page.workspaceRoot !== workspaceRoot || page.before !== before ||
          !Array.isArray(page.items) || (page.nextBefore !== null && page.nextBefore !== page.items[0]?.id)) {
        throw new Error("Unexpected timeline page");
      }
      const current = this.store.getSnapshot().timelinesBySession[sid];
      if (!current) return;
      const ids = new Set(current.map(item => item.id));
      const older = (page.items as TimelineItem[]).filter(item => !ids.has(item.id) && this.visible(item));
      this.setCursor(sid, page.nextBefore);
      if (older.length) onPrepend?.();
      this.store.setSessionTimeline(sid, [...older, ...current]);
    } catch (error) {
      if (!request.signal.aborted) throw error;
    } finally {
      if (this.pending === request) this.pending = undefined;
    }
  }
}
