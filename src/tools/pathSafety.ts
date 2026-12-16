import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Checks whether `candidatePath` is lexically inside `rootDir` (case-insensitive on win32).
 */
export function isInsideRoot(rootDir: string, candidatePath: string): boolean {
  const normRoot = process.platform === "win32" ? path.resolve(rootDir).toLowerCase() : path.resolve(rootDir);
  const normCand = process.platform === "win32" ? path.resolve(candidatePath).toLowerCase() : path.resolve(candidatePath);
  const rel = path.relative(normRoot, normCand);
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

function canonicalizeRoot(dir: string): string {
  const abs = path.resolve(dir);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * Canonicalizes an existing path via `fs.realpathSync`, or resolves dangling symlinks
 * and walks up to the nearest existing ancestor directory for non-existent write targets.
 * Blocks symlink and Windows NTFS junction escapes out of the root directory.
 */
function canonicalizeTargetPath(absPath: string, depth = 0): string {
  if (depth > 32) {
    throw new Error(`Path escape blocked: too many symlink indirections for "${absPath}".`);
  }
  try {
    return fs.realpathSync(absPath);
  } catch {
    try {
      const lstat = fs.lstatSync(absPath);
      if (lstat.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(absPath);
        const resolvedTarget = path.resolve(path.dirname(absPath), linkTarget);
        return canonicalizeTargetPath(resolvedTarget, depth + 1);
      }
    } catch {
      // Target does not exist; walk up to nearest existing ancestor below
    }
    const trailing: string[] = [];
    let cur = absPath;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return absPath;
      trailing.unshift(path.basename(cur));
      cur = parent;
      try {
        const realAncestor = fs.realpathSync(cur);
        return path.join(realAncestor, ...trailing);
      } catch {
        try {
          const lstat = fs.lstatSync(cur);
          if (lstat.isSymbolicLink()) {
            const linkTarget = fs.readlinkSync(cur);
            const resolvedAncestor = path.resolve(path.dirname(cur), linkTarget);
            const canonicalAncestor = canonicalizeTargetPath(resolvedAncestor, depth + 1);
            return path.join(canonicalAncestor, ...trailing);
          }
        } catch {
          // continue walking up
        }
      }
    }
  }
}

/**
 * Resolves a path strictly inside workspaceRoot, blocking lexical traversal,
 * symlink escapes, and Windows NTFS junction escapes.
 */
export function resolveSafePath(workspaceRoot: string, targetPath: string): string {
  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(root, targetPath);
  if (!isInsideRoot(root, resolved)) {
    throw new Error(`Path escape blocked: "${targetPath}" resolves outside workspace root.`);
  }
  const canonicalRoot = canonicalizeRoot(root);
  const canonicalTarget = canonicalizeTargetPath(resolved);
  if (!isInsideRoot(canonicalRoot, canonicalTarget)) {
    throw new Error(`Path escape blocked: "${targetPath}" resolves outside workspace root.`);
  }
  return resolved;
}

/**
 * Trusted read-only roots outside workspaceRoot that `read_file` may inspect
 * (installed global skill references and persisted DanCoder session transcripts).
 */
export function getTrustedReadOnlyRoots(): string[] {
  const home = os.homedir();
  return [
    path.resolve(home, ".agents", "skills"),
    path.resolve(home, ".dancoder", "skills"),
    path.resolve(home, ".claude", "skills"),
    path.resolve(home, ".dancoder", "projects"),
  ];
}

/**
 * Resolves a read-only file path inside `workspaceRoot` OR inside trusted read-only roots
 * (such as installed global skill `references/` directories), canonicalizing symlinks/junctions.
 * Write/edit/delete tools must still use strict `resolveSafePath`.
 */
export function resolveSafeReadPath(
  workspaceRoot: string,
  targetPath: string,
  extraReadOnlyRoots: string[] = getTrustedReadOnlyRoots(),
): string {
  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(root, targetPath);
  const canonicalRoot = canonicalizeRoot(root);
  const canonicalCandidate = canonicalizeTargetPath(resolved);
  if (isInsideRoot(root, resolved) && isInsideRoot(canonicalRoot, canonicalCandidate)) {
    return resolved;
  }
  for (const allowed of extraReadOnlyRoots) {
    const allowedRoot = path.resolve(allowed);
    if (!fs.existsSync(allowedRoot)) continue;
    const canonicalAllowed = canonicalizeRoot(allowedRoot);
    if (isInsideRoot(allowedRoot, resolved) && isInsideRoot(canonicalAllowed, canonicalCandidate)) {
      return resolved;
    }
  }
  throw new Error(`Path escape blocked: "${targetPath}" resolves outside workspace root.`);
}
