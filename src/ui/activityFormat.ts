/**
 * Shared semantic activity & tool formatter for both TUI (InkApp) and headless/bridge consumers.
 * Keeps tool names, arguments, diff stats, and durations clean without leaking raw JSON/HTML blobs.
 */

export type ToolCategory = "edit" | "shell" | "read" | "search" | "plan" | "web" | "other";

export interface DescribedTool {
  category: ToolCategory;
  label: string;
  filePath?: string;
  metaRight?: string;
}

export function classifyToolName(toolName: string): ToolCategory {
  const n = toolName.toLowerCase();
  if (n.includes("edit") || n.includes("write") || n.includes("patch") || n.includes("create_file")) return "edit";
  if (n.includes("shell") || n.includes("bash") || n.includes("exec") || n.includes("command")) return "shell";
  if (n.includes("read") || n.includes("list_dir") || n.includes("ls") || n.includes("repomap") || n.includes("repo_map")) {
    return "read";
  }
  if (n.includes("grep") || n.includes("glob") || n.includes("find") || n.includes("search")) return "search";
  if (n.includes("plan")) return "plan";
  if (n.includes("web") || n.includes("fetch")) return "web";
  return "other";
}

function baseName(p: unknown): string {
  if (typeof p !== "string" || !p.trim()) return "";
  const clean = p.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

export function countDiffLines(diff?: string): { added: number; removed: number } | null {
  if (!diff) return null;
  let added = 0;
  let removed = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  if (added === 0 && removed === 0) return null;
  return { added, removed };
}

export function countOutputLines(output?: string): number {
  if (!output) return 0;
  const trimmed = output.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\r?\n/).length;
}

export function formatCompactDuration(ms?: number): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec >= 10 ? Math.round(sec) : sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return remSec > 0 ? `${mins}m${remSec}s` : `${mins}m`;
}

export function describeToolCall(
  toolName: string,
  args: Record<string, unknown> = {},
  output?: string,
): DescribedTool {
  const cat = classifyToolName(toolName);
  const rawPath =
    (typeof args.path === "string" && args.path) ||
    (typeof args.file_path === "string" && args.file_path) ||
    (typeof args.filePath === "string" && args.filePath) ||
    (typeof args.target_file === "string" && args.target_file) ||
    "";
  const file = baseName(rawPath);

  if (cat === "edit") {
    const verb = toolName.toLowerCase().includes("write") ? "写入" : "编辑";
    return {
      category: cat,
      label: file ? `${verb} ${file}` : `${verb}文件`,
      filePath: rawPath || undefined,
    };
  }
  if (cat === "shell") {
    const cmd =
      (typeof args.command === "string" && args.command) ||
      (typeof args.cmd === "string" && args.cmd) ||
      toolName;
    const shortCmd = cmd.trim().replace(/\s+/g, " ");
    const lines = countOutputLines(output);
    return {
      category: cat,
      label: shortCmd.length > 64 ? `${shortCmd.slice(0, 64)}...` : shortCmd,
      metaRight: lines > 0 ? `${lines} 行输出` : undefined,
    };
  }
  if (cat === "read") {
    if (toolName.toLowerCase().includes("repo")) {
      return { category: cat, label: "扫描项目代码结构图" };
    }
    if (toolName.toLowerCase().includes("list")) {
      const dir = (typeof args.dir === "string" && args.dir) || rawPath || ".";
      return { category: cat, label: `浏览目录 ${dir}` };
    }
    return {
      category: cat,
      label: file ? `读取 ${file}` : "读取文件",
      filePath: rawPath || undefined,
    };
  }
  if (cat === "search") {
    const q =
      (typeof args.pattern === "string" && args.pattern) ||
      (typeof args.query === "string" && args.query) ||
      (typeof args.glob === "string" && args.glob) ||
      "";
    return { category: cat, label: q ? `搜索 ${q.slice(0, 48)}` : "检索代码" };
  }
  if (cat === "plan") {
    const goal = typeof args.goal === "string" ? args.goal : "";
    return { category: cat, label: goal ? `更新计划 · ${goal.slice(0, 40)}` : "更新任务计划" };
  }
  if (cat === "web") {
    const q = (typeof args.query === "string" && args.query) || (typeof args.url === "string" && args.url) || "";
    return { category: cat, label: q ? `网页检索 ${q.slice(0, 44)}` : "网页检索" };
  }
  return { category: cat, label: toolName };
}

export function isNoisySteerNotice(msg: string): boolean {
  return (
    msg.startsWith("Queued steering message") ||
    (msg.startsWith("Injected & persisted") && msg.includes("steer message"))
  );
}
