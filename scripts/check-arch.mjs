#!/usr/bin/env node
// Reusable Config-Driven Architecture & Commit Guardrails (`npm run check:arch`)
//
// Reads rules from `scripts/arch.config.json` and legacy file ceilings from
// `scripts/arch-baseline.json`, making this script drop-in reusable across projects.
//
// Modes:
//   node scripts/check-arch.mjs                  Full repo architecture check
//   node scripts/check-arch.mjs --staged         Also verify git staged files (for pre-commit)
//   node scripts/check-arch.mjs --update-baseline Ratchet legacy file ceilings downward

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CONFIG_FILE = path.join(__dirname, "arch.config.json");
const BASELINE_FILE = path.join(__dirname, "arch-baseline.json");
const UPDATE_BASELINE = process.argv.includes("--update-baseline");
const CHECK_STAGED = process.argv.includes("--staged");

const config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
const NEW_FILE_MAX_LINES = Number(config.newFileMaxLines) || 600;
const SCAN_ROOTS = Array.isArray(config.scanRoots) ? config.scanRoots : [];
const LAYER_RULES = Array.isArray(config.layerRules) ? config.layerRules : [];
const FORBIDDEN_PATTERNS = Array.isArray(config.forbiddenPatterns) ? config.forbiddenPatterns : [];
const FORBIDDEN_STAGED_PATTERNS = (config.forbiddenStagedPaths || []).map((p) => new RegExp(p));

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext)) && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

const files = SCAN_ROOTS.flatMap((r) => walkFiles(path.join(ROOT, r.dir), r.exts));

const legacyCeilings = fs.existsSync(BASELINE_FILE)
  ? JSON.parse(fs.readFileSync(BASELINE_FILE, "utf8"))
  : {};

const nextBaseline = {};
const errors = [];
let totalLines = 0;

for (const full of files) {
  const rel = path.relative(ROOT, full).replace(/\\/g, "/");
  const isTest = rel.includes("__tests__/") || rel.endsWith(".test.ts") || rel.endsWith(".test.tsx");
  const content = fs.readFileSync(full, "utf8");
  const lines = content.split(/\r?\n/).length;
  totalLines += lines;

  if (!isTest) {
    if (lines > NEW_FILE_MAX_LINES) {
      nextBaseline[rel] = lines;
    }
    if (!UPDATE_BASELINE) {
      const ceiling = legacyCeilings[rel] ?? NEW_FILE_MAX_LINES;
      if (lines > ceiling) {
        errors.push(
          `[FILE-SIZE] ${rel}: ${lines} lines exceeds limit ${ceiling}${
            legacyCeilings[rel]
              ? " (legacy ceiling — split instead of growing)"
              : ` (new file max ${NEW_FILE_MAX_LINES})`
          }`,
        );
      }
    }
  }

  // Layer DAG boundary rules (check all relative imports in file)
  if (!isTest) {
    for (const rule of LAYER_RULES) {
      if (!rel.startsWith(rule.fromPrefix)) continue;
      const forbidSet = new Set(rule.forbidTargets || []);
      const importMatches = content.matchAll(/from\s+["'](\.[^"']+)["']/g);
      for (const m of importMatches) {
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
        const parts = resolved.split("/");
        if (parts[0] === "src" && parts.length >= 2 && forbidSet.has(parts[1])) {
          errors.push(
            `[LAYER-BOUNDARY] ${rel}: layer "${rule.fromPrefix}" cannot import "${resolved}" (forbidden target "${parts[1]}")`,
          );
        }
      }
    }
  }

  // Configurable forbidden code patterns (e.g., UX consistency)
  if (!isTest) {
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.includePrefix && !rel.startsWith(pat.includePrefix)) continue;
      if (pat.includeExt && !rel.endsWith(pat.includeExt)) continue;
      const rx = new RegExp(pat.regex);
      if (rx.test(content)) {
        errors.push(`[${pat.id}] ${rel}: ${pat.message}`);
      }
    }
  }
}

// Optional staged-file hygiene check (used by .githooks/pre-commit)
if (CHECK_STAGED && !UPDATE_BASELINE) {
  try {
    const out = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    const staged = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const f of staged) {
      for (const rx of FORBIDDEN_STAGED_PATTERNS) {
        if (rx.test(f)) {
          errors.push(`[STAGED-HYGIENE] ${f}: blocked by forbidden staged path rule (${rx})`);
          break;
        }
      }
    }
  } catch {
    // ignore if not inside a git worktree
  }
}

if (UPDATE_BASELINE) {
  const sorted = Object.fromEntries(
    Object.entries(nextBaseline).sort((a, b) => b[1] - a[1]),
  );
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(sorted, null, 2) + "\n", "utf8");
  console.log(`Updated ${path.relative(ROOT, BASELINE_FILE)} with ${Object.keys(sorted).length} legacy files.`);
  process.exit(0);
}

const legacyCount = Object.keys(legacyCeilings).length;
console.log(
  `Architecture check scanned ${files.length} files (${totalLines} lines, ${legacyCount} legacy files tracked).`,
);

if (errors.length > 0) {
  console.error(`\nArchitecture violations (${errors.length}):`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}

console.log("✓ All architecture guardrails passed.");
