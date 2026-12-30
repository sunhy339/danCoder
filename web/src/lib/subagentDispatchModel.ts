import {
  formatSubagentDisplayName,
  formatSubagentRoleLabel,
  formatSubagentStep,
  parseSubagentReport,
  type ActivityTimelineItem,
} from "./activityModel";
import { unwrapDeferredToolItem } from "./activitySubagentFormat";
import type { AppState, TimelineItem } from "../types";

export type ToolTimelineItem = Extract<TimelineItem, { kind: "tool" }>;
export type LiveSubagent = NonNullable<AppState["subagents"]>[number];
export type SubagentCardStatus = "running" | "completed" | "aborted" | "error";

export function isSubagentDispatchTool(item: ActivityTimelineItem): item is ToolTimelineItem {
  if (item.kind !== "tool") return false;
  const eff = (unwrapDeferredToolItem(item)?.toolName ?? item.toolName).toLowerCase();
  return eff === "delegate_subagent" || eff === "spawn_subagent" || eff === "check_subagent";
}

export interface SubagentCardEntry {
  key: string;
  primaryItem: ToolTimelineItem;
  primaryIdx: number;
  effToolName: string;
  agentId: string;
  title: string;
  tag: string;
  subtitle: string;
  status: SubagentCardStatus;
  durationMs: number;
  traceCount?: number;
  tokens?: number;
  liveMatch?: LiveSubagent;
  delegateArgs?: Record<string, unknown>;
}

const BACKGROUND_SPAWN_RE = /^Spawned background subagent #[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*/i;
const ID_GROUP = "([a-zA-Z0-9_-]+(?:\\.[a-zA-Z0-9_-]+)*)";
const SPAWN_HEADER_RE = new RegExp(`^Spawned background subagent #${ID_GROUP}`, "i");
const HEARTBEAT_HEADER_RE = new RegExp(
  `^(?:Wait timeout after \\d+s\\.\\s*\\n|Wait interrupted by parent abort signal\\.\\s*\\n)?Subagent #${ID_GROUP}\\s*\\(`,
  "i",
);
const SUMMARY_HEADER_RE = new RegExp(`^Subagent:\\s*${ID_GROUP}\\s*\\(([^)]*)\\)`, "i");

export function extractSubagentId(item: ToolTimelineItem, parsedId?: string): string {
  if (parsedId) return parsedId;
  const out = (item.output ?? "").replace(/\r\n/g, "\n").trimStart();
  const outMatch =
    SPAWN_HEADER_RE.exec(out) ||
    HEARTBEAT_HEADER_RE.exec(out) ||
    SUMMARY_HEADER_RE.exec(out);
  if (outMatch?.[1]?.trim()) return outMatch[1].trim();
  const args = item.args ?? {};
  for (const k of ["agent_id", "agentId", "name", "id"]) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function normalizeStatusWord(raw?: string): SubagentCardStatus | null {
  const val = raw?.trim().toLowerCase();
  if (!val) return null;
  if (val === "running" || val === "queued") return "running";
  if (val === "aborted" || val === "stopped" || val === "interrupted") return "aborted";
  if (val === "error" || val === "failed") return "error";
  if (val === "done" || val === "completed" || val === "ok") return "completed";
  return null;
}

function parseHeartbeatOrSummaryStatus(raw?: string): SubagentCardStatus | null {
  if (!raw) return null;
  const normalized = raw.replace(/\r\n/g, "\n");
  const m =
    /\|\s*status=([a-zA-Z_-]+)/i.exec(normalized) ||
    /^Status\s*:\s*([a-zA-Z_-]+)/im.exec(normalized);
  return normalizeStatusWord(m?.[1]);
}

function parseTextSummaryMeta(raw?: string): {
  role?: string;
  tokens?: number;
  preview?: string;
} | null {
  if (!raw) return null;
  const text = raw.replace(/\r\n/g, "\n").trimStart();
  const header = SUMMARY_HEADER_RE.exec(text);
  if (!header) return null;
  const role = header[2]?.trim() || undefined;
  const tokMatch = /^Status\s*:[^\n]*\btokens:\s*(\d+)/im.exec(text);
  const tokens = tokMatch ? Number(tokMatch[1]) : undefined;
  const previewIdx = text.search(/^Latest Output Preview:\s*\n/im);
  let preview: string | undefined;
  if (previewIdx >= 0) {
    const afterLabel = text.slice(previewIdx).replace(/^Latest Output Preview:\s*\n/i, "").trim();
    if (afterLabel && !/^\(still running or empty\)$/i.test(afterLabel)) {
      preview = afterLabel;
    }
  }
  return { role, tokens: tokens && Number.isFinite(tokens) ? tokens : undefined, preview };
}

function extractOneLineSummary(raw?: string): string {
  if (!raw) return "";
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*]\s*/, "").replace(/\*\*/g, "").trim())
    .filter((l) => l && !l.startsWith("```") && !l.startsWith("[Subagent"));
  return lines[0] ?? "";
}

function resolveStatus(
  item: ToolTimelineItem,
  parsedStatus?: "completed" | "aborted" | "error",
  liveStatus?: string,
  heartbeatStatus?: SubagentCardStatus | null,
  isBgAck?: boolean,
  sessionBusy: boolean = true,
): SubagentCardStatus {
  if (item.status === "running" || liveStatus === "running" || liveStatus === "queued") {
    return "running";
  }
  if (parsedStatus === "aborted" || liveStatus === "aborted" || liveStatus === "stopped") {
    return "aborted";
  }
  if (parsedStatus === "error" || liveStatus === "error" || liveStatus === "failed" || item.status === "error") {
    return "error";
  }
  const normalizedLive = normalizeStatusWord(liveStatus);
  if (normalizedLive) return normalizedLive;
  if (heartbeatStatus) return heartbeatStatus;
  if (isBgAck) return sessionBusy ? "running" : "aborted";
  return "completed";
}

export function buildSubagentEntries(
  items: readonly ActivityTimelineItem[],
  subagents?: AppState["subagents"],
  nowMs: number = Date.now(),
  options?: { sessionBusy?: boolean },
): { entries: SubagentCardEntry[]; hasDelegate: boolean } {
  const sessionBusy = options?.sessionBusy ?? true;
  const byAgent = new Map<string, SubagentCardEntry>();
  const ordered: SubagentCardEntry[] = [];
  let hasDelegate = false;

  for (let i = 0; i < items.length; i += 1) {
    const raw = items[i];
    if (!isSubagentDispatchTool(raw)) continue;
    const item = unwrapDeferredToolItem(raw) ?? raw;
    const effToolName = item.toolName.toLowerCase();
    const isDelegate = effToolName === "delegate_subagent" || effToolName === "spawn_subagent";
    if (isDelegate) hasDelegate = true;

    const parsed = parseSubagentReport(item.output);
    const summaryMeta = parsed ? null : parseTextSummaryMeta(item.output);
    const nestedReport = summaryMeta?.preview ? parseSubagentReport(summaryMeta.preview) : null;
    const effectiveParsed = parsed ?? nestedReport;

    const agentId = extractSubagentId(item, parsed?.agentId);
    const liveMatch = agentId
      ? subagents?.find((s) => s.id === agentId || s.id.toLowerCase() === agentId.toLowerCase())
      : undefined;

    const rawRole =
      effectiveParsed?.role ||
      summaryMeta?.role ||
      (typeof item.args?.role === "string" ? item.args.role : "") ||
      liveMatch?.role ||
      "";
    const rawTask =
      (typeof item.args?.task === "string" ? item.args.task : "") ||
      (typeof item.args?.prompt === "string" ? item.args.prompt : "") ||
      liveMatch?.task ||
      "";

    const roleLabel = formatSubagentRoleLabel(rawRole);
    const displayName = formatSubagentDisplayName(rawRole, rawTask, agentId);
    const title =
      agentId && rawRole && displayName.toLowerCase() !== roleLabel.toLowerCase()
        ? `${roleLabel} · ${displayName}`
        : displayName || roleLabel || "子代理";

    const tag =
      effectiveParsed?.model ||
      (rawRole && rawRole.toLowerCase() !== title.toLowerCase() ? rawRole : "") ||
      (agentId ? `#${agentId}` : "");

    const isBgAck = BACKGROUND_SPAWN_RE.test((item.output ?? "").trim());
    const heartbeatStatus = parsed ? null : parseHeartbeatOrSummaryStatus(item.output);
    const liveStatus = liveMatch?.status?.toLowerCase();
    const status = resolveStatus(item, effectiveParsed?.status, liveStatus, heartbeatStatus, isBgAck, sessionBusy);

    const liveStep = formatSubagentStep(liveMatch?.lastStep);
    const reportSource = isBgAck
      ? ""
      : effectiveParsed
        ? effectiveParsed.body
        : summaryMeta
          ? summaryMeta.preview ?? ""
          : item.output && !item.output.startsWith("{")
            ? item.output
            : "";
    const reportLine = extractOneLineSummary(reportSource);
    const taskLine = rawTask.replace(/\s+/g, " ").trim();
    const subtitle =
      status === "running"
        ? liveStep || taskLine || (isBgAck ? "已在后台启动，等待执行结果..." : "正在执行委派任务...")
        : reportLine ||
          liveStep ||
          taskLine ||
          (isBgAck && !liveMatch && !sessionBusy
            ? "历史后台派发（缺少运行状态快照）"
            : status === "aborted"
              ? "任务已中止"
              : status === "error"
                ? "任务执行失败"
                : "任务执行完成");

    const liveIsActive = liveStatus === "running" || liveStatus === "queued";
    const liveDurationMs =
      liveMatch && liveMatch.startedAt
        ? typeof liveMatch.finishedAt === "number" && liveMatch.finishedAt >= liveMatch.startedAt
          ? liveMatch.finishedAt - liveMatch.startedAt
          : liveIsActive
            ? Math.max(0, nowMs - liveMatch.startedAt)
            : 0
        : 0;
    const durationMs = Math.max(item.durationMs ?? 0, liveDurationMs);
    const traceCount = liveMatch?.traceCount;
    const tokens = effectiveParsed?.tokens ?? summaryMeta?.tokens ?? liveMatch?.tokens;

    const dedupeKey = agentId ? `agent:${agentId.toLowerCase()}` : `item:${item.id}`;
    const existing = byAgent.get(dedupeKey);
    if (existing) {
      if (isDelegate && !existing.delegateArgs) existing.delegateArgs = item.args;
      existing.durationMs = Math.max(existing.durationMs, durationMs);
      if (tag && !existing.tag) existing.tag = tag;
      if (typeof traceCount === "number" && traceCount > 0) existing.traceCount = traceCount;
      if (typeof tokens === "number" && tokens > 0) existing.tokens = tokens;
      if (liveMatch) existing.liveMatch = liveMatch;
      const existingIsNotFound =
        existing.status === "error" && /not found/i.test(existing.primaryItem.output ?? "");
      if (!isBgAck || existingIsNotFound) {
        existing.primaryItem = item;
        existing.primaryIdx = i;
        existing.status = status;
        if (rawRole && rawTask) existing.title = title;
        if (subtitle) existing.subtitle = subtitle;
      }
    } else {
      const entry: SubagentCardEntry = {
        key: `item:${item.id}`,
        primaryItem: item,
        primaryIdx: i,
        effToolName,
        agentId,
        title,
        tag,
        subtitle,
        status,
        durationMs,
        traceCount,
        tokens,
        liveMatch,
        delegateArgs: isDelegate ? item.args : undefined,
      };
      byAgent.set(dedupeKey, entry);
      ordered.push(entry);
    }
  }

  return { entries: ordered, hasDelegate };
}
