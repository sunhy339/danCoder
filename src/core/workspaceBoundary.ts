import fs from "node:fs";
import path from "node:path";

const PROJECT_MANIFEST_FILES = new Set([
  ".git",
  "package.json",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "pyproject.toml",
  "requirements.txt",
  "setup.py",
  "go.mod",
  "Cargo.toml",
  "composer.json",
  "Gemfile",
  "CMakeLists.txt",
  "Makefile",
  "deno.json",
  "deno.jsonc",
  "pubspec.yaml",
]);

const IGNORED_DIRS = new Set([
  ".git",
  ".dancoder",
  ".arch",
  ".vscode",
  ".idea",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "release",
  "__pycache__",
  ".venv",
  "venv",
]);

const NESTED_PROJECT_LAYERS = ["backend", "frontend", "server", "client", "web", "app", "api"];

function hasManifestDirectly(dirPath: string): boolean {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const ent of entries) {
    if (PROJECT_MANIFEST_FILES.has(ent.name)) return true;
    if (ent.isFile() && (ent.name.endsWith(".sln") || ent.name.endsWith(".csproj"))) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether `dirPath` itself is a Git repository root (or inside a Git repo).
 */
export function isGitRepository(dirPath: string): boolean {
  let cur = path.resolve(dirPath);
  for (let depth = 0; depth < 8; depth++) {
    try {
      if (fs.existsSync(path.join(cur, ".git"))) return true;
    } catch {
      return false;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

/**
 * Checks whether a child directory looks like an independent software project
 * (has a manifest/.git directly, or inside common monorepo layers like backend/ or frontend/).
 */
export function isStandaloneProjectDir(dirPath: string): boolean {
  if (hasManifestDirectly(dirPath)) return true;
  for (const layer of NESTED_PROJECT_LAYERS) {
    const nested = path.join(dirPath, layer);
    try {
      if (fs.statSync(nested).isDirectory() && hasManifestDirectly(nested)) {
        return true;
      }
    } catch {
      // ignore missing nested layer
    }
  }
  return false;
}

export interface WorkspaceLayoutInfo {
  isGitRepo: boolean;
  isContainer: boolean;
  subprojects: string[];
}

/**
 * Classifies `workspaceRoot` as either a normal project workspace or a multi-project
 * container directory (root has no project manifest / .git, while one or more direct
 * child folders are independent projects).
 */
export function detectWorkspaceLayout(workspaceRoot: string): WorkspaceLayoutInfo {
  const isGitRepo = isGitRepository(workspaceRoot);
  if (isGitRepo || hasManifestDirectly(workspaceRoot)) {
    return { isGitRepo, isContainer: false, subprojects: [] };
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(workspaceRoot, { withFileTypes: true });
  } catch {
    return { isGitRepo: false, isContainer: false, subprojects: [] };
  }

  const subprojects: string[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (ent.name.startsWith(".") || IGNORED_DIRS.has(ent.name)) continue;
    const childPath = path.join(workspaceRoot, ent.name);
    if (isStandaloneProjectDir(childPath)) {
      subprojects.push(ent.name);
    }
  }
  subprojects.sort((a, b) => a.localeCompare(b));

  return {
    isGitRepo: false,
    isContainer: subprojects.length > 0,
    subprojects,
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function textMentionsSubproject(text: string, subproject: string): boolean {
  if (!text || !subproject) return false;
  const escaped = escapeRegExp(subproject);
  // Match as standalone token, path segment, or surrounded by CJK/punctuation/whitespace
  const re = new RegExp(`(?:^|[^a-zA-Z0-9_])${escaped}(?=$|[^a-zA-Z0-9_])`, "i");
  return re.test(text);
}

export interface SubprojectWriteGuardResult {
  guarded: boolean;
  subproject?: string;
  reason?: string;
}

/**
 * Hard boundary check for file-mutating tools:
 * When the workspace is a multi-project container directory and the model attempts to
 * write/edit/delete inside an existing independent subproject that the user never
 * mentioned in the conversation, require explicit confirmation (or block in bypass mode).
 */
export function checkUnmentionedSubprojectWrite(
  workspaceRoot: string,
  targetPath: string,
  userMessages: readonly string[],
  approvedSubprojects?: ReadonlySet<string>,
): SubprojectWriteGuardResult {
  const layout = detectWorkspaceLayout(workspaceRoot);
  if (!layout.isContainer) {
    return { guarded: false };
  }

  const absRoot = path.resolve(workspaceRoot);
  const absTarget = path.resolve(absRoot, targetPath);
  const rel = path.relative(absRoot, absTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { guarded: false };
  }

  const firstSeg = rel.split(/[\\/]/)[0];
  if (!firstSeg) return { guarded: false };

  const matchedSub = layout.subprojects.find((s) => s.toLowerCase() === firstSeg.toLowerCase());
  if (!matchedSub) {
    return { guarded: false };
  }

  if (approvedSubprojects && approvedSubprojects.has(matchedSub.toLowerCase())) {
    return { guarded: false };
  }

  for (const msg of userMessages) {
    if (textMentionsSubproject(msg, matchedSub)) {
      return { guarded: false };
    }
  }

  return {
    guarded: true,
    subproject: matchedSub,
    reason: `当前工作区是包含独立子项目的容器目录，但本会话中你从未提及已有项目 "${matchedSub}/"。是否允许修改 "${matchedSub}/" 内的文件？如果是新建独立项目，请拒绝并要求在新的子目录中创建。`,
  };
}
