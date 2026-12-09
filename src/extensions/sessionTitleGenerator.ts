import type { ChatMessage, LLMProvider, LLMRequestPayload } from "../contracts/types.js";

const TITLE_SYSTEM_PROMPT =
  "You generate ultra-concise conversation titles. " +
  "Given the recent conversation turns, output ONLY a single short title capturing the current main topic " +
  "(Chinese: 5-16 chars; English: 3-7 words, matching the user's language). " +
  "Do NOT include quotes, markdown, numbering, prefixes like '标题：', or trailing punctuation.";

function stripInternalTags(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .replace(/<relevant-memories>[\s\S]*?<\/relevant-memories>/gi, "")
    .replace(/<hook-context>[\s\S]*?<\/hook-context>/gi, "")
    .replace(/<agent_team_directive>[\s\S]*?<\/agent_team_directive>/gi, "")
    .replace(/<skill-activated\b[\s\S]*?<\/skill-activated>/gi, "")
    .replace(/<mcp_directive\b[\s\S]*?<\/mcp_directive>/gi, "")
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/gi, "")
    .replace(/<attached_(?:directory|file)\b[\s\S]*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeGeneratedTitle(raw: string): string | null {
  let s = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/\r?\n/g, " ")
    .trim();
  // Take only first meaningful segment if model appended commentary
  s = s.replace(/^(?:标题|会话标题|Title|Topic)\s*[:：]\s*/i, "").trim();
  // Strip trailing punctuation and wrapping quotes / brackets / backticks / bold markers (any order)
  for (let pass = 0; pass < 3; pass++) {
    const next = s
      .replace(/^[*#>\-\s"'`「『《【]+/, "")
      .replace(/[*`"'」』》】\s。．.！!？?；;：:]+$/, "")
      .trim();
    if (next === s) break;
    s = next;
  }
  if (s.length < 2) return null;
  if (s.length > 36) s = s.slice(0, 36).trim();
  return s;
}

export interface GenerateSessionTitleParams {
  provider: LLMProvider;
  model: string;
  messages: ChatMessage[];
  currentTitle?: string;
  abortSignal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * Lightweight background side-channel session title generator.
 * Uses a tiny digest of recent turns (never mutating main conversation history or KV-Cache)
 * so the session title stays crisp and evolves naturally with the conversation.
 */
export async function generateSessionTitle(params: GenerateSessionTitleParams): Promise<string | null> {
  const { provider, model, messages, currentTitle, abortSignal, timeoutMs = 8_000 } = params;

  const dialogueLines: string[] = [];
  for (const m of messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const cleaned = stripInternalTags(typeof m.content === "string" ? m.content : "");
    if (!cleaned) continue;
    const roleTag = m.role === "user" ? "User" : "Assistant";
    dialogueLines.push(`${roleTag}: ${cleaned.slice(0, 240)}`);
  }
  if (dialogueLines.length === 0) return null;

  // Keep the first user turn (anchor) + last 4 messages so topic evolution is captured cheaply
  const digest =
    dialogueLines.length <= 5
      ? dialogueLines
      : [dialogueLines[0]!, "...", ...dialogueLines.slice(-4)];

  const userPrompt = [
    currentTitle ? `Current title: ${currentTitle}` : "",
    "Recent conversation:",
    ...digest,
    "",
    "Generate the updated short title (plain text only):",
  ]
    .filter(Boolean)
    .join("\n");

  const localAbort = new AbortController();
  const timer = setTimeout(() => localAbort.abort(), timeoutMs);
  const onParentAbort = () => localAbort.abort();
  abortSignal?.addEventListener("abort", onParentAbort, { once: true });

  const payload: LLMRequestPayload = {
    model,
    stablePrefix: TITLE_SYSTEM_PROMPT,
    messages: [{ role: "user", content: userPrompt }],
    tools: [],
    abortSignal: localAbort.signal,
  };

  try {
    let acc = "";
    for await (const chunk of provider.stream(payload)) {
      if (chunk.type === "text_delta" && chunk.delta) {
        acc += chunk.delta;
        const hasOpenThink = /<think>/i.test(acc) && !/<\/think>/i.test(acc);
        if (hasOpenThink) {
          if (acc.length > 2000) break;
        } else {
          const visible = acc.replace(/<think>[\s\S]*?<\/think>/gi, "");
          if (visible.length > 160) break;
        }
      }
    }
    return sanitizeGeneratedTitle(acc);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    abortSignal?.removeEventListener("abort", onParentAbort);
  }
}
