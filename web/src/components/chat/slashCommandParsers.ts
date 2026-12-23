export interface ParsedWorkflowDeliveryReport {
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

export function parseWorkflowDeliveryReport(text: string): ParsedWorkflowDeliveryReport | null {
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

export interface ParsedWorkflowRow {
  id: string;
  name: string;
  steps: Array<{ label: string; agent?: string }>;
  description?: string;
}

export interface ParsedHarnessRow {
  id: string;
  name: string;
  available: boolean;
  command: string;
}

export interface ParsedContextStats {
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

export interface ParsedHelpEntry {
  cmd: string;
  desc: string;
}

export interface ParsedBtwCard {
  question: string;
  answer: string;
}

export interface ParsedGoalCard {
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

export function parseBtwCard(text: string): ParsedBtwCard | null {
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

export interface ParsedInsightsCard {
  days: number;
  sessions: number;
  turns: number;
  cacheRate: number;
  costUsd: string;
  totalTokens: number;
  models: string[];
  tools: Array<{ name: string; count: number; errors: number }>;
}

export interface ParsedLoopListCard {
  jobs: Array<{ id: string; interval: string; runs: number; command: string }>;
}

export function parseInsightsCard(text: string): ParsedInsightsCard | null {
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

export function parseLoopListCard(text: string): ParsedLoopListCard | null {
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

export function parseGoalCard(text: string): ParsedGoalCard | null {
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

export function parseWorkflowList(text: string): ParsedWorkflowRow[] | null {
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

export function parseHarnessList(text: string): ParsedHarnessRow[] | null {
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

export function parseContextSummary(text: string): ParsedContextStats | null {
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

export function parseHelpList(text: string): ParsedHelpEntry[] | null {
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

export function hasMarkdownFormatting(text: string): boolean {
  return (
    /(?:^|\n)#{1,4}\s+\S/.test(text) ||
    /\*\*[^*\n]+\*\*/.test(text) ||
    /(?:^|\n)\|[^|\n]+\|/.test(text) ||
    /```[\s\S]*?```/.test(text) ||
    /`[^`\n]+`/.test(text)
  );
}

export function fmtNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export const AGENT_BADGE_COLORS: Record<string, string> = {
  dancoder: "bg-indigo-50 text-indigo-700 border-indigo-200/80",
  "claude-code": "bg-amber-50 text-amber-700 border-amber-200/80",
  codex: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
  gemini: "bg-sky-50 text-sky-700 border-sky-200/80",
  antigravity: "bg-violet-50 text-violet-700 border-violet-200/80",
};

export const HELP_GROUPS: Array<{ title: string; prefixes: string[] }> = [
  { title: "编排与审查", prefixes: ["/goal", "/loop", "/grill", "/wf", "/workflow", "/acp", "/review", "/ultrareview", "/plan", "/execute", "/team"] },
  { title: "上下文与会话", prefixes: ["/btw", "/branch", "/undo", "/handoff", "/compact", "/context", "/cost", "/insights", "/clear", "/resume", "/rewind", "/diff", "/commit"] },
  { title: "模型与权限", prefixes: ["/model", "/provider", "/effort", "/mode", "/sandbox", "/permissions", "/config"] },
  { title: "记忆与扩展", prefixes: ["/init", "/learn", "/memory", "/dream", "/evolve", "/skills", "/mcp", "/plugins", "/agents", "/subagents", "/tools", "/hooks", "/lsp", "/repomap", "/tasks", "/doctor"] },
];

