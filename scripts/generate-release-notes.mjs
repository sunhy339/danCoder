#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const tagArg = args[0] || process.env.RELEASE_TAG || "";
const outPath = args[1] || path.join("release", "RELEASE_NOTES.md");

function runGit(gitArgs) {
  try {
    return execFileSync("git", gitArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    return "";
  }
}

const pkgVersion = JSON.parse(fs.readFileSync("package.json", "utf8")).version || "0.0.0";
const currentTag = tagArg.trim() || `v${pkgVersion}`;

// 1. Prefer curated Chinese release notes if present under release-notes/<tag>.md
const curatedPath = path.join("release-notes", `${currentTag}.md`);
let body = "";
if (fs.existsSync(curatedPath)) {
  body = fs.readFileSync(curatedPath, "utf8").trim();
} else {
  // 2. Fallback: auto-generate categorized Markdown from git commits since previous tag
  const allTags = runGit(["tag", "--sort=-v:refname", "v*"])
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean);
  const prevTag = allTags.find((t) => t !== currentTag) || "";
  const range = prevTag ? `${prevTag}..HEAD` : "HEAD";
  const rawLog = runGit(["log", range, "--no-merges", "--pretty=format:%h\t%s"]);

  const groups = {
    feat: [],
    fix: [],
    refactor: [],
    other: [],
  };

  for (const line of rawLog.split(/\r?\n/).filter(Boolean)) {
    const [hash, subject = ""] = line.split("\t");
    if (/^feat(\(|:)/i.test(subject)) groups.feat.push(`- ${subject} (\`${hash}\`)`);
    else if (/^fix(\(|:)/i.test(subject)) groups.fix.push(`- ${subject} (\`${hash}\`)`);
    else if (/^refactor(\(|:)/i.test(subject)) groups.refactor.push(`- ${subject} (\`${hash}\`)`);
    else groups.other.push(`- ${subject} (\`${hash}\`)`);
  }

  const sections = [`# DanCoder ${currentTag} 发行说明`, ""];
  if (groups.feat.length > 0) sections.push("## ✨ 新功能", ...groups.feat, "");
  if (groups.fix.length > 0) sections.push("## 🐛 问题修复", ...groups.fix, "");
  if (groups.refactor.length > 0) sections.push("## ♻️ 架构与性能优化", ...groups.refactor, "");
  if (groups.other.length > 0) sections.push("## 🧪 测试与工程", ...groups.other, "");
  if (prevTag) {
    sections.push(`**完整变更对比**：\`${prevTag}...${currentTag}\``);
  }
  body = sections.join("\n").trim();
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${body}\n`, "utf8");
console.log(`Generated release notes for ${currentTag} -> ${outPath} (${body.length} chars)`);
