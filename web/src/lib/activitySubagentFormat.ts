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
  const cleaned = step
    .replace(/^\[(?:ok|err)\s+\d+(?:\.\d+)?m?s\]\s*/i, "")
    .replace(/^write_file:\s*(?:Wrote\s+)?/i, "写入 ")
    .replace(/^edit_file:\s*(?:Edited\s+)?/i, "编辑 ")
    .replace(/^read_file:\s*/i, "读取 ")
    .replace(/^run_shell:\s*(?:STDOUT:\s*|STDERR:\s*)?/i, "执行命令 ")
    .trim();
  if (cleaned === "执行命令" || /^STDOUT:?$/i.test(cleaned)) return "命令执行完成";
  return cleaned;
}

export function parseToolImageAttachmentNotice(text: string): { toolName: string; count: number } | null {
  if (!text || !text.includes("<tool-image-attachment>")) return null;
  if (!/^\s*<tool-image-attachment>[\s\S]*<\/tool-image-attachment>\s*$/i.test(text)) return null;
  const countMatch = text.match(/Attached\s+(\d+)\s+image/i);
  const toolMatch = text.match(/by tool call\(s\):\s*([a-zA-Z0-9_.-]+)/i);
  return {
    toolName: toolMatch?.[1] || "tool",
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
    return { category: "web", label: u ? `无头网页冒烟验收 · ${u.replace(/^https?:\/\//, "").slice(0, 36)}` : "无头网页冒烟验收" };
  }
  if (lowerName === "web_browser_open") {
    const u = typeof args.url === "string" ? args.url.trim() : "";
    return { category: "web", label: u ? `无头浏览器打开 · ${u.replace(/^https?:\/\//, "").slice(0, 36)}` : "无头浏览器打开页面" };
  }
  if (lowerName === "web_browser_snapshot") {
    return { category: "web", label: args.screenshot ? "无头浏览器快照与截图" : "无头浏览器状态快照" };
  }
  if (lowerName === "web_browser_act") {
    const action = typeof args.action === "string" ? args.action : "操作";
    const ref = typeof args.ref === "string" ? args.ref : "";
    return { category: "web", label: ref ? `浏览器交互 · ${action} ${ref}` : `浏览器交互 · ${action}` };
  }
  if (lowerName === "web_browser_close") {
    return { category: "web", label: "关闭无头浏览器" };
  }
  return null;
}
