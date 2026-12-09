import { execFileSync } from "node:child_process";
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

export type ReviewMode = "review" | "ultrareview";
export type ReviewSeverity = "critical" | "high" | "medium" | "low";
export type ReviewPerspective = "security-edge" | "logic-arch" | "test-perf";

export interface RawReviewFinding {
  file: string;
  line?: number;
  severity: ReviewSeverity;
  category: string;
  title: string;
  evidence: string;
  fix: string;
  confidence: number;
  source: string;
}

export interface ReviewFinding {
  file: string;
  line?: number;
  severity: ReviewSeverity;
  category: string;
  title: string;
  evidence: string;
  fix: string;
  confidence: number;
  sources: string[];
  consensusCount: number;
}

export interface ReviewModelSpec {
  label: string;
  model: string;
  provider: LLMProvider;
}

export interface ReviewerExecutionStat {
  perspective: ReviewPerspective;
  modelLabel: string;
  ok: boolean;
  findingCount: number;
  error?: string;
}

export interface AdversarialReviewReport {
  id: string;
  mode: ReviewMode;
  target: string;
  createdAt: number;
  durationMs: number;
  diffSummary: {
    filesChanged: number;
    diffChars: number;
    truncated: boolean;
  };
  reviewersRun: ReviewerExecutionStat[];
  challengerRan: boolean;
  findings: ReviewFinding[];
  summary: string;
}

export interface ParsedReviewArgs {
  mode: ReviewMode;
  target?: string;
  staged: boolean;
  models: string[];
}

const SEVERITY_RANK: Record<ReviewSeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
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

const MAX_DIFF_CHARS = 28_000;
const MIN_CONFIDENCE_THRESHOLD = 0.45;

export function parseReviewCommandArgs(rawArg: string, defaultMode: ReviewMode): ParsedReviewArgs {
  const tokens = rawArg.trim().split(/\s+/).filter(Boolean);
  let staged = false;
  let target: string | undefined;
  const models: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "--staged" || tok === "--cached") {
      staged = true;
      continue;
    }
    if ((tok === "--models" || tok === "--model") && tokens[i + 1]) {
      const val = tokens[++i];
      for (const m of val.split(",").map((s) => s.trim()).filter(Boolean)) {
        models.push(m);
      }
      continue;
    }
    if (tok.startsWith("--models=")) {
      for (const m of tok.slice("--models=".length).split(",").map((s) => s.trim()).filter(Boolean)) {
        models.push(m);
      }
      continue;
    }
    if (tok.startsWith("--model=")) {
      const m = tok.slice("--model=".length).trim();
      if (m) models.push(m);
      continue;
    }
    if (!tok.startsWith("-") && !target) {
      target = tok;
    }
  }

  return { mode: defaultMode, target, staged, models };
}

function isSafeGitRef(ref: string): boolean {
  return /^[A-Za-z0-9_./~^@-]{1,120}$/.test(ref) && !ref.startsWith("-");
}

export function collectGitDiff(
  workspaceRoot: string,
  opts: { target?: string; staged?: boolean; maxChars?: number } = {},
): { diff: string; filesChanged: number; truncated: boolean; targetLabel: string } {
  const maxChars = opts.maxChars ?? MAX_DIFF_CHARS;
  const gitExec = (args: string[]): string =>
    execFileSync("git", args, {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });

  let rawDiff = "";
  let targetLabel = "working-tree";

  try {
    if (opts.staged) {
      targetLabel = "staged";
      rawDiff = gitExec(["diff", "--cached", "--unified=3"]);
    } else if (opts.target) {
      if (!isSafeGitRef(opts.target)) {
        throw new Error(`Invalid git ref: "${opts.target}"`);
      }
      targetLabel = opts.target;
      try {
        rawDiff = gitExec(["diff", `${opts.target}...HEAD`, "--unified=3"]);
      } catch {
        rawDiff = gitExec(["diff", opts.target, "--unified=3"]);
      }
    } else {
      targetLabel = "working-tree";
      try {
        rawDiff = gitExec(["diff", "HEAD", "--unified=3"]);
      } catch {
        rawDiff = gitExec(["diff", "--unified=3"]);
      }

      // Append concise preview of newly created untracked text files (up to 5 files)
      try {
        const untrackedRaw = gitExec(["ls-files", "--others", "--exclude-standard"]);
        const untracked = untrackedRaw
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 5);
        for (const rel of untracked) {
          const abs = path.join(workspaceRoot, rel);
          if (!fs.existsSync(abs)) continue;
          const stat = fs.statSync(abs);
          if (!stat.isFile() || stat.size > 64_000) continue;
          const content = fs.readFileSync(abs, "utf8");
          if (content.includes("\u0000")) continue; // skip binary
          rawDiff += `\ndiff --git a/${rel} b/${rel}\nnew file\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1 @@\n${content
            .split(/\r?\n/)
            .slice(0, 120)
            .map((l) => `+${l}`)
            .join("\n")}\n`;
        }
      } catch {
        // ignore untracked preview errors
      }
    }
  } catch (err) {
    throw new Error(`Failed to collect git diff (${targetLabel}): ${(err as Error).message}`);
  }

  const rawBlocks = rawDiff.trim() ? rawDiff.trim().split(/(?=^diff --git )/m).filter(Boolean) : [];
  const NOISY_FILE_RE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb|dist\/|build\/)|\.min\.(?:js|css)\b|\.map\b/i;
  const prioritizedBlocks = rawBlocks.filter((blk) => {
    const firstLine = blk.split(/\r?\n/, 1)[0] ?? "";
    return !NOISY_FILE_RE.test(firstLine);
  });
  const trimmed = (prioritizedBlocks.length > 0 ? prioritizedBlocks.join("") : rawDiff).trim();
  const filesChanged = (trimmed.match(/^diff --git /gm) ?? []).length;
  const truncated = trimmed.length > maxChars;
  const diff = truncated
    ? `${trimmed.slice(0, maxChars)}\n\n...(diff truncated at ${maxChars} chars)`
    : trimmed;

  return { diff, filesChanged, truncated, targetLabel };
}

function normalizeSeverity(raw: unknown): ReviewSeverity {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "critical" || s === "blocker" || s === "p0") return "critical";
  if (s === "high" || s === "error" || s === "p1") return "high";
  if (s === "low" || s === "info" || s === "p3") return "low";
  return "medium";
}

export function parseReviewerFindingsJson(raw: string, sourceLabel: string): RawReviewFinding[] {
  const trimmed = (raw || "").trim();
  if (!trimmed) return [];

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  let parsed: unknown = null;
  const firstObj = candidate.indexOf("{");
  const lastObj = candidate.lastIndexOf("}");
  const firstArr = candidate.indexOf("[");
  const lastArr = candidate.lastIndexOf("]");

  const slices: string[] = [];
  if (firstObj >= 0 && lastObj > firstObj) slices.push(candidate.slice(firstObj, lastObj + 1));
  if (firstArr >= 0 && lastArr > firstArr) slices.push(candidate.slice(firstArr, lastArr + 1));

  for (const sl of slices) {
    try {
      parsed = JSON.parse(sl);
      break;
    } catch {
      // try next slice
    }
  }
  if (!parsed) return [];

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>).findings)
      ? ((parsed as Record<string, unknown>).findings as unknown[])
      : [];

  const out: RawReviewFinding[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const file = String(obj.file ?? "").trim().replace(/\\/g, "/");
    const title = String(obj.title ?? "").trim();
    if (!file || !title) continue;
    const rawLine = Number(obj.line);
    const line = Number.isFinite(rawLine) && rawLine > 0 ? Math.floor(rawLine) : undefined;
    const rawConf = Number(obj.confidence);
    const confidence = Number.isFinite(rawConf) ? Math.max(0, Math.min(1, rawConf)) : 0.7;

    out.push({
      file,
      line,
      severity: normalizeSeverity(obj.severity),
      category: String(obj.category ?? "general").trim().slice(0, 40) || "general",
      title: title.slice(0, 140),
      evidence: String(obj.evidence ?? "").trim().slice(0, 400),
      fix: String(obj.fix ?? "").trim().slice(0, 400),
      confidence,
      source: sourceLabel,
    });
    if (out.length >= 12) break;
  }

  return out;
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "")
    .slice(0, 28);
}

/**
 * Clusters overlapping findings across perspectives/models, computes consensus counts,
 * filters low-confidence style nitpicks, and ranks by severity -> consensus -> confidence.
 */
export function mergeAndRankFindings(
  rawFindings: readonly RawReviewFinding[],
  minConfidence = MIN_CONFIDENCE_THRESHOLD,
): ReviewFinding[] {
  const clusters = new Map<string, ReviewFinding>();

  for (const f of rawFindings) {
    const fileNorm = f.file.replace(/^\.\//, "").toLowerCase();
    const lineBucket = f.line ? Math.floor(f.line / 5) : 0;
    const key = `${fileNorm}::${lineBucket}::${normalizeTitleKey(f.title) || f.category.toLowerCase()}`;

    const existing = clusters.get(key);
    if (!existing) {
      clusters.set(key, {
        file: f.file.replace(/^\.\//, ""),
        line: f.line,
        severity: f.severity,
        category: f.category,
        title: f.title,
        evidence: f.evidence,
        fix: f.fix,
        confidence: f.confidence,
        sources: [f.source],
        consensusCount: 1,
      });
      continue;
    }

    if (!existing.sources.includes(f.source)) {
      existing.sources.push(f.source);
      existing.consensusCount = existing.sources.length;
    }
    if (SEVERITY_RANK[f.severity] > SEVERITY_RANK[existing.severity]) {
      existing.severity = f.severity;
    }
    if (f.confidence > existing.confidence) {
      existing.confidence = f.confidence;
    }
    if (f.evidence.length > existing.evidence.length) {
      existing.evidence = f.evidence;
    }
    if (f.fix.length > existing.fix.length) {
      existing.fix = f.fix;
    }
    if (!existing.line && f.line) {
      existing.line = f.line;
    }
  }

  const filtered = [...clusters.values()].filter(
    (f) => f.confidence >= minConfidence || f.consensusCount >= 2 || f.severity === "critical",
  );

  filtered.sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      b.consensusCount - a.consensusCount ||
      b.confidence - a.confidence ||
      a.file.localeCompare(b.file),
  );

  return filtered;
}

export function selectReviewModels(
  config: Pick<DanCoderConfig, "model" | "baseUrl" | "providers">,
  primaryProvider: LLMProvider,
  mode: ReviewMode,
  explicitModels: string[] = [],
  providerFactory?: (profile: ProviderProfile) => LLMProvider,
): ReviewModelSpec[] {
  const specs: ReviewModelSpec[] = [];

  if (explicitModels.length > 0) {
    for (const token of explicitModels.slice(0, 3)) {
      const colonIdx = token.indexOf(":");
      if (colonIdx > 0 && providerFactory) {
        const provName = token.slice(0, colonIdx).trim().toLowerCase();
        const modelOverride = token.slice(colonIdx + 1).trim();
        const profile = (config.providers ?? []).find((p) => p.name.toLowerCase() === provName);
        if (profile && profile.apiKey) {
          specs.push({
            label: `${profile.name}/${modelOverride || profile.defaultModel || config.model}`,
            model: modelOverride || profile.defaultModel || config.model,
            provider: providerFactory(profile),
          });
          continue;
        }
      }
      // Treat as model name on primary provider
      specs.push({
        label: token,
        model: token,
        provider: primaryProvider,
      });
    }
    if (specs.length > 0) return specs;
  }

  specs.push({
    label: config.model,
    model: config.model,
    provider: primaryProvider,
  });

  if (mode === "ultrareview" && providerFactory) {
    // Pick 1 heterogeneous secondary provider (distinct baseUrl or defaultModel with valid apiKey)
    const secondary = (config.providers ?? []).find(
      (p) =>
        Boolean(p.apiKey?.trim()) &&
        (p.baseUrl.replace(/\/+$/, "") !== config.baseUrl.replace(/\/+$/, "") ||
          (p.defaultModel && p.defaultModel !== config.model)),
    );
    if (secondary) {
      const secModel = secondary.defaultModel || config.model;
      specs.push({
        label: `${secondary.name}/${secModel}`,
        model: secModel,
        provider: providerFactory(secondary),
      });
    }
  }

  return specs;
}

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
    const emptyReport: AdversarialReviewReport = {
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
    return emptyReport;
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

  // In single-model ultrareview mode, run a Challenger pass to filter false positives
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

export function formatAdversarialReviewMarkdown(report: AdversarialReviewReport): string {
  const modeLabel = report.mode === "ultrareview" ? "深度多模型对抗审查 (/ultrareview)" : "多视角对抗审查 (/review)";
  const lines: string[] = [
    `### ${modeLabel}`,
    report.summary,
    "",
    `- **范围**：\`${report.target}\` · **改动文件**：${report.diffSummary.filesChanged} 个 · **耗时**：${(report.durationMs / 1000).toFixed(1)}s${report.challengerRan ? " · 已执行对抗误报复核" : ""}`,
  ];

  const failed = report.reviewersRun.filter((r) => !r.ok);
  const okCount = report.reviewersRun.length - failed.length;
  if (report.diffSummary.truncated) {
    lines.push(`- **⚠️ 截断提示**：本次 Diff 超过单次审查预算已截断，建议按模块或提交分批审查以避免遗漏。`);
  }
  if (failed.length > 0) {
    lines.push(`- **降级提示**：${failed.length} 个审查通道异常跳过（${failed.map((f) => `${f.perspective}@${f.modelLabel}`).join("、")}）`);
  }

  if (okCount === 0) {
    lines.push("", "❌ 所有审查视角均未成功执行，**不可视为通过**，请排查上游模型或网络错误后重试。");
    return lines.join("\n");
  }

  if (report.findings.length === 0) {
    lines.push("", "✅ 未发现需要阻断合入的缺陷。");
    return lines.join("\n");
  }

  const badge: Record<ReviewSeverity, string> = {
    critical: "🔴 Critical",
    high: "🟠 High",
    medium: "🟡 Medium",
    low: "🔵 Low",
  };

  lines.push("", "#### 审查问题清单（按严重度与共识度排序）");
  for (let i = 0; i < report.findings.length; i++) {
    const f = report.findings[i];
    const loc = f.line ? `\`${f.file}:${f.line}\`` : `\`${f.file}\``;
    const consensusTag = f.consensusCount >= 2 ? ` **[共识 ×${f.consensusCount}]**` : "";
    lines.push(`${i + 1}. ${badge[f.severity]}${consensusTag} **${f.title}** — ${loc}`);
    if (f.evidence) lines.push(`   - **依据**：${f.evidence}`);
    if (f.fix) lines.push(`   - **修复建议**：${f.fix}`);
  }

  return lines.join("\n");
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
