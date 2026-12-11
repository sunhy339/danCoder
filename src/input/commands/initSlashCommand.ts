/**
 * Workspace Init Slash Command Handler (`/init ...`).
 *
 * Scans workspace packages, toolchains, docs, and recent git history to build
 * the expanded prompt for generating/updating `DANCODER.md`.
 */

import fs from "node:fs";
import path from "node:path";
import type { SandboxBackend } from "../../contracts/types.js";

export async function executeInitSlashCommand(
  workspaceRoot: string,
  sandbox: SandboxBackend,
  arg: string,
): Promise<{ output: string; expandedPrompt: string }> {
  const ws = workspaceRoot;
  const entries = fs.existsSync(ws)
    ? fs
        .readdirSync(ws, { withFileTypes: true })
        .filter((e) => !e.name.startsWith(".") && e.name !== "node_modules" && e.name !== "dist")
        .slice(0, 35)
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    : [];

  const pkgSummaries: string[] = [];
  const scanPkg = (relPkg: string) => {
    const p = path.join(ws, relPkg);
    if (!fs.existsSync(p)) return;
    try {
      const pkg = JSON.parse(fs.readFileSync(p, "utf8")) as {
        name?: string;
        scripts?: Record<string, string>;
      };
      const scripts = Object.entries(pkg.scripts ?? {})
        .slice(0, 12)
        .map(([k, v]) => `${k}="${v}"`)
        .join(", ");
      pkgSummaries.push(`${relPkg} (${pkg.name ?? "?"}): ${scripts || "no scripts"}`);
    } catch {
      // ignore
    }
  };
  scanPkg("package.json");
  for (const sub of ["web", "frontend", "client", "server", "api", "app"]) {
    scanPkg(path.join(sub, "package.json"));
  }
  const packagesDir = path.join(ws, "packages");
  if (fs.existsSync(packagesDir)) {
    for (const ent of fs.readdirSync(packagesDir, { withFileTypes: true }).slice(0, 8)) {
      if (ent.isDirectory()) scanPkg(path.join("packages", ent.name, "package.json"));
    }
  }

  const toolchains = [
    "tsconfig.json",
    "vitest.config.ts",
    "jest.config.js",
    "eslint.config.js",
    ".eslintrc.json",
    ".prettierrc",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "Makefile",
  ].filter((f) => fs.existsSync(path.join(ws, f)));

  const existingDocs = ["DANCODER.md", "AGENTS.md", "CLAUDE.md"].filter((f) =>
    fs.existsSync(path.join(ws, f)),
  );

  let recentCommits = "";
  try {
    const g = await sandbox.exec("git log -n 5 --oneline", { cwd: ws, timeoutMs: 5000 });
    if (g.exitCode === 0) recentCommits = g.stdout.trim();
  } catch {
    // ignore non-git
  }

  const scanHint = [
    `工作区目录：${ws}`,
    `顶层结构：${entries.join(", ") || "(空目录)"}`,
    pkgSummaries.length > 0
      ? `检测到的包与脚本：\n${pkgSummaries.map((s) => `  - ${s}`).join("\n")}`
      : "未检测到 package.json",
    toolchains.length > 0 ? `工具链配置：${toolchains.join(", ")}` : "",
    existingDocs.length > 0 ? `已有说明文件：${existingDocs.join(", ")}` : "尚无项目说明文件",
    recentCommits ? `最近提交风格：\n${recentCommits}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    output: `已深度扫描工作区（含子包、工具链与提交规范），正在生成/更新 \`DANCODER.md\`...`,
    expandedPrompt: [
      "请为当前项目生成（或增量更新）一份精炼、高信息密度的 `DANCODER.md`（放在工作区根目录），供后续 Coding Agent 快速上手。",
      "必须包含：1) 项目概述与核心架构目录（含子包职责）；2) 准确的构建、运行、测试、Lint 命令；3) 关键代码规范、工具链约束、提交风格与禁止踩坑点。",
      arg ? `用户补充要求：${arg}` : "",
      `已自动扫描到的环境事实：\n${scanHint}`,
      "请先抽查核心配置文件确认事实，再写入 `DANCODER.md`。",
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
