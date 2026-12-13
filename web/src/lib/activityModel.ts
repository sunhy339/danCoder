import type { TimelineItem } from "../types";
import type { ChangedFileSummary } from "../components/chat/ChatCards";

export type ActivityTimelineItem =
  | Extract<TimelineItem, { kind: "thinking" }>
  | Extract<TimelineItem, { kind: "tool" }>;

export type GroupedTimelineEntry =
  | { kind: "activity_group"; id: string; items: ActivityTimelineItem[] }
  | { kind: "single"; item: TimelineItem };

export type ToolCategory = "edit" | "shell" | "read" | "search" | "plan" | "web" | "subagent" | "memory" | "other";

/**
 * Distinguishes self-recovered intermediate tool failures from unrecovered/terminal errors.
 * An agent frequently encounters a non-zero exit code or missing path while exploring
 * and immediately retries or continues cleanly; highlighting those as subtle recovered
 * warnings avoids flooding the conversation with false red alarms.
 */
export type ToolErrorSeverity = "none" | "recovered" | "blocking";

export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec >= 10 ? Math.round(sec) : sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return remSec > 0 ? `${mins}m${remSec}s` : `${mins}m`;
}

export function baseName(p: unknown): string {
  if (typeof p !== "string" || !p.trim()) return "";
  const clean = p.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

export function countDiffLines(diff?: string): { added: number; removed: number } | null {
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

export function countOutputLines(output?: string): number {
  const text = output?.trim() ?? "";
  let lines = text ? 1 : 0;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines++;
  return lines;
}

export function formatSubagentRoleLabel(role?: string): string {
  const r = (role ?? "").trim();
  const lower = r.toLowerCase();
  if (!r || lower === "general-purpose" || lower === "general") return "通用实现";
  if (lower === "explore") return "代码探索";
  if (lower === "plan") return "架构规划";
  if (lower === "verification" || lower === "verify") return "独立验收";
  return r;
}

export function formatSubagentDisplayName(role?: string, task?: string, fallbackId?: string): string {
  const roleLabel = formatSubagentRoleLabel(role);
  const cleanedTask = (task ?? "")
    .replace(/\s+/g, " ")
    .replace(/^(?:please\s+)?(?:implement\s+only|implement|create|build|write|verify|inspect|check|add|update|fix)\s+/i, "")
    .trim();
  if (cleanedTask) {
    const maxLen = 32;
    const preview =
      cleanedTask.length <= maxLen
        ? cleanedTask
        : `${cleanedTask.slice(0, maxLen).replace(/\s+\S*$/, "").trim() || cleanedTask.slice(0, maxLen)}…`;
    return preview;
  }
  return roleLabel || fallbackId || "子代理";
}

export function formatSubagentStep(step?: string): string {
  if (!step) return "";
  return step
    .replace(/^\[(?:ok|err)\s+\d+(?:\.\d+)?m?s\]\s*/i, "")
    .replace(/^write_file:\s*(?:Wrote\s+)?/i, "写入 ")
    .replace(/^edit_file:\s*(?:Edited\s+)?/i, "编辑 ")
    .replace(/^read_file:\s*/i, "读取 ")
    .replace(/^run_shell:\s*(?:STDOUT:\s*)?/i, "执行命令 ")
    .trim();
}

function shortSubagentTag(id: string): string | undefined {
  const clean = id.trim();
  if (!clean) return undefined;
  return `#${clean.replace(/^sub_/i, "").slice(0, 8)}`;
}

export function parseShellOutput(
  raw: string,
  isError: boolean,
): { cleanOutput: string; exitCode: number; note?: string } {
  const text = raw || "";
  const exitMatch =
    text.match(/(?:^|\n)EXIT_CODE:\s*(\d+)\s*$/m) ||
    text.match(/exit(?:ed with)? code\s+(\d+)/i);
  const exitCode = exitMatch ? Number(exitMatch[1]) : isError ? 1 : 0;
  const noteMatch = text.match(/(?:^|\n)NOTE:\s*(.+)$/m);
  const note = noteMatch?.[1]?.trim() || undefined;

  const cleaned = text
    .replace(/\r\n/g, "\n")
    .replace(/(?:^|\n)EXIT_CODE:\s*\d+\s*$/m, "")
    .replace(/(?:^|\n)NOTE:\s*.+$/m, "")
    .replace(/^STDOUT:\s*\n?/m, "")
    .replace(/\nSTDERR:\s*\n?/m, "\n")
    .replace(/^STDERR:\s*\n?/m, "")
    .trim();

  return { cleanOutput: cleaned, exitCode, note };
}

export function detectShellLabel(command: string): string {
  if (
    /(?:Get-|Set-|Stop-|Start-|Invoke-|ForEach-Object|Where-Object|\$env:|\$_|-ErrorAction|-LocalPort)/i.test(
      command,
    )
  ) {
    return "powershell";
  }
  if (typeof navigator !== "undefined" && /win/i.test(navigator.platform || "")) {
    return "powershell";
  }
  return "shell";
}

export function classifyTool(toolName: string): ToolCategory {
  const n = toolName.toLowerCase();
  if (n === "memory_write" || n === "memory_read") return "memory";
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

export function describeTool(item: Extract<TimelineItem, { kind: "tool" }>): {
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
  const fullOutput = item.detailUrl ? undefined : item.output;
  if (lowerName === "memory_write") {
    const topic = typeof args.topic === "string" ? args.topic.trim() : "";
    const memType = typeof args.type === "string" ? args.type.trim() : "";
    const typeLabels: Record<string, string> = {
      user: "用户画像",
      feedback: "偏好纠偏",
      project: "项目事实",
      reference: "外部引用",
      procedural: "过程经验",
    };
    return {
      category: "memory",
      label: topic ? `保存记忆 · ${topic}.md` : "保存长期记忆",
      metaRight: memType ? (typeLabels[memType] ?? memType) : undefined,
    };
  }
  if (lowerName === "memory_read") {
    const topic = typeof args.topic === "string" ? args.topic.trim() : "";
    return {
      category: "memory",
      label: topic ? `读取记忆 · ${topic}.md` : "读取记忆索引 MEMORY.md",
    };
  }
  if (lowerName === "codebase_search") {
    const q = typeof args.query === "string" ? args.query.trim() : "";
    const hitsMatch = item.output?.match(/\((\d+)\s+hits/i);
    return {
      category: "search",
      label: q ? `语义检索代码 · ${q.slice(0, 48)}` : "语义检索代码库",
      metaRight: hitsMatch ? `${hitsMatch[1]} 处命中` : undefined,
    };
  }
  if (lowerName === "symbol_graph") {
    const target =
      (typeof args.file === "string" && args.file.trim()) ||
      (typeof args.symbol === "string" && args.symbol.trim()) ||
      "";
    return {
      category: "search",
      label: target ? `分析符号依赖图 · ${target.slice(0, 40)}` : "分析符号依赖图",
    };
  }
  if (lowerName === "find_symbol") {
    const name = typeof args.name === "string" ? args.name.trim() : "";
    return {
      category: "search",
      label: name ? `定位符号定义与调用 · ${name.slice(0, 36)}` : "定位符号定义与调用",
    };
  }
  if (lowerName === "tool_search" || lowerName === "search_tools") {
    const q = typeof args.query === "string" ? args.query.trim() : "";
    return {
      category: "search",
      label: q ? `发现扩展工具 · ${q.slice(0, 40)}` : "发现扩展工具",
    };
  }
  if (lowerName === "delegate_acp_agent") {
    const ag = typeof args.agent === "string" ? args.agent.trim() : "";
    return {
      category: "subagent",
      label: ag ? `ACP 委派外部 Harness · ${ag}` : "ACP 委派外部 Harness",
    };
  }
  if (lowerName === "run_acp_pipeline") {
    const wf = typeof args.workflow_name === "string" && args.workflow_name.trim() ? args.workflow_name.trim() : "";
    const count = Array.isArray(args.nodes) ? args.nodes.length : 0;
    return {
      category: "subagent",
      label: wf ? `ACP 多节点流水线 · ${wf}` : "ACP 跨 Harness 节点流水线",
      metaRight: count > 0 ? `${count} 个节点` : undefined,
    };
  }
  if (lowerName === "adversarial_review") {
    const modeLabel = args.mode === "ultrareview" ? "多模型对抗审查" : "多视角代码审查";
    const target = typeof args.target === "string" && args.target.trim() ? args.target.trim() : args.staged ? "暂存区" : "";
    return {
      category: "search",
      label: target ? `${modeLabel} · ${target.slice(0, 28)}` : modeLabel,
    };
  }
  if (lowerName === "run_code_tools") {
    const callsMatch = item.output?.match(/\[code_mode\]\s+(\d+)\s+sub-call/);
    return {
      category: "search",
      label: "批量执行只读工具脚本",
      metaRight: callsMatch ? `${callsMatch[1]} 次子调用` : undefined,
    };
  }
  if (lowerName === "lsp_definition") {
    return {
      category: "search",
      label: file ? `LSP 跳转定义 · ${file}` : "LSP 跳转定义",
    };
  }
  if (lowerName === "lsp_references") {
    return {
      category: "search",
      label: file ? `LSP 查找引用 · ${file}` : "LSP 查找语义引用",
    };
  }
  if (lowerName === "lsp_hover") {
    return {
      category: "search",
      label: file ? `LSP 类型签名 · ${file}` : "LSP 查看类型签名",
    };
  }
  if (lowerName === "lsp_diagnostics") {
    const paths = Array.isArray(args.paths) ? args.paths : [];
    const target = paths.length === 1 ? baseName(String(paths[0])) : paths.length > 1 ? `${paths.length} 个文件` : "";
    return {
      category: "search",
      label: target ? `LSP 实时诊断 · ${target}` : "LSP 编译器实时诊断",
    };
  }
  if (lowerName === "lsp_symbols") {
    const q = typeof args.query === "string" ? args.query.trim() : "";
    return {
      category: "search",
      label: file ? `LSP 提取符号树 · ${file}` : q ? `LSP 检索符号 · ${q.slice(0, 32)}` : "LSP 符号导航",
    };
  }
  if (lowerName === "lsp_rename") {
    const newName = typeof args.new_name === "string" ? args.new_name.trim() : "";
    return {
      category: "edit",
      label: newName ? `LSP 语义重命名 → ${newName.slice(0, 32)}` : "LSP 跨文件语义重命名",
      metaRight: args.dry_run ? "预览模式" : undefined,
    };
  }
  if (lowerName === "delegate_subagent" || lowerName === "spawn_subagent") {
    const role = typeof args.role === "string" ? args.role : "general-purpose";
    const rawTask =
      (typeof args.task === "string" && args.task) ||
      (typeof args.description === "string" && args.description) ||
      "";
    const title = formatSubagentDisplayName(role, rawTask);
    const roleLabel = formatSubagentRoleLabel(role);
    return {
      category: "subagent",
      label: rawTask.trim() ? `派发子代理 · ${title}` : `派发子代理 · ${roleLabel}`,
      metaRight: args.background ? "后台并行" : undefined,
    };
  }
  if (lowerName === "check_subagent") {
    const id = (typeof args.agent_id === "string" && args.agent_id) || "";
    return {
      category: "subagent",
      label: args.wait ? "等待子代理完成" : "查看子代理进度",
      metaRight: shortSubagentTag(id),
    };
  }
  if (lowerName === "send_subagent_message") {
    const id = (typeof args.agent_id === "string" && args.agent_id) || "";
    return {
      category: "subagent",
      label: "向子代理发送追问",
      metaRight: shortSubagentTag(id),
    };
  }
  if (lowerName === "stop_subagent") {
    const id = (typeof args.agent_id === "string" && args.agent_id) || "";
    return {
      category: "subagent",
      label: "终止子代理",
      metaRight: shortSubagentTag(id),
    };
  }
  if (lowerName === "list_sessions") {
    return { category: "read", label: "检索历史会话列表" };
  }
  if (lowerName === "read_session") {
    const sid = typeof args.sessionId === "string" ? args.sessionId : "";
    return { category: "read", label: sid ? `读取历史会话 ${sid.slice(0, 20)}` : "读取历史会话" };
  }
  if (lowerName === "list_windows") {
    const filter = typeof args.filter === "string" ? args.filter.trim() : "";
    return { category: "read", label: filter ? `查看桌面窗口 · ${filter.slice(0, 32)}` : "查看桌面窗口列表" };
  }
  if (lowerName === "capture_window") {
    const target =
      (typeof args.title === "string" && args.title.trim()) ||
      (typeof args.process_name === "string" && args.process_name.trim()) ||
      (typeof args.pid === "number" ? `PID ${args.pid}` : "");
    const dimMatch = item.output?.match(/(\d+x\d+(?:\s*->\s*\d+x\d+)?)/);
    return {
      category: "read",
      label: target ? `截取窗口画面 · ${target.slice(0, 36)}` : "截取窗口画面",
      metaRight: dimMatch ? dimMatch[1] : undefined,
    };
  }

  if (cat === "edit") {
    const verb = lowerName.includes("write") ? "写入" : "编辑";
    return { category: cat, label: file ? `${verb} ${file}` : `${verb}文件`, filePath: rawPath || undefined };
  }
  if (cat === "shell") {
    if (lowerName.includes("start_background_task")) {
      const label =
        (typeof args.label === "string" && args.label.trim()) ||
        (typeof args.command === "string" && args.command.trim().slice(0, 48)) ||
        "后台进程";
      return { category: cat, label: `后台启动 · ${label}` };
    }
    if (lowerName.includes("read_task_output")) {
      const tid = typeof args.task_id === "string" ? args.task_id : "";
      const lines = countOutputLines(fullOutput);
      return {
        category: cat,
        label: tid ? `查看后台输出 · ${tid}` : "查看后台输出",
        metaRight: lines > 0 ? `${lines} 行` : undefined,
      };
    }
    if (lowerName.includes("stop_background_task")) {
      const tid = typeof args.task_id === "string" ? args.task_id : "";
      return { category: cat, label: tid ? `停止后台任务 · ${tid}` : "停止后台任务" };
    }
    const cmd =
      (typeof args.command === "string" && args.command) ||
      (typeof args.cmd === "string" && args.cmd) ||
      item.toolName;
    const cwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : "";
    const shortCmd = cmd.trim().replace(/\s+/g, " ");
    const { cleanOutput } = parseShellOutput(fullOutput || "", item.status === "error");
    const lines = countOutputLines(cleanOutput);

    let shellLabel: string;
    const isHereString = /^@['"]/.test(cmd.trim()) || /<<-?\s*['"]?[A-Z_]+['"]?/.test(cmd);
    const isInlineScript =
      isHereString ||
      (/\b(?:node|python3?|py)\s+-[ec]\s+/i.test(shortCmd) && shortCmd.length > 72);

    if (isInlineScript) {
      if (/playwright|chromium|puppeteer|CDP|newCDPSession/i.test(cmd)) {
        shellLabel = cwd ? `运行浏览器检查脚本 · ${cwd}` : "运行浏览器检查脚本";
      } else if (/\|\s*node\b|\bnode\s+-e\b/i.test(cmd)) {
        shellLabel = cwd ? `运行 Node 脚本 · ${cwd}` : "运行 Node 脚本";
      } else if (/\|\s*python|\bpython3?\s+-c\b/i.test(cmd)) {
        shellLabel = cwd ? `运行 Python 脚本 · ${cwd}` : "运行 Python 脚本";
      } else {
        shellLabel = cwd ? `运行内联脚本 · ${cwd}` : "运行内联脚本";
      }
    } else {
      shellLabel = shortCmd.length > 68 ? `${shortCmd.slice(0, 68)}…` : shortCmd;
    }

    return {
      category: cat,
      label: shellLabel,
      metaRight: lines > 0 ? `${lines} 行输出` : undefined,
    };
  }
  if (cat === "read") {
    if (lowerName.includes("repo")) {
      const filesMatch = item.output?.match(/(\d+)\s+files/i);
      return {
        category: cat,
        label: "扫描项目代码结构图",
        metaRight: filesMatch ? `${filesMatch[1]} 文件` : undefined,
      };
    }
    if (lowerName.includes("list")) {
      const dir = (typeof args.dir === "string" && args.dir) || rawPath || ".";
      const count = countOutputLines(fullOutput);
      return { category: cat, label: `浏览目录 ${dir}`, metaRight: count > 0 ? `${count} 项` : undefined };
    }
    let readMeta: string | undefined;
    const rangeMatch = item.output?.match(/lines\s+(\d+)-(\d+)\s+of\s+(\d+)/i);
    if (rangeMatch) {
      const count = Math.max(1, Number(rangeMatch[2]) - Number(rangeMatch[1]) + 1);
      readMeta = `${count} 行`;
    } else {
      const lines = countOutputLines(fullOutput);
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
    const hits = countOutputLines(fullOutput);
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
      const st = typeof args.status === "string" ? args.status : "";
      let title = typeof args.title === "string" ? args.title.trim() : "";
      if (!title && typeof item.output === "string") {
        const m = item.output.match(/Updated task\s+\S+\s+\[[^\]]+\]:\s*"([^"]+)"/);
        if (m && m[1]) title = m[1].trim();
      }
      const stMap: Record<string, string> = {
        pending: "待处理",
        in_progress: "进行中",
        done: "已完成",
        failed: "失败",
        deleted: "已移除",
      };
      return {
        category: cat,
        label: title ? `更新任务 · ${title.slice(0, 44)}` : "更新任务",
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
  return { category: cat, label: item.toolName };
}

/**
 * Classifies whether a tool error inside an activity group was subsequently recovered
 * by a later successful step in the same activity run, or remains a terminal/blocking failure.
 */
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
  let reads = 0;
  let searches = 0;
  let plans = 0;
  let webs = 0;
  let memoryWrites = 0;
  let memoryReads = 0;
  let others = 0;
  let hasThinking = false;
  let totalMs = 0;
  let running = false;
  let hasBlockingError = false;
  let recoveredErrorCount = 0;

  const editedFiles = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind === "thinking") {
      hasThinking = true;
      if (it.streaming) running = true;
      if (it.durationMs) totalMs += it.durationMs;
      continue;
    }
    if (it.status === "running") running = true;
    if (it.durationMs) totalMs += it.durationMs;

    const severity = computeToolErrorSeverity(items, i);
    if (severity === "blocking") hasBlockingError = true;
    else if (severity === "recovered") recoveredErrorCount++;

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
      if (info.filePath) editedFiles.add(info.filePath.replace(/\\/g, "/"));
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
    } else if (info.category === "memory") {
      if (tn === "memory_write") memoryWrites++;
      else memoryReads++;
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
  if (memoryWrites > 0) parts.push(`保存了 ${memoryWrites} 条记忆`);
  if (memoryReads > 0) parts.push(`查阅 ${memoryReads} 条记忆`);
  if (plans > 0) parts.push(`更新计划`);
  if (others > 0) parts.push(`调用 ${others} 个工具`);
  if (parts.length === 0 && hasThinking) parts.push("已思考");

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
