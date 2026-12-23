import type { SessionSummary } from "../../types";

export function sameWorkspacePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return norm(a) === norm(b);
}

export function formatRelTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}小时前`;
  return `${Math.floor(hrs / 24)}天前`;
}

export function groupSessionsByTime(
  sessions: SessionSummary[],
  pinnedIds: string[],
): Array<{ label: string; items: SessionSummary[] }> {
  const pinnedSet = new Set(pinnedIds);
  const pinned: SessionSummary[] = [];
  const today: SessionSummary[] = [];
  const yesterday: SessionSummary[] = [];
  const last7Days: SessionSummary[] = [];
  const earlier: SessionSummary[] = [];

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfLast7Days = startOfToday - 7 * 24 * 60 * 60 * 1000;

  for (const s of sessions) {
    if (pinnedSet.has(s.sessionId)) pinned.push(s);
    else if (s.createdAt >= startOfToday) today.push(s);
    else if (s.createdAt >= startOfYesterday) yesterday.push(s);
    else if (s.createdAt >= startOfLast7Days) last7Days.push(s);
    else earlier.push(s);
  }

  return [
    { label: "置顶", items: pinned },
    { label: "今天", items: today },
    { label: "昨天", items: yesterday },
    { label: "近 7 天", items: last7Days },
    { label: "更早", items: earlier },
  ].filter((g) => g.items.length > 0);
}
