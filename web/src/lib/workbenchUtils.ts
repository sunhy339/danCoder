import type { PlanStep } from "../types";

export type WorkbenchTabKind = "files" | "file" | "diff" | "review" | "browser" | "side_chat" | "terminal" | "deliverables";

export interface FileBadgeInfo {
  label: string;
  colorClass: string;
}

export function getFileBadge(filePath: string, kind: WorkbenchTabKind): FileBadgeInfo {
  if (kind === "diff") return { label: "DIFF", colorClass: "text-emerald-600" };
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "ts":
      return { label: "TS", colorClass: "text-blue-600" };
    case "tsx":
      return { label: "TSX", colorClass: "text-indigo-600" };
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return { label: "JS", colorClass: "text-amber-600" };
    case "html":
    case "htm":
      return { label: "HTML", colorClass: "text-orange-600" };
    case "css":
    case "scss":
      return { label: "CSS", colorClass: "text-sky-600" };
    case "json":
      return { label: "JSON", colorClass: "text-yellow-600" };
    case "md":
    case "markdown":
      return { label: "MD", colorClass: "text-zinc-500" };
    case "py":
      return { label: "PY", colorClass: "text-emerald-600" };
    default:
      return { label: ext ? ext.toUpperCase().slice(0, 4) : "FILE", colorClass: "text-zinc-500" };
  }
}

/**
 * Resolves a user-typed address bar input into a safe preview URL.
 * Rejects dangerous schemes like javascript:/vbscript:/data:.
 */
export function resolveBrowserTarget(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (/^(?:javascript|vbscript|data):/i.test(s)) return "";
  if (s.startsWith("/api/preview/")) return s;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i.test(s)) return `http://${s}`;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(s) && !s.endsWith(".html") && !s.endsWith(".htm")) {
    return `https://${s}`;
  }
  const clean = s.replace(/^\/+/, "");
  return `/api/preview/${clean}`;
}

export function normalizeWorkspaceFullPath(workspaceRoot: string, relPath?: string): string {
  const base = workspaceRoot.replace(/[\\/]+$/, "");
  if (!relPath) return base;
  const rel = relPath.replace(/^[\\/]+/, "");
  return `${base}/${rel}`;
}

export interface PlanProgressStats {
  total: number;
  done: number;
  inProgress: number;
  failed: number;
  blocked: number;
  percent: number;
}

/**
 * Returns the unresolved dependency IDs blocking a given plan step.
 */
export function getBlockingStepIds(step: PlanStep, allSteps: readonly PlanStep[]): string[] {
  if (!step.blockedBy || step.blockedBy.length === 0 || step.status === "done") return [];
  const statusById = new Map<string, PlanStep["status"]>();
  for (const s of allSteps) statusById.set(s.id, s.status);
  return step.blockedBy.filter((depId) => {
    const depStatus = statusById.get(depId);
    return depStatus !== undefined && depStatus !== "done";
  });
}

export function computePlanProgress(steps: readonly PlanStep[]): PlanProgressStats {
  const total = steps.length;
  let done = 0;
  let inProgress = 0;
  let failed = 0;
  let blocked = 0;
  for (const s of steps) {
    if (s.status === "done") done++;
    else if (s.status === "in_progress") inProgress++;
    else if (s.status === "failed") failed++;
    if (getBlockingStepIds(s, steps).length > 0) blocked++;
  }
  return {
    total,
    done,
    inProgress,
    failed,
    blocked,
    percent: total > 0 ? Math.round((done / total) * 100) : 0,
  };
}
