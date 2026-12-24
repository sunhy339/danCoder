import type { TimelineItem } from "../types";
import type { ChangedFileSummary } from "../components/chat/ChatCards";
import {
  formatCompactTokens,
  formatSubagentDisplayName,
  formatSubagentPermissionLabel,
  formatSubagentRoleLabel,
  formatSubagentStep,
  isBrowserVerifyToolName,
  parseSubagentReport,
  parseToolImageAttachmentNotice,
  unwrapDeferredToolItem,
  type ParsedSubagentReport,
} from "./activitySubagentFormat";
import {
  baseName,
  classifyTool,
  countDiffLines,
  countOutputLines,
  describeTool,
  detectShellLabel,
  fmtDuration,
  parseShellOutput,
  type ToolCategory,
  type ToolErrorSeverity,
} from "./describeToolActivity";

export {
  baseName,
  classifyTool,
  countDiffLines,
  countOutputLines,
  describeTool,
  detectShellLabel,
  fmtDuration,
  formatCompactTokens,
  formatSubagentDisplayName,
  formatSubagentPermissionLabel,
  formatSubagentRoleLabel,
  formatSubagentStep,
  parseShellOutput,
  parseSubagentReport,
  parseToolImageAttachmentNotice,
  type ParsedSubagentReport,
  type ToolCategory,
  type ToolErrorSeverity,
};

export type ActivityTimelineItem =
  | Extract<TimelineItem, { kind: "thinking" }>
  | Extract<TimelineItem, { kind: "tool" }>;

export type GroupedTimelineEntry =
  | { kind: "activity_group"; id: string; items: ActivityTimelineItem[] }
  | { kind: "single"; item: TimelineItem };


export function computeToolErrorSeverity(items: readonly ActivityTimelineItem[], index: number): ToolErrorSeverity {
  const item = items[index];
  if (!item || item.kind !== "tool" || item.status !== "error") return "none";

  // Check if any subsequent tool call in the same activity group succeeded
  for (let i = index + 1; i < items.length; i++) {
    const next = items[i];
    if (next.kind === "tool" && next.status === "ok") {
      return "recovered";
    }
  }
  return "blocking";
}

export function buildGroupSummary(items: readonly ActivityTimelineItem[]): {
  title: string;
  totalMs: number;
  running: boolean;
  hasBlockingError: boolean;
  recoveredErrorCount: number;
} {
  let edits = 0;
  let shells = 0;
  let bgStarts = 0;
  let bgStops = 0;
  let bgReads = 0;
  let subagents = 0;
  let subagentWaits = 0;
  let worktreeDiffs = 0;
  let worktreeMerges = 0;
  let worktreeDiscards = 0;
  let skills = 0;
  let reads = 0;
  let searches = 0;
  let plans = 0;
  let webs = 0;
  let browserChecks = 0;
  let memoryWrites = 0;
  let memoryReads = 0;
  let others = 0;
  let thinkingCount = 0;
  let toolCount = 0;
  let onlyToolItem: Extract<TimelineItem, { kind: "tool" }> | null = null;
  let totalMs = 0;
  let running = false;
  let hasBlockingError = false;
  let recoveredErrorCount = 0;

  const editedFiles = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind === "thinking") {
      thinkingCount++;
      if (it.streaming) running = true;
      if (it.durationMs) totalMs += it.durationMs;
      continue;
    }
    toolCount++;
    onlyToolItem = toolCount === 1 ? it : null;
    if (it.status === "running") running = true;
    if (it.durationMs) totalMs += it.durationMs;

    const severity = computeToolErrorSeverity(items, i);
    if (severity === "blocking") hasBlockingError = true;
    else if (severity === "recovered") recoveredErrorCount++;

    const effName = (unwrapDeferredToolItem(it)?.toolName ?? it.toolName).toLowerCase();
    if (effName === "load_skill") {
      skills++;
      continue;
    }
    if (effName.includes("start_background_task")) {
      bgStarts++;
      continue;
    }
    if (effName.includes("stop_background_task")) {
      bgStops++;
      continue;
    }
    if (effName.includes("read_task_output")) {
      bgReads++;
      continue;
    }

    const info = describeTool(it);
    if (info.category === "edit") {
      edits++;
      if (info.filePath) editedFiles.add(info.filePath.replace(/\\/g, "/"));
    } else if (info.category === "shell") {
      shells++;
    } else if (info.category === "subagent") {
      if (effName === "check_subagent") {
        subagentWaits++;
      } else if (effName === "manage_subagent_worktree") {
        const act = typeof it.args?.action === "string" ? it.args.action.toLowerCase() : "";
        if (act === "merge") worktreeMerges++;
        else if (act === "discard") worktreeDiscards++;
        else worktreeDiffs++;
      } else {
        subagents++;
      }
    } else if (info.category === "read") {
      reads++;
    } else if (info.category === "search") {
      searches++;
    } else if (info.category === "plan") {
      plans++;
    } else if (info.category === "web") {
      if (isBrowserVerifyToolName(effName)) browserChecks++;
      else webs++;
    } else if (info.category === "memory") {
      if (effName === "memory_write") memoryWrites++;
      else memoryReads++;
    } else {
      others++;
    }
  }

  // Single-tool activity group (with or without preceding thinking):
  // show the crisp human-readable tool action directly (Claude Code / Cursor style)
  // instead of noisy "思考 1 次、调用 1 个工具".
  if (toolCount === 1 && onlyToolItem) {
    const onlyInfo = describeTool(onlyToolItem);
    const singleLabel = onlyInfo.label.trim();
    if (singleLabel) {
      return {
        title: singleLabel.length > 60 ? `${singleLabel.slice(0, 60)}…` : singleLabel,
        totalMs,
        running,
        hasBlockingError,
        recoveredErrorCount,
      };
    }
  }

  const parts: string[] = [];
  if (skills > 0) parts.push(`加载 ${skills} 个技能`);
  if (reads > 0) parts.push(`读取 ${reads} 个文件`);
  if (edits > 0) parts.push(`编辑 ${editedFiles.size || edits} 个文件`);
  if (bgStarts > 0) parts.push(`启动 ${bgStarts} 个后台服务`);
  if (bgStops > 0) parts.push(`停止 ${bgStops} 个后台服务`);
  if (bgReads > 0) parts.push(`查看 ${bgReads} 次任务日志`);
  if (shells > 0) parts.push(`运行 ${shells} 条命令`);
  if (subagents > 0) parts.push(`委派 ${subagents} 个子代理`);
  if (subagentWaits > 0) parts.push(`等待 ${subagentWaits} 个子代理`);
  if (worktreeDiffs > 0) parts.push(`检查 ${worktreeDiffs} 个子代理分支`);
  if (worktreeMerges > 0) parts.push(`合并 ${worktreeMerges} 个子代理分支`);
  if (worktreeDiscards > 0) parts.push(`清理 ${worktreeDiscards} 个子代理分支`);
  if (searches > 0) parts.push(`搜索 ${searches} 次`);
  if (browserChecks > 0) parts.push(`页面检查 ${browserChecks} 次`);
  if (webs > 0) parts.push(`联网检索 ${webs} 次`);
  if (memoryWrites > 0) parts.push(`保存了 ${memoryWrites} 条记忆`);
  if (memoryReads > 0) parts.push(`查阅 ${memoryReads} 条记忆`);
  if (plans > 0) parts.push(`更新计划`);
  if (others > 0) parts.push(`调用 ${others} 个工具`);
  if (parts.length === 0 && thinkingCount > 0) parts.push(running ? "思考中..." : "已思考");

  return {
    title: parts.length > 0 ? parts.join("、") : "执行步骤",
    totalMs,
    running,
    hasBlockingError,
    recoveredErrorCount,
  };
}

let lastGroupedTimelineInput: readonly TimelineItem[] | null = null;
let lastGroupedTimelineOutput: GroupedTimelineEntry[] | null = null;

/**
 * Groups consecutive thinking/tool timeline records into collapsible ActivityGroup entries
 * while keeping user, assistant, approval, question, plan_approval, and notice items standalone.
 * Single-slot reference memoization avoids redundant scans across streaming re-renders.
 */
export function groupTimelineEntries(timeline: readonly TimelineItem[]): GroupedTimelineEntry[] {
  if (lastGroupedTimelineInput === timeline && lastGroupedTimelineOutput) {
    return lastGroupedTimelineOutput;
  }
  const out: GroupedTimelineEntry[] = [];
  let buf: ActivityTimelineItem[] = [];
  const flush = () => {
    if (buf.length === 0) return;
    out.push({ kind: "activity_group", id: `grp-${buf[0].id}`, items: buf });
    buf = [];
  };
  for (const item of timeline) {
    if (item.kind === "thinking" || item.kind === "tool") {
      buf.push(item);
    } else {
      flush();
      out.push({ kind: "single", item });
    }
  }
  flush();
  lastGroupedTimelineInput = timeline;
  lastGroupedTimelineOutput = out;
  return out;
}

/**
 * Extracts aggregated added/removed line counts per edited file from the most recent user turn.
 */
export function extractTurnChangedFiles(timeline: readonly TimelineItem[]): ChangedFileSummary[] {
  let lastUserIdx = -1;
  for (let i = timeline.length - 1; i >= 0; i--) {
    if (timeline[i].kind === "user") {
      lastUserIdx = i;
      break;
    }
  }
  const slice = lastUserIdx >= 0 ? timeline.slice(lastUserIdx + 1) : timeline;
  const map = new Map<string, { added: number; removed: number }>();
  for (const item of slice) {
    if (item.kind !== "tool") continue;
    const n = item.toolName.toLowerCase();
    if (!n.includes("edit") && !n.includes("write") && !n.includes("patch") && !n.includes("create_file")) {
      continue;
    }
    const args = item.args || {};
    const rawPath =
      (typeof args.path === "string" && args.path) ||
      (typeof args.file_path === "string" && args.file_path) ||
      (typeof args.filePath === "string" && args.filePath) ||
      "";
    if (!rawPath) continue;
    const stats = item.diffStats ?? countDiffLines(item.diff) ?? { added: 0, removed: 0 };
    const prev = map.get(rawPath) || { added: 0, removed: 0 };
    map.set(rawPath, { added: prev.added + stats.added, removed: prev.removed + stats.removed });
  }
  return Array.from(map.entries()).map(([path, stats]) => ({ path, ...stats }));
}
