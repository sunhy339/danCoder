import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SkillLoader } from "./skillLoader.js";
import {
  analyzeRecentTrajectories,
  formatEvolutionReportMarkdown,
  normalizeErrorSignature,
  parseJsonFromLlm,
  sanitizeSlug,
  scrubSensitiveText,
  validateSkillMarkdown,
  type EvolutionReport,
  type FailureCluster,
  type HarnessIssueFinding,
  type RunEvolutionOptions,
  type SkillProposal,
  type TrajectoryAuditSummary,
  type UserCorrectionSample,
} from "./selfEvolverAudit.js";

export {
  analyzeRecentTrajectories,
  formatEvolutionReportMarkdown,
  normalizeErrorSignature,
  scrubSensitiveText,
  validateSkillMarkdown,
  type EvolutionReport,
  type FailureCluster,
  type HarnessIssueFinding,
  type RunEvolutionOptions,
  type SkillProposal,
  type TrajectoryAuditSummary,
  type UserCorrectionSample,
};

function getEvolutionsDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", "evolutions");
}

function getSkillBackupsDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", "evolutions", "backups");
}

export class SelfEvolver {
  constructor(private readonly workspaceRoot: string) {}

  listReports(limit = 15): EvolutionReport[] {
    const dir = getEvolutionsDir(this.workspaceRoot);
    if (!fs.existsSync(dir)) return [];
    const reports: EvolutionReport[] = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, ent.name), "utf8")) as EvolutionReport;
        if (parsed?.id && parsed?.audit) reports.push(parsed);
      } catch {
        // skip corrupted report
      }
    }
    return reports.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  getReport(reportId: string): EvolutionReport | null {
    const safeId = reportId.replace(/[^a-zA-Z0-9_-]/g, "");
    const file = path.join(getEvolutionsDir(this.workspaceRoot), `${safeId}.json`);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as EvolutionReport;
    } catch {
      return null;
    }
  }

  private saveReport(report: EvolutionReport): void {
    const dir = getEvolutionsDir(this.workspaceRoot);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${report.id}.json`), JSON.stringify(report, null, 2), "utf8");
  }

  /**
   * Runs one controlled RSI cycle:
   * 1. Deterministic trajectory scan & failure clustering
   * 2. Optional LLM reflective distillation into Skill proposals + Harness issue diagnoses
   * 3. Saves proposal report for human-in-the-loop review (never mutates active skills silently)
   */
  async runEvolutionCycle(opts: RunEvolutionOptions): Promise<EvolutionReport> {
    const audit = analyzeRecentTrajectories(
      opts.sessionsDir,
      opts.maxSessions ?? 10,
      opts.minClusterCount ?? 1,
    );

    const id = `evo_${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}_${crypto.randomBytes(2).toString("hex")}`;
    let summary =
      audit.scannedSessions === 0
        ? "当前工作区暂无可分析的会话轨迹。"
        : `已扫描 ${audit.scannedSessions} 个会话（${audit.totalTurns} 轮对话，${audit.totalToolCalls} 次工具调用，错误率 ${(audit.toolErrorRate * 100).toFixed(1)}%），聚类出 ${audit.failureClusters.length} 类失败模式。`;
    const skillProposals: SkillProposal[] = [];
    const harnessIssues: HarnessIssueFinding[] = [];
    let pruneSuggestions: string[] = [];

    const hasSignal = audit.failureClusters.length > 0 || audit.userCorrections.length > 0;
    if (hasSignal && opts.provider && opts.model) {
      const existingSkills = opts.skillLoader
        .listSkills()
        .map((s) => `- ${s.name} (${s.scope}): ${s.description}`)
        .join("\n");

      const prompt = [
        "You are a pragmatic Agent Self-Evolution Reviewer (controlled RSI).",
        "Analyze the recurring failure clusters and user corrections below from recent coding sessions.",
        "Separate findings into:",
        "1. skillProposals (0-2 concise, high-leverage project SKILL.md playbooks ONLY for recurring project/workflow issues; avoid overfitting to one-off typos). Each skillMarkdown MUST include YAML frontmatter with name and description and stay under 1500 chars.",
        "2. harnessIssues (0-4 concrete tool/sandbox/runtime bugs that should be fixed in code rather than prompts).",
        "3. pruneSuggestions (0-3 short notes if existing skills overlap or need cleanup).",
        "",
        "Respond ONLY with valid JSON matching:",
        '{ "summary": "1-2 sentence Chinese summary", "skillProposals": [{ "slug": "kebab-case", "title": "...", "action": "create|update", "rationale": "...", "skillMarkdown": "---\\nname: ...\\ndescription: ...\\n---\\n..." }], "harnessIssues": [{ "title": "...", "severity": "high|medium|low", "evidence": "...", "suggestedFix": "..." }], "pruneSuggestions": ["..."] }',
        "",
        `Existing skills:\n${existingSkills || "(none)"}`,
        "",
        `Trajectory audit JSON:\n${JSON.stringify(audit, null, 2)}`,
      ].join("\n");

      try {
        let raw = "";
        const stream = opts.provider.stream({
          model: opts.model,
          stablePrefix: "You output strict JSON for trajectory analysis and controlled skill distillation.",
          messages: [{ role: "user", content: prompt }],
          tools: [],
          abortSignal: AbortSignal.timeout(60_000),
        });
        for await (const chunk of stream) {
          if (chunk.type === "text_delta") raw += chunk.delta;
        }
        const parsed = parseJsonFromLlm(raw);
        if (parsed) {
          if (typeof parsed.summary === "string" && parsed.summary.trim()) {
            summary = parsed.summary.trim();
          }
          if (Array.isArray(parsed.skillProposals)) {
            for (const item of parsed.skillProposals as Array<Record<string, unknown>>) {
              const slug = sanitizeSlug(String(item.slug ?? item.title ?? ""));
              const md = String(item.skillMarkdown ?? "").trim();
              if (!slug || !md) continue;
              if (!validateSkillMarkdown(md).ok) continue;
              skillProposals.push({
                slug,
                title: String(item.title ?? slug).trim(),
                action: item.action === "update" ? "update" : "create",
                rationale: String(item.rationale ?? "").trim(),
                skillMarkdown: md,
              });
            }
          }
          if (Array.isArray(parsed.harnessIssues)) {
            for (const item of parsed.harnessIssues as Array<Record<string, unknown>>) {
              const title = String(item.title ?? "").trim();
              if (!title) continue;
              const sev =
                item.severity === "high" || item.severity === "low" ? item.severity : "medium";
              harnessIssues.push({
                title,
                severity: sev,
                evidence: String(item.evidence ?? "").trim(),
                suggestedFix: String(item.suggestedFix ?? "").trim(),
              });
            }
          }
          if (Array.isArray(parsed.pruneSuggestions)) {
            pruneSuggestions = parsed.pruneSuggestions
              .map((s) => String(s ?? "").trim())
              .filter(Boolean)
              .slice(0, 5);
          }
        }
      } catch {
        // Keep deterministic audit summary even if LLM distillation fails
      }
    }

    if (opts.knowledgeTelemetry) {
      const registeredSkills = opts.skillLoader.listSkills().map((s) => s.name);
      const registeredSkillSlugs = new Set(registeredSkills.map((n) => sanitizeSlug(n)));
      const registeredMemories = opts.memoryStore ? opts.memoryStore.listTopics() : [];
      const telemetrySummary = opts.knowledgeTelemetry.summarize(registeredSkills, registeredMemories);

      const promoteMinHits = opts.proceduralPromoteMinHits ?? 3;
      if (opts.memoryStore) {
        for (const memStat of telemetrySummary.memories) {
          if (memStat.hits < promoteMinHits) continue;
          const body = opts.memoryStore.readTopic(memStat.name);
          if (!body) continue;
          const isProcedural =
            memStat.name.startsWith("procedural_") || /^type:\s*procedural\b/m.test(body.slice(0, 300));
          if (!isProcedural) continue;

          const slug = sanitizeSlug(memStat.name.replace(/^procedural_/, ""));
          if (!slug || registeredSkillSlugs.has(slug) || skillProposals.some((p) => p.slug === slug)) {
            continue;
          }
          const cleanBody = body
            .replace(/^---[\s\S]*?---\s*/, "")
            .trim()
            .slice(0, 1200);
          const descLine =
            cleanBody
              .split(/\r?\n/)
              .map((l) => l.replace(/^#+\s*/, "").trim())
              .find((l) => l.length > 0 && l !== memStat.name)
              ?.slice(0, 120) || `Reusable procedural workflow promoted from memory ${memStat.name}`;
          const skillMarkdown = [
            "---",
            `name: ${slug}`,
            `description: ${descLine.replace(/:/g, " -")}`,
            "---",
            "",
            cleanBody,
          ].join("\n");
          if (validateSkillMarkdown(skillMarkdown).ok) {
            skillProposals.push({
              slug,
              title: `晋升过程记忆：${memStat.name}`,
              action: "create",
              rationale: `过程记忆 "${memStat.name}" 已被高频召回 ${memStat.hits} 次，建议晋升为正式项目 Skill 以便按需加载与团队复用。`,
              skillMarkdown,
            });
          }
        }
      }

      const staleMemories = telemetrySummary.memories.filter((m) => m.stale);
      const staleSkills = telemetrySummary.skills.filter((s) => s.stale);
      if (staleMemories.length > 0) {
        const names = staleMemories.slice(0, 5).map((m) => `\`${m.name}\``).join("、");
        pruneSuggestions.push(
          `发现 ${staleMemories.length} 条长期未命中（0 次或超过 30 天未召回）的沉睡记忆：${names}，建议审阅后归档或清理。`,
        );
      }
      if (staleSkills.length > 0) {
        const names = staleSkills.slice(0, 5).map((s) => `\`${s.name}\``).join("、");
        pruneSuggestions.push(
          `发现 ${staleSkills.length} 个长期未命中的沉睡技能：${names}，建议优化触发描述或移除冗余技能。`,
        );
      }
      pruneSuggestions = pruneSuggestions.slice(0, 8);
    }

    const report: EvolutionReport = {
      id,
      createdAt: Date.now(),
      workspaceRoot: opts.workspaceRoot,
      audit,
      summary,
      skillProposals,
      harnessIssues,
      pruneSuggestions,
    };
    this.saveReport(report);
    return report;
  }

  /**
   * Applies a proposed SKILL.md into .dancoder/skills/<slug>/SKILL.md with:
   * 1. Deterministic YAML frontmatter validation gate
   * 2. Automatic backup of any previous version for 1-click rollback
   * 3. Immediate SkillLoader reload verification
   */
  applySkillProposal(
    reportId: string,
    slug: string,
    skillLoader: SkillLoader,
  ): { ok: boolean; path?: string; error?: string } {
    const report = this.getReport(reportId);
    if (!report) return { ok: false, error: `Evolution report "${reportId}" not found.` };
    const safeSlug = sanitizeSlug(slug);
    const proposal = report.skillProposals.find((p) => p.slug === safeSlug);
    if (!proposal) return { ok: false, error: `Skill proposal "${slug}" not found in report "${reportId}".` };

    const check = validateSkillMarkdown(proposal.skillMarkdown);
    if (!check.ok) return { ok: false, error: check.error };

    const targetDir = path.join(this.workspaceRoot, ".dancoder", "skills", safeSlug);
    const targetFile = path.join(targetDir, "SKILL.md");
    const backupDir = getSkillBackupsDir(this.workspaceRoot);
    fs.mkdirSync(backupDir, { recursive: true });
    const backupFile = path.join(backupDir, `${safeSlug}.SKILL.md.bak`);
    const backupMeta = path.join(backupDir, `${safeSlug}.meta.json`);

    const existedBefore = fs.existsSync(targetFile);
    if (existedBefore) {
      fs.copyFileSync(targetFile, backupFile);
    } else if (fs.existsSync(backupFile)) {
      fs.unlinkSync(backupFile);
    }
    fs.writeFileSync(backupMeta, JSON.stringify({ existedBefore, appliedAt: Date.now(), reportId }, null, 2), "utf8");

    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(targetFile, proposal.skillMarkdown.trim() + "\n", "utf8");
    skillLoader.reload();

    proposal.appliedAt = Date.now();
    proposal.rolledBackAt = undefined;
    this.saveReport(report);
    return { ok: true, path: targetFile };
  }

  /** Rolls back the last applied evolution skill (restoring previous file or removing newly created skill). */
  rollbackSkill(slug: string, skillLoader: SkillLoader): { ok: boolean; error?: string } {
    const safeSlug = sanitizeSlug(slug);
    if (!safeSlug) return { ok: false, error: "Invalid skill slug." };
    const targetDir = path.join(this.workspaceRoot, ".dancoder", "skills", safeSlug);
    const targetFile = path.join(targetDir, "SKILL.md");
    const backupDir = getSkillBackupsDir(this.workspaceRoot);
    const backupFile = path.join(backupDir, `${safeSlug}.SKILL.md.bak`);
    const backupMetaFile = path.join(backupDir, `${safeSlug}.meta.json`);

    if (!fs.existsSync(backupMetaFile)) {
      return { ok: false, error: `No rollback snapshot found for skill "${safeSlug}".` };
    }
    let meta: { existedBefore?: boolean; reportId?: string } = {};
    try {
      meta = JSON.parse(fs.readFileSync(backupMetaFile, "utf8")) as { existedBefore?: boolean; reportId?: string };
    } catch {
      // ignore
    }

    if (meta.existedBefore && fs.existsSync(backupFile)) {
      fs.mkdirSync(targetDir, { recursive: true });
      fs.copyFileSync(backupFile, targetFile);
    } else if (fs.existsSync(targetFile)) {
      fs.unlinkSync(targetFile);
      try {
        if (fs.readdirSync(targetDir).length === 0) fs.rmdirSync(targetDir);
      } catch {
        // ignore non-empty dir
      }
    }

    skillLoader.reload();
    if (meta.reportId) {
      const report = this.getReport(meta.reportId);
      const prop = report?.skillProposals.find((p) => p.slug === safeSlug);
      if (report && prop) {
        prop.rolledBackAt = Date.now();
        this.saveReport(report);
      }
    }
    return { ok: true };
  }
}
