import type { ChatMessage } from "../contracts/types.js";
import { isLoopbackBaseUrl, resolveExecutionProfile } from "./executionProfile.js";

export { isLoopbackBaseUrl };

/**
 * Heavy orchestration, side-channel, and catalog tools automatically demoted to `deferred`
 * in compact-local / small-model mode (still 100% discoverable via `tool_search` and callable
 * via `call_deferred_tool`, with zero capability loss). Core atomic tools and explicitly
 * user-enabled tools (such as `browser_*` or plugins) remain eager.
 */
export const COMPACT_LOCAL_DEFERRED_TOOL_NAMES: ReadonlySet<string> = new Set([
  "delegate_subagent",
  "check_subagent",
  "send_subagent_message",
  "manage_subagent_worktree",
  "delegate_acp_agent",
  "task_create",
  "task_update",
  "task_list",
  "update_plan",
  "start_background_task",
  "read_task_output",
  "stop_background_task",
  "memory_write",
  "load_skill",
  "ask_user_question",
  "capture_window",
  "list_windows",
  "code_mode",
  "adversarial_review",
  "verify_work",
  "codebase_search",
]);

/**
 * Returns true when the active model should run with the lean compact-local
 * tool surface & prompt profile (<=32B / local quantized / compact model family).
 */
export function isCompactLocalExecution(config: { model?: string; baseUrl?: string }): boolean {
  return resolveExecutionProfile({ model: config.model ?? "", baseUrl: config.baseUrl ?? "" }).isCompactMode;
}

/**
 * Deterministic zero-LLM session title generator used for local single-slot servers
 * so background title generation never evicts the main conversation's KV cache.
 */
export function buildLocalRuleSessionTitle(messages: ChatMessage[]): string | null {
  const firstUser = messages.find((m) => m.role === "user" && typeof m.content === "string" && m.content.trim().length > 0);
  if (!firstUser) return null;
  let cleaned = firstUser.content
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, " ")
    .replace(/<preflight-files>[\s\S]*?<\/preflight-files>/gi, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  // Strip common Chinese/English polite prefixes for crisper sidebar titles
  cleaned = cleaned
    .replace(/^(?:(?:请|帮我|麻烦|请你|帮忙|我想|我要|能不能|可以帮我)\s*)+/u, "")
    .replace(/^(?:(?:please|can you|could you|help me)\s+)+/i, "")
    .trim();
  if (!cleaned) return null;
  const maxChars = 28;
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1).trimEnd()}…` : cleaned;
}
