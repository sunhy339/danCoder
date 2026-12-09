import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  BarChart3,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Coins,
  Command,
  Cpu,
  ExternalLink,
  FileCode2,
  Layers,
  List,
  MessageCircle,
  Minimize2,
  PanelRightOpen,
  Pause,
  Play,
  Repeat,
  Square,
  Target,
  Terminal,
  Workflow,
  XCircle,
} from "lucide-react";
import { MarkdownView } from "../MarkdownView";

export interface SlashCommandCardProps {
  text: string;
  onPrefillComposer: (text: string) => void;
  onQuickCommand: (cmd: string) => void;
  onOpenWorkflowPane?: () => void;
  onOpenWorkflowStudio?: () => void;
  onOpenDiffTab?: (relPath: string) => void;
}

interface ParsedWorkflowDeliveryReport {
  runId: string;
  workflowName: string;
  goal?: string;
  ok: boolean;
  durationMs: number;
  changedFiles: string[];
  nodes: Array<{
    nodeId: string;
    name: string;
    agent: string;
    status: "done" | "error" | "skipped";
    durationMs: number;
    error?: string;
    progressLogs?: string[];
    preview?: string;
  }>;
  bodyMarkdown: string;
}

function parseWorkflowDeliveryReport(text: string): ParsedWorkflowDeliveryReport | null {
  const m = /^<!-- DANCODER_WF_REPORT:([\s\S]*?) -->\r?\n/.exec(text);
  if (!m) return null;
  try {
    const meta = JSON.parse(m[1].replace(/--\\>/g, "-->")) as Omit<ParsedWorkflowDeliveryReport, "bodyMarkdown">;
    const rest = text.slice(m[0].length);
    const bodyLines = rest.split(/\r?\n/);
    let startIdx = 0;
    if (bodyLines[0]?.startsWith("### ACP 工作流交付：")) startIdx = 1;
    if (bodyLines[startIdx]?.startsWith("- **状态**：")) startIdx += 1;
    while (startIdx < bodyLines.length && bodyLines[startIdx].trim() === "") startIdx += 1;
    let endIdx = bodyLines.length;
    if (endIdx > startIdx && bodyLines[endIdx - 1]?.startsWith("**本次涉及文件 (")) {
      endIdx -= 1;
      while (endIdx > startIdx && bodyLines[endIdx - 1].trim() === "") endIdx -= 1;
    }
    const bodyMarkdown = bodyLines.slice(startIdx, endIdx).join("\n").trim();
    return {
      ...meta,
      changedFiles: Array.isArray(meta.changedFiles) ? meta.changedFiles : [],
      nodes: Array.isArray(meta.nodes) ? meta.nodes : [],
      bodyMarkdown,
    };
  } catch {
    return null;
  }
}

interface ParsedWorkflowRow {
  id: string;
  name: string;
  steps: Array<{ label: string; agent?: string }>;
  description?: string;
}

interface ParsedHarnessRow {
  id: string;
  name: string;
  available: boolean;
  command: string;
}

interface ParsedContextStats {
  sessionId?: string;
  model?: string;
  effort?: string;
  mode?: string;
  sandbox?: string;
  estimatedTokens: number;
  maxTokens: number;
  pct: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd?: string;
}

interface ParsedHelpEntry {
  cmd: string;
  desc: string;
}

interface ParsedBtwCard {
  question: string;
  answer: string;
}

interface ParsedGoalCard {
  id: string;
  goal: string;
  statusLabel: string;
  isRunning: boolean;
  isPaused: boolean;
  isCompleted: boolean;
  iteration: number;
  maxIterations: number;
  costText: string;
  verifyCommand?: string;
  note?: string;
  recentLogs: string[];
}

function parseBtwCard(text: string): ParsedBtwCard | null {
  if (!text.startsWith("### 💬 旁路快问（/btw）")) return null;
  const lines = text.split(/\r?\n/).slice(1);
  let question = "";
  const bodyLines: string[] = [];
  let inBody = false;
  for (const line of lines) {
    if (!inBody && line.startsWith("> ")) {
      question = line.slice(2).trim();
      inBody = true;
      continue;
    }
    if (line.trim().startsWith("_此问答未写入主会话历史")) continue;
    bodyLines.push(line);
  }
  const answer = bodyLines.join("\n").trim();
  if (!question || !answer) return null;
  return { question, answer };
}

interface ParsedInsightsCard {
  days: number;
  sessions: number;
  turns: number;
  cacheRate: number;
  costUsd: string;
  totalTokens: number;
  models: string[];
  tools: Array<{ name: string; count: number; errors: number }>;
}

interface ParsedLoopListCard {
  jobs: Array<{ id: string; interval: string; runs: number; command: string }>;
}

function parseInsightsCard(text: string): ParsedInsightsCard | null {
  const head = /^### 📊 使用洞察报告（最近\s*(\d+)\s*天）/.exec(text);
  if (!head) return null;
  const days = Number(head[1]) || 7;
  const overview = /会话\s*\*\*(\d+)\*\*\s*个\s*·\s*对话轮次\s*\*\*(\d+)\*\*\s*轮\s*·\s*缓存命中率\s*\*\*(\d+)%\*\*\s*·\s*预估费用\s*\*\*\$([\d.]+)\*\*/.exec(text);
  if (!overview) return null;
  const totalTokens = Number(/总计\s*(\d+)/.exec(text)?.[1] ?? 0);
  const modelsLine = /-\s+\*\*常用模型\*\*：([^\n]+)/.exec(text)?.[1] ?? "";
  const models = modelsLine
    ? modelsLine
        .split("·")
        .map((s) => s.replace(/`/g, "").trim())
        .filter(Boolean)
    : [];
  const tools: Array<{ name: string; count: number; errors: number }> = [];
  const toolIdx = text.indexOf("**高频工具调用");
  if (toolIdx !== -1) {
    for (const line of text.slice(toolIdx).split(/\r?\n/).slice(1)) {
      const m = /^-\s+`([^`]+)`\s*·\s*(\d+)\s*次(?:\s*·\s*失败\s*(\d+))?/.exec(line.trim());
      if (m) tools.push({ name: m[1], count: Number(m[2]), errors: Number(m[3] ?? 0) });
    }
  }
  return {
    days,
    sessions: Number(overview[1]),
    turns: Number(overview[2]),
    cacheRate: Number(overview[3]),
    costUsd: overview[4],
    totalTokens,
    models,
    tools,
  };
}

function parseLoopListCard(text: string): ParsedLoopListCard | null {
  if (!text.startsWith("### 🔁 会话定时轮询（")) return null;
  const jobs: Array<{ id: string; interval: string; runs: number; command: string }> = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^-\s+\*\*([^*]+)\*\*\s*·\s*每\s*`([^`]+)`\s*·\s*已执行\s*(\d+)\s*次[^·]*·\s*`([^`]+)`/.exec(
      line.trim(),
    );
    if (m) {
      jobs.push({ id: m[1].trim(), interval: m[2].trim(), runs: Number(m[3]), command: m[4].trim() });
    }
  }
  return jobs.length > 0 ? { jobs } : null;
}

function parseGoalCard(text: string): ParsedGoalCard | null {
  const head = /^### 🎯 Goal 状态 · `([^`]+)`/.exec(text);
  if (!head) return null;
  const id = head[1].trim();
  const goal = /-\s+\*\*目标\*\*：([^\n]+)/.exec(text)?.[1]?.trim() ?? "";
  const statusLine = /-\s+\*\*状态\*\*：([^\n]+)/.exec(text)?.[1]?.trim() ?? "";
  const iterMatch = /第\s*\*\*(\d+)\/(\d+)\*\*\s*轮/.exec(statusLine);
  const iteration = iterMatch ? Number(iterMatch[1]) : 0;
  const maxIterations = iterMatch ? Number(iterMatch[2]) : 10;
  const statusLabel = statusLine.split("·")[0]?.trim() ?? statusLine;
  const costText = /-\s+\*\*累计花费\*\*：([^\n]+)/.exec(text)?.[1]?.trim() ?? "$0.0000";
  const verifyCommand = /-\s+\*\*验收门禁\*\*：`([^`]+)`/.exec(text)?.[1]?.trim();
  const note = /-\s+\*\*当前说明\*\*：([^\n]+)/.exec(text)?.[1]?.trim();
  const recentLogs: string[] = [];
  const logIdx = text.indexOf("**最近迭代**：");
  if (logIdx !== -1) {
    for (const line of text.slice(logIdx).split(/\r?\n/).slice(1)) {
      const m = /^-\s+(.+)$/.exec(line.trim());
      if (m) recentLogs.push(m[1].trim());
    }
  }
  return {
    id,
    goal,
    statusLabel,
    isRunning: statusLabel.includes("运行中"),
    isPaused: statusLabel.includes("已暂停") || statusLabel.includes("已停止"),
    isCompleted: statusLabel.includes("已完成"),
    iteration,
    maxIterations,
    costText,
    verifyCommand,
    note,
    recentLogs,
  };
}

function parseWorkflowList(text: string): ParsedWorkflowRow[] | null {
  if (!text.startsWith("### 可用 ACP 多节点工作流")) return null;
  const lines = text.split(/\r?\n/);
  const rows: ParsedWorkflowRow[] = [];
  for (const raw of lines) {
    const mainMatch = /^-\s+\*\*([^*]+)\*\*（([^）]+)）\s*·\s*(.+)$/.exec(raw.trim());
    if (mainMatch) {
      const id = mainMatch[1].trim();
      const name = mainMatch[2].trim();
      const chainRaw = mainMatch[3].trim();
      const steps = chainRaw
        .split(/\s*→\s*/)
        .map((seg) => {
          const m = /^(.*?)\[([^\]]+)\]$/.exec(seg.trim());
          if (m) return { label: m[1].trim(), agent: m[2].trim() };
          return { label: seg.trim() };
        })
        .filter((s) => s.label);
      rows.push({ id, name, steps });
      continue;
    }
    const descMatch = /^\s+-\s+(.+)$/.exec(raw);
    if (descMatch && rows.length > 0 && !rows[rows.length - 1].description) {
      rows[rows.length - 1].description = descMatch[1].trim();
    }
  }
  return rows.length > 0 ? rows : null;
}

function parseHarnessList(text: string): ParsedHarnessRow[] | null {
  if (!text.startsWith("### ACP 外部 Harness")) return null;
  const lines = text.split(/\r?\n/);
  const rows: ParsedHarnessRow[] = [];
  for (const raw of lines) {
    const m = /^-\s+\*\*([^*]+)\*\*（([^）]+)）\s*·\s*(✅|⚠️|❌)?\s*([^·]+?)\s*·\s*(.+)$/.exec(raw.trim());
    if (m) {
      const id = m[1].trim();
      const name = m[2].trim();
      const icon = m[3] || "";
      const statusText = m[4].trim();
      const available = icon === "✅" || statusText.includes("可用");
      const command = m[5].trim().replace(/^`|`$/g, "");
      rows.push({ id, name, available, command });
    }
  }
  return rows.length > 0 ? rows : null;
}

function parseContextSummary(text: string): ParsedContextStats | null {
  if (!text.includes("Estimated Context:") || !text.includes("Cumulative Usage:")) return null;
  const sessionId = /Session:\s*(\S+)/.exec(text)?.[1];
  const modelLine = /Model:\s*([^\n]+)/.exec(text)?.[1] ?? "";
  const model = /^([^\s(]+)/.exec(modelLine)?.[1];
  const effort = /effort:\s*([^,)]+)/.exec(modelLine)?.[1]?.trim();
  const mode = /Mode:\s*([^|]+)/.exec(modelLine)?.[1]?.trim();
  const sandbox = /Sandbox:\s*(\S+)/.exec(modelLine)?.[1]?.trim();

  const ctxMatch = /Estimated Context:\s*~?(\d+)\s*\/\s*(\d+)\s*tokens\s*\((\d+)%\)/.exec(text);
  const usageMatch = /Cumulative Usage:\s*prompt=(\d+),\s*completion=(\d+),\s*cached=(\d+),\s*total=(\d+)/.exec(text);
  const costUsd = /Estimated Cost:\s*~?\$?([\d.]+)/.exec(text)?.[1];

  if (!ctxMatch || !usageMatch) return null;
  return {
    sessionId,
    model,
    effort,
    mode,
    sandbox,
    estimatedTokens: Number(ctxMatch[1]),
    maxTokens: Number(ctxMatch[2]),
    pct: Number(ctxMatch[3]),
    promptTokens: Number(usageMatch[1]),
    completionTokens: Number(usageMatch[2]),
    cachedTokens: Number(usageMatch[3]),
    totalTokens: Number(usageMatch[4]),
    costUsd,
  };
}

function parseHelpList(text: string): ParsedHelpEntry[] | null {
  if (!text.startsWith("Available Slash Commands:")) return null;
  const lines = text.split(/\r?\n/).slice(1);
  const items: ParsedHelpEntry[] = [];
  for (const line of lines) {
    const m = /^\s{2}(\S+(?:\s+[^\s]{1,22})*?)\s{2,}(.+)$/.exec(line);
    if (m) {
      items.push({ cmd: m[1].trim(), desc: m[2].trim() });
    }
  }
  return items.length >= 5 ? items : null;
}

function hasMarkdownFormatting(text: string): boolean {
  return (
    /(?:^|\n)#{1,4}\s+\S/.test(text) ||
    /\*\*[^*\n]+\*\*/.test(text) ||
    /(?:^|\n)\|[^|\n]+\|/.test(text) ||
    /```[\s\S]*?```/.test(text) ||
    /`[^`\n]+`/.test(text)
  );
}

function fmtNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

const AGENT_BADGE_COLORS: Record<string, string> = {
  dancoder: "bg-indigo-50 text-indigo-700 border-indigo-200/80",
  "claude-code": "bg-amber-50 text-amber-700 border-amber-200/80",
  codex: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
  gemini: "bg-sky-50 text-sky-700 border-sky-200/80",
  antigravity: "bg-violet-50 text-violet-700 border-violet-200/80",
};

const HELP_GROUPS: Array<{ title: string; prefixes: string[] }> = [
  { title: "编排与审查", prefixes: ["/goal", "/loop", "/grill", "/wf", "/workflow", "/acp", "/review", "/ultrareview", "/plan", "/execute", "/team"] },
  { title: "上下文与会话", prefixes: ["/btw", "/branch", "/undo", "/handoff", "/compact", "/context", "/cost", "/insights", "/clear", "/resume", "/rewind", "/diff", "/commit"] },
  { title: "模型与权限", prefixes: ["/model", "/provider", "/effort", "/mode", "/sandbox", "/permissions", "/config"] },
  { title: "记忆与扩展", prefixes: ["/init", "/learn", "/memory", "/dream", "/evolve", "/skills", "/mcp", "/plugins", "/agents", "/subagents", "/tools", "/hooks", "/lsp", "/repomap", "/tasks", "/doctor"] },
];

export const SlashCommandCard: React.FC<SlashCommandCardProps> = ({
  text,
  onPrefillComposer,
  onQuickCommand,
  onOpenWorkflowPane,
  onOpenWorkflowStudio,
  onOpenDiffTab,
}) => {
  const [wfTraceOpen, setWfTraceOpen] = useState(false);
  const wfDelivery = useMemo(() => parseWorkflowDeliveryReport(text), [text]);
  const workflows = useMemo(() => parseWorkflowList(text), [text]);
  const harnesses = useMemo(() => parseHarnessList(text), [text]);
  const contextStats = useMemo(() => parseContextSummary(text), [text]);
  const helpItems = useMemo(() => parseHelpList(text), [text]);
  const btwCard = useMemo(() => parseBtwCard(text), [text]);
  const goalCard = useMemo(() => parseGoalCard(text), [text]);
  const insightsCard = useMemo(() => parseInsightsCard(text), [text]);
  const loopCard = useMemo(() => parseLoopListCard(text), [text]);

  // 0c. /insights usage analytics dashboard card
  if (insightsCard) {
    const maxToolCount = Math.max(1, ...insightsCard.tools.map((t) => t.count));
    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
              <BarChart3 className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">
              使用洞察报告（最近 {insightsCard.days} 天）
            </span>
          </div>
          <div className="flex items-center gap-1">
            {[7, 30].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onQuickCommand(`/insights ${d}`)}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                  insightsCard.days === d
                    ? "bg-sky-600 text-white"
                    : "border border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                }`}
              >
                {d}天
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-3 p-3.5">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">会话 / 轮次</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                {insightsCard.sessions} / {insightsCard.turns}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">总 Token</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                {fmtNum(insightsCard.totalTokens)}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">缓存命中率</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-emerald-600 tabular-nums">
                {insightsCard.cacheRate}%
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">预估费用</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                ${insightsCard.costUsd}
              </div>
            </div>
          </div>

          {insightsCard.tools.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-[var(--dc-muted)]">高频工具调用</div>
              {insightsCard.tools.map((t) => {
                const widthPct = Math.max(6, Math.round((t.count / maxToolCount) * 100));
                return (
                  <div key={t.name} className="flex items-center gap-2 text-[11.5px]">
                    <code className="w-32 shrink-0 truncate font-mono text-zinc-700" title={t.name}>
                      {t.name}
                    </code>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-zinc-100">
                      <div className="h-full rounded-full bg-sky-500/80" style={{ width: `${widthPct}%` }} />
                    </div>
                    <span className="w-16 shrink-0 text-right font-mono text-[11px] text-zinc-500 tabular-nums">
                      {t.count}次{t.errors > 0 ? ` (${t.errors}错)` : ""}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {insightsCard.models.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--dc-border)] pt-2 text-[11px] text-[var(--dc-muted)]">
              <span>常用模型：</span>
              {insightsCard.models.map((m) => (
                <span key={m} className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-zinc-600">
                  {m}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 0d. /loop active session timers card
  if (loopCard) {
    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
              <Repeat className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">
              会话定时轮询（{loopCard.jobs.length} 个运行中）
            </span>
          </div>
          <button
            type="button"
            onClick={() => onQuickCommand("/loop stop all")}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11.5px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
          >
            <Square className="h-3 w-3" />
            <span>停止全部</span>
          </button>
        </div>
        <div className="divide-y divide-[var(--dc-border)]">
          {loopCard.jobs.map((j) => (
            <div key={j.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <code className="rounded bg-violet-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-violet-700">
                    每 {j.interval}
                  </code>
                  <span className="truncate text-[12.5px] font-medium text-[var(--dc-text)]">{j.command}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--dc-muted)]">
                  ID: {j.id} · 已执行 {j.runs} 次
                </div>
              </div>
              <button
                type="button"
                onClick={() => onQuickCommand(`/loop stop ${j.id}`)}
                className="shrink-0 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
              >
                停止
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 0a. /btw side-question ephemeral card
  if (btwCard) {
    return (
      <div className="overflow-hidden rounded-xl border border-indigo-200/70 bg-indigo-50/30 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
        <div className="flex items-center justify-between gap-2 border-b border-indigo-100/80 bg-indigo-50/60 px-3.5 py-2">
          <div className="flex items-center gap-1.5">
            <MessageCircle className="h-3.5 w-3.5 text-indigo-600" />
            <span className="text-[12px] font-semibold text-indigo-900">旁路快问 · /btw</span>
          </div>
          <span className="rounded-full bg-white/80 px-2 py-0.5 text-[10.5px] font-medium text-indigo-600">
            不写入主上下文
          </span>
        </div>
        <div className="space-y-2 px-3.5 py-2.5">
          <div className="rounded-lg bg-white/75 px-2.5 py-1.5 text-[12px] font-medium text-zinc-700">
            {btwCard.question}
          </div>
          <div className="text-[13px] text-[var(--dc-text)]">
            <MarkdownView content={btwCard.answer} />
          </div>
        </div>
      </div>
    );
  }

  // 0b. /goal autonomous loop status card
  if (goalCard) {
    const pct =
      goalCard.maxIterations > 0
        ? Math.min(100, Math.round((goalCard.iteration / goalCard.maxIterations) * 100))
        : 0;
    const barColor = goalCard.isCompleted
      ? "bg-emerald-500"
      : goalCard.isRunning
        ? "bg-indigo-500"
        : "bg-amber-500";
    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Target className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">长任务 Goal</span>
            <code className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-600">
              {goalCard.id}
            </code>
            <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 shadow-[0_0_0_1px_rgba(0,0,0,0.06)]">
              {goalCard.statusLabel}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {goalCard.isRunning ? (
              <>
                <button
                  type="button"
                  onClick={() => onQuickCommand("/goal pause")}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11.5px] font-medium text-amber-800 hover:bg-amber-100 cursor-pointer"
                >
                  <Pause className="h-3 w-3" />
                  <span>暂停</span>
                </button>
                <button
                  type="button"
                  onClick={() => onQuickCommand("/goal stop")}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11.5px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                >
                  <Square className="h-3 w-3" />
                  <span>停止</span>
                </button>
              </>
            ) : (
              !goalCard.isCompleted && (
                <button
                  type="button"
                  onClick={() => onQuickCommand(`/goal resume ${goalCard.id}`)}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-indigo-700 cursor-pointer"
                >
                  <Play className="h-3 w-3 fill-current" />
                  <span>继续推进</span>
                </button>
              )
            )}
            <button
              type="button"
              onClick={() => onQuickCommand("/goal list")}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
            >
              <List className="h-3 w-3" />
              <span>历史</span>
            </button>
          </div>
        </div>

        <div className="space-y-2.5 p-3.5">
          <div className="text-[13px] font-medium leading-relaxed text-[var(--dc-text)]">{goalCard.goal}</div>
          <div>
            <div className="mb-1 flex items-center justify-between text-[11.5px] text-[var(--dc-muted)]">
              <span>
                迭代进度：第 <strong className="text-[var(--dc-text)]">{goalCard.iteration}</strong> /{" "}
                {goalCard.maxIterations} 轮
              </span>
              <span className="font-mono tabular-nums">费用：{goalCard.costText}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
              <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${Math.max(4, pct)}%` }} />
            </div>
          </div>
          {goalCard.verifyCommand && (
            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--dc-muted)]">
              <Terminal className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              <span>验收门禁：</span>
              <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-700">
                {goalCard.verifyCommand}
              </code>
            </div>
          )}
          {goalCard.note && (
            <div className="rounded-lg bg-amber-50/70 px-2.5 py-1.5 text-[12px] text-amber-800">{goalCard.note}</div>
          )}
          {goalCard.recentLogs.length > 0 && (
            <div className="space-y-1 border-t border-[var(--dc-border)] pt-2">
              {goalCard.recentLogs.map((log, i) => (
                <div key={i} className="truncate text-[11.5px] text-[var(--dc-text-2)]">
                  {log}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 0. Clean 3-Layer Workflow Delivery Card (collapsible trace + pure Markdown answer + clickable changed files)
  if (wfDelivery) {
    return (
      <div className="overflow-hidden rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2">
          <button
            type="button"
            onClick={() => setWfTraceOpen((v) => !v)}
            className="inline-flex min-w-0 items-center gap-2 text-left cursor-pointer"
          >
            {wfDelivery.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
            )}
            <span className="truncate text-[12.5px] font-semibold text-[var(--dc-text)]">
              工作流「{wfDelivery.workflowName}」{wfDelivery.ok ? "已完成" : "含失败节点"}
            </span>
            <span className="shrink-0 font-mono text-[11px] text-[var(--dc-muted)]">
              {wfDelivery.nodes.length} 节点 · {(wfDelivery.durationMs / 1000).toFixed(1)}s
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 text-[10.5px] text-zinc-600 hover:bg-zinc-50">
              {wfTraceOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              <span>{wfTraceOpen ? "收起过程" : "查看各节点过程"}</span>
            </span>
          </button>
          {onOpenWorkflowPane && (
            <button
              type="button"
              onClick={onOpenWorkflowPane}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[11px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
            >
              <PanelRightOpen className="h-3 w-3" />
              <span>侧栏追踪</span>
            </button>
          )}
        </div>

        {wfTraceOpen && (
          <div className="space-y-1.5 border-b border-[var(--dc-border)] bg-zinc-50/70 px-3.5 py-2.5">
            {wfDelivery.nodes.map((n, idx) => (
              <div key={`${n.nodeId}_${idx}`} className="rounded-lg border border-zinc-200/80 bg-white px-2.5 py-1.5">
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="font-medium text-zinc-800">
                    {n.status === "done" ? "✅" : n.status === "error" ? "❌" : "⏭️"} {n.name}
                    <span className="ml-1.5 font-mono text-[10px] text-zinc-400">{n.agent}</span>
                  </span>
                  <span className="font-mono text-[10px] text-zinc-400">{(n.durationMs / 1000).toFixed(1)}s</span>
                </div>
                {n.progressLogs && n.progressLogs.length > 0 && (
                  <div className="mt-1 space-y-0.5 border-t border-zinc-100 pt-1 font-mono text-[10px] text-zinc-500">
                    {n.progressLogs.map((ln, i) => (
                      <div key={i} className="truncate">
                        • {ln}
                      </div>
                    ))}
                  </div>
                )}
                {n.error && <div className="mt-1 text-[11px] text-rose-600">{n.error}</div>}
              </div>
            ))}
          </div>
        )}

        <div className="px-4 py-3 text-[13px] text-[var(--dc-text)]">
          <MarkdownView content={wfDelivery.bodyMarkdown || "(无最终文本输出)"} />
        </div>

        {wfDelivery.changedFiles.length > 0 && (
          <div className="border-t border-[var(--dc-border)] bg-zinc-50/60 px-4 py-2.5">
            <div className="mb-1.5 text-[11px] font-semibold text-zinc-600">
              本次工作流改动文件（{wfDelivery.changedFiles.length} 个，点击查看 Diff）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {wfDelivery.changedFiles.map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => onOpenDiffTab?.(f)}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11px] text-zinc-700 hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-700 cursor-pointer"
                >
                  <FileCode2 className="h-3 w-3 text-blue-600" />
                  <span>{f}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // 1. /wf & /workflow interactive workflow selector card
  if (workflows) {
    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Workflow className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">可用多节点工作流</span>
            <span className="rounded-full bg-zinc-200/70 px-1.5 py-0.5 text-[11px] font-medium text-zinc-600">
              {workflows.length} 个模板
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {onOpenWorkflowPane && (
              <button
                type="button"
                onClick={onOpenWorkflowPane}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <PanelRightOpen className="h-3.5 w-3.5 text-indigo-500" />
                <span>右侧栏打开</span>
              </button>
            )}
            {onOpenWorkflowStudio && (
              <button
                type="button"
                onClick={onOpenWorkflowStudio}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <ExternalLink className="h-3 w-3 text-zinc-400" />
                <span>编排画布</span>
              </button>
            )}
          </div>
        </div>

        <div className="divide-y divide-[var(--dc-border)]">
          {workflows.map((wf) => (
            <div
              key={wf.id}
              className="group flex flex-col gap-2 px-3.5 py-3 transition-colors hover:bg-[var(--dc-surface-2)]/50"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[13px] font-semibold text-[var(--dc-text)]">{wf.name}</span>
                    <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-500">
                      {wf.id}
                    </code>
                  </div>
                  {wf.description && (
                    <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--dc-muted)]">{wf.description}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onPrefillComposer(`/wf ${wf.id} `)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-xs transition-colors hover:bg-indigo-700 cursor-pointer"
                  title={`填入 /wf ${wf.id} 并输入任务目标`}
                >
                  <Play className="h-3 w-3 fill-current" />
                  <span>使用模板</span>
                </button>
              </div>

              {wf.steps.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {wf.steps.map((step, idx) => (
                    <React.Fragment key={`${wf.id}-s-${idx}`}>
                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                          (step.agent && AGENT_BADGE_COLORS[step.agent]) ||
                          "border-zinc-200/80 bg-zinc-50 text-zinc-600"
                        }`}
                      >
                        <span>{step.label}</span>
                        {step.agent && step.agent !== "dancoder" && (
                          <span className="opacity-70">· {step.agent}</span>
                        )}
                      </span>
                      {idx < wf.steps.length - 1 && (
                        <ArrowRight className="h-3 w-3 shrink-0 text-zinc-300" />
                      )}
                    </React.Fragment>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)]/40 px-3.5 py-2 text-[11.5px] text-[var(--dc-muted)]">
          <span>
            点击「使用模板」自动填入命令，或直接输入{" "}
            <code className="rounded bg-zinc-200/60 px-1 py-0.5 font-mono text-[11px] text-zinc-700">
              /wf &lt;id&gt; &lt;任务目标&gt;
            </code>
          </span>
        </div>
      </div>
    );
  }

  // 2. /acp external Harness status grid card
  if (harnesses) {
    const readyCount = harnesses.filter((h) => h.available).length;
    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
              <Cpu className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">ACP 外部 Harness 清单</span>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
              {readyCount}/{harnesses.length} 可用
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onPrefillComposer("/acp pipe gemini -> claude-code -> codex :: ")}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              title="填入跨 Harness 串行接力命令"
            >
              <Layers className="h-3.5 w-3.5 text-amber-500" />
              <span>串行接力</span>
            </button>
            {onOpenWorkflowStudio && (
              <button
                type="button"
                onClick={onOpenWorkflowStudio}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <ExternalLink className="h-3 w-3 text-zinc-400" />
                <span>编排画布</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 p-3 sm:grid-cols-2">
          {harnesses.map((h) => (
            <div
              key={h.id}
              className="flex flex-col justify-between gap-2 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)]/40 p-2.5 transition-colors hover:border-zinc-300 hover:bg-[var(--dc-surface-2)]/80"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Bot className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    <span className="truncate text-[12.5px] font-semibold text-[var(--dc-text)]">{h.name}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <code className="rounded bg-zinc-200/60 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-600">
                      {h.id}
                    </code>
                    {h.available ? (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" />
                        可用
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-500">
                        <XCircle className="h-3 w-3" />
                        未就绪
                      </span>
                    )}
                  </div>
                </div>
                {h.available && (
                  <button
                    type="button"
                    onClick={() => onPrefillComposer(`/acp run ${h.id} `)}
                    className="shrink-0 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                  >
                    调用
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1 truncate font-mono text-[10.5px] text-[var(--dc-muted)]" title={h.command}>
                <Terminal className="h-3 w-3 shrink-0 opacity-60" />
                <span className="truncate">{h.command}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 3. /cost & /context visual budget card
  if (contextStats) {
    const pct = Math.min(100, Math.max(0, contextStats.pct));
    const cacheRate =
      contextStats.promptTokens > 0
        ? Math.round((contextStats.cachedTokens / contextStats.promptTokens) * 100)
        : 0;
    const barColor =
      pct >= 80 ? "bg-rose-500" : pct >= 60 ? "bg-amber-500" : "bg-indigo-500";

    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
              <Coins className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">上下文与费用概览</span>
            {contextStats.model && (
              <code className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[11px] text-zinc-600">
                {contextStats.model}
              </code>
            )}
          </div>
          <button
            type="button"
            onClick={() => onQuickCommand("/compact")}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            <Minimize2 className="h-3 w-3 text-indigo-500" />
            <span>立即压缩</span>
          </button>
        </div>

        <div className="space-y-3 p-3.5">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[12px]">
              <span className="font-medium text-[var(--dc-text-2)]">上下文窗口占用</span>
              <span className="font-mono text-[11.5px] text-[var(--dc-muted)] tabular-nums">
                {fmtNum(contextStats.estimatedTokens)} / {fmtNum(contextStats.maxTokens)} ({pct}%)
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100">
              <div
                className={`h-full rounded-full transition-all ${barColor}`}
                style={{ width: `${Math.max(2, pct)}%` }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">累计输入</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                {fmtNum(contextStats.promptTokens)}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">累计输出</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                {fmtNum(contextStats.completionTokens)}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">缓存命中</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-emerald-600 tabular-nums">
                {fmtNum(contextStats.cachedTokens)} ({cacheRate}%)
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">预估费用</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                ${contextStats.costUsd ?? "0.0000"}
              </div>
            </div>
          </div>

          {(contextStats.mode || contextStats.effort || contextStats.sandbox) && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--dc-muted)]">
              {contextStats.mode && (
                <span className="rounded-md bg-zinc-100 px-2 py-0.5">权限：{contextStats.mode}</span>
              )}
              {contextStats.effort && (
                <span className="rounded-md bg-zinc-100 px-2 py-0.5">推理强度：{contextStats.effort}</span>
              )}
              {contextStats.sandbox && (
                <span className="rounded-md bg-zinc-100 px-2 py-0.5">沙箱：{contextStats.sandbox}</span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 4. /help grouped interactive command card
  if (helpItems) {
    const grouped = HELP_GROUPS.map((g) => ({
      title: g.title,
      items: helpItems.filter((it) => {
        const head = it.cmd.split(/\s+/)[0];
        return g.prefixes.includes(head);
      }),
    })).filter((g) => g.items.length > 0);

    const used = new Set(grouped.flatMap((g) => g.items.map((i) => i.cmd)));
    const rest = helpItems.filter((i) => !used.has(i.cmd));
    if (rest.length > 0) grouped.push({ title: "其他快捷语法", items: rest });

    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex items-center justify-between border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-zinc-100 text-zinc-600">
              <Command className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">可用快捷命令</span>
            <span className="text-[11.5px] text-[var(--dc-muted)]">点击任意命令直接填入输入框</span>
          </div>
        </div>
        <div className="space-y-3 p-3.5">
          {grouped.map((g) => (
            <div key={g.title}>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--dc-muted)]">
                {g.title}
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {g.items.map((it) => {
                  const baseCmd = it.cmd.split(/\s+/)[0];
                  const isSlash = baseCmd.startsWith("/");
                  return (
                    <button
                      key={it.cmd}
                      type="button"
                      onClick={() => onPrefillComposer(isSlash ? `${baseCmd} ` : baseCmd)}
                      className="flex items-start gap-2 rounded-lg border border-transparent bg-[var(--dc-surface-2)]/50 px-2.5 py-1.5 text-left transition-colors hover:border-indigo-200 hover:bg-indigo-50/40 cursor-pointer"
                    >
                      <code className="shrink-0 rounded bg-white px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-700 shadow-[0_0_0_1px_rgba(0,0,0,0.06)]">
                        {baseCmd}
                      </code>
                      <span className="line-clamp-2 text-[11.5px] leading-snug text-[var(--dc-text-2)]">
                        {it.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 5. Fallback: render Markdown-formatted slash outputs cleanly via MarkdownView instead of raw <pre>
  if (hasMarkdownFormatting(text)) {
    return (
      <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-3 text-[13px] text-[var(--dc-text)] shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
        <MarkdownView content={text} />
      </div>
    );
  }

  // 6. Plain monospace terminal output (e.g. /repomap, raw tool logs)
  return (
    <div className="rounded-lg bg-zinc-50/90 px-3.5 py-2.5 text-[12px] text-zinc-600">
      <pre className="whitespace-pre-wrap break-words font-mono leading-relaxed">{text}</pre>
    </div>
  );
};
