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
  if (n.startsWith("browser_")) return "web";
  if (n.includes("edit") || n.includes("write") || n.includes("patch") || n.includes("create_file")) return "edit";
  if (n.includes("shell") || n.includes("bash") || n.includes("exec") || n.includes("command")) return "shell";
  if (
    n.includes("read") ||
    n.includes("list_dir") ||
    n.includes("list_sessions") ||
    n.includes("ls") ||
    n.includes("repomap") ||
    n.includes("repo_map")
  ) {
    return "read";
  }
  if (n.includes("grep") || n.includes("glob") || n.includes("find") || n.includes("search")) return "search";
  if (n.includes("plan") || n === "task_create" || n === "task_update" || n === "task_list") return "plan";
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

  const n = toolName.toLowerCase();

  // Specific new Harness / Browser / Desktop / Session / Subagent tools
  if (n === "codebase_search") {
    const q = (typeof args.query === "string" && args.query) || "";
    const dir = (typeof args.dir === "string" && args.dir) || "";
    return {
      category: "search",
      label: q ? `语义检索代码 · ${q.slice(0, 44)}${dir ? ` (${dir})` : ""}` : "语义检索代码库",
    };
  }
  if (n === "search_tools" || n === "tool_search") {
    const q = (typeof args.query === "string" && args.query) || "";
    return { category: "search", label: q ? `发现扩展工具 · ${q.slice(0, 40)}` : "列出可用扩展工具" };
  }
  if (n === "call_deferred_tool" || n === "invoke_deferred_tool") {
    const target = (typeof args.name === "string" && args.name) || "";
    return { category: "other", label: target ? `调用扩展工具 · ${target.slice(0, 36)}` : "调用扩展工具" };
  }
  if (n === "verify_work") {
    const m = typeof args.model === "string" && args.model ? ` (${args.model})` : "";
    return { category: "other", label: `独立只读验收${m}` };
  }
  if (n === "web_smoke_check") {
    const url = typeof args.url === "string" ? args.url : "";
    return { category: "web", label: url ? `无头浏览器冒烟验证 · ${url.slice(0, 40)}` : "无头浏览器冒烟验证" };
  }
  if (n === "mcp_list_resources") return { category: "read", label: "列出 MCP 资源目录" };
  if (n === "mcp_read_resource") {
    const uri = typeof args.uri === "string" ? args.uri : "";
    return { category: "read", label: uri ? `读取 MCP 资源 · ${uri.slice(0, 38)}` : "读取 MCP 资源" };
  }
  if (n === "start_background_task") {
    const lbl = (typeof args.label === "string" && args.label) || (typeof args.command === "string" ? args.command : "");
    return { category: "shell", label: lbl ? `启动后台任务 · ${lbl.slice(0, 40)}` : "启动后台任务" };
  }
  if (n === "read_task_output") {
    const id = typeof args.task_id === "string" ? args.task_id : "";
    return { category: "read", label: id ? `查看后台日志 · ${id.slice(0, 24)}` : "查看后台任务日志" };
  }
  if (n === "stop_background_task") {
    const id = typeof args.task_id === "string" ? args.task_id : "";
    return { category: "shell", label: id ? `停止后台任务 · ${id.slice(0, 24)}` : "停止后台任务" };
  }
  if (n === "lsp_definition") return { category: "search", label: file ? `LSP 跳转定义 · ${file}` : "LSP 跳转定义" };
  if (n === "lsp_references") return { category: "search", label: file ? `LSP 查找引用 · ${file}` : "LSP 查找引用" };
  if (n === "lsp_hover") return { category: "read", label: file ? `LSP 类型签名 · ${file}` : "LSP 类型签名" };
  if (n === "lsp_diagnostics") return { category: "other", label: "LSP 实时编译器诊断" };
  if (n === "lsp_symbols") return { category: "search", label: file ? `LSP 符号树 · ${file}` : "LSP 符号树" };
  if (n === "lsp_rename") return { category: "edit", label: "LSP 语义重命名" };
  if (n === "list_sessions") {
    const q = (typeof args.query === "string" && args.query) || "";
    return { category: "read", label: q ? `检索历史会话 · ${q.slice(0, 36)}` : "列出历史会话" };
  }
  if (n === "read_session") {
    const sid = (typeof args.sessionId === "string" && args.sessionId) || "";
    return { category: "read", label: sid ? `读取历史会话 ${sid.slice(0, 24)}` : "读取历史会话" };
  }
  if (n === "spawn_subagent" || n === "delegate_subagent") {
    const role = (typeof args.role === "string" && args.role) || "general-purpose";
    const desc =
      (typeof args.task === "string" && args.task) ||
      (typeof args.description === "string" && args.description) ||
      (typeof args.prompt === "string" && args.prompt) ||
      "";
    return { category: "other", label: desc ? `派发子代理 [${role}] · ${desc.slice(0, 38)}` : `派发子代理 [${role}]` };
  }
  if (n === "check_subagent") {
    const id =
      (typeof args.agent_id === "string" && args.agent_id) ||
      (typeof args.subagentId === "string" && args.subagentId) ||
      (typeof args.id === "string" && args.id) ||
      "";
    return { category: "other", label: id ? `查看子代理 ${id.slice(0, 20)}` : "查看子代理状态" };
  }
  if (n.startsWith("browser_")) {
    const url = (typeof args.url === "string" && args.url) || "";
    const sel = (typeof args.selector === "string" && args.selector) || (typeof args.ref === "string" && args.ref) || "";
    if (n === "browser_navigate") return { category: "web", label: url ? `浏览器打开 ${url.slice(0, 46)}` : "浏览器导航" };
    if (n === "browser_snapshot") return { category: "web", label: "获取浏览器页面快照" };
    if (n === "browser_click") return { category: "web", label: sel ? `浏览器点击 ${sel.slice(0, 36)}` : "浏览器点击元素" };
    if (n === "browser_type") return { category: "web", label: sel ? `浏览器输入 ${sel.slice(0, 36)}` : "浏览器输入文本" };
    if (n === "browser_console") return { category: "web", label: "读取浏览器控制台日志" };
    if (n === "browser_network") return { category: "web", label: "读取浏览器网络请求" };
    if (n === "browser_eval") return { category: "web", label: "执行浏览器页面脚本" };
    return { category: "web", label: `浏览器操作 · ${toolName.slice(8)}` };
  }
  if (n.startsWith("desktop_")) {
    if (n === "desktop_screenshot") return { category: "other", label: "截取桌面屏幕" };
    if (n === "desktop_windows") return { category: "other", label: "枚举桌面窗口" };
    if (n === "desktop_click") return { category: "other", label: `桌面点击 (${args.x ?? "?"}, ${args.y ?? "?"})` };
    if (n === "desktop_type") return { category: "other", label: "桌面键盘输入" };
    return { category: "other", label: `桌面操作 · ${toolName.slice(8)}` };
  }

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
