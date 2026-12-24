import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  analyzeSkillStaticRisks,
  buildLocalSkillDetail,
  fetchSkillsShDetail,
  getCachedSkillDetail,
  parseSkillFrontmatter,
  setCachedSkillDetail,
  type ClawHubSkillCard,
  type ClawHubSortMode,
  type SkillChangelogEntry,
  type SkillDetailPayload,
  type SkillFileEntry,
  type SkillFrontmatter,
  type SkillRiskItem,
  type SkillSecurityDimension,
  type SkillSecurityReport,
} from "./skillMarketplaceAnalysis.js";

export {
  analyzeSkillStaticRisks,
  buildLocalSkillDetail,
  fetchSkillsShDetail,
  parseSkillFrontmatter,
  type ClawHubSkillCard,
  type ClawHubSortMode,
  type SkillChangelogEntry,
  type SkillDetailPayload,
  type SkillFileEntry,
  type SkillFrontmatter,
  type SkillRiskItem,
  type SkillSecurityDimension,
  type SkillSecurityReport,
};

const CLAWHUB_BASE = "https://clawhub.ai/api/v1";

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
  const cached = getCachedSkillDetail(initialCacheKey);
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
  const cachedResolved = getCachedSkillDetail(cacheKey);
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
    category: meta.skill?.topics?.[0] || "智能体增强",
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
  return setCachedSkillDetail(cacheKey, payload);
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

  const filesToDownload = detail.files
    .filter((f) => f.path && !f.path.includes("..") && !path.isAbsolute(f.path) && (f.size ?? 0) <= 262_144)
    .slice(0, 40);

  if (!filesToDownload.some((f) => f.path.toLowerCase() === "skill.md")) {
    filesToDownload.unshift({ path: "SKILL.md", size: 0 });
  }

  let installed = 0;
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

  const skillMdPath = path.join(targetDir, "SKILL.md");
  if (!fs.existsSync(skillMdPath) && detail.skillMd) {
    fs.writeFileSync(skillMdPath, detail.skillMd, "utf8");
    installed++;
  }

  return { name: safeName, dir: targetDir, filesInstalled: installed };
}
