import fs from "node:fs";
import path from "node:path";

const DOC_DELIVERABLE_EXT_RE = /\.(?:md|mdx|txt|rst)$/i;
const IGNORED_DOC_DIR_RE = /(?:^|\/)(?:node_modules|\.git|\.dancoder|dist|build|coverage|release|target)\//i;

const SUBSTANTIVE_DOC_GOAL_RE =
  /(?:prd|产品需求|需求文档|方案包|产品方案|竞品|研报|研究报告|行业报告|市场分析|分析报告|商业计划|架构方案|设计文档|技术方案|白皮书|策划案|proposal|specification|spec\b|research report|competitor|competitive analysis|market analysis|business plan|whitepaper)/i;

const EXTERNAL_RESEARCH_GOAL_RE =
  /(?:竞品|对比矩阵|行业|市场|研报|趋势|格局|定价|法规|标准|调研|competitor|competitive|benchmark|market|industry|landscape|pricing|regulation|research report)/i;

const PLACEHOLDER_COMPETITOR_RE =
  /(?:传统(?:诊所|行业|本地)?软件|通用\s*CRM|人工(?:微信|表格|流程)|某头部|主流竞品|传统方案|legacy software|generic crm|manual workflow)/i;

const CONCRETE_CITATION_RE = /https?:\/\/|《[^》]{2,}》|\b(?:202[3-9]|2030)\b/;

export interface DocumentQualityIssue {
  file: string;
  code: "missing_research" | "shallow_deliverable" | "bare_readme" | "broken_fence";
  detail: string;
}

export interface DocumentQualityAudit {
  applicable: boolean;
  passed: boolean;
  checkedFiles: string[];
  issues: DocumentQualityIssue[];
}

export function isTrackedDocumentDeliverablePath(filePath: string): boolean {
  const norm = filePath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm || IGNORED_DOC_DIR_RE.test(norm)) return false;
  return DOC_DELIVERABLE_EXT_RE.test(norm);
}

function hasBrokenCodeFence(content: string): boolean {
  const fenceMatches = content.match(/^\s*```/gm);
  if (fenceMatches && fenceMatches.length % 2 !== 0) return true;
  if (/```mermaid\s*\r?\n\s*```/i.test(content)) return true;
  return false;
}

function countNonEmptyLines(content: string): number {
  return content.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
}

/**
 * Deterministic, domain-agnostic quality gate for substantive knowledge/document deliverables
 * (PRDs, research reports, competitor matrices, architecture specs, solution packages).
 * Skips routine 1-file README edits inside code repos; activates only when the user requested
 * formal document/analysis deliverables or when a multi-document package was authored.
 */
export function inspectDocumentDeliverables(params: {
  workspaceRoot: string;
  modifiedDocPaths: string[];
  userGoal: string;
  usedWebResearch: boolean;
}): DocumentQualityAudit {
  const uniquePaths = [...new Set(params.modifiedDocPaths.filter(isTrackedDocumentDeliverablePath))];
  if (uniquePaths.length === 0) {
    return { applicable: false, passed: true, checkedFiles: [], issues: [] };
  }

  const goalIsSubstantiveDoc = SUBSTANTIVE_DOC_GOAL_RE.test(params.userGoal);
  const isMultiDocPackage = uniquePaths.length >= 2;
  if (!goalIsSubstantiveDoc && !isMultiDocPackage) {
    return { applicable: false, passed: true, checkedFiles: [], issues: [] };
  }

  const root = path.resolve(params.workspaceRoot);
  const loaded: Array<{ rel: string; base: string; content: string; lines: number; chars: number }> = [];
  for (const rel of uniquePaths) {
    const abs = path.resolve(root, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
      const content = fs.readFileSync(abs, "utf8");
      loaded.push({
        rel,
        base: path.basename(rel).toLowerCase(),
        content,
        lines: countNonEmptyLines(content),
        chars: content.trim().length,
      });
    } catch {
      // skip unreadable
    }
  }

  if (loaded.length === 0) {
    return { applicable: false, passed: true, checkedFiles: [], issues: [] };
  }

  const issues: DocumentQualityIssue[] = [];
  const combinedText = loaded.map((d) => d.content).join("\n");

  // 1. Structural syntax integrity (unclosed code/mermaid fences)
  for (const doc of loaded) {
    if (hasBrokenCodeFence(doc.content)) {
      issues.push({
        file: doc.rel,
        code: "broken_fence",
        detail: "Contains an unclosed Markdown code fence (```) or empty ```mermaid diagram block.",
      });
    }
  }

  // 2. Grounded external research check for competitive/market/industry deliverables
  const needsExternalResearch =
    EXTERNAL_RESEARCH_GOAL_RE.test(params.userGoal) ||
    loaded.some((d) => /(?:竞品|对比|调研|市场|研报|competitor|market|research|benchmark)/i.test(d.rel));
  if (needsExternalResearch && !params.usedWebResearch) {
    const hasGenericPlaceholders = PLACEHOLDER_COMPETITOR_RE.test(combinedText);
    const hasCitations = CONCRETE_CITATION_RE.test(combinedText);
    if (hasGenericPlaceholders || !hasCitations) {
      issues.push({
        file: loaded.find((d) => /(?:竞品|对比|调研|competitor|market|research)/i.test(d.rel))?.rel ?? loaded[0]!.rel,
        code: "missing_research",
        detail:
          "External/competitive analysis was drafted without calling `web_search`/`web_fetch` and relies on generic placeholders instead of named real-world products, pricing, or verifiable benchmarks.",
      });
    }
  }

  // 3. Bare-index README check for multi-document solution packages (>= 3 docs)
  if (loaded.length >= 3) {
    const readme = loaded.find((d) => d.base === "readme.md");
    if (readme && (readme.lines < 30 || readme.chars < 1100)) {
      issues.push({
        file: readme.rel,
        code: "bare_readme",
        detail: `README.md is only ${readme.lines} non-empty lines (${readme.chars} chars) — reads like a bare file index rather than an executive-ready package overview (missing Executive Summary, core business/ROI rationale, key scope trade-offs, and review sign-off checklist).`,
      });
    }
  }

  // 4. Thin/outline-only primary spec/PRD/report check
  if (goalIsSubstantiveDoc) {
    const primaryDocs = loaded.filter((d) => d.base !== "readme.md");
    const targetPrimary =
      primaryDocs.find((d) => /(?:prd|需求|方案|研报|报告|spec|proposal|report)/i.test(d.rel)) ?? primaryDocs[0];
    if (targetPrimary) {
      const tableRows = (targetPrimary.content.match(/^\|.+\|$/gm) ?? []).length;
      const hasExceptionOrRuleDepth =
        /(?:异常|边界|兜底|降级|冲突|规则|字段|错误码|权限矩阵|算账|ROI|测算|edge case|fallback|exception|field spec|validation rule)/i.test(
          targetPrimary.content,
        );
      if (targetPrimary.chars < 3500 || (targetPrimary.chars < 5500 && tableRows < 10) || !hasExceptionOrRuleDepth) {
        issues.push({
          file: targetPrimary.rel,
          code: "shallow_deliverable",
          detail: `Primary deliverable "${targetPrimary.rel}" (${targetPrimary.lines} non-empty lines, ${targetPrimary.chars} chars) still reads like a high-level outline. Deepen it into a review-ready specification with concrete business rule tables, field/data schemas, edge-case & exception handling matrices, quantified ROI/metric formulas, and explicit acceptance criteria.`,
        });
      }
    }
  }

  return {
    applicable: true,
    passed: issues.length === 0,
    checkedFiles: loaded.map((d) => d.rel),
    issues,
  };
}

export function buildDeliverableQualityReminder(audit: DocumentQualityAudit): string {
  const bullets = audit.issues.map((i) => `- [${i.code}] ${i.file}: ${i.detail}`).join("\n");
  return (
    `<system-reminder>Deliverable Quality Gate (Red-Team Review): Before finalizing this knowledge/document deliverable package, fix the following substantive gaps so the artifacts are genuinely review-ready rather than high-level outlines:\n` +
    `${bullets}\n` +
    `Action required: (1) If real-world competitors, standards, or benchmarks are missing, call web_search now and incorporate real named products/facts with clear source notes; ` +
    `(2) Upgrade thin documents with concrete business rule tables, field/state specs, exception/fallback handling, quantified KPI/ROI assumptions, and an executive summary + sign-off checklist in README.md; ` +
    `(3) Keep your final chat reply concise, while making the saved workspace documents thorough and decision-ready.</system-reminder>`
  );
}
