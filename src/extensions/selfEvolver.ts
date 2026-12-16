import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { LLMProvider } from "../contracts/types.js";
import type { KnowledgeTelemetryStore } from "./knowledgeTelemetry.js";
import type { MemoryStore } from "./memoryStore.js";
import type { SkillLoader } from "./skillLoader.js";

export interface FailureCluster {
  signature: string;
  toolName: string;
  count: number;
  sessionCount: number;
  sampleError: string;
}

export interface UserCorrectionSample {
  sessionId: string;
  excerpt: string;
}

export interface TrajectoryAuditSummary {
  scannedSessions: number;
  totalTurns: number;
  totalToolCalls: number;
  totalToolErrors: number;
  toolErrorRate: number;
  failureClusters: FailureCluster[];
  userCorrections: UserCorrectionSample[];
}

export interface SkillProposal {
  slug: string;
  title: string;
  action: "create" | "update";
  rationale: string;
  skillMarkdown: string;
  appliedAt?: number;
  rolledBackAt?: number;
}

export interface HarnessIssueFinding {
  title: string;
  severity: "high" | "medium" | "low";
  evidence: string;
  suggestedFix: string;
}

export interface EvolutionReport {
  id: string;
  createdAt: number;
  workspaceRoot: string;
  audit: TrajectoryAuditSummary;
  summary: string;
  skillProposals: SkillProposal[];
  harnessIssues: HarnessIssueFinding[];
  pruneSuggestions: string[];
}

export interface RunEvolutionOptions {
  workspaceRoot: string;
  sessionsDir: string;
  skillLoader: SkillLoader;
  knowledgeTelemetry?: KnowledgeTelemetryStore;
  memoryStore?: MemoryStore;
  provider?: LLMProvider;
  model?: string;
  maxSessions?: number;
  minClusterCount?: number;
  /** Minimum telemetry hits required to propose promoting a procedural memory to a formal Skill (default 3). */
  proceduralPromoteMinHits?: number;
}

const CORRECTION_RE = /(不对|错了|重新|为什么|还是有|缺少|没有|搞错|别这样|不要用|太奇怪|bug|wrong|incorrect|instead|still failing|not working)/i;

/** Scrubs common tokens/keys/passwords before any trajectory excerpt is sent to an LLM or saved. */
export function scrubSensitiveText(raw: string): string {
  let out = raw;
  out = out.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "sk-***");
  out = out.replace(/\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, "Bearer ***");
  out = out.replace(
    /(\b(?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*["']?)([^\s"',;]{6,})/gi,
    "$1***",
  );
  return out;
}

/** Normalizes noisy paths, line numbers, PIDs, and hex IDs so recurring tool errors cluster cleanly. */
export function normalizeErrorSignature(toolName: string, rawError: string): string {
  const firstLine = scrubSensitiveText(rawError)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !/^EXIT_CODE:/i.test(l)) ?? "unknown error";

  const normalized = firstLine
    .replace(/[A-Za-z]:\\[^\s"'`]+/g, "<path>")
    .replace(/\/(?:[\w.-]+\/)+[\w.-]+/g, "<path>")
    .replace(/\bbg_[0-9a-f]{4,}\b/gi, "<task_id>")
    .replace(/\bpid=\d+\b/gi, "pid=<n>")
    .replace(/\bline \d+\b/gi, "line <n>")
    .replace(/\b\d{4,}\b/g, "<n>")
    .slice(0, 120);

  return `${toolName}: ${normalized}`;
}

/**
 * Pure deterministic trajectory scanner: inspects recent session.jsonl files,
 * clusters recurring tool errors, and captures user-correction signals.
 */
export function analyzeRecentTrajectories(
  sessionsDir: string,
  maxSessions = 10,
  minClusterCount = 1,
): TrajectoryAuditSummary {
  const empty: TrajectoryAuditSummary = {
    scannedSessions: 0,
    totalTurns: 0,
    totalToolCalls: 0,
    totalToolErrors: 0,
    toolErrorRate: 0,
    failureClusters: [],
    userCorrections: [],
  };

  if (!fs.existsSync(sessionsDir)) return empty;

  let sessionEntries: Array<{ id: string; file: string; mtimeMs: number }> = [];
  try {
    for (const ent of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const file = path.join(sessionsDir, ent.name, "session.jsonl");
      if (!fs.existsSync(file)) continue;
      const st = fs.statSync(file);
      if (st.size === 0) continue;
      sessionEntries.push({ id: ent.name, file, mtimeMs: st.mtimeMs });
    }
  } catch {
    return empty;
  }

  sessionEntries = sessionEntries
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, Math.max(1, maxSessions));

  const clusterMap = new Map<
    string,
    { toolName: string; count: number; sessions: Set<string>; sampleError: string }
  >();
  const userCorrections: UserCorrectionSample[] = [];
  let totalTurns = 0;
  let totalToolCalls = 0;
  let totalToolErrors = 0;

  for (const sess of sessionEntries) {
    let lines: string[] = [];
    try {
      lines = fs.readFileSync(sess.file, "utf8").split(/\r?\n/).filter(Boolean);
    } catch {
      continue;
    }

    const callIdToTool = new Map<string, string>();
    for (const line of lines) {
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const msg = (rec.message && typeof rec.message === "object"
        ? (rec.message as Record<string, unknown>)
        : rec);
      const role = typeof msg.role === "string" ? msg.role : "";
      const contentStr =
        typeof msg.content === "string"
          ? msg.content
          : Array.isArray(msg.content)
            ? JSON.stringify(msg.content)
            : "";

      if (role === "user") {
        const trimmed = contentStr.trim();
        if (
          trimmed &&
          !trimmed.startsWith("<system-reminder>") &&
          !trimmed.startsWith("<task-notification>")
        ) {
          totalTurns += 1;
          if (CORRECTION_RE.test(trimmed) && userCorrections.length < 12) {
            userCorrections.push({
              sessionId: sess.id,
              excerpt: scrubSensitiveText(trimmed.replace(/\s+/g, " ")).slice(0, 160),
            });
          }
        }
      }

      if (role === "assistant" && Array.isArray(msg.toolCalls)) {
        for (const tc of msg.toolCalls as Array<Record<string, unknown>>) {
          totalToolCalls += 1;
          if (typeof tc.id === "string" && typeof tc.name === "string") {
            callIdToTool.set(tc.id, tc.name);
          }
        }
      }

      if (role === "tool") {
        const isErr =
          Boolean(msg.isError) ||
          /EXIT_CODE:\s*[1-9]\d*/.test(contentStr) ||
          /^Tool execution threw an error:/i.test(contentStr.trim()) ||
          /^Error:/i.test(contentStr.trim());
        if (isErr) {
          totalToolErrors += 1;
          const toolName =
            (typeof msg.name === "string" && msg.name) ||
            (typeof msg.toolCallId === "string" && callIdToTool.get(msg.toolCallId)) ||
            "tool";
          const sig = normalizeErrorSignature(toolName, contentStr);
          const existing = clusterMap.get(sig);
          if (existing) {
            existing.count += 1;
            existing.sessions.add(sess.id);
          } else {
            clusterMap.set(sig, {
              toolName,
              count: 1,
              sessions: new Set([sess.id]),
              sampleError: scrubSensitiveText(contentStr).slice(0, 260),
            });
          }
        }
      }
    }
  }

  const failureClusters: FailureCluster[] = [...clusterMap.entries()]
    .map(([signature, data]) => ({
      signature,
      toolName: data.toolName,
      count: data.count,
      sessionCount: data.sessions.size,
      sampleError: data.sampleError,
    }))
    .filter((c) => c.count >= minClusterCount)
    .sort((a, b) => b.count - a.count || b.sessionCount - a.sessionCount)
    .slice(0, 12);

  return {
    scannedSessions: sessionEntries.length,
    totalTurns,
    totalToolCalls,
    totalToolErrors,
    toolErrorRate: totalToolCalls > 0 ? +(totalToolErrors / totalToolCalls).toFixed(3) : 0,
    failureClusters,
    userCorrections,
  };
}

function getEvolutionsDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", "evolutions");
}

function getSkillBackupsDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", "evolutions", "backups");
}

function sanitizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** Deterministic validation gate: ensures any generated SKILL.md has valid YAML frontmatter & non-empty body. */
export function validateSkillMarkdown(markdown: string): { ok: boolean; error?: string } {
  const trimmed = markdown.trim();
  if (!trimmed.startsWith("---")) {
    return { ok: false, error: "SKILL.md must start with YAML frontmatter (---)." };
  }
  const endIdx = trimmed.indexOf("\n---", 3);
  if (endIdx < 0) {
    return { ok: false, error: "SKILL.md frontmatter is missing closing --- delimiter." };
  }
  const fm = trimmed.slice(3, endIdx);
  if (!/\bname\s*:\s*\S+/.test(fm)) {
    return { ok: false, error: "SKILL.md frontmatter must declare a 'name' field." };
  }
  if (!/\bdescription\s*:\s*\S+/.test(fm)) {
    return { ok: false, error: "SKILL.md frontmatter must declare a 'description' field." };
  }
  const body = trimmed.slice(endIdx + 4).trim();
  if (body.length < 20) {
    return { ok: false, error: "SKILL.md body is too short to be actionable." };
  }
  if (trimmed.length > 8000) {
    return { ok: false, error: "SKILL.md exceeds 8000 chars budget (keep skills concise)." };
  }
  return { ok: true };
}

function parseJsonFromLlm(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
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
    let skillProposals: SkillProposal[] = [];
    let harnessIssues: HarnessIssueFinding[] = [];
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

    // Telemetry-driven closed loop:
    // 1) Promote frequently-recalled procedural memories into formal SKILL.md proposals
    // 2) Surface 0-hit / 30d-stale skills & memories as concrete prune suggestions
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

export function formatEvolutionReportMarkdown(report: EvolutionReport): string {
  const { audit } = report;
  const lines: string[] = [
    `### 自我进化分析报告（${report.id}）`,
    report.summary,
    "",
    `- **扫描范围**：${audit.scannedSessions} 个会话 · ${audit.totalTurns} 轮对话 · ${audit.totalToolCalls} 次工具调用 · 错误率 **${(audit.toolErrorRate * 100).toFixed(1)}%**`,
  ];

  if (audit.failureClusters.length > 0) {
    lines.push("", "#### 高频失败模式");
    for (const c of audit.failureClusters.slice(0, 6)) {
      lines.push(`- \`${c.signature}\`（${c.count} 次 / ${c.sessionCount} 个会话）`);
    }
  }

  if (report.skillProposals.length > 0) {
    lines.push("", "#### 建议沉淀的 Skill 提案");
    for (const p of report.skillProposals) {
      const status = p.appliedAt && !p.rolledBackAt ? "（已采纳）" : p.rolledBackAt ? "（已回滚）" : "";
      lines.push(`- **${p.title}** (\`${p.slug}\`, ${p.action})${status}：${p.rationale}`);
      lines.push(`  - 采纳命令：\`/evolve apply ${report.id} ${p.slug}\``);
    }
  }

  if (report.harnessIssues.length > 0) {
    lines.push("", "#### 识别出的 Harness / 工具级问题（建议代码修复）");
    for (const h of report.harnessIssues) {
      lines.push(`- **[${h.severity}] ${h.title}**：${h.evidence} → ${h.suggestedFix}`);
    }
  }

  if (report.pruneSuggestions.length > 0) {
    lines.push("", "#### 清理建议");
    for (const s of report.pruneSuggestions) lines.push(`- ${s}`);
  }

  return lines.join("\n");
}
