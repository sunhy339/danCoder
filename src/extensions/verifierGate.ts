import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type {
  ChatMessage,
  DanCoderConfig,
  LLMProvider,
  ProviderProfile,
  ToolDefinition,
  VerificationEvidence,
  VerificationState,
} from "../contracts/types.js";
import { collectAssistantStep } from "../core/llmProvider.js";
import {
  collectWorkspaceDiffEvidence,
  formatDiffCompletenessSummary,
  formatStructuredTurnEvidence,
  hasPassingEmpiricalEvidence,
  type WorkspaceDiffEvidence,
} from "../core/verificationEvidence.js";
export { collectWorkspaceDiffEvidence };
import { collectStaticQualityDiagnostics } from "../tools/codeQualityGuards.js";
import { createWebSmokeTool, formatWebSmokeReport, runHeadlessWebSmoke } from "./webSmokeVerifier.js";

export interface VerifierVerdict {
  passed: boolean;
  state?: VerificationState;
  reviewPassed?: boolean;
  empiricalPassed?: boolean;
  summary: string;
  blockingIssues: string[];
  suggestions: string[];
  evidence?: VerificationEvidence[];
  modelUsed?: string;
  providerUsed?: string;
}

export interface VerifierRunContext {
  workspaceRoot: string;
  userGoal: string;
  modifiedPaths: string[];
  planSnapshot?: string | null;
  finalAssistantText?: string;
  smokeUrl?: string;
  recentMessages?: ChatMessage[];
  /** Structured empirical evidence already recorded by ReActLoop during the turn. */
  turnEvidence?: VerificationEvidence[];
  modelOverride?: string;
}

export type VerifierProviderResolver = (profile: ProviderProfile) => LLMProvider;

function isLocalBaseUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function resolveVerifierTarget(
  config: DanCoderConfig,
  primaryProvider: LLMProvider,
  modelOverride?: string,
  resolveProvider?: VerifierProviderResolver,
): { provider: LLMProvider; model: string; providerLabel: string } {
  let provider = primaryProvider;
  let providerLabel = primaryProvider.name;
  let matchedProfile: ProviderProfile | undefined;

  const targetProfileName = config.verifierProvider?.trim();
  if (targetProfileName) {
    matchedProfile = (config.providers ?? []).find(
      (p) => p.name.toLowerCase() === targetProfileName.toLowerCase(),
    );
    if (!matchedProfile) {
      throw new Error(
        `Configured verifierProvider "${targetProfileName}" was not found in provider profiles (fail-closed).`,
      );
    }
    if (!resolveProvider) {
      throw new Error(
        `Configured verifierProvider "${matchedProfile.name}" cannot be resolved because no provider resolver was supplied.`,
      );
    }
    const sameEndpoint =
      matchedProfile.baseUrl.replace(/\/+$/, "").toLowerCase() ===
      config.baseUrl.replace(/\/+$/, "").toLowerCase();
    if (!matchedProfile.apiKey?.trim() && !sameEndpoint && !isLocalBaseUrl(matchedProfile.baseUrl)) {
      throw new Error(
        `Configured verifierProvider "${matchedProfile.name}" is missing its own apiKey; refusing to send primary provider credentials to a different endpoint.`,
      );
    }
    provider = resolveProvider(matchedProfile);
    providerLabel = matchedProfile.name;
  }

  const model =
    modelOverride?.trim() ||
    config.verifierModel?.trim() ||
    matchedProfile?.defaultModel?.trim() ||
    config.fastModel?.trim() ||
    config.model;

  return { provider, model, providerLabel };
}

/**
 * Parses a strict structured JSON verification verdict from LLM output (Fail-Closed).
 * Accepts raw JSON or fenced ```json blocks with explicit boolean `passed`;
 * free-form prose (even containing "PASS" / "LGTM" / "VERIFIED") fails closed as `malformed`.
 */
export function parseVerifierVerdict(raw: string): VerifierVerdict {
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    return {
      passed: false,
      state: "malformed",
      reviewPassed: false,
      empiricalPassed: false,
      summary: "Independent Verifier returned empty output (fail-closed).",
      blockingIssues: ["Independent Verifier returned empty output; cannot confirm changes are defect-free."],
      suggestions: [],
    };
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");

  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const jsonSlice = candidate.slice(firstBrace, lastBrace + 1);
    try {
      const obj = JSON.parse(jsonSlice) as Record<string, unknown>;
      if (typeof obj.passed !== "boolean") {
        return {
          passed: false,
          state: "malformed",
          reviewPassed: false,
          empiricalPassed: false,
          summary: "Independent Verifier JSON is missing required boolean `passed` field (fail-closed).",
          blockingIssues: ["Malformed verifier JSON: missing boolean `passed` field."],
          suggestions: [],
        };
      }
      const blockingIssues = Array.isArray(obj.blockingIssues)
        ? obj.blockingIssues.map((x) => String(x ?? "").trim()).filter(Boolean)
        : Array.isArray(obj.issues)
          ? obj.issues.map((x) => String(x ?? "").trim()).filter(Boolean)
          : [];
      const suggestions = Array.isArray(obj.suggestions)
        ? obj.suggestions.map((x) => String(x ?? "").trim()).filter(Boolean)
        : [];
      const passed = obj.passed && blockingIssues.length === 0;
      const summary =
        typeof obj.summary === "string" && obj.summary.trim()
          ? obj.summary.trim()
          : passed
            ? "Independent review passed."
            : `Found ${blockingIssues.length} blocking issue(s).`;
      return {
        passed,
        state: passed ? "review_passed" : "blocked",
        reviewPassed: passed,
        empiricalPassed: false,
        summary,
        blockingIssues: passed ? [] : blockingIssues.length > 0 ? blockingIssues : [summary],
        suggestions,
      };
    } catch {
      // Fall through to fail-closed malformed verdict
    }
  }

  const bullets = trimmed
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*\d.)\s]+/, "").trim())
    .filter((l) => l.length > 8)
    .slice(0, 5);
  return {
    passed: false,
    state: "malformed",
    reviewPassed: false,
    empiricalPassed: false,
    summary: "Independent Verifier returned non-JSON output (fail-closed; prose PASS is not accepted).",
    blockingIssues: bullets.length > 0 ? bullets : [`Malformed Verifier output: ${trimmed.slice(0, 200)}`],
    suggestions: [],
  };
}

function collectStaticFindingsSummary(workspaceRoot: string, modifiedPaths: string[]): string {
  const lines: string[] = [];
  for (const rel of modifiedPaths.slice(0, 12)) {
    const abs = path.isAbsolute(rel) ? rel : path.resolve(workspaceRoot, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 200_000) continue;
      const content = fs.readFileSync(abs, "utf8");
      for (const f of collectStaticQualityDiagnostics(rel, content)) {
        lines.push(`- [${f.code}] ${f.message}`);
      }
    } catch {
      // ignore unreadable file
    }
  }
  return lines.join("\n");
}

const TEST_CMD_RE = /\b(npm\s+test|npm\.cmd\s+test|node\s+--test|vitest|pytest|jest|unittest|tsc\b|cargo\s+test|go\s+test|check:arch)\b/i;

export function extractRecentTestEvidence(messages?: ChatMessage[]): string {
  if (!messages || messages.length === 0) return "";
  const callCmdById = new Map<string, string>();
  const slice = messages.slice(-24);
  for (const m of slice) {
    if (m.role === "assistant" && m.toolCalls) {
      for (const tc of m.toolCalls) {
        if (tc.name === "run_shell" && tc.arguments && typeof tc.arguments === "object") {
          const cmd = String((tc.arguments as Record<string, unknown>).command ?? "").trim();
          if (cmd && TEST_CMD_RE.test(cmd)) {
            callCmdById.set(tc.id, cmd.slice(0, 120));
          }
        }
      }
    }
  }
  if (callCmdById.size === 0) return "";
  const entries: string[] = [];
  for (const m of slice) {
    if (m.role === "tool" && m.toolCallId && callCmdById.has(m.toolCallId)) {
      const cmd = callCmdById.get(m.toolCallId)!;
      const body = String(m.content || "").trim();
      const exitMatch = body.match(/EXIT_CODE:\s*(\d+)/);
      const exitCode = exitMatch ? exitMatch[1] : m.isError ? "ERR" : "0";
      const snippet = body.replace(/\r?\n+/g, " ").slice(0, 200);
      entries.push(`- \`${cmd}\` (exit=${exitCode}): ${snippet}`);
    }
  }
  return entries.slice(-4).join("\n");
}

export function buildVerifierPrompt(
  ctx: VerifierRunContext,
  diffText: string,
  extraEvidence?: {
    staticFindings?: string;
    webSmokeReport?: string;
    recentTestEvidence?: string;
    diffEvidence?: WorkspaceDiffEvidence;
  },
): string {
  return [
    "You are an independent, strictly read-only Verifier auditing another coding agent's changes.",
    "Evaluate whether the actual code changes satisfy the user's goal and active plan with zero regressions.",
    "",
    "Rules:",
    "1. Only report REAL blocking defects in `blockingIssues`: missing requirements, unfinished TODO/placeholder stubs, broken imports/types, unhandled edge cases, browser auth mismatches (e.g. location.href navigating to Bearer-protected /api/*), DOM XSS sinks, failed headless web smoke checks, visible dead/unwired buttons (`Suspicious visible buttons without click handler`), visual layout overlap/clipping visible in the attached screenshot, or unwired code.",
    "2. Do NOT fail verification for minor style nitpicks, naming preferences, or optional refactors (put those in `suggestions`).",
    "3. Output ONLY a JSON object matching:",
    '   { "passed": boolean, "summary": "1-sentence verdict", "blockingIssues": ["..."], "suggestions": ["..."] }',
    "",
    `User Goal:\n${ctx.userGoal.slice(0, 1500)}`,
    ctx.planSnapshot ? `\nActive Plan:\n${ctx.planSnapshot.slice(0, 1500)}` : "",
    `\nModified Files (${ctx.modifiedPaths.length}):\n${ctx.modifiedPaths.map((p) => `- ${p}`).join("\n") || "(none specified)"}`,
    ctx.finalAssistantText
      ? `\nMain Agent's Claimed Summary:\n${ctx.finalAssistantText.slice(0, 1200)}`
      : "",
    extraEvidence?.recentTestEvidence
      ? `\nRecent Test & Build Evidence (observed in this session):\n${extraEvidence.recentTestEvidence}`
      : "",
    extraEvidence?.staticFindings
      ? `\nStatic Security & Quality Guard Findings (auto-scanned):\n${extraEvidence.staticFindings}`
      : "",
    extraEvidence?.webSmokeReport
      ? `\nHeadless Browser Smoke Evidence:\n${extraEvidence.webSmokeReport}`
      : "",
    extraEvidence?.diffEvidence
      ? `\n${formatDiffCompletenessSummary(extraEvidence.diffEvidence)}`
      : "",
    `\nActual Workspace Diff / File Excerpts:\n\`\`\`diff\n${diffText}\n\`\`\``,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Independent Read-Only Verifier Gate:
 * Runs a fresh, isolated single-shot review over actual workspace diffs against the user goal
 * and active plan, preventing the primary coding agent from rubber-stamping its own work.
 */
export class VerifierGate {
  async verify(
    config: DanCoderConfig,
    provider: LLMProvider,
    ctx: VerifierRunContext,
    abortSignal?: AbortSignal,
    resolveProvider?: VerifierProviderResolver,
  ): Promise<VerifierVerdict> {
    const diffEvidence = collectWorkspaceDiffEvidence(ctx.workspaceRoot, ctx.modifiedPaths);
    const staticFindings = collectStaticFindingsSummary(ctx.workspaceRoot, ctx.modifiedPaths);
    const hasExplicitTurnEvidence = ctx.turnEvidence !== undefined;
    const recentTestEvidence = hasExplicitTurnEvidence
      ? formatStructuredTurnEvidence(ctx.turnEvidence!)
      : extractRecentTestEvidence(ctx.recentMessages);
    const evidence: VerificationEvidence[] = [
      {
        kind: "model_review",
        complete: diffEvidence.complete,
        truncated: diffEvidence.truncated,
        filesIncluded: diffEvidence.filesIncluded,
        filesTotal: diffEvidence.filesTotal,
        charsIncluded: diffEvidence.charsIncluded,
        charsTotal: diffEvidence.charsTotal,
        summary: diffEvidence.complete
          ? `Inspected ${diffEvidence.filesIncluded}/${diffEvidence.filesTotal} file(s)`
          : `Partial diff (${diffEvidence.filesIncluded}/${diffEvidence.filesTotal} files, ${diffEvidence.charsIncluded}/${diffEvidence.charsTotal} chars)`,
      },
    ];
    let webSmokeReport: string | undefined;
    let smokeImages: import("../contracts/types.js").ImageAttachment[] | undefined;
    let smokeOk = false;
    if (ctx.smokeUrl) {
      const smoke = await runHeadlessWebSmoke({ url: ctx.smokeUrl, captureScreenshot: true });
      webSmokeReport = formatWebSmokeReport(smoke);
      smokeOk = smoke.ok;
      const smokeTimedOut = Boolean(smoke.error && /\btimed?\s*out\b/i.test(smoke.error));
      evidence.push({
        kind: "browser_smoke",
        exitCode: smoke.ok ? 0 : smokeTimedOut ? 124 : 1,
        timedOut: smokeTimedOut,
        complete: !smoke.error && !smokeTimedOut,
        truncated: false,
        summary: webSmokeReport.split("\n")[0] ?? "Headless smoke check",
      });
      if (smoke.screenshot) smokeImages = [smoke.screenshot];
    }
    const prompt = buildVerifierPrompt(ctx, diffEvidence.text, {
      staticFindings,
      webSmokeReport,
      recentTestEvidence,
      diffEvidence,
    });
    const target = resolveVerifierTarget(config, provider, ctx.modelOverride, resolveProvider);

    let stepText: string;
    try {
      const step = await collectAssistantStep(
        target.provider.stream({
          model: target.model,
          reasoningEffort: config.reasoningEffort === "none" ? "none" : "medium",
          stablePrefix:
            "You are DanCoder Independent Verifier. You strictly audit code diffs and any attached UI screenshots for correctness, dead controls, visual overlaps, and completeness and reply with JSON.",
          messages: [{ role: "user", content: prompt, ...(smokeImages ? { images: smokeImages } : {}) }],
          tools: [],
          abortSignal,
        }),
        {},
        abortSignal,
      );
      stepText = step.text;
    } catch (err) {
      const isAbort = Boolean(abortSignal?.aborted);
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        passed: false,
        state: isAbort ? "aborted" : "unavailable",
        reviewPassed: false,
        empiricalPassed: false,
        summary: isAbort
          ? "Independent Verifier aborted before completing."
          : `Independent Verifier unavailable: ${errMsg.slice(0, 180)}`,
        blockingIssues: [isAbort ? "Verification aborted." : `Verifier execution failed: ${errMsg.slice(0, 200)}`],
        suggestions: [],
        evidence,
        modelUsed: target.model,
        providerUsed: target.providerLabel,
      };
    }

    const verdict = parseVerifierVerdict(stepText);
    const hasStructuredPass = hasExplicitTurnEvidence
      ? hasPassingEmpiricalEvidence(ctx.turnEvidence!)
      : false;
    const hasTextEmpiricalFail = Boolean(!hasExplicitTurnEvidence && recentTestEvidence && /\(exit=[1-9]\d*\)/.test(recentTestEvidence));
    const hasTextEmpiricalPass = Boolean(
      !hasExplicitTurnEvidence &&
        recentTestEvidence &&
        /\(exit=0\)/.test(recentTestEvidence) &&
        !hasTextEmpiricalFail,
    );
    const hasEmpiricalPass = Boolean(
      hasStructuredPass || hasTextEmpiricalPass || (ctx.smokeUrl && smokeOk),
    );
    const finalState: VerificationState = !verdict.passed
      ? (verdict.state ?? "blocked")
      : hasEmpiricalPass
        ? "empirical_passed"
        : "review_passed";
    return {
      ...verdict,
      state: finalState,
      reviewPassed: verdict.passed,
      empiricalPassed: verdict.passed && hasEmpiricalPass,
      evidence,
      modelUsed: target.model,
      providerUsed: target.providerLabel,
    };
  }

  createTool(deps: {
    config: DanCoderConfig;
    getProvider: () => LLMProvider;
    resolveProvider?: VerifierProviderResolver;
    getPlanSnapshot: () => string | null;
    getRecentMessages?: () => ChatMessage[];
  }): ToolDefinition<{ goal: string; modified_files?: string[]; summary?: string; smoke_url?: string; model?: string }> {
    return {
      name: "verify_work",
      description:
        "Quick single-shot read-only diff verifier (deferred; for full interactive Web UI or CLI/app acceptance prefer delegate_subagent(role='Verification') with real browser/shell probing).",
      readOnly: true,
      deferred: true,
      riskLevel: "safe",
      schema: z.object({
        goal: z.string().min(1),
        modified_files: z.array(z.string()).optional(),
        summary: z.string().optional(),
        smoke_url: z.string().optional(),
        model: z.string().min(1).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          goal: { type: "string", description: "Original user goal or acceptance criteria to verify against" },
          modified_files: {
            type: "array",
            items: { type: "string" },
            description: "Optional list of modified file paths to inspect",
          },
          summary: { type: "string", description: "Optional brief summary of implemented changes" },
          smoke_url: {
            type: "string",
            description: "Optional loopback URL (e.g. http://127.0.0.1:3000/) for headless browser console/HTTP smoke check",
          },
          model: {
            type: "string",
            description: "Optional model ID override for cross-model independent verification",
          },
        },
        required: ["goal"],
      },
      execute: async (args, toolCtx) => {
        const verdict = await this.verify(
          deps.config,
          deps.getProvider(),
          {
            workspaceRoot: toolCtx.workspaceRoot,
            userGoal: args.goal,
            modifiedPaths: args.modified_files ?? [],
            planSnapshot: deps.getPlanSnapshot(),
            finalAssistantText: args.summary,
            smokeUrl: args.smoke_url,
            recentMessages: deps.getRecentMessages?.(),
            modelOverride: args.model,
          },
          toolCtx.abortSignal,
          deps.resolveProvider,
        );

        const lines = [
          `Independent Verifier Verdict: ${verdict.passed ? "PASSED" : "FAILED"} (model=${verdict.modelUsed ?? deps.config.model}${verdict.providerUsed ? `, provider=${verdict.providerUsed}` : ""})`,
          `Summary: ${verdict.summary}`,
        ];
        if (verdict.blockingIssues.length > 0) {
          lines.push("Blocking Issues:");
          for (const issue of verdict.blockingIssues) lines.push(`- ${issue}`);
        }
        if (verdict.suggestions.length > 0) {
          lines.push("Non-blocking Suggestions:");
          for (const s of verdict.suggestions) lines.push(`- ${s}`);
        }
        return {
          output: lines.join("\n"),
          isError: !verdict.passed,
        };
      },
    };
  }

  /** Returns [verify_work, web_smoke_check (deferred)] for zero-cache-bust registration. */
  createTools(deps: {
    config: DanCoderConfig;
    getProvider: () => LLMProvider;
    resolveProvider?: VerifierProviderResolver;
    getPlanSnapshot: () => string | null;
    getRecentMessages?: () => ChatMessage[];
  }): ToolDefinition<any>[] {
    return [this.createTool(deps), createWebSmokeTool()];
  }
}
