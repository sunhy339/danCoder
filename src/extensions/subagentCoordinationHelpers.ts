import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { inferAgentRoleKind, listAllAgentRoles } from "./agentRoleStore.js";
import type { SubagentRecord } from "./subagentRunner.js";
import type { SubagentToolsHost } from "./subagentTools.js";
import type { TeamCollaborationHub } from "./teamCollaboration.js";
import { waitWithAbort } from "./subagentPersistence.js";

export const SUBAGENT_SOFT_TOKEN_BUDGET = 600_000;
export const SUBAGENT_WRAPUP_REMINDER_TOKENS = 500_000;
export const SUBAGENT_STALL_WARN_SEC = 60;

export interface SubagentGuardThresholds {
  tokenBudget?: number;
  stallWarnSec?: number;
}

/**
 * Resolves effective upstream agent IDs that a newly spawned subagent must wait for before starting.
 * - Honors explicit `depends_on` IDs matching existing subagents.
 * - Auto-prevents the Plan/Worktree jump-start race: when `useWorktree=true` and `depends_on` is omitted,
 *   automatically links any currently running `Plan` subagent in the same session so writable worktrees
 *   always start with the locked interface contract instead of guessing APIs.
 */
export function resolveEffectiveUpstreamAgentIds(params: {
  explicitDependsOn?: string[];
  useWorktree?: boolean;
  selfId: string;
  agents: ReadonlyMap<string, SubagentRecord>;
  workspaceRoot?: string;
}): { ids: string[]; autoLinkedPlan: boolean } {
  const { explicitDependsOn, useWorktree, selfId, agents, workspaceRoot } = params;
  const selfLower = selfId.toLowerCase();
  const resolved: string[] = [];
  const seen = new Set<string>();

  if (Array.isArray(explicitDependsOn) && explicitDependsOn.length > 0) {
    for (const raw of explicitDependsOn) {
      const clean = String(raw ?? "").trim().replace(/^@+/, "");
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (lower === selfLower || seen.has(lower)) continue;
      for (const [id] of agents) {
        if (id.toLowerCase() === lower) {
          seen.add(lower);
          resolved.push(id);
          break;
        }
      }
    }
    return { ids: resolved, autoLinkedPlan: false };
  }

  if (useWorktree) {
    const roles = workspaceRoot ? listAllAgentRoles(workspaceRoot) : [];
    for (const [id, rec] of agents) {
      if (id.toLowerCase() === selfLower) continue;
      const matched = roles.find(
        (r) => r.id.toLowerCase() === rec.role.trim().toLowerCase() || r.name.toLowerCase() === rec.role.trim().toLowerCase(),
      );
      if (rec.status === "running" && inferAgentRoleKind(rec.role, matched) === "planner") {
        seen.add(id.toLowerCase());
        resolved.push(id);
      }
    }
    if (resolved.length > 0) {
      return { ids: resolved, autoLinkedPlan: true };
    }
  }

  return { ids: [], autoLinkedPlan: false };
}

function trimContractOutput(raw: string, maxChars = 10_000): string {
  const clean = (raw || "").trim();
  if (!clean) return "(upstream produced empty output)";
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}\n... [truncated]` : clean;
}

/**
 * Awaits all upstream subagents in parallel, posts structured `contract-handoff` messages into `teamHub`,
 * and returns an `<upstream-contracts>` XML block to prepend to the downstream subagent's prompt.
 */
export async function waitForUpstreamContracts(params: {
  upstreamIds: string[];
  agents: ReadonlyMap<string, SubagentRecord>;
  teamHub: TeamCollaborationHub;
  downstreamId: string;
  abortSignal: AbortSignal;
  timeoutMs?: number;
}): Promise<{ contractBlock: string; waitedIds: string[]; timedOutIds: string[] }> {
  const { upstreamIds, agents, teamHub, downstreamId, abortSignal, timeoutMs = 150_000 } = params;
  if (upstreamIds.length === 0) return { contractBlock: "", waitedIds: [], timedOutIds: [] };

  const validTargets = upstreamIds
    .map((upId) => ({ upId, rec: agents.get(upId) }))
    .filter((entry): entry is { upId: string; rec: SubagentRecord } => Boolean(entry.rec));

  const outcomes = await Promise.all(
    validTargets.map(async ({ upId, rec }) => {
      let timedOut = false;
      if (rec.activePromise && rec.status === "running" && !abortSignal.aborted) {
        const outcome = await waitWithAbort(rec.activePromise, abortSignal, timeoutMs);
        if (outcome === "timeout") timedOut = true;
      }
      return { upId, rec, timedOut };
    }),
  );

  const waitedIds: string[] = [];
  const timedOutIds: string[] = [];
  const sections: string[] = [];

  for (const { upId, rec, timedOut } of outcomes) {
    waitedIds.push(upId);
    if (timedOut) timedOutIds.push(upId);
    const snippet = trimContractOutput(rec.lastOutput);
    sections.push(`<upstream-contract from="${upId}" role="${rec.role}" status="${rec.status}">\n${snippet}\n</upstream-contract>`);
    teamHub.postMessage(
      {
        from: upId,
        to: downstreamId,
        topic: "contract-handoff",
        summary: `契约交接 ${upId} → ${downstreamId}`,
        protocolType: "direct",
        body: snippet.slice(0, 600),
      },
      { noAutoWake: true },
    );
  }

  const contractBlock =
    sections.length > 0
      ? `<upstream-contracts>\nFollow these locked upstream contracts/decisions verbatim (do not invent conflicting routes or field names):\n${sections.join("\n\n")}\n</upstream-contracts>`
      : "";
  return { contractBlock, waitedIds, timedOutIds };
}

/**
 * Formats live progress heartbeat telemetry for `check_subagent` on running or timed-out agents,
 * surfacing stall and runaway token warnings so the coordinator can steer or stop cleanly.
 */
export function formatSubagentHeartbeat(
  rec: SubagentRecord,
  options?: { header?: string; nowMs?: number; thresholds?: SubagentGuardThresholds },
): string {
  const now = options?.nowMs ?? Date.now();
  const tokenBudget = options?.thresholds?.tokenBudget ?? SUBAGENT_SOFT_TOKEN_BUDGET;
  const stallWarnSec = options?.thresholds?.stallWarnSec ?? SUBAGENT_STALL_WARN_SEC;
  const elapsedSec = Math.max(0, Math.round((now - rec.startedAt) / 1000));
  const lastActivity = rec.lastTraceAt ?? rec.startedAt;
  const idleSec = Math.max(0, Math.round((now - lastActivity) / 1000));
  const recentTrace = rec.trace.slice(-5);

  const lines: string[] = [];
  if (options?.header) lines.push(options.header);
  lines.push(
    `Subagent #${rec.id} (${rec.role}) | status=${rec.status} | model=${rec.childConfig.model} | elapsed=${elapsedSec}s | idle=${idleSec}s | tokens=${rec.tokens.toLocaleString()} | trace_events=${rec.trace.length}`,
  );
  if (rec.dependsOn && rec.dependsOn.length > 0) {
    lines.push(`Depends on: ${rec.dependsOn.join(", ")}`);
  }
  if (rec.branchName) {
    lines.push(`Worktree branch: ${rec.branchName}`);
  }
  if (rec.status === "running" && idleSec >= stallWarnSec) {
    lines.push(
      `⚠️ STALL WARNING: No tool progress for ${idleSec}s. Consider nudging via send_subagent_message("${rec.id}", "...") or checking for a hung command.`,
    );
  }
  if (rec.tokens >= tokenBudget) {
    lines.push(
      `⚠️ TOKEN BUDGET WARNING: Subagent has consumed ${rec.tokens.toLocaleString()} tokens (>= ${tokenBudget.toLocaleString()}). Consider instructing it via send_subagent_message("${rec.id}", "...") to wrap up immediately and finish.`,
    );
  }
  if (recentTrace.length > 0) {
    lines.push("Recent trace:");
    for (const t of recentTrace) lines.push(`  ${t}`);
  }
  return lines.join("\n");
}

/**
 * Dynamic mid-turn reminder injected into long-running subagents to prevent runaway token burn.
 */
export function buildSubagentDynamicReminders(
  rec: Pick<SubagentRecord, "tokens" | "role">,
  thresholds?: SubagentGuardThresholds,
): string[] {
  const wrapupLimit = thresholds?.tokenBudget
    ? Math.round(thresholds.tokenBudget * 0.83)
    : SUBAGENT_WRAPUP_REMINDER_TOKENS;
  if (rec.tokens < wrapupLimit) return [];
  return [
    `[SUBAGENT-BUDGET] You have already consumed ${rec.tokens.toLocaleString()} tokens in this ${rec.role} subtask. Stop extra refactoring/gold-plating, finish essential verification, stop any temp server, and return your concise final report now.`,
  ];
}

/**
 * Builds the `check_subagent` (with live heartbeat telemetry & stall/token budget warnings)
 * and `send_subagent_message` tools for the subagent tool suite.
 */
export function buildCheckAndSendSubagentTools(host: SubagentToolsHost): ToolDefinition<any>[] {
  const { deps, agents } = host;

  const checkTool: ToolDefinition<{ agent_id: string; wait?: boolean; timeout_sec?: number }> = {
    name: "check_subagent",
    description:
      "Check status, trace, and output of a spawned subagent by agent_id. Set wait=true to wait until it finishes (default 180s, max 600s).",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      agent_id: z.string().min(1),
      wait: z.boolean().optional(),
      timeout_sec: z.number().min(10).max(600).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "Subagent ID (e.g. sub_a1b2c3)" },
        wait: { type: "boolean", description: "If true, wait for the subagent to finish before returning" },
        timeout_sec: { type: "number", description: "Wait timeout in seconds (10-600, default 180)" },
      },
      required: ["agent_id"],
    },
    execute: async (args, ctx) => {
      const rec = agents.get(args.agent_id);
      if (!rec) {
        const persisted = host.loadPersistedSummaries().find((s) => s.id === args.agent_id);
        if (persisted) {
          let savedReply = "";
          try {
            const subSessionFile = path.join(
              deps.getParentSessionDir(),
              "subagents",
              persisted.sessionId ?? persisted.id,
              "session.jsonl",
            );
            if (fs.existsSync(subSessionFile)) {
              const lines = fs.readFileSync(subSessionFile, "utf8").trim().split(/\r?\n/);
              for (let i = lines.length - 1; i >= 0; i--) {
                const row = JSON.parse(lines[i]) as { type?: string; message?: { role?: string; content?: string } };
                if (row.type === "message" && row.message?.role === "assistant" && row.message.content?.trim()) {
                  savedReply = row.message.content.trim().slice(0, 3000);
                  break;
                }
              }
            }
          } catch {
            // best-effort fallback
          }
          const statusText =
            persisted.status === "running" ? "interrupted (previous session restarted)" : persisted.status;
          const summaryLines = [
            `Subagent #${persisted.id} (${persisted.role}) [restored from disk]`,
            `Status: ${statusText} | Tokens: ${persisted.tokens} | Steps: ${persisted.traceCount}`,
            `Task: ${persisted.task}`,
          ];
          if (persisted.lastStep) summaryLines.push(`Last step: ${persisted.lastStep}`);
          if (savedReply) summaryLines.push(`\nLast assistant output:\n${savedReply}`);
          return { output: summaryLines.join("\n") };
        }
        return { output: `Subagent "${args.agent_id}" not found.`, isError: true };
      }
      if (args.wait && rec.activePromise) {
        if (host.isNested(ctx.sessionId)) {
          return { isError: true, output: "Nested subagent cannot wait; check again with wait=false." };
        }
        let lastTraceLen = rec.trace.length;
        ctx.onOutput?.(`正在等待子 Agent「${rec.role}」(#${rec.id}) 完成...\n`);
        const heartbeat = setInterval(() => {
          if (rec.status !== "running") return;
          const sec = Math.round((Date.now() - rec.startedAt) / 1000);
          if (rec.trace.length > lastTraceLen) {
            const latest = rec.trace[rec.trace.length - 1];
            lastTraceLen = rec.trace.length;
            ctx.onOutput?.(`[${sec}s] ${latest}\n`);
          } else {
            ctx.onOutput?.(`[${sec}s] 子 Agent「${rec.role}」仍在运行中 (${rec.trace.length} 步)...\n`);
          }
        }, 4000);
        try {
          const waitSec = Math.max(10, Math.min(600, Math.round(args.timeout_sec ?? 180)));
          const outcome = await waitWithAbort(rec.activePromise, ctx.abortSignal, waitSec * 1000);
          if (outcome === "timeout") {
            return {
              isError: true,
              output: formatSubagentHeartbeat(rec, {
                header: `Wait timeout after ${waitSec}s.`,
                thresholds: { tokenBudget: deps.config.subagentTokenBudget, stallWarnSec: deps.config.subagentStallWarnSec },
              }),
            };
          }
          if (outcome === "aborted") {
            return {
              output: formatSubagentHeartbeat(rec, {
                header: "Wait interrupted by parent abort signal.",
                thresholds: { tokenBudget: deps.config.subagentTokenBudget, stallWarnSec: deps.config.subagentStallWarnSec },
              }),
            };
          }
        } finally {
          clearInterval(heartbeat);
        }
      }
      if (rec.status === "running") {
        return {
          output: formatSubagentHeartbeat(rec, {
            thresholds: { tokenBudget: deps.config.subagentTokenBudget, stallWarnSec: deps.config.subagentStallWarnSec },
          }),
        };
      }
      return { output: host.getSummary(args.agent_id) };
    },
  };

  const sendTool: ToolDefinition<{ agent_id: string; message: string }> = {
    name: "send_subagent_message",
    description:
      "Send a follow-up message to an existing subagent (reusing its full conversation context) and return its reply.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({ agent_id: z.string().min(1), message: z.string().min(1) }),
    jsonSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "Existing subagent ID" },
        message: { type: "string", description: "Follow-up question or instruction" },
      },
      required: ["agent_id", "message"],
    },
    execute: async (args, ctx) => {
      const res = await host.sendFollowUp(args.agent_id, args.message, {
        background: false,
        source: ctx.sessionId,
        abortSignal: ctx.abortSignal,
      });
      return { output: res.output, isError: res.isError };
    },
  };

  return [checkTool, sendTool];
}
