#!/usr/bin/env node
// DanCoder Architecture & Engineering Guardrails Check (`npm run check:arch`)
//
// Enforces:
// 1. File size guardrail: new files must be <= 600 lines; legacy large files cannot grow beyond `scripts/arch-baseline.json`.
// 2. Layer boundary: `src/core/` must never import `src/desktop/`, `src/ui/`, or `src/input/`.
// 3. UX consistency: zero native `<select>` tags in web TSX files (must use unified `Dropdown`).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const BASELINE_FILE = path.join(__dirname, "arch-baseline.json");
const UPDATE_BASELINE = process.argv.includes("--update-baseline");

const NEW_FILE_MAX_LINES = 600;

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

const files = [
  ...walkFiles(path.join(ROOT, "src"), [".ts", ".tsx"]),
  ...walkFiles(path.join(ROOT, "web", "src"), [".ts", ".tsx"]),
  ...walkFiles(path.join(ROOT, "electron"), [".cjs", ".mjs", ".js"]),
];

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
            legacyCeilings[rel] ? " (legacy ceiling — split instead of growing)" : " (new file max 600)"
          }`,
        );
      }
    }
  }

  // Layer boundary: src/core/ must never depend on desktop/ui/input
  if (rel.startsWith("src/core/") && !isTest) {
    const badImport = content.match(/from\s+["']\.\.\/(desktop|ui|input)\//);
    if (badImport) {
      errors.push(`[LAYER-BOUNDARY] ${rel}: core module cannot import from "../${badImport[1]}/"`);
    }
  }

  // UX consistency: zero native <select> in web/src/**/*.tsx
  if (rel.startsWith("web/src/") && rel.endsWith(".tsx") && !isTest) {
    if (/<select\b/.test(content)) {
      errors.push(`[UX-DROPDOWN] ${rel}: native <select> found; use unified <Dropdown> component instead`);
    }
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
console.log(`Architecture check scanned ${files.length} files (${totalLines} lines, ${legacyCount} legacy files tracked).`);

if (errors.length > 0) {
  console.error(`\nArchitecture violations (${errors.length}):`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}

console.log("✓ All architecture guardrails passed.");
