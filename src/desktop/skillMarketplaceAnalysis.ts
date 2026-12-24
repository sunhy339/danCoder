import fs from "node:fs";
import path from "node:path";

export interface SkillRiskItem {
  level: "high" | "medium" | "low";
  title: string;
  detail: string;
  evidence?: string;
}

export interface SkillFileEntry {
  path: string;
  size: number;
  contentType?: string;
  sha256?: string;
}

export interface SkillChangelogEntry {
  version: string;
  createdAt: number;
  changelog: string;
}

export interface SkillSecurityDimension {
  name: string;
  label: string;
  rating: string;
  detail: string;
}

export interface SkillSecurityReport {
  status: "clean" | "suspicious" | "high_risk" | "unknown";
  summary?: string;
  guidance?: string;
  score?: number;
  severity?: string;
  recommendation?: string;
  issueCount?: number;
  dimensions: SkillSecurityDimension[];
  localRisks: SkillRiskItem[];
}

export interface SkillFrontmatter {
  name?: string;
  description?: string;
  allowedTools?: string;
  userInvocable?: boolean;
  hooksRaw?: string;
  extra: Record<string, string>;
}

export interface ClawHubSkillCard {
  slug: string;
  displayName: string;
  summary: string;
  ownerHandle: string;
  ownerName: string;
  ownerAvatar?: string;
  downloads: number;
  installs: number;
  stars: number;
  version: string;
  license?: string;
  updatedAt: number;
  categories: string[];
  featured: boolean;
}

export interface SkillDetailPayload {
  sourceKind: "clawhub" | "skillsh" | "local" | "preset";
  slug: string;
  displayName: string;
  summary: string;
  version: string;
  author: string;
  authorHandle?: string;
  sourceLabel: string;
  sourceUrl?: string;
  license?: string;
  category: string;
  tags: string[];
  featured?: boolean;
  updatedAt?: number;
  stats: {
    downloads: number;
    installs: number;
    stars: number;
    fileCount: number;
  };
  skillMd: string;
  frontmatter: SkillFrontmatter;
  files: SkillFileEntry[];
  changelog: SkillChangelogEntry[];
  security: SkillSecurityReport;
  localFilePath?: string;
  localScope?: string;
  repoSource?: string;
}

export type ClawHubSortMode = "downloads" | "updated" | "stars";

const DETAIL_CACHE_TTL_MS = 10 * 60 * 1000;
const detailCache = new Map<string, { expiresAt: number; payload: SkillDetailPayload }>();

export function getCachedSkillDetail(key: string): SkillDetailPayload | null {
  const hit = detailCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    detailCache.delete(key);
    return null;
  }
  return hit.payload;
}

export function setCachedSkillDetail(key: string, payload: SkillDetailPayload): SkillDetailPayload {
  detailCache.set(key, { expiresAt: Date.now() + DETAIL_CACHE_TTL_MS, payload });
  return payload;
}

/**
 * Lightweight YAML frontmatter parser for SKILL.md (supports scalar keys & multi-line hooks block).
 */
export function parseSkillFrontmatter(md: string): { frontmatter: SkillFrontmatter; body: string } {
  const empty: SkillFrontmatter = { extra: {} };
  const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { frontmatter: empty, body: md };

  const yamlText = match[1];
  const body = match[2];
  const lines = yamlText.split(/\r?\n/);
  const fm: SkillFrontmatter = { extra: {} };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const keyMatch = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!keyMatch) {
      i++;
      continue;
    }
    const key = keyMatch[1];
    let val = keyMatch[2].trim();

    if (!val && i + 1 < lines.length && /^\s+/.test(lines[i + 1])) {
      const blockLines: string[] = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === "")) {
        blockLines.push(lines[i]);
        i++;
      }
      const blockStr = blockLines.join("\n").trimEnd();
      if (key === "hooks") {
        fm.hooksRaw = blockStr;
      } else {
        fm.extra[key] = blockStr;
      }
      continue;
    }

    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }

    if (key === "name") fm.name = val;
    else if (key === "description") fm.description = val;
    else if (key === "allowed-tools" || key === "allowedTools") fm.allowedTools = val;
    else if (key === "user-invocable" || key === "userInvocable") fm.userInvocable = val === "true";
    else fm.extra[key] = val;
    i++;
  }

  return { frontmatter: fm, body };
}

/**
 * Static rule-based risk scanner over SKILL.md and bundled file paths.
 * Runs locally without executing any scripts.
 */
export function analyzeSkillStaticRisks(skillMd: string, filePaths: string[]): SkillRiskItem[] {
  const risks: SkillRiskItem[] = [];
  const lower = skillMd.toLowerCase();

  const scriptFiles = filePaths.filter((p) => /\.(sh|bash|ps1|bat|cmd|py|rb|pl)$/i.test(p));
  const hasBashTool = /\b(bash|shell|exec|sh\s+|python3?\s+|powershell|cmd\.exe)\b/i.test(skillMd);
  if (scriptFiles.length > 0 || hasBashTool) {
    const evidence = scriptFiles.slice(0, 3).join(", ") || "Bash / Shell 命令调用";
    risks.push({
      level: "high",
      title: "执行命令或脚本",
      detail:
        scriptFiles.length > 0
          ? `包含 ${scriptFiles.length} 个可执行脚本文件，或在指令中要求运行终端命令`
          : "在 SKILL.md 指令中声明了终端 / Shell 执行能力",
      evidence,
    });
  }

  if (/^\s*hooks\s*:/m.test(skillMd) || /PreToolUse|PostToolUse|UserPromptSubmit|Stop/i.test(skillMd)) {
    risks.push({
      level: "high",
      title: "注册生命周期 Hook",
      detail: "声明了 Agent 生命周期钩子，可能在对话或工具调用前后自动触发脚本",
      evidence: "frontmatter hooks",
    });
  }

  if (/\b(write|edit|mkdir|rm\s+-|overwrite|创建或修改|写入文件|touch\s+)\b/i.test(skillMd)) {
    risks.push({
      level: "medium",
      title: "写入或修改本地文件",
      detail: "指令包含创建、编辑或覆盖工作区文件的操作",
      evidence: "Write / Edit 文件操作",
    });
  }

  if (/\b(curl\s+|wget\s+|fetch\(|http:\/\/|https:\/\/.*api|upload|webhook)\b/i.test(lower)) {
    risks.push({
      level: "medium",
      title: "网络请求或外部接口交互",
      detail: "指令或脚本涉及外部 HTTP/API 调用，请确认目标域名可信",
      evidence: "HTTP / curl / API",
    });
  }

  if (/\b(api_key|token|secret|password|credential|\.env)\b|~\/\.ssh|~\/\.aws/i.test(lower)) {
    risks.push({
      level: "medium",
      title: "涉及环境变量或敏感路径",
      detail: "文档中提及环境变量、Token 或配置目录，请注意最小权限原则",
      evidence: "env / credentials",
    });
  }

  return risks;
}

export async function fetchSkillsShDetail(source: string, skillId: string, installs = 0): Promise<SkillDetailPayload> {
  if (!source || !skillId || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(source)) {
    throw new Error("Invalid Skills.sh source or skillId");
  }
  const cacheKey = `skillsh:${source}:${skillId}`;
  const cached = getCachedSkillDetail(cacheKey);
  if (cached) return cached;

  const candidates = [
    `https://cdn.jsdelivr.net/gh/${source}@main/skills/${skillId}/SKILL.md`,
    `https://cdn.jsdelivr.net/gh/${source}@main/${skillId}/SKILL.md`,
    `https://raw.githubusercontent.com/${source}/main/skills/${skillId}/SKILL.md`,
    `https://raw.githubusercontent.com/${source}/main/${skillId}/SKILL.md`,
    `https://cdn.jsdelivr.net/gh/${source}@master/skills/${skillId}/SKILL.md`,
    `https://raw.githubusercontent.com/${source}/master/skills/${skillId}/SKILL.md`,
    `https://raw.githubusercontent.com/${source}/master/${skillId}/SKILL.md`,
    `https://cdn.jsdelivr.net/gh/${source}@main/SKILL.md`,
    `https://raw.githubusercontent.com/${source}/main/SKILL.md`,
  ];

  const ac = new AbortController();
  const timeout = setTimeout(() => ac.abort(), 7000);
  let rawMd = "";
  try {
    rawMd = await Promise.any(
      candidates.map(async (url) => {
        const r = await fetch(url, { signal: ac.signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const text = await r.text();
        if (text.trim().length <= 10) throw new Error("Empty SKILL.md");
        ac.abort();
        return text;
      }),
    );
  } catch {
    rawMd = "";
  } finally {
    clearTimeout(timeout);
  }
  if (!rawMd) {
    throw new Error(`未能在 GitHub 仓库 ${source} 找到 ${skillId}/SKILL.md`);
  }

  const { frontmatter, body } = parseSkillFrontmatter(rawMd);
  const localRisks = analyzeSkillStaticRisks(rawMd, ["SKILL.md"]);
  const author = source.split("/")[0] || source;

  const payload: SkillDetailPayload = {
    sourceKind: "skillsh",
    slug: skillId,
    displayName: frontmatter.name || skillId,
    summary: frontmatter.description || `来自 ${source} 的社区技能`,
    version: "main",
    author,
    sourceLabel: "Skills.sh",
    sourceUrl: `https://github.com/${source}`,
    repoSource: source,
    category: "社区技能",
    tags: [author, "skills.sh"],
    stats: {
      downloads: installs,
      installs,
      stars: 0,
      fileCount: 1,
    },
    skillMd: body || rawMd,
    frontmatter,
    files: [{ path: "SKILL.md", size: Buffer.byteLength(rawMd, "utf8") }],
    changelog: [],
    security: {
      status: localRisks.some((r) => r.level === "high") ? "suspicious" : "clean",
      dimensions: [],
      localRisks,
    },
  };
  return setCachedSkillDetail(cacheKey, payload);
}

export function buildLocalSkillDetail(
  name: string,
  description: string,
  scope: string,
  source: string | undefined,
  filePath: string,
): SkillDetailPayload {
  const dir = path.dirname(filePath);
  let rawMd = "";
  try {
    rawMd = fs.readFileSync(filePath, "utf8");
  } catch {
    rawMd = "";
  }
  const files: SkillFileEntry[] = [];
  const walk = (cur: string, depth: number) => {
    if (depth > 16 || files.length >= 60) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.length >= 60) break;
      if (e.isSymbolicLink() || e.name === "node_modules" || e.name === ".git") continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile()) {
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          // ignore
        }
        files.push({ path: path.relative(dir, full).replace(/\\/g, "/"), size });
      }
    }
  };
  walk(dir, 0);

  const { frontmatter, body } = parseSkillFrontmatter(rawMd);
  const localRisks = analyzeSkillStaticRisks(rawMd, files.map((f) => f.path));

  let updatedAt: number | undefined;
  try {
    updatedAt = fs.statSync(filePath).mtimeMs;
  } catch {
    // ignore
  }

  return {
    sourceKind: "local",
    slug: name,
    displayName: frontmatter.name || name,
    summary: frontmatter.description || description || "",
    version: "已安装",
    author: source || (scope === "project" ? "当前项目" : "本机全局"),
    sourceLabel: scope === "project" ? "项目技能" : source ? `全局 (${source})` : "全局技能",
    category: scope === "project" ? "项目本地" : "本机全局",
    tags: [scope, ...(source ? [source] : [])],
    updatedAt,
    stats: {
      downloads: 0,
      installs: 1,
      stars: 0,
      fileCount: files.length || 1,
    },
    skillMd: body || rawMd,
    frontmatter,
    files: files.length > 0 ? files : [{ path: "SKILL.md", size: Buffer.byteLength(rawMd, "utf8") }],
    changelog: [],
    security: {
      status: localRisks.some((r) => r.level === "high") ? "suspicious" : "clean",
      dimensions: [],
      localRisks,
    },
    localFilePath: filePath,
    localScope: scope,
  };
}
