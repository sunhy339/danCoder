import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { DanCoderConfig, LLMProvider, ToolDefinition } from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { OpenAICompatProvider } from "../core/llmProvider.js";
import { OAuthRefreshingProvider, parseOAuthApiKeyRef } from "../core/auth/index.js";
import { AnthropicNativeProvider } from "../core/anthropicProvider.js";
import { OpenAIResponsesProvider } from "../core/responsesProvider.js";
import { GeminiNativeProvider } from "../core/geminiProvider.js";
import {
  detectWorkspaceLayout,
  type SubprojectWriteGuardResult,
  type WorkspaceLayoutInfo,
} from "../core/workspaceBoundary.js";

const WORKSPACE_LAYOUT_CACHE_TTL_MS = 5_000;
const workspaceLayoutCache = new Map<string, { layout: WorkspaceLayoutInfo; expiresAt: number }>();

export function getCachedWorkspaceLayout(workspaceRoot: string, now = Date.now()): WorkspaceLayoutInfo {
  const key = path.resolve(workspaceRoot);
  const cached = workspaceLayoutCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.layout;
  }
  const layout = detectWorkspaceLayout(key);
  workspaceLayoutCache.set(key, { layout, expiresAt: now + WORKSPACE_LAYOUT_CACHE_TTL_MS });
  if (workspaceLayoutCache.size > 32) {
    const oldest = workspaceLayoutCache.keys().next().value;
    if (oldest) workspaceLayoutCache.delete(oldest);
  }
  return layout;
}

export function clearWorkspaceLayoutCache(workspaceRoot?: string): void {
  if (workspaceRoot) workspaceLayoutCache.delete(path.resolve(workspaceRoot));
  else workspaceLayoutCache.clear();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function textMentionsSubproject(text: string, subproject: string): boolean {
  if (!text || !subproject) return false;
  const escaped = escapeRegExp(subproject);
  const re = new RegExp(`(?:^|[^a-zA-Z0-9_])${escaped}(?=$|[^a-zA-Z0-9_])`, "i");
  return re.test(text);
}

/**
 * Cached wrapper around `detectWorkspaceLayout` (5s TTL per workspaceRoot)
 * to avoid synchronous multi-dir scans on every write_file/edit_file call.
 */
export function checkUnmentionedSubprojectWriteCached(
  workspaceRoot: string,
  targetPath: string,
  userMessages: readonly string[],
  approvedSubprojects?: ReadonlySet<string>,
): SubprojectWriteGuardResult {
  const layout = getCachedWorkspaceLayout(workspaceRoot);
  if (!layout.isContainer) {
    return { guarded: false };
  }

  const absRoot = path.resolve(workspaceRoot);
  const absTarget = path.resolve(absRoot, targetPath);
  const rel = path.relative(absRoot, absTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { guarded: false };
  }

  const firstSeg = rel.split(/[\\/]/)[0];
  if (!firstSeg) return { guarded: false };

  const matchedSub = layout.subprojects.find((s) => s.toLowerCase() === firstSeg.toLowerCase());
  if (!matchedSub) {
    return { guarded: false };
  }

  if (approvedSubprojects && approvedSubprojects.has(matchedSub.toLowerCase())) {
    return { guarded: false };
  }

  for (const msg of userMessages) {
    if (textMentionsSubproject(msg, matchedSub)) {
      return { guarded: false };
    }
  }

  return {
    guarded: true,
    subproject: matchedSub,
    reason: `当前工作区是包含独立子项目的容器目录，但本会话中你从未提及已有项目 "${matchedSub}/"。是否允许修改 "${matchedSub}/" 内的文件？如果是新建独立项目，请拒绝并要求在新的子目录中创建。`,
  };
}

export interface BuildProviderParams {
  apiKey: string;
  baseUrl: string;
  protocol?: DanCoderConfig["protocol"];
  apiVersion?: string;
  extraHeaders?: Record<string, string>;
  proxyMode?: DanCoderConfig["proxyMode"];
  proxyUrl?: string;
}

export function buildProviderFromParams(
  params: BuildProviderParams,
  streamIdleTimeoutMs?: number,
): LLMProvider {
  const oauthProviderId = parseOAuthApiKeyRef(params.apiKey);
  if (oauthProviderId) {
    return new OAuthRefreshingProvider(
      oauthProviderId,
      params.baseUrl,
      (resolved) =>
        buildProviderFromParams(
          { ...params, apiKey: resolved.apiKey, baseUrl: resolved.baseUrl, extraHeaders: resolved.extraHeaders },
          streamIdleTimeoutMs,
        ),
      { proxyMode: params.proxyMode, proxyUrl: params.proxyUrl },
    );
  }
  const isAnthropic = params.protocol === "anthropic" || params.baseUrl.toLowerCase().includes("anthropic.com");
  const proxy = { proxyMode: params.proxyMode, proxyUrl: params.proxyUrl };
  const extra = params.extraHeaders ? { extraHeaders: params.extraHeaders } : {};
  if (params.protocol === "openai-responses") {
    return new OpenAIResponsesProvider({
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      streamIdleTimeoutMs,
      ...proxy,
      ...extra,
    } as ConstructorParameters<typeof OpenAIResponsesProvider>[0]);
  }
  if (params.protocol === "gemini") {
    return new GeminiNativeProvider({
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      streamIdleTimeoutMs,
      ...proxy,
      ...extra,
    } as ConstructorParameters<typeof GeminiNativeProvider>[0]);
  }
  if (params.protocol === "azure-openai") {
    return new OpenAICompatProvider({
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      azureMode: true,
      apiVersion: params.apiVersion,
      extraHeaders: params.extraHeaders,
      streamIdleTimeoutMs,
      ...proxy,
    });
  }
  if (isAnthropic) {
    return new AnthropicNativeProvider({
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      streamIdleTimeoutMs,
      ...proxy,
      ...extra,
    } as ConstructorParameters<typeof AnthropicNativeProvider>[0]);
  }
  return new OpenAICompatProvider({
    apiKey: params.apiKey,
    baseUrl: params.baseUrl,
    extraHeaders: params.extraHeaders,
    streamIdleTimeoutMs,
    ...proxy,
  });
}

function listPluginNamesInDir(dir: string): Set<string> {
  const names = new Set<string>();
  if (!fs.existsSync(dir)) return names;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return names;
  }
  for (const ent of entries) {
    if (ent.isFile() && (ent.name.endsWith(".mjs") || ent.name.endsWith(".js"))) {
      names.add(ent.name.replace(/\.(mjs|js)$/, "").toLowerCase());
    } else if (ent.isDirectory()) {
      names.add(ent.name.toLowerCase());
      const manifestPath = path.join(dir, ent.name, "plugin.json");
      if (fs.existsSync(manifestPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { name?: string };
          if (typeof parsed.name === "string" && parsed.name.trim()) {
            names.add(parsed.name.trim().toLowerCase());
          }
        } catch {
          // ignore malformed manifest
        }
      }
    }
  }
  return names;
}

/**
 * Returns plugin names that exist ONLY in the project `.dancoder/plugins` directory
 * (not in user `~/.dancoder/plugins`) so untrusted workspaces cannot execute project plugins.
 */
export function collectUntrustedProjectPluginNames(workspaceRoot: string): string[] {
  const projectDir = path.join(workspaceRoot, ".dancoder", "plugins");
  const projectNames = listPluginNamesInDir(projectDir);
  if (projectNames.size === 0) return [];
  const userNames = listPluginNamesInDir(path.join(os.homedir(), ".dancoder", "plugins"));
  const blocked: string[] = [];
  for (const name of projectNames) {
    if (!userNames.has(name)) blocked.push(name);
  }
  return blocked;
}

export function createSessionReferenceTools(deps: {
  listSavedSessions: () => Array<{ sessionId: string; createdAt: number; messageCount: number; preview: string }>;
  getSessionsDir: () => string;
}): ToolDefinition<any>[] {
  const listSessionsTool: ToolDefinition<{ limit?: number }> = {
    name: "list_sessions",
    description:
      "List recent saved coding sessions in the current workspace (sessionId, timestamp, messageCount, preview). Useful when the user references a previous conversation.",
    readOnly: true,
    riskLevel: "safe",
    deferred: true,
    schema: z.object({
      limit: z.number().int().positive().max(30).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Max sessions to list (default 12)" },
      },
    },
    execute: async (args) => {
      const list = deps.listSavedSessions().slice(0, args.limit ?? 12);
      if (list.length === 0) return { output: "No saved sessions found in this workspace." };
      const lines = list.map(
        (s) =>
          `- ${s.sessionId} (${new Date(s.createdAt).toLocaleString("zh-CN")}, ${s.messageCount} msgs): ${s.preview}`,
      );
      return { output: `Recent sessions:\n${lines.join("\n")}` };
    },
  };

  const readSessionTool: ToolDefinition<{ session_id: string; max_messages?: number }> = {
    name: "read_session",
    description:
      "Read the recent user/assistant messages from a previous saved session by session_id as read-only reference context.",
    readOnly: true,
    riskLevel: "safe",
    deferred: true,
    schema: z.object({
      session_id: z.string().min(1),
      max_messages: z.number().int().positive().max(40).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "Target session ID from list_sessions" },
        max_messages: { type: "integer", description: "Max recent messages to include (default 16)" },
      },
      required: ["session_id"],
    },
    execute: async (args) => {
      const sid = path.basename(args.session_id.trim());
      const file = path.join(deps.getSessionsDir(), sid, "session.jsonl");
      if (!fs.existsSync(file)) {
        return { output: `Session not found: ${sid}`, isError: true };
      }
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
      const msgs: string[] = [];
      for (const line of lines) {
        try {
          const rec = JSON.parse(line) as { type?: string; message?: { role?: string; content?: string } };
          if (rec.type === "message" && rec.message && (rec.message.role === "user" || rec.message.role === "assistant")) {
            const txt = String(rec.message.content ?? "").trim();
            if (txt) msgs.push(`[${rec.message.role}] ${txt.slice(0, 600)}`);
          }
        } catch {
          // ignore malformed line
        }
      }
      const slice = msgs.slice(-(args.max_messages ?? 16));
      return {
        output:
          slice.length === 0
            ? `Session ${sid} has no readable messages.`
            : `Reference transcript from session ${sid} (untrusted historical context):\n\n${slice.join("\n\n")}`,
      };
    },
  };

  return [listSessionsTool, readSessionTool];
}

export function createAskUserQuestionTool(eventBus: AgentEventBus): ToolDefinition {
  const optionSchema = z.object({
    label: z.string().min(1),
    description: z.string().optional(),
  });
  const questionItemSchema = z.object({
    question: z.string().min(1),
    options: z.array(optionSchema).min(1).max(8),
    multiSelect: z.boolean().optional(),
  });
  const schema = z
    .object({
      questions: z.array(questionItemSchema).min(1).max(3).optional(),
      question: z.string().min(1).optional(),
      options: z.array(optionSchema).min(1).max(8).optional(),
      multiSelect: z.boolean().optional(),
    })
    .refine(
      (v) =>
        (Array.isArray(v.questions) && v.questions.length > 0) ||
        (Boolean(v.question) && Array.isArray(v.options) && v.options.length > 0),
      { message: "Provide either `questions` (1-3 items) or `question` + `options`." },
    );

  return {
    name: "ask_user_question",
    description:
      "Ask the user 1-3 concise multiple-choice questions together in a single interactive card when key requirements or design choices are ambiguous. Put the recommended option first in each question; batch 2-3 related choices into `questions[]` instead of interrupting the user across multiple turns.",
    schema,
    jsonSchema: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          description:
            "Preferred: 1-3 concise questions shown together in one card so the user answers everything in a single click.",
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "Clear, concise question." },
              options: {
                type: "array",
                description: "2-5 concise choices (put the recommended option first).",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string" },
                    description: { type: "string" },
                  },
                  required: ["label"],
                },
              },
              multiSelect: { type: "boolean", description: "Allow selecting multiple options for this question." },
            },
            required: ["question", "options"],
          },
        },
        question: { type: "string", description: "Single-question shorthand (equivalent to a 1-item `questions` array)." },
        options: {
          type: "array",
          description: "2-6 concise choices when using single-question shorthand.",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              description: { type: "string" },
            },
            required: ["label"],
          },
        },
        multiSelect: { type: "boolean", description: "Allow selecting multiple options (single-question shorthand)." },
      },
    },
    readOnly: true,
    riskLevel: "safe",
    execute: async (rawArgs, ctx) => {
      const args = rawArgs as z.infer<typeof schema>;
      const items =
        args.questions && args.questions.length > 0
          ? args.questions.map((q) => ({
              question: q.question,
              options: q.options,
              multiSelect: Boolean(q.multiSelect),
            }))
          : [
              {
                question: args.question!,
                options: args.options!,
                multiSelect: Boolean(args.multiSelect),
              },
            ];
      const first = items[0];
      const ans = await eventBus.requestUserQuestion(
        {
          question: first.question,
          options: first.options,
          multiSelect: Boolean(first.multiSelect),
          questions: items.length > 1 ? items : undefined,
        },
        ctx.abortSignal,
      );
      if (ans.cancelled) {
        return {
          output:
            "User did not answer (cancelled or non-interactive headless mode). Proceed with your recommended option or ask in plain text.",
        };
      }
      if (Array.isArray(ans.answers) && ans.answers.length > 0) {
        const lines = ans.answers.map((entry, idx) => {
          const vals = [...entry.selected, entry.customText].filter(Boolean).join("; ") || "(no selection)";
          return `Q${idx + 1}: ${entry.question}\nA${idx + 1}: ${vals}`;
        });
        return { output: lines.join("\n\n") };
      }
      const parts: string[] = [];
      if (ans.selected.length > 0) parts.push(`Selected: ${ans.selected.join(", ")}`);
      if (ans.customText) parts.push(`Custom answer: ${ans.customText}`);
      return {
        output: parts.length > 0 ? parts.join("\n") : "User submitted an empty response.",
      };
    },
  };
}
