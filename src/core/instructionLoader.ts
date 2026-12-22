import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MAX_RULE_CHARS = 8_000;
const MAX_IMPORT_DEPTH = 3;
const IMPORT_LINE_RE = /^@([^\s]+)$/;

function isPathInsideBase(baseDir: string, candidate: string): boolean {
  const normBase = process.platform === "win32" ? path.resolve(baseDir).toLowerCase() : path.resolve(baseDir);
  const normCand = process.platform === "win32" ? path.resolve(candidate).toLowerCase() : path.resolve(candidate);
  const rel = path.relative(normBase, normCand);
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Expands Claude-Code-standard `@path/to/file.md` import directives inside an instruction file.
 * Enforces strict root containment, cycle detection, and bounded depth/size.
 */
export function expandInstructionImports(
  rawText: string,
  sourceFile: string,
  allowedBaseDir: string,
  visited = new Set<string>(),
  depth = 0,
): string {
  const canonicalSelf = path.resolve(sourceFile).toLowerCase();
  visited.add(canonicalSelf);
  if (depth >= MAX_IMPORT_DEPTH) return rawText;

  const baseDir = path.dirname(path.resolve(sourceFile));
  const outLines: string[] = [];

  for (const line of rawText.split(/\r?\n/)) {
    const m = IMPORT_LINE_RE.exec(line.trim());
    if (!m) {
      outLines.push(line);
      continue;
    }
    const rawRef = m[1]!.replace(/^["']|["']$/g, "");
    if (!rawRef || rawRef.startsWith("http://") || rawRef.startsWith("https://")) {
      outLines.push(line);
      continue;
    }
    const targetPath = rawRef.startsWith("~/")
      ? path.resolve(os.homedir(), rawRef.slice(2))
      : path.resolve(baseDir, rawRef);
    const allowed =
      isPathInsideBase(allowedBaseDir, targetPath) ||
      isPathInsideBase(os.homedir(), targetPath);
    const targetKey = targetPath.toLowerCase();
    if (!allowed || visited.has(targetKey) || !fs.existsSync(targetPath)) {
      outLines.push(line);
      continue;
    }
    try {
      const stat = fs.statSync(targetPath);
      if (!stat.isFile() || stat.size > 64 * 1024) {
        outLines.push(line);
        continue;
      }
      const imported = fs.readFileSync(targetPath, "utf8").trim();
      if (!imported) continue;
      const expanded = expandInstructionImports(imported, targetPath, allowedBaseDir, visited, depth + 1);
      outLines.push(`<!-- imported: ${rawRef} -->\n${expanded}`);
    } catch {
      outLines.push(line);
    }
  }
  return outLines.join("\n");
}

/**
 * Discovers user-level global instructions (`~/.dancoder/DANCODER.md`, `~/.claude/CLAUDE.md`,
 * `~/.codex/AGENTS.md`) and project-level rules (`DANCODER.md`, `AGENTS.md`, `CLAUDE.md`,
 * `.dancoder/RULES.md`), expanding `@file` imports cleanly with deduplication.
 */
export function loadInstructionSections(workspaceRoot: string, homeDir = os.homedir()): string[] {
  const sections: string[] = [];
  const seenFiles = new Set<string>();

  const userCandidates: Array<{ label: string; full: string; base: string }> = [
    { label: "~/.dancoder/DANCODER.md", full: path.join(homeDir, ".dancoder", "DANCODER.md"), base: homeDir },
    { label: "~/.claude/CLAUDE.md", full: path.join(homeDir, ".claude", "CLAUDE.md"), base: homeDir },
    { label: "~/.codex/AGENTS.md", full: path.join(homeDir, ".codex", "AGENTS.md"), base: homeDir },
  ];

  for (const item of userCandidates) {
    if (!fs.existsSync(item.full)) continue;
    const key = path.resolve(item.full).toLowerCase();
    if (seenFiles.has(key)) continue;
    seenFiles.add(key);
    try {
      const raw = fs.readFileSync(item.full, "utf8").trim();
      if (!raw) continue;
      const expanded = expandInstructionImports(raw, item.full, item.base, new Set(seenFiles));
      sections.push(`Global User Rules (${item.label}):\n${expanded.slice(0, MAX_RULE_CHARS)}`);
    } catch {
      // ignore unreadable user rule file
    }
  }

  const projectFiles = ["DANCODER.md", "AGENTS.md", "CLAUDE.md", ".dancoder/RULES.md"];
  for (const rel of projectFiles) {
    const full = path.join(workspaceRoot, rel);
    if (!fs.existsSync(full)) continue;
    const key = path.resolve(full).toLowerCase();
    if (seenFiles.has(key)) continue;
    seenFiles.add(key);
    try {
      const raw = fs.readFileSync(full, "utf8").trim();
      if (!raw) continue;
      const expanded = expandInstructionImports(raw, full, workspaceRoot, new Set(seenFiles));
      sections.push(`Project Rules (${rel}):\n${expanded.slice(0, MAX_RULE_CHARS)}`);
    } catch {
      // ignore unreadable project rule file
    }
  }

  return sections;
}
