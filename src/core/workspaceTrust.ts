import fs from "node:fs";
import os from "node:os";
import path from "node:path";

interface TrustedWorkspacesFile {
  trusted: string[];
}

export interface WorkspaceTrustOptions {
  filePath?: string;
  /** Force trust checks even when running under Vitest (used by security tests). */
  enforceInTests?: boolean;
}

function getDefaultTrustFile(): string {
  return path.join(os.homedir(), ".dancoder", "trusted-workspaces.json");
}

function normalizeWorkspaceKey(dirPath: string): string {
  let resolved = path.resolve(dirPath);
  try {
    if (fs.existsSync(resolved)) {
      resolved = fs.realpathSync(resolved);
    }
  } catch {
    // keep lexical path if realpath fails
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function seedFromExistingWorkspaceRegistry(): string[] {
  try {
    const regFile = path.join(os.homedir(), ".dancoder", "workspaces.json");
    if (!fs.existsSync(regFile)) return [];
    const raw = JSON.parse(fs.readFileSync(regFile, "utf8")) as { workspaces?: Array<{ path?: string }> };
    if (!Array.isArray(raw.workspaces)) return [];
    return raw.workspaces
      .map((w) => (typeof w?.path === "string" && w.path.trim() ? path.resolve(w.path.trim()) : ""))
      .filter((p) => p.length > 0 && fs.existsSync(p));
  } catch {
    return [];
  }
}

function readTrustedList(filePath: string, isDefault: boolean): string[] {
  if (!fs.existsSync(filePath)) {
    if (!isDefault) return [];
    const seeded = seedFromExistingWorkspaceRegistry();
    if (seeded.length > 0) {
      writeTrustedList(filePath, seeded);
    }
    return seeded;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<TrustedWorkspacesFile>;
    return Array.isArray(raw.trusted)
      ? raw.trusted.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function writeTrustedList(filePath: string, trusted: string[]): void {
  try {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const dedup = new Map<string, string>();
    for (const p of trusted) {
      const abs = path.resolve(p);
      dedup.set(normalizeWorkspaceKey(abs), abs);
    }
    const payload: TrustedWorkspacesFile = { trusted: [...dedup.values()] };
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  } catch {
    // ignore persistence errors on read-only home dirs
  }
}

export function listTrustedWorkspaces(filePath?: string): string[] {
  const target = filePath ?? getDefaultTrustFile();
  return readTrustedList(target, !filePath);
}

export function isWorkspaceTrusted(workspaceRoot: string, options: WorkspaceTrustOptions = {}): boolean {
  if (process.env.DANCODER_TRUST_ALL_WORKSPACES === "1") return true;
  const inTest = Boolean(process.env.VITEST);
  if (inTest && !options.enforceInTests && process.env.DANCODER_ENFORCE_WORKSPACE_TRUST !== "1") {
    return true;
  }
  const target = options.filePath ?? getDefaultTrustFile();
  const key = normalizeWorkspaceKey(workspaceRoot);
  const trusted = readTrustedList(target, !options.filePath);
  return trusted.some((entry) => normalizeWorkspaceKey(entry) === key);
}

export function trustWorkspace(workspaceRoot: string, filePath?: string): string[] {
  const target = filePath ?? getDefaultTrustFile();
  const abs = path.resolve(workspaceRoot);
  const list = readTrustedList(target, !filePath);
  list.push(abs);
  writeTrustedList(target, list);
  return readTrustedList(target, false);
}

export function untrustWorkspace(workspaceRoot: string, filePath?: string): string[] {
  const target = filePath ?? getDefaultTrustFile();
  const key = normalizeWorkspaceKey(workspaceRoot);
  const list = readTrustedList(target, !filePath).filter((entry) => normalizeWorkspaceKey(entry) !== key);
  writeTrustedList(target, list);
  return readTrustedList(target, false);
}
