import type { TimelineItem } from "../types";

export function formatSubagentRoleLabel(role?: string): string {
  const r = (role ?? "").trim();
  const lower = r.toLowerCase();
  if (!r || lower === "general-purpose" || lower === "general") return "通用实现";
  if (lower === "explore") return "代码探索";
  if (lower === "plan") return "架构规划";
  if (lower === "verification" || lower === "verify") return "独立验收";
  if (lower === "code-reviewer" || lower === "reviewer") return "红队审查";
  return r;
}

export function formatSubagentPermissionLabel(
  role?: string,
  readOnly?: boolean,
): { label: string; isReadWrite: boolean } {
  const lower = (role ?? "").trim().toLowerCase();
  if (lower === "verification" || lower === "verify") return { label: "仅验货", isReadWrite: false };
  if (readOnly) return { label: "只读", isReadWrite: false };
  return { label: "读写", isReadWrite: true };
}

export function formatSubagentDisplayName(role?: string, task?: string, fallbackId?: string): string {
  const cleanId = (fallbackId ?? "").trim();
  if (cleanId && !/^(?:sub|agent|worker)[_-][0-9a-f]{4,}$/i.test(cleanId)) {
    return cleanId;
  }
  const roleLabel = formatSubagentRoleLabel(role);
  const cleanedTask = (task ?? "")
    .replace(/\s+/g, " ")
    .replace(/^(?:please\s+)?(?:implement\s+only|implement|create|build|write|verify|inspect|check|add|update|fix)\s+/i, "")
    .trim();
  if (cleanedTask) {
    const maxLen = 32;
    return cleanedTask.length <= maxLen
      ? cleanedTask
      : `${cleanedTask.slice(0, maxLen).replace(/\s+\S*$/, "").trim() || cleanedTask.slice(0, maxLen)}…`;
  }
  return roleLabel || cleanId || "子代理";
}

export function formatSubagentStep(step?: string): string {
  if (!step) return "";
  const raw = step
    .replace(/^\[(?:ok|err)\s+\d+(?:\.\d+)?m?s\]\s*/i, "")
    .replace(/^\[tool\]\s*/i, "")
    .trim();
  const skillXmlMatch = /^load_skill:\s*<skill\s+name="([^"]+)"/i.exec(raw);
  if (skillXmlMatch) return `加载技能 ${skillXmlMatch[1]}`;
  const skillCallMatch = /^load_skill\(\s*\{\s*"name"\s*:\s*"([^"]+)"/i.exec(raw);
  if (skillCallMatch) return `加载技能 ${skillCallMatch[1]}`;
  if (/^team_post_message(?:\s*:|\s*\()/i.test(raw)) return "已向团队汇报进度";
  if (/^team_read_messages(?:\s*:|\s*\()/i.test(raw)) return "查阅团队消息";
  if (/^team_task_board(?:\s*:|\s*\()/i.test(raw)) return "更新共享任务板";
  if (/^web_browser_(?:open|snapshot|act)|^web_smoke_check/i.test(raw)) return "浏览器页面验证";
  if (/^manage_subagent_worktree/i.test(raw)) return "处理子代理分支";
  const cleaned = raw
    .replace(/^load_skill:\s*/i, "加载技能 ")
    .replace(/^write_file:\s*(?:Wrote\s+)?/i, "写入 ")
    .replace(/^edit_file:\s*(?:Edited\s+)?/i, "编辑 ")
    .replace(/^read_file:\s*/i, "读取 ")
    .replace(/^run_shell:\s*(?:STDOUT:\s*|STDERR:\s*)?/i, "执行命令 ")
    .replace(/\s+successfully\b.*$/i, "")
    .replace(/\s*\(\d+\s+(?:lines?|bytes?|chars?|edits?)\b[^)]*\)?\.?$/i, "")
    .replace(/<skill\s+name="([^"]+)"[^>]*>/gi, "$1")
    .replace(/<\/?[a-z_][a-z0-9_-]*(?:\s+[^>]*)?>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned === "执行命令" || /^STDOUT:?$/i.test(cleaned)) return "命令执行完成";
  return cleaned;
}

export function parseToolImageAttachmentNotice(text: string): { toolName: string; label: string; count: number } | null {
  if (!text || !text.includes("<tool-image-attachment>")) return null;
  if (!/^\s*<tool-image-attachment>[\s\S]*<\/tool-image-attachment>\s*$/i.test(text)) return null;
  const countMatch = text.match(/Attached\s+(\d+)\s+image/i);
  const toolMatch = text.match(/by tool call\(s\):\s*([a-zA-Z0-9_.-]+)/i);
  const toolName = toolMatch?.[1] || "tool";
  const lower = toolName.toLowerCase();
  const label =
    lower === "web_smoke_check" || lower === "web_browser_snapshot"
      ? "页面截图"
      : lower === "capture_window"
        ? "窗口截图"
        : lower === "computer_use"
          ? "桌面截图"
          : "工具截图";
  return {
    toolName,
    label,
    count: countMatch ? Number(countMatch[1]) : 1,
  };
}

export function unwrapDeferredToolItem(
  item: Extract<TimelineItem, { kind: "tool" }>,
): Extract<TimelineItem, { kind: "tool" }> | null {
  const lower = item.toolName.toLowerCase();
  if (lower !== "call_deferred_tool" && lower !== "invoke_deferred_tool") return null;
  const innerName = typeof item.args?.name === "string" ? item.args.name.trim() : "";
  if (!innerName) return null;
  let innerArgs: Record<string, unknown> = {};
  if (item.args?.arguments && typeof item.args.arguments === "object" && !Array.isArray(item.args.arguments)) {
    innerArgs = item.args.arguments as Record<string, unknown>;
  } else if (typeof item.args?.arguments === "string") {
    try {
      const parsed = JSON.parse(item.args.arguments);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        innerArgs = parsed as Record<string, unknown>;
      }
    } catch {
      /* ignore */
    }
  }
  return { ...item, toolName: innerName, args: innerArgs };
}

export function describeBrowserWebTool(
  lowerName: string,
  args: Record<string, unknown>,
): { category: "web"; label: string } | null {
  if (lowerName === "web_smoke_check") {
    const u = typeof args.url === "string" ? args.url.trim() : "";
    return { category: "web", label: u ? `页面检查 · ${u.replace(/^https?:\/\//, "").slice(0, 36)}` : "页面检查" };
  }
  if (lowerName === "web_browser_open") {
    const u = typeof args.url === "string" ? args.url.trim() : "";
    return { category: "web", label: u ? `打开页面 · ${u.replace(/^https?:\/\//, "").slice(0, 36)}` : "打开页面" };
  }
  if (lowerName === "web_browser_snapshot") {
    return { category: "web", label: args.screenshot ? "页面截图" : "读取页面" };
  }
  if (lowerName === "web_browser_act") {
    const action = typeof args.action === "string" ? args.action : "操作";
    const ref = typeof args.ref === "string" ? args.ref : "";
    const actCn: Record<string, string> = { click: "点击", fill: "输入", type: "输入", press: "按键", scroll: "滚动", hover: "悬停", select: "选择" };
    const verb = actCn[action.toLowerCase()] ?? action;
    return { category: "web", label: ref ? `页面操作 · ${verb} ${ref}` : `页面操作 · ${verb}` };
  }
  if (lowerName === "web_browser_close") {
    return { category: "web", label: "关闭页面" };
  }
  return null;
}

export function isBrowserVerifyToolName(name: string): boolean {
  const n = name.toLowerCase();
  return n === "web_smoke_check" || n.startsWith("web_browser_");
}

export interface ParsedSubagentReport {
  role: string;
  agentId: string;
  model?: string;
  tokens?: number;
  status?: "completed" | "aborted" | "error";
  sessionId?: string;
  body: string;
  isEmptyOutput: boolean;
}

export function formatCompactTokens(tokens?: number): string {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) return "";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

/**
 * Parses DanCoder's structured subagent report protocol header:
 * `[Subagent Report · <role> (#<id>) | model: <m> | tokens: <n>( | status: <s>)? | session: <sid>]\n\n<body>`
 */
export function parseSubagentReport(raw?: string): ParsedSubagentReport | null {
  if (!raw || !raw.trim()) return null;
  const text = raw.replace(/\r\n/g, "\n").trim();
  const m = /^\[Subagent Report\s*[·•-]\s*([^|\]]+?)\s*\(#([^)\]]+)\)\s*\|([^\]]+)\]\s*(?:\n+([\s\S]*))?$/i.exec(text);
  if (!m) return null;

  const role = m[1].trim();
  const agentId = m[2].trim();
  const metaRaw = m[3];
  const rawBody = (m[4] ?? "").trim();

  let model: string | undefined;
  let tokens: number | undefined;
  let status: ParsedSubagentReport["status"];
  let sessionId: string | undefined;

  for (const seg of metaRaw.split("|")) {
    const idx = seg.indexOf(":");
    if (idx < 0) continue;
    const key = seg.slice(0, idx).trim().toLowerCase();
    const val = seg.slice(idx + 1).trim();
    if (!val) continue;
    if (key === "model") model = val;
    else if (key === "tokens") {
      const n = Number(val);
      if (Number.isFinite(n)) tokens = n;
    } else if (key === "status") {
      const lower = val.toLowerCase();
      if (lower === "aborted" || lower === "stopped") status = "aborted";
      else if (lower === "error" || lower === "failed") status = "error";
      else if (lower === "completed" || lower === "ok") status = "completed";
    } else if (key === "session") sessionId = val;
  }

  const isEmptyOutput = !rawBody || /^\(empty output\)$/i.test(rawBody);
  const body = isEmptyOutput ? "" : rawBody;
  if (!status && /^\[Subagent aborted\]/i.test(body)) {
    status = "aborted";
  }

  return { role, agentId, model, tokens, status, sessionId, body, isEmptyOutput };
}
