import React, { useEffect, useState } from "react";
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Columns2,
  Copy,
  FileCode2,
  FilePenLine,
  FileText,
  Globe,
  ListChecks,
  Loader2,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import type { TimelineItem } from "../types";
import { DiffView, JsonCodeCard } from "./MarkdownView";
import hljs from "highlight.js";

function inferHljsLang(filePath?: string): string | undefined {
  if (!filePath) return undefined;
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    json: "json",
    py: "python",
    css: "css",
    scss: "scss",
    html: "xml",
    htm: "xml",
    md: "markdown",
    sh: "bash",
    ps1: "powershell",
    yaml: "yaml",
    yml: "yaml",
    go: "go",
    rs: "rust",
  };
  return map[ext];
}

function highlightCodeLine(code: string, lang?: string): string {
  if (!lang || !code) return "";
  try {
    return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return "";
  }
}

function parseShellOutput(raw: string, isError: boolean): { cleanOutput: string; exitCode: number } {
  const text = raw || "";
  const exitMatch =
    text.match(/(?:^|\n)EXIT_CODE:\s*(\d+)\s*$/m) ||
    text.match(/exit(?:ed with)? code\s+(\d+)/i);
  const exitCode = exitMatch ? Number(exitMatch[1]) : isError ? 1 : 0;

  const cleaned = text
    .replace(/\r\n/g, "\n")
    .replace(/(?:^|\n)EXIT_CODE:\s*\d+\s*$/m, "")
    .replace(/^STDOUT:\s*\n?/m, "")
    .replace(/\nSTDERR:\s*\n?/m, "\n")
    .replace(/^STDERR:\s*\n?/m, "")
    .trim();

  return { cleanOutput: cleaned, exitCode };
}

function detectShellLabel(command: string): string {
  if (/(?:Get-|Set-|Stop-|Start-|Invoke-|ForEach-Object|Where-Object|\$env:|\$_|-ErrorAction|-LocalPort)/i.test(command)) {
    return "powershell";
  }
  if (typeof navigator !== "undefined" && /win/i.test(navigator.platform || "")) {
    return "powershell";
  }
  return "shell";
}

const ShellToolCard: React.FC<{
  command: string;
  output: string;
  isError: boolean;
  running: boolean;
  durationMs?: number;
  args: Record<string, unknown>;
}> = ({ command, output, isError, running, durationMs }) => {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const { cleanOutput, exitCode } = parseShellOutput(output, isError);
  const lines = cleanOutput ? cleanOutput.split("\n") : [];
  const COLLAPSE_LIMIT = 10;
  const isLong = lines.length > COLLAPSE_LIMIT;
  const visibleOutput = isLong && !expanded ? lines.slice(0, COLLAPSE_LIMIT).join("\n") : cleanOutput;
  const hiddenCount = lines.length - COLLAPSE_LIMIT;
  const shellLabel = detectShellLabel(command);

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-white shadow-[var(--dc-shadow-sm)]">
      <div className="flex items-center justify-between border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5 text-[11.5px] text-zinc-500">
        <span className="inline-flex items-center gap-1.5 font-mono">
          <Terminal className="h-3.5 w-3.5 text-zinc-400" />
          <span>{shellLabel}</span>
        </span>
        <div className="flex items-center gap-2">
          {!running && (
            <span
              className={`rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-medium ${
                exitCode === 0 && !isError
                  ? "bg-emerald-50 text-emerald-700"
                  : "bg-rose-50 text-rose-700"
              }`}
            >
              退出码 {exitCode}
            </span>
          )}
          {durationMs ? <span className="font-mono text-[11px] text-zinc-400">{fmtDuration(durationMs)}</span> : null}
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(cleanOutput || command);
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-[var(--dc-hover)] hover:text-zinc-900 cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
      </div>
      <div className="p-3 font-mono text-[12px] leading-relaxed">
        {command && (
          <div className="mb-2 flex items-start gap-1.5 text-zinc-800 whitespace-pre-wrap break-words">
            <span className="select-none font-semibold text-zinc-400">$</span>
            <span className="min-w-0 flex-1">{command}</span>
          </div>
        )}
        {visibleOutput ? (
          <pre className="max-h-72 overflow-auto border-t border-zinc-100 pt-2 whitespace-pre-wrap break-words text-zinc-600">
            {visibleOutput}
          </pre>
        ) : running ? (
          <div className="flex items-center gap-1.5 text-blue-600">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>命令执行中...</span>
          </div>
        ) : (
          <div className="border-t border-zinc-100 pt-2 text-zinc-400">(无输出)</div>
        )}
      </div>
      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] py-1.5 text-center text-[11.5px] font-medium text-zinc-500 hover:text-zinc-900 cursor-pointer"
        >
          {expanded ? "收起输出" : `展开其余 ${hiddenCount} 行`}
        </button>
      )}
    </div>
  );
};

const GenericToolCard: React.FC<{
  output: string;
  isError: boolean;
  args: Record<string, unknown>;
  filePath?: string;
}> = ({ output, isError, args, filePath }) => {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const lines = (output || "").split(/\r?\n/);
  const isLong = lines.length > 14;
  const visibleLines = isLong && !expanded ? lines.slice(0, 14) : lines;
  const lang = !isError ? inferHljsLang(filePath) : undefined;
  const isNumberedFileOutput = Boolean(
    lang && lines.length > 1 && (/^File:\s+/i.test(lines[0]) || /^\s*\d+:\s/.test(lines[0])),
  );

  const nonPathArgKeys = Object.keys(args).filter(
    (k) => !["path", "file_path", "filePath", "target_file"].includes(k),
  );
  const showArgsCard = nonPathArgKeys.length > 0 || (!filePath && Object.keys(args).length > 0);

  return (
    <div className="space-y-2">
      {showArgsCard && <JsonCodeCard title="工具输入" data={args} defaultOpen={false} />}
      <div
        className={`overflow-hidden rounded-xl border bg-white shadow-[var(--dc-shadow-sm)] ${
          isError ? "border-rose-200" : "border-[var(--dc-border)]"
        }`}
      >
        <div className="flex items-center justify-between border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5 text-[11.5px] text-zinc-500">
          <span className={isError ? "font-medium text-rose-600" : ""}>
            {isError ? "工具报错" : filePath ? `工具输出 · ${filePath}` : "工具输出"}
          </span>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(output || "");
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-[var(--dc-hover)] hover:text-zinc-900 cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
        {isNumberedFileOutput ? (
          <div className="max-h-72 overflow-auto py-2 font-mono text-[12px] leading-[1.6]">
            {visibleLines.map((line, idx) => {
              if (idx === 0 && /^File:\s+/i.test(line)) {
                return (
                  <div key={idx} className="px-3 pb-1 text-[11px] text-zinc-400">
                    {line}
                  </div>
                );
              }
              const m = /^\s*(\d+):\s?(.*)$/.exec(line);
              if (m) {
                const html = highlightCodeLine(m[2], lang);
                return (
                  <div key={idx} className="flex px-2 hover:bg-zinc-50/80">
                    <span className="mr-3 w-9 shrink-0 select-none text-right text-[11px] tabular-nums text-zinc-400">
                      {m[1]}
                    </span>
                    {html ? (
                      <span
                        className="whitespace-pre-wrap break-all text-zinc-800"
                        dangerouslySetInnerHTML={{ __html: html }}
                      />
                    ) : (
                      <span className="whitespace-pre-wrap break-all text-zinc-800">{m[2]}</span>
                    )}
                  </div>
                );
              }
              const html = highlightCodeLine(line, lang);
              return (
                <div key={idx} className="px-3">
                  {html ? (
                    <span className="whitespace-pre-wrap break-all" dangerouslySetInnerHTML={{ __html: html }} />
                  ) : (
                    <span className="whitespace-pre-wrap break-all text-zinc-700">{line}</span>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[12px] leading-relaxed text-zinc-700">
            {visibleLines.join("\n") || "(无输出)"}
          </pre>
        )}
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="w-full border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] py-1.5 text-center text-[11.5px] font-medium text-zinc-500 hover:text-zinc-900 cursor-pointer"
          >
            {expanded ? "收起输出" : `展开其余 ${lines.length - 14} 行`}
          </button>
        )}
      </div>
    </div>
  );
};

const ThinkingProse: React.FC<{ raw: string }> = ({ raw }) => {
  const cleaned = (raw || "")
    .replace(/\*\*(\S[^\n*]*?)\*\*(?=\*\*)/g, "**$1**\n\n")
    .trim();
  if (!cleaned) {
    return <div className="text-[12.5px] text-zinc-400">(无推理正文)</div>;
  }
  const paragraphs = cleaned.split(/\n{2,}/);
  return (
    <div className="space-y-2 text-[13px] leading-[1.68] text-zinc-500">
      {paragraphs.map((para, idx) => {
        const trimmed = para.trim();
        const headingMatch = /^\*\*([^\n*]+)\*\*$/.exec(trimmed);
        if (headingMatch) {
          return (
            <div key={idx} className="text-[13px] font-medium text-zinc-600">
              {headingMatch[1]}
            </div>
          );
        }
        // Soft inline bold rendering without harsh black weight
        const parts = trimmed.split(/(\*\*[^*\n]+\*\*)/g);
        return (
          <p key={idx} className="whitespace-pre-wrap">
            {parts.map((part, pIdx) => {
              const m = /^\*\*([^*\n]+)\*\*$/.exec(part);
              if (m) {
                return (
                  <span key={pIdx} className="font-medium text-zinc-600">
                    {m[1]}
                  </span>
                );
              }
              return <React.Fragment key={pIdx}>{part}</React.Fragment>;
            })}
          </p>
        );
      })}
    </div>
  );
};

export type ActivityTimelineItem =
  | Extract<TimelineItem, { kind: "thinking" }>
  | Extract<TimelineItem, { kind: "tool" }>;

interface ActivityGroupProps {
  items: ActivityTimelineItem[];
  defaultExpanded?: boolean;
  pendingApprovalCallIds?: Set<string>;
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
}

function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec >= 10 ? Math.round(sec) : sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return remSec > 0 ? `${mins}m${remSec}s` : `${mins}m`;
}

function baseName(p: unknown): string {
  if (typeof p !== "string" || !p.trim()) return "";
  const clean = p.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

function countDiffLines(diff?: string): { added: number; removed: number } | null {
  if (!diff) return null;
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  if (added === 0 && removed === 0) return null;
  return { added, removed };
}

function countOutputLines(output?: string): number {
  if (!output) return 0;
  const trimmed = output.trim();
  if (!trimmed) return 0;
  return trimmed.split("\n").length;
}

type ToolCategory = "edit" | "shell" | "read" | "search" | "plan" | "web" | "subagent" | "other";

function classifyTool(toolName: string): ToolCategory {
  const n = toolName.toLowerCase();
  if (n.includes("subagent")) return "subagent";
  if (n.includes("background_task") || n.includes("task_output")) return "shell";
  if (n.includes("edit") || n.includes("write") || n.includes("patch") || n.includes("create_file")) return "edit";
  if (n.includes("shell") || n.includes("bash") || n.includes("exec") || n.includes("command")) return "shell";
  if (n.includes("read") || n.includes("list_dir") || n.includes("ls") || n.includes("repomap") || n.includes("repo_map")) {
    return "read";
  }
  if (n.includes("grep") || n.includes("glob") || n.includes("find") || n.includes("search")) return "search";
  if (n.includes("plan") || n === "task_create" || n === "task_update" || n === "task_list") return "plan";
  if (n.includes("web") || n.includes("fetch")) return "web";
  return "other";
}

function describeTool(item: Extract<TimelineItem, { kind: "tool" }>): {
  category: ToolCategory;
  label: string;
  filePath?: string;
  metaRight?: string;
} {
  const cat = classifyTool(item.toolName);
  const args = item.args || {};
  const rawPath =
    (typeof args.path === "string" && args.path) ||
    (typeof args.file_path === "string" && args.file_path) ||
    (typeof args.filePath === "string" && args.filePath) ||
    (typeof args.target_file === "string" && args.target_file) ||
    "";
  const file = baseName(rawPath);
  const lowerName = item.toolName.toLowerCase();

  if (lowerName === "codebase_search") {
    const q = typeof args.query === "string" ? args.query.trim() : "";
    const hitsMatch = item.output?.match(/\((\d+)\s+hits/i);
    return {
      category: "search",
      label: q ? `语义检索代码 · ${q.slice(0, 48)}` : "语义检索代码库",
      metaRight: hitsMatch ? `${hitsMatch[1]} 处命中` : undefined,
    };
  }
  if (lowerName === "tool_search" || lowerName === "search_tools") {
    const q = typeof args.query === "string" ? args.query.trim() : "";
    return {
      category: "search",
      label: q ? `发现扩展工具 · ${q.slice(0, 40)}` : "发现扩展工具",
    };
  }
  if (lowerName === "delegate_subagent" || lowerName === "spawn_subagent") {
    const role = typeof args.role === "string" ? args.role : "general-purpose";
    const task =
      (typeof args.task === "string" && args.task) ||
      (typeof args.description === "string" && args.description) ||
      "";
    return {
      category: "subagent",
      label: task ? `派发子代理 [${role}] · ${task.slice(0, 42)}` : `派发子代理 [${role}]`,
    };
  }
  if (lowerName === "check_subagent") {
    const id = (typeof args.agent_id === "string" && args.agent_id) || "";
    return { category: "other", label: id ? `查看子代理 ${id.slice(0, 18)}` : "查看子代理状态" };
  }
  if (lowerName === "send_subagent_message") {
    const id = (typeof args.agent_id === "string" && args.agent_id) || "";
    return { category: "other", label: id ? `向子代理 ${id.slice(0, 18)} 发送追问` : "向子代理发送消息" };
  }
  if (lowerName === "list_sessions") {
    return { category: "read", label: "检索历史会话列表" };
  }
  if (lowerName === "read_session") {
    const sid = typeof args.sessionId === "string" ? args.sessionId : "";
    return { category: "read", label: sid ? `读取历史会话 ${sid.slice(0, 20)}` : "读取历史会话" };
  }

  if (cat === "edit") {
    const verb = item.toolName.toLowerCase().includes("write") ? "写入" : "编辑";
    return { category: cat, label: file ? `${verb} ${file}` : `${verb}文件`, filePath: rawPath || undefined };
  }
  if (cat === "shell") {
    const n = item.toolName.toLowerCase();
    if (n.includes("start_background_task")) {
      const label =
        (typeof args.label === "string" && args.label.trim()) ||
        (typeof args.command === "string" && args.command.trim().slice(0, 48)) ||
        "后台进程";
      return { category: cat, label: `后台启动 · ${label}` };
    }
    if (n.includes("read_task_output")) {
      const tid = typeof args.task_id === "string" ? args.task_id : "";
      const lines = countOutputLines(item.output);
      return {
        category: cat,
        label: tid ? `查看后台输出 · ${tid}` : "查看后台输出",
        metaRight: lines > 0 ? `${lines} 行` : undefined,
      };
    }
    if (n.includes("stop_background_task")) {
      const tid = typeof args.task_id === "string" ? args.task_id : "";
      return { category: cat, label: tid ? `停止后台任务 · ${tid}` : "停止后台任务" };
    }
    const cmd =
      (typeof args.command === "string" && args.command) ||
      (typeof args.cmd === "string" && args.cmd) ||
      item.toolName;
    const shortCmd = cmd.trim().replace(/\s+/g, " ");
    const { cleanOutput } = parseShellOutput(item.output || "", item.status === "error");
    const lines = countOutputLines(cleanOutput);
    return {
      category: cat,
      label: shortCmd.length > 68 ? `${shortCmd.slice(0, 68)}…` : shortCmd,
      metaRight: lines > 0 ? `${lines} 行输出` : undefined,
    };
  }
  if (cat === "read") {
    if (item.toolName.toLowerCase().includes("repo")) {
      const filesMatch = item.output?.match(/(\d+)\s+files/i);
      return {
        category: cat,
        label: "扫描项目代码结构图",
        metaRight: filesMatch ? `${filesMatch[1]} 文件` : undefined,
      };
    }
    if (item.toolName.toLowerCase().includes("list")) {
      const dir = (typeof args.dir === "string" && args.dir) || rawPath || ".";
      const count = countOutputLines(item.output);
      return { category: cat, label: `浏览目录 ${dir}`, metaRight: count > 0 ? `${count} 项` : undefined };
    }
    let readMeta: string | undefined;
    const rangeMatch = item.output?.match(/lines\s+(\d+)-(\d+)\s+of\s+(\d+)/i);
    if (rangeMatch) {
      const count = Math.max(1, Number(rangeMatch[2]) - Number(rangeMatch[1]) + 1);
      readMeta = `${count} 行`;
    } else {
      const lines = countOutputLines(item.output);
      if (lines > 0) readMeta = `${lines} 行`;
    }
    return { category: cat, label: file ? `读取 ${file}` : `读取文件`, filePath: rawPath || undefined, metaRight: readMeta };
  }
  if (cat === "search") {
    const q =
      (typeof args.pattern === "string" && args.pattern) ||
      (typeof args.query === "string" && args.query) ||
      (typeof args.glob === "string" && args.glob) ||
      "";
    const hits = countOutputLines(item.output);
    return {
      category: cat,
      label: q ? `搜索 ${q.slice(0, 48)}` : `检索代码`,
      metaRight: hits > 0 ? `${hits} 处` : undefined,
    };
  }
  if (cat === "plan") {
    if (lowerName === "task_create") {
      const t = typeof args.title === "string" ? args.title.trim() : "";
      return { category: cat, label: t ? `新增任务 · ${t.slice(0, 44)}` : "新增任务" };
    }
    if (lowerName === "task_update") {
      const tid = typeof args.task_id === "string" ? args.task_id : "";
      const st = typeof args.status === "string" ? args.status : "";
      const t = typeof args.title === "string" ? args.title.trim() : "";
      const stMap: Record<string, string> = {
        pending: "待处理",
        in_progress: "进行中",
        done: "已完成",
        failed: "失败",
        deleted: "已移除",
      };
      return {
        category: cat,
        label: tid ? `更新任务 ${tid}${t ? ` · ${t.slice(0, 32)}` : ""}` : "更新任务",
        metaRight: st ? (stMap[st] || st) : undefined,
      };
    }
    if (lowerName === "task_list") {
      return { category: cat, label: "查看任务清单" };
    }
    const goal = typeof args.goal === "string" ? args.goal : "";
    const steps = Array.isArray(args.steps) ? (args.steps as Array<{ status?: string }>) : [];
    const doneCount = steps.filter((s) => s.status === "done").length;
    return {
      category: cat,
      label: goal ? `更新计划 · ${goal.slice(0, 44)}` : "更新任务计划",
      metaRight: steps.length > 0 ? `${doneCount}/${steps.length}` : undefined,
    };
  }
  if (cat === "web") {
    const q = (typeof args.query === "string" && args.query) || (typeof args.url === "string" && args.url) || "";
    return { category: cat, label: q ? `网页检索 ${q.slice(0, 44)}` : "网页检索" };
  }
  if (cat === "subagent") {
    const n = item.toolName.toLowerCase();
    if (n.includes("delegate")) {
      const role = typeof args.role === "string" ? args.role.trim() : "";
      const task = typeof args.task === "string" ? args.task.trim() : "";
      return {
        category: cat,
        label: role ? `委派子 Agent · ${role}` : "委派子 Agent",
        metaRight: args.background ? "后台并行" : task ? `${Math.min(task.length, 999)}字任务` : undefined,
      };
    }
    if (n.includes("check")) {
      const aid = typeof args.agent_id === "string" ? args.agent_id : "";
      return {
        category: cat,
        label: args.wait ? `等待子 Agent · ${aid || "完成"}` : `查看子 Agent · ${aid}`,
      };
    }
    if (n.includes("send")) {
      const aid = typeof args.agent_id === "string" ? args.agent_id : "";
      return { category: cat, label: `向子 Agent 发送消息 · ${aid}` };
    }
  }
  return { category: cat, label: item.toolName };
}

function buildGroupSummary(items: ActivityTimelineItem[]): { title: string; totalMs: number; running: boolean } {
  let edits = 0;
  let shells = 0;
  let bgStarts = 0;
  let bgStops = 0;
  let bgReads = 0;
  let subagents = 0;
  let reads = 0;
  let searches = 0;
  let plans = 0;
  let webs = 0;
  let others = 0;
  let hasThinking = false;
  let totalMs = 0;
  let running = false;

  const editedFiles = new Set<string>();

  for (const it of items) {
    if (it.kind === "thinking") {
      hasThinking = true;
      if (it.streaming) running = true;
      if (it.durationMs) totalMs += it.durationMs;
      continue;
    }
    if (it.status === "running") running = true;
    if (it.durationMs) totalMs += it.durationMs;

    const tn = it.toolName.toLowerCase();
    if (tn.includes("start_background_task")) {
      bgStarts++;
      continue;
    }
    if (tn.includes("stop_background_task")) {
      bgStops++;
      continue;
    }
    if (tn.includes("read_task_output")) {
      bgReads++;
      continue;
    }

    const info = describeTool(it);
    if (info.category === "edit") {
      edits++;
      if (info.filePath) editedFiles.add(info.filePath);
    } else if (info.category === "shell") {
      shells++;
    } else if (info.category === "subagent") {
      subagents++;
    } else if (info.category === "read") {
      reads++;
    } else if (info.category === "search") {
      searches++;
    } else if (info.category === "plan") {
      plans++;
    } else if (info.category === "web") {
      webs++;
    } else {
      others++;
    }
  }

  const parts: string[] = [];
  if (edits > 0) parts.push(`编辑 ${editedFiles.size || edits} 个文件`);
  if (bgStarts > 0) parts.push(`启动 ${bgStarts} 个后台服务`);
  if (bgStops > 0) parts.push(`停止 ${bgStops} 个后台服务`);
  if (bgReads > 0) parts.push(`查看 ${bgReads} 次任务日志`);
  if (shells > 0) parts.push(`运行 ${shells} 条命令`);
  if (subagents > 0) parts.push(`子代理协作 ${subagents} 次`);
  if (reads > 0) parts.push(`查看 ${reads} 项代码`);
  if (searches > 0) parts.push(`搜索 ${searches} 次`);
  if (webs > 0) parts.push(`网页检索 ${webs} 次`);
  if (plans > 0) parts.push(`更新计划`);
  if (others > 0) parts.push(`调用 ${others} 个工具`);
  if (parts.length === 0 && hasThinking) parts.push("已思考");

  return {
    title: parts.length > 0 ? parts.join("、") : "执行步骤",
    totalMs,
    running,
  };
}

const CategoryIcon: React.FC<{ category: ToolCategory; running?: boolean }> = ({ category, running }) => {
  if (running) return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />;
  const cls = "h-3.5 w-3.5 shrink-0 text-zinc-400";
  switch (category) {
    case "edit":
      return <FilePenLine className={cls} />;
    case "shell":
      return <Terminal className={cls} />;
    case "read":
      return <FileText className={cls} />;
    case "search":
      return <Search className={cls} />;
    case "plan":
      return <ListChecks className={cls} />;
    case "web":
      return <Globe className={cls} />;
    case "subagent":
      return <Bot className={cls} />;
    default:
      return <Wrench className={cls} />;
  }
};

export const ActivityGroup: React.FC<ActivityGroupProps> = ({
  items,
  defaultExpanded = false,
  pendingApprovalCallIds,
  onOpenDiffTab,
  onOpenFileTab,
}) => {
  const { title, totalMs, running } = buildGroupSummary(items);
  const hasWaitingApproval = items.some(
    (it) => it.kind === "tool" && it.status === "running" && Boolean(pendingApprovalCallIds?.has(it.callId)),
  );
  const hasActivelyRunning = items.some(
    (it) =>
      (it.kind === "thinking" && Boolean(it.streaming)) ||
      (it.kind === "tool" && it.status === "running" && !pendingApprovalCallIds?.has(it.callId)),
  );
  const [groupOpen, setGroupOpen] = useState(defaultExpanded || running);
  const [openRowIds, setOpenRowIds] = useState<Record<string, boolean>>({});
  const wasRunningRef = React.useRef(running);
  const userToggledRef = React.useRef(false);

  useEffect(() => {
    if (defaultExpanded) {
      setGroupOpen(true);
      const allOpen: Record<string, boolean> = {};
      for (const it of items) allOpen[it.id] = true;
      setOpenRowIds(allOpen);
    } else if (!running && !userToggledRef.current) {
      setOpenRowIds({});
      setGroupOpen(false);
    }
  }, [defaultExpanded, items.length]);

  useEffect(() => {
    if (running) {
      wasRunningRef.current = true;
      if (!userToggledRef.current) setGroupOpen(true);
    } else if (wasRunningRef.current && !defaultExpanded) {
      wasRunningRef.current = false;
      if (!userToggledRef.current) setGroupOpen(false);
    }
  }, [running, defaultExpanded]);

  const toggleGroup = () => {
    userToggledRef.current = true;
    setGroupOpen((o) => !o);
  };

  const toggleRow = (id: string) => {
    setOpenRowIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const durationText = fmtDuration(totalMs);

  // Single standalone thinking item: ultra-clean disclosure matching modern minimal style
  if (items.length === 1 && items[0].kind === "thinking") {
    const only = items[0];
    return (
      <div className="my-1.5">
        <button
          onClick={toggleGroup}
          className="group inline-flex items-center gap-1.5 py-0.5 text-[13px] text-zinc-500 hover:text-zinc-800 transition-colors cursor-pointer"
        >
          {only.streaming && <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />}
          <span>{only.streaming ? "思考中..." : "已思考"}</span>
          {durationText && <span className="font-mono text-[11.5px] text-zinc-400">{durationText}</span>}
          {groupOpen ? (
            <ChevronDown className="h-3.5 w-3.5 text-zinc-400 group-hover:text-zinc-600" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-zinc-400 group-hover:text-zinc-600" />
          )}
        </button>
        {groupOpen && (
          <div className="mt-2 pl-0.5">
            <ThinkingProse raw={only.text} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="my-1">
      {/* Summary Header — CC-Haha clean muted header */}
      <button
        onClick={toggleGroup}
        className="group inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-[13px] text-zinc-500 hover:bg-zinc-100/80 hover:text-zinc-800 transition-colors cursor-pointer"
      >
        {hasActivelyRunning ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
        ) : hasWaitingApproval ? (
          <span className="h-2 w-2 rounded-full bg-amber-500" />
        ) : null}
        <span>{title}</span>
        {durationText && <span className="font-mono text-[12px] text-zinc-400">{durationText}</span>}
        {groupOpen ? (
          <ChevronDown className="h-3.5 w-3.5 text-zinc-400 group-hover:text-zinc-600" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-zinc-400 group-hover:text-zinc-600" />
        )}
      </button>

      {/* Expanded Step List with Subtle Vertical Guide Line */}
      {groupOpen && (
        <div className="relative mt-1 ml-2.5 space-y-0.5 pl-4 before:absolute before:left-[2px] before:top-2.5 before:bottom-2.5 before:w-[1px] before:bg-zinc-200/80">
          {items.map((item) => {
            const isRowOpen = Boolean(openRowIds[item.id]);

            if (item.kind === "thinking") {
              return (
                <div key={item.id} className="relative">
                  <span className="pointer-events-none absolute -left-[15px] top-[9px] flex h-3.5 w-3.5 items-center justify-center bg-white">
                    {item.streaming ? (
                      <Loader2 className="h-3 w-3 animate-spin text-blue-600" />
                    ) : (
                      <Circle className="h-2 w-2 text-zinc-300 fill-white" />
                    )}
                  </span>
                  <button
                    onClick={() => toggleRow(item.id)}
                    className="group flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-left text-[13px] text-zinc-500 hover:text-zinc-800 transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <span>{item.streaming ? "思考中..." : "已思考"}</span>
                      <ChevronRight
                        className={`h-3.5 w-3.5 text-zinc-400 transition-transform ${isRowOpen ? "rotate-90" : ""}`}
                      />
                    </span>
                    {item.durationMs ? (
                      <span className="shrink-0 font-mono text-[11.5px] text-zinc-400">
                        {fmtDuration(item.durationMs)}
                      </span>
                    ) : null}
                  </button>
                  {isRowOpen && (
                    <div className="mt-1.5 mb-2 pl-1.5">
                      <ThinkingProse raw={item.text} />
                    </div>
                  )}
                </div>
              );
            }

            // Tool item
            const info = describeTool(item);
            const diffStats = countDiffLines(item.diff);
            const isAwaitingApproval =
              item.status === "running" && Boolean(pendingApprovalCallIds?.has(item.callId));
            const dur = isAwaitingApproval
              ? "等待确认"
              : item.status === "running"
                ? "运行中"
                : fmtDuration(item.durationMs ?? 0);

            return (
              <div key={item.id} className="relative">
                <div
                  onClick={() => toggleRow(item.id)}
                  className="group flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-[13px] text-zinc-700 hover:bg-[#F5F5F5] transition-colors cursor-pointer"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="-ml-[17px] flex h-4 w-4 shrink-0 items-center justify-center bg-white">
                      {isAwaitingApproval ? (
                        <span className="h-2 w-2 rounded-full bg-amber-500" />
                      ) : (
                        <CategoryIcon category={info.category} running={item.status === "running"} />
                      )}
                    </span>
                    <span
                      className={`truncate ${
                        item.status === "error" ? "text-rose-600 font-medium" : "text-zinc-800"
                      }`}
                    >
                      {info.label}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 text-[12px]">
                    {diffStats && (
                      <span className="inline-flex min-w-[78px] justify-end gap-1.5 font-mono text-[12px] tabular-nums">
                        <span className="text-emerald-600">+{diffStats.added}</span>
                        <span className="text-rose-600">-{diffStats.removed}</span>
                      </span>
                    )}
                    {info.filePath && info.category === "edit" && onOpenDiffTab && (
                      <button
                        title="在右侧工作台查看 Diff"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDiffTab(info.filePath!);
                        }}
                        className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
                      >
                        <Columns2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {info.filePath && info.category === "read" && onOpenFileTab && (
                      <button
                        title="在右侧工作台打开文件"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenFileTab(info.filePath!);
                        }}
                        className="rounded p-0.5 text-zinc-400 opacity-0 group-hover:opacity-100 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
                      >
                        <FileCode2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {info.metaRight && <span className="min-w-[60px] text-right text-zinc-400">{info.metaRight}</span>}
                    {dur && info.category !== "plan" && (
                      <span
                        className={`min-w-[44px] text-right font-mono text-[11.5px] tabular-nums ${
                          item.status === "error"
                            ? "text-rose-600"
                            : isAwaitingApproval
                              ? "text-amber-600 font-sans font-medium"
                              : item.status === "running"
                                ? "text-blue-600"
                                : "text-zinc-400"
                        }`}
                      >
                        {dur}
                      </span>
                    )}
                    <ChevronRight
                      className={`h-3.5 w-3.5 text-zinc-400 transition-transform ${isRowOpen ? "rotate-90" : ""}`}
                    />
                  </div>
                </div>

                {isRowOpen && (
                  <div className="mt-1 mb-2 ml-2">
                    {item.diff ? (
                      <DiffView diff={item.diff} filePath={info.filePath} />
                    ) : info.category === "plan" && Array.isArray(item.args?.steps) ? (
                      <div className="rounded-xl border border-zinc-200/80 bg-[#FAFAFA] px-3.5 py-2.5 space-y-1.5">
                        {(item.args.steps as Array<{ id?: string; title?: string; status?: string }>).map((st, sIdx) => (
                          <div key={st.id || sIdx} className="flex items-start gap-2 text-[12.5px]">
                            {st.status === "done" ? (
                              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                            ) : st.status === "in_progress" ? (
                              running ? (
                                <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
                              ) : (
                                <span className="mt-1.5 ml-0.5 h-2.5 w-2.5 shrink-0 rounded-full bg-blue-500 ring-2 ring-blue-100" />
                              )
                            ) : (
                              <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-300" />
                            )}
                            <span className={st.status === "done" ? "text-zinc-400 line-through" : "text-zinc-700"}>
                              {st.title || String(st)}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : info.category === "shell" ? (
                      <ShellToolCard
                        command={
                          (typeof item.args?.command === "string" && item.args.command) ||
                          (typeof item.args?.cmd === "string" && item.args.cmd) ||
                          ""
                        }
                        output={item.output || ""}
                        isError={item.status === "error"}
                        running={item.status === "running"}
                        durationMs={item.durationMs}
                        args={item.args || {}}
                      />
                    ) : item.status === "running" && !item.output ? (
                      <div className="flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50/40 px-3.5 py-2.5 text-[12px] text-blue-700">
                        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                        <span>
                          {info.category === "subagent"
                            ? "子 Agent 正在独立思考并执行任务中，可在右上角「活动」面板查看实时轨迹..."
                            : "正在执行中，请稍候..."}
                        </span>
                      </div>
                    ) : (
                      <GenericToolCard
                        output={item.output || ""}
                        isError={item.status === "error"}
                        args={item.args || {}}
                        filePath={info.filePath}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
