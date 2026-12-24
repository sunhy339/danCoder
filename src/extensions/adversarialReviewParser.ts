import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  DanCoderConfig,
  LLMProvider,
  ProviderProfile,
} from "../contracts/types.js";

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
          if (content.includes("\u0000")) continue;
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
