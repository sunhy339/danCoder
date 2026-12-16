import fs from "node:fs";
import os from "node:os";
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

const CLAWHUB_BASE = "https://clawhub.ai/api/v1";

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

  // 1. Executable scripts or shell command invocation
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

  // 2. Lifecycle hooks
  if (/^\s*hooks\s*:/m.test(skillMd) || /PreToolUse|PostToolUse|UserPromptSubmit|Stop/i.test(skillMd)) {
    risks.push({
      level: "high",
      title: "注册生命周期 Hook",
      detail: "声明了 Agent 生命周期钩子，可能在对话或工具调用前后自动触发脚本",
      evidence: "frontmatter hooks",
    });
  }

  // 3. File writes
  if (/\b(write|edit|mkdir|rm\s+-|overwrite|创建或修改|写入文件|touch\s+)\b/i.test(skillMd)) {
    risks.push({
      level: "medium",
      title: "写入或修改本地文件",
      detail: "指令包含创建、编辑或覆盖工作区文件的操作",
      evidence: "Write / Edit 文件操作",
    });
  }

  // 4. Network / External URLs / curl
  if (/\b(curl\s+|wget\s+|fetch\(|http:\/\/|https:\/\/.*api|upload|webhook)\b/i.test(lower)) {
    risks.push({
      level: "medium",
      title: "网络请求或外部接口交互",
      detail: "指令或脚本涉及外部 HTTP/API 调用，请确认目标域名可信",
      evidence: "HTTP / curl / API",
    });
  }

  // 5. Env vars / Credentials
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

export type ClawHubSortMode = "downloads" | "updated" | "stars";

export async function browseClawHubSkills(
  query: string,
  limit = 24,
  options?: { cursor?: string; sort?: ClawHubSortMode },
): Promise<{ skills: ClawHubSkillCard[]; nextCursor?: string }> {
  const q = query.trim();
  if (q) {
    const r = await fetch(`${CLAWHUB_BASE}/search?q=${encodeURIComponent(q)}&limit=${limit}`, {
      signal: AbortSignal.timeout(9000),
    });
    if (!r.ok) throw new Error(`ClawHub search HTTP ${r.status}`);
    const data = (await r.json()) as {
      results?: Array<{
        displayName?: string;
        downloads?: number;
        featured?: boolean;
        categories?: string[];
        install?: { reference?: string };
        metrics?: { bookmarks?: number; rolling60DayInstalls?: number; updatedAt?: number };
        native?: {
          ownerHandle?: string;
          owner?: { displayName?: string; handle?: string; image?: string };
          skill?: {
            slug?: string;
            displayName?: string;
            summary?: string;
            stats?: { downloads?: number; installs?: number; stars?: number };
            updatedAt?: number;
            tags?: { latest?: string };
          };
          latestVersion?: { version?: string; license?: string };
        };
      }>;
    };
    const cards: ClawHubSkillCard[] = [];
    for (const item of data.results ?? []) {
      const slug =
        item.native?.skill?.slug ||
        (item.install?.reference ? item.install.reference.split("/").pop() : "") ||
        "";
      if (!slug) continue;
      cards.push({
        slug,
        displayName: item.displayName || item.native?.skill?.displayName || slug,
        summary: item.native?.skill?.summary || "",
        ownerHandle: item.native?.ownerHandle || item.native?.owner?.handle || "",
        ownerName: item.native?.owner?.displayName || item.native?.ownerHandle || "ClawHub",
        ownerAvatar: item.native?.owner?.image,
        downloads: item.downloads ?? item.native?.skill?.stats?.downloads ?? 0,
        installs: item.native?.skill?.stats?.installs ?? item.metrics?.rolling60DayInstalls ?? 0,
        stars: item.native?.skill?.stats?.stars ?? item.metrics?.bookmarks ?? 0,
        version: item.native?.latestVersion?.version || item.native?.skill?.tags?.latest || "",
        license: item.native?.latestVersion?.license,
        updatedAt: item.native?.skill?.updatedAt ?? item.metrics?.updatedAt ?? 0,
        categories: item.categories ?? [],
        featured: Boolean(item.featured),
      });
    }
    return { skills: cards };
  }

  const sort: ClawHubSortMode =
    options?.sort === "updated" || options?.sort === "stars" ? options.sort : "downloads";
  const cursorParam = options?.cursor?.trim() ? `&cursor=${encodeURIComponent(options.cursor.trim())}` : "";
  const r = await fetch(`${CLAWHUB_BASE}/skills?limit=${limit}&sort=${sort}${cursorParam}`, {
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error(`ClawHub list HTTP ${r.status}`);
  const data = (await r.json()) as {
    nextCursor?: string | null;
    items?: Array<{
      ownerHandle?: string;
      slug: string;
      displayName?: string;
      summary?: string;
      categories?: string[];
      tags?: { latest?: string };
      stats?: { downloads?: number; installs?: number; stars?: number };
      updatedAt?: number;
      latestVersion?: { version?: string; license?: string };
    }>;
  };
  const skills = (data.items ?? []).map((it) => ({
    slug: it.slug,
    displayName: it.displayName || it.slug,
    summary: it.summary || "",
    ownerHandle: it.ownerHandle || "",
    ownerName: it.ownerHandle || "ClawHub",
    downloads: it.stats?.downloads ?? 0,
    installs: it.stats?.installs ?? 0,
    stars: it.stats?.stars ?? 0,
    version: it.latestVersion?.version || it.tags?.latest || "",
    license: it.latestVersion?.license,
    updatedAt: it.updatedAt ?? 0,
    categories: it.categories ?? [],
    featured: false,
  }));
  return {
    skills,
    nextCursor: typeof data.nextCursor === "string" && data.nextCursor ? data.nextCursor : undefined,
  };
}

export async function searchClawHubSkills(query: string, limit = 24): Promise<ClawHubSkillCard[]> {
  const res = await browseClawHubSkills(query, limit);
  return res.skills;
}

const DETAIL_CACHE_TTL_MS = 10 * 60 * 1000;
const detailCache = new Map<string, { expiresAt: number; payload: SkillDetailPayload }>();

function getCachedDetail(key: string): SkillDetailPayload | null {
  const hit = detailCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    detailCache.delete(key);
    return null;
  }
  return hit.payload;
}

function setCachedDetail(key: string, payload: SkillDetailPayload): SkillDetailPayload {
  detailCache.set(key, { expiresAt: Date.now() + DETAIL_CACHE_TTL_MS, payload });
  return payload;
}

function appendOwnerParam(url: string, owner?: string): string {
  const clean = (owner ?? "").trim().replace(/^@+/, "");
  if (!clean) return url;
  return `${url}${url.includes("?") ? "&" : "?"}owner=${encodeURIComponent(clean)}`;
}

async function resolveAmbiguousOwnerFrom409(res: Response): Promise<string | null> {
  if (res.status !== 409) return null;
  try {
    const body = (await res.json()) as { matches?: Array<{ ownerHandle?: string }> };
    const first = body.matches?.find((m) => m.ownerHandle)?.ownerHandle;
    return first ? first.trim() : null;
  } catch {
    return null;
  }
}

export async function fetchClawHubSkillDetail(slug: string, owner?: string): Promise<SkillDetailPayload> {
  const safeSlug = slug.trim();
  if (!safeSlug || !/^[a-zA-Z0-9._-]+$/.test(safeSlug)) {
    throw new Error("Invalid ClawHub skill slug");
  }
  let resolvedOwner = (owner ?? "").trim().replace(/^@+/, "");
  const initialCacheKey = `clawhub:${resolvedOwner}:${safeSlug}`;
  const cached = getCachedDetail(initialCacheKey);
  if (cached) return cached;

  let metaRes = await fetch(appendOwnerParam(`${CLAWHUB_BASE}/skills/${encodeURIComponent(safeSlug)}`, resolvedOwner), {
    signal: AbortSignal.timeout(9000),
  });
  if (metaRes.status === 409 && !resolvedOwner) {
    const fallbackOwner = await resolveAmbiguousOwnerFrom409(metaRes);
    if (fallbackOwner) {
      resolvedOwner = fallbackOwner;
      metaRes = await fetch(
        appendOwnerParam(`${CLAWHUB_BASE}/skills/${encodeURIComponent(safeSlug)}`, resolvedOwner),
        { signal: AbortSignal.timeout(9000) },
      );
    }
  }
  if (!metaRes.ok) throw new Error(`ClawHub skill not found (${metaRes.status})`);

  const cacheKey = `clawhub:${resolvedOwner}:${safeSlug}`;
  const cachedResolved = getCachedDetail(cacheKey);
  if (cachedResolved) return cachedResolved;

  const [versionsRes, skillMdRes] = await Promise.all([
    fetch(
      appendOwnerParam(`${CLAWHUB_BASE}/skills/${encodeURIComponent(safeSlug)}/versions?limit=20`, resolvedOwner),
      { signal: AbortSignal.timeout(9000) },
    ).catch(() => null),
    fetch(
      appendOwnerParam(`${CLAWHUB_BASE}/skills/${encodeURIComponent(safeSlug)}/file?path=SKILL.md`, resolvedOwner),
      { signal: AbortSignal.timeout(9000) },
    ).catch(() => null),
  ]);
  const meta = (await metaRes.json()) as {
    skill?: {
      slug?: string;
      displayName?: string;
      summary?: string;
      description?: string;
      topics?: string[];
      tags?: Record<string, string>;
      stats?: { downloads?: number; installs?: number; stars?: number; versions?: number };
      updatedAt?: number;
    };
    owner?: { handle?: string; displayName?: string };
    latestVersion?: { version?: string; createdAt?: number; changelog?: string; license?: string };
    moderation?: { isSuspicious?: boolean; isMalwareBlocked?: boolean; verdict?: string; summary?: string };
  };

  const version = meta.latestVersion?.version || meta.skill?.tags?.latest || "latest";
  interface ClawHubVersionDetailResponse {
    version?: {
      files?: SkillFileEntry[];
      security?: {
        status?: string;
        scanners?: {
          skillspector?: {
            status?: string;
            score?: number;
            severity?: string;
            recommendation?: string;
            issueCount?: number;
          };
          llm?: {
            status?: string;
            summary?: string;
            guidance?: string;
            dimensions?: SkillSecurityDimension[];
          };
        };
      };
    };
  }
  let versionDetail: ClawHubVersionDetailResponse | null = null;

  if (version && version !== "latest") {
    try {
      const vr = await fetch(
        appendOwnerParam(
          `${CLAWHUB_BASE}/skills/${encodeURIComponent(safeSlug)}/versions/${encodeURIComponent(version)}`,
          resolvedOwner || meta.owner?.handle,
        ),
        { signal: AbortSignal.timeout(9000) },
      );
      if (vr.ok) versionDetail = (await vr.json()) as ClawHubVersionDetailResponse;
    } catch {
      // optional
    }
  }

  let changelog: SkillChangelogEntry[] = [];
  if (versionsRes && versionsRes.ok) {
    try {
      const vj = (await versionsRes.json()) as { items?: SkillChangelogEntry[] };
      changelog = (vj.items ?? []).map((x) => ({
        version: x.version,
        createdAt: x.createdAt,
        changelog: x.changelog || "",
      }));
    } catch {
      // ignore
    }
  }

  let skillMd = "";
  if (skillMdRes && skillMdRes.ok) {
    skillMd = await skillMdRes.text();
  } else if (meta.skill?.description) {
    skillMd = meta.skill.description;
  }

  const files: SkillFileEntry[] = versionDetail?.version?.files ?? [];
  const { frontmatter, body } = parseSkillFrontmatter(skillMd);
  const localRisks = analyzeSkillStaticRisks(skillMd, files.map((f) => f.path));

  const sec = versionDetail?.version?.security;
  const llm = sec?.scanners?.llm;
  const sp = sec?.scanners?.skillspector;
  let secStatus: SkillSecurityReport["status"] = "clean";
  if (meta.moderation?.isMalwareBlocked || sp?.severity === "CRITICAL" || sec?.status === "malicious") {
    secStatus = "high_risk";
  } else if (
    meta.moderation?.isSuspicious ||
    sec?.status === "suspicious" ||
    llm?.status === "suspicious" ||
    localRisks.some((r) => r.level === "high")
  ) {
    secStatus = "suspicious";
  }

  const ownerHandle = meta.owner?.handle || "";
  const sourceUrl = ownerHandle
    ? `https://clawhub.ai/${ownerHandle}/${safeSlug}`
    : `https://clawhub.ai/skills/${safeSlug}`;

  const payload: SkillDetailPayload = {
    sourceKind: "clawhub",
    slug: safeSlug,
    displayName: meta.skill?.displayName || safeSlug,
    summary: meta.skill?.summary || frontmatter.description || "",
    version: version.startsWith("v") ? version : `v${version}`,
    author: meta.owner?.displayName || ownerHandle || "ClawHub",
    authorHandle: ownerHandle,
    sourceLabel: "ClawHub",
    sourceUrl,
    license: meta.latestVersion?.license || "MIT",
    category: (meta.skill?.topics?.[0] || "智能体增强"),
    tags: (meta.skill?.topics ?? []).slice(0, 6),
    updatedAt: meta.skill?.updatedAt || meta.latestVersion?.createdAt,
    stats: {
      downloads: meta.skill?.stats?.downloads ?? 0,
      installs: meta.skill?.stats?.installs ?? 0,
      stars: meta.skill?.stats?.stars ?? 0,
      fileCount: files.length || 1,
    },
    skillMd: body || skillMd,
    frontmatter,
    files: files.length > 0 ? files : [{ path: "SKILL.md", size: Buffer.byteLength(skillMd, "utf8") }],
    changelog,
    security: {
      status: secStatus,
      summary: llm?.summary || meta.moderation?.summary,
      guidance: llm?.guidance,
      score: sp?.score,
      severity: sp?.severity,
      recommendation: sp?.recommendation,
      issueCount: sp?.issueCount,
      dimensions: llm?.dimensions ?? [],
      localRisks,
    },
  };
  return setCachedDetail(cacheKey, payload);
}

export async function fetchClawHubSkillFile(slug: string, relPath: string, owner?: string): Promise<string> {
  const safeSlug = slug.trim();
  const cleanPath = relPath.replace(/^\/+/, "");
  if (!safeSlug || !cleanPath || cleanPath.includes("..")) {
    throw new Error("Invalid slug or file path");
  }
  const baseFileUrl = `${CLAWHUB_BASE}/skills/${encodeURIComponent(safeSlug)}/file?path=${encodeURIComponent(cleanPath)}`;
  let r = await fetch(appendOwnerParam(baseFileUrl, owner), { signal: AbortSignal.timeout(9000) });
  if (r.status === 409 && !owner) {
    const fallbackOwner = await resolveAmbiguousOwnerFrom409(r);
    if (fallbackOwner) {
      r = await fetch(appendOwnerParam(baseFileUrl, fallbackOwner), { signal: AbortSignal.timeout(9000) });
    }
  }
  if (!r.ok) throw new Error(`File fetch failed (${r.status})`);
  return (await r.text()).slice(0, 120_000);
}

/**
 * Installs a full multi-file ClawHub skill bundle into project or global ~/.dancoder/skills/<slug>.
 */
export async function installClawHubSkillBundle(
  slug: string,
  workspaceRoot: string,
  scope: "project" | "user",
  owner?: string,
): Promise<{ name: string; dir: string; filesInstalled: number }> {
  const detail = await fetchClawHubSkillDetail(slug, owner);
  const resolvedOwner = detail.authorHandle || owner;
  const safeName = slug.replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase();
  const targetDir =
    scope === "project"
      ? path.join(workspaceRoot, ".dancoder", "skills", safeName)
      : path.join(os.homedir(), ".dancoder", "skills", safeName);

  fs.mkdirSync(targetDir, { recursive: true });

  // Filter safe paths and reasonable file sizes (<= 256KB, max 40 files)
  const filesToDownload = detail.files
    .filter((f) => f.path && !f.path.includes("..") && !path.isAbsolute(f.path) && (f.size ?? 0) <= 262_144)
    .slice(0, 40);

  if (!filesToDownload.some((f) => f.path.toLowerCase() === "skill.md")) {
    filesToDownload.unshift({ path: "SKILL.md", size: 0 });
  }

  let installed = 0;
  // Concurrency 5 to keep installation snappy and polite
  for (let i = 0; i < filesToDownload.length; i += 5) {
    const batch = filesToDownload.slice(i, i + 5);
    await Promise.all(
      batch.map(async (f) => {
        try {
          const content = await fetchClawHubSkillFile(slug, f.path, resolvedOwner);
          const abs = path.resolve(targetDir, f.path);
          if (abs !== targetDir && !abs.startsWith(targetDir + path.sep)) return;
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, content, "utf8");
          installed++;
        } catch {
          // skip individual unreachable auxiliary files
        }
      }),
    );
  }

  // Ensure SKILL.md exists even if individual fetch failed
  const skillMdPath = path.join(targetDir, "SKILL.md");
  if (!fs.existsSync(skillMdPath) && detail.skillMd) {
    fs.writeFileSync(skillMdPath, detail.skillMd, "utf8");
    installed++;
  }

  return { name: safeName, dir: targetDir, filesInstalled: installed };
}

export async function fetchSkillsShDetail(source: string, skillId: string, installs = 0): Promise<SkillDetailPayload> {
  if (!source || !skillId || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(source)) {
    throw new Error("Invalid Skills.sh source or skillId");
  }
  const cacheKey = `skillsh:${source}:${skillId}`;
  const cached = getCachedDetail(cacheKey);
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
  return setCachedDetail(cacheKey, payload);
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
