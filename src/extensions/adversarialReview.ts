import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type {
  DanCoderConfig,
  LLMProvider,
  ProviderProfile,
  ToolDefinition,
} from "../contracts/types.js";
import { collectAssistantStep } from "../core/llmProvider.js";
import {
  collectGitDiff,
  formatAdversarialReviewMarkdown,
  mergeAndRankFindings,
  parseReviewCommandArgs,
  parseReviewerFindingsJson,
  selectReviewModels,
  type AdversarialReviewReport,
  type ParsedReviewArgs,
  type RawReviewFinding,
  type ReviewerExecutionStat,
  type ReviewFinding,
  type ReviewMode,
  type ReviewModelSpec,
  type ReviewPerspective,
  type ReviewSeverity,
} from "./adversarialReviewParser.js";

export {
  collectGitDiff,
  formatAdversarialReviewMarkdown,
  mergeAndRankFindings,
  parseReviewCommandArgs,
  parseReviewerFindingsJson,
  selectReviewModels,
  type AdversarialReviewReport,
  type ParsedReviewArgs,
  type RawReviewFinding,
  type ReviewerExecutionStat,
  type ReviewFinding,
  type ReviewMode,
  type ReviewModelSpec,
  type ReviewPerspective,
  type ReviewSeverity,
};

const PERSPECTIVE_PROMPTS: Record<ReviewPerspective, { title: string; focus: string }> = {
  "security-edge": {
    title: "安全与边界条件猎手",
    focus:
      "Focus strictly on security vulnerabilities (injection, path traversal, auth/permission bypass, secret leakage), null/undefined edge cases, race conditions, resource/handle leaks, swallowed errors, and Windows/cross-platform pitfalls.",
  },
  "logic-arch": {
    title: "逻辑正确性与架构规范审查",
    focus:
      "Focus strictly on logic bugs, broken invariants, state machine regressions, async cancellation/abort leaks, type/contract mismatches, and architectural boundary violations.",
  },
  "test-perf": {
    title: "测试覆盖与性能退化审查",
    focus:
      "Focus strictly on missing edge-case tests, brittle fixed-sleep timing races in tests, O(N^2) hot paths, unbounded memory/output growth, and missing error-path verification.",
  },
};

export interface RunAdversarialReviewOptions {
  workspaceRoot: string;
  config: Pick<DanCoderConfig, "model" | "baseUrl" | "providers">;
  primaryProvider: LLMProvider;
  providerFactory?: (profile: ProviderProfile) => LLMProvider;
  mode?: ReviewMode;
  target?: string;
  staged?: boolean;
  explicitModels?: string[];
  /** Optional pre-collected diff override (useful for tests or custom patches). */
  diffOverride?: string;
  abortSignal?: AbortSignal;
}

function getReviewsDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", "reviews");
}

function persistReviewReport(workspaceRoot: string, report: AdversarialReviewReport): void {
  try {
    const dir = getReviewsDir(workspaceRoot);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${report.id}.json`), JSON.stringify(report, null, 2), "utf8");
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort();
    if (files.length > 30) {
      for (const old of files.slice(0, files.length - 30)) {
        try {
          fs.unlinkSync(path.join(dir, old));
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // non-fatal
  }
}

export async function runAdversarialReview(
  opts: RunAdversarialReviewOptions,
): Promise<AdversarialReviewReport> {
  const startMs = Date.now();
  const mode: ReviewMode = opts.mode ?? "review";
  const id = `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  const collected =
    typeof opts.diffOverride === "string"
      ? {
          diff: opts.diffOverride.trim(),
          filesChanged: (opts.diffOverride.match(/^diff --git /gm) ?? []).length || (opts.diffOverride.trim() ? 1 : 0),
          truncated: false,
          targetLabel: opts.target ?? (opts.staged ? "staged" : "custom"),
        }
      : collectGitDiff(opts.workspaceRoot, {
          target: opts.target,
          staged: opts.staged,
        });

  if (!collected.diff) {
    return {
      id,
      mode,
      target: collected.targetLabel,
      createdAt: Date.now(),
      durationMs: Date.now() - startMs,
      diffSummary: { filesChanged: 0, diffChars: 0, truncated: false },
      reviewersRun: [],
      challengerRan: false,
      findings: [],
      summary: `未检测到待审查的代码改动（范围：${collected.targetLabel}）。`,
    };
  }

  const modelSpecs = selectReviewModels(
    opts.config,
    opts.primaryProvider,
    mode,
    opts.explicitModels,
    opts.providerFactory,
  );
  const perspectives: ReviewPerspective[] = ["security-edge", "logic-arch", "test-perf"];

  const tasks: Array<{ perspective: ReviewPerspective; spec: ReviewModelSpec }> = [];
  for (const spec of modelSpecs) {
    for (const perspective of perspectives) {
      tasks.push({ perspective, spec });
    }
  }

  const rawFindings: RawReviewFinding[] = [];
  const reviewersRun: ReviewerExecutionStat[] = [];

  await Promise.all(
    tasks.map(async ({ perspective, spec }) => {
      const pInfo = PERSPECTIVE_PROMPTS[perspective];
      const sourceLabel = `${perspective}@${spec.label}`;
      try {
        const step = await collectAssistantStep(
          spec.provider.stream({
            model: spec.model,
            reasoningEffort: "none",
            stablePrefix: [
              `You are an adversarial code reviewer specializing in: ${pInfo.title}.`,
              pInfo.focus,
              "Only report real, concrete defects backed by the diff. Do NOT emit formatting nitpicks.",
              'Respond strictly with JSON: {"findings":[{"file":"path","line":12,"severity":"critical|high|medium|low","category":"...","title":"concise Chinese title","evidence":"concrete code evidence","fix":"actionable fix","confidence":0.85}]}. Return {"findings":[]} if clean.',
            ].join("\n"),
            messages: [
              {
                role: "user",
                content: `Review target: ${collected.targetLabel}\n\nGit Diff:\n\`\`\`diff\n${collected.diff}\n\`\`\``,
              },
            ],
            tools: [],
            abortSignal: opts.abortSignal,
          }),
          {},
          opts.abortSignal,
        );
        const found = parseReviewerFindingsJson(step.text, sourceLabel);
        rawFindings.push(...found);
        reviewersRun.push({
          perspective,
          modelLabel: spec.label,
          ok: true,
          findingCount: found.length,
        });
      } catch (err) {
        reviewersRun.push({
          perspective,
          modelLabel: spec.label,
          ok: false,
          findingCount: 0,
          error: (err as Error).message,
        });
      }
    }),
  );

  let findings = mergeAndRankFindings(rawFindings);
  let challengerRan = false;

  if (mode === "ultrareview" && modelSpecs.length === 1 && findings.length > 0 && !opts.abortSignal?.aborted) {
    challengerRan = true;
    try {
      const indexed = findings.map((f, idx) => ({
        index: idx,
        file: f.file,
        line: f.line,
        severity: f.severity,
        title: f.title,
        evidence: f.evidence,
      }));
      const chalStep = await collectAssistantStep(
        modelSpecs[0].provider.stream({
          model: modelSpecs[0].model,
          reasoningEffort: "none",
          stablePrefix: [
            "You are a skeptical Challenger Reviewer filtering false positives from prior review findings.",
            "Inspect each finding against the git diff. Dismiss findings that are speculative, already handled, or non-bugs.",
            'Respond strictly with JSON: {"dismissIndices":[0,2]}. Return {"dismissIndices":[]} if all findings are valid.',
          ].join("\n"),
          messages: [
            {
              role: "user",
              content: `Findings:\n${JSON.stringify(indexed, null, 2)}\n\nGit Diff:\n\`\`\`diff\n${collected.diff.slice(0, 18_000)}\n\`\`\``,
            },
          ],
          tools: [],
          abortSignal: opts.abortSignal,
        }),
        {},
        opts.abortSignal,
      );
      const fenced = chalStep.text.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const cand = fenced ? fenced[1].trim() : chalStep.text;
      const b1 = cand.indexOf("{");
      const b2 = cand.lastIndexOf("}");
      if (b1 >= 0 && b2 > b1) {
        const obj = JSON.parse(cand.slice(b1, b2 + 1)) as { dismissIndices?: unknown[] };
        if (Array.isArray(obj.dismissIndices)) {
          const drop = new Set(obj.dismissIndices.map((n) => Number(n)).filter((n) => Number.isInteger(n)));
          findings = findings.filter((_, idx) => !drop.has(idx));
        }
      }
    } catch {
      // Keep original findings if challenger fails
    }
  }

  const critHigh = findings.filter((f) => f.severity === "critical" || f.severity === "high").length;
  const consensusHits = findings.filter((f) => f.consensusCount >= 2).length;
  const okReviewers = reviewersRun.filter((r) => r.ok).length;
  const summary =
    okReviewers === 0
      ? `❌ 审查未能完成：0/${reviewersRun.length} 个审查视角可用（请检查模型配置或网络状态；范围：${collected.targetLabel}）。`
      : findings.length === 0
        ? `审查通过：${okReviewers}/${reviewersRun.length} 个审查视角均未发现高风险缺陷（范围：${collected.targetLabel}，涉及 ${collected.filesChanged} 个文件）。`
        : `共发现 ${findings.length} 项问题（高危/严重 ${critHigh} 项${consensusHits > 0 ? `，多视角共识 ${consensusHits} 项` : ""}），由 ${modelSpecs.map((m) => m.label).join(" × ")} 完成审查。`;

  const report: AdversarialReviewReport = {
    id,
    mode,
    target: collected.targetLabel,
    createdAt: Date.now(),
    durationMs: Date.now() - startMs,
    diffSummary: {
      filesChanged: collected.filesChanged,
      diffChars: collected.diff.length,
      truncated: collected.truncated,
    },
    reviewersRun,
    challengerRan,
    findings,
    summary,
  };

  persistReviewReport(opts.workspaceRoot, report);
  return report;
}

export function createAdversarialReviewTool(
  runner: (args: {
    mode?: ReviewMode;
    target?: string;
    staged?: boolean;
    models?: string[];
    abortSignal?: AbortSignal;
  }) => Promise<AdversarialReviewReport>,
): ToolDefinition<{
  mode?: ReviewMode;
  target?: string;
  staged?: boolean;
  models?: string[];
}> {
  return {
    name: "adversarial_review",
    description:
      "Run multi-perspective / multi-model adversarial code review on current git diff (security-edge, logic-arch, test-perf) with consensus deduplication.",
    readOnly: true,
    riskLevel: "safe",
    deferred: true,
    schema: z.object({
      mode: z.enum(["review", "ultrareview"]).optional(),
      target: z.string().min(1).optional(),
      staged: z.boolean().optional(),
      models: z.array(z.string().min(1)).max(3).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["review", "ultrareview"], description: "Standard 3-perspective review or cross-model ultrareview" },
        target: { type: "string", description: "Optional git ref/branch to diff against (e.g. 'main', 'HEAD~2')" },
        staged: { type: "boolean", description: "Review staged changes only" },
        models: { type: "array", items: { type: "string" }, description: "Optional explicit provider:model list" },
      },
    },
    execute: async (args, ctx) => {
      const report = await runner({
        mode: args.mode ?? "review",
        target: args.target,
        staged: args.staged,
        models: args.models,
        abortSignal: ctx.abortSignal,
      });
      return { output: formatAdversarialReviewMarkdown(report) };
    },
  };
}
