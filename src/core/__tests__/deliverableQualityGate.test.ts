import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDeliverableQualityReminder,
  inspectDocumentDeliverables,
  isTrackedDocumentDeliverablePath,
} from "../deliverableQualityGate.js";
import { buildAdaptedBasePrompt } from "../promptAdapter.js";
import { BUILTIN_AGENT_ROLES } from "../../extensions/agentRoleStore.js";

function mkTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("General-Purpose Deliverable Quality Gate & Cross-Domain Prompting", () => {
  it("skips routine single-file README edits in code tasks but activates on substantive PRD/research packages", () => {
    const ws = mkTmp("dc-docgate-skip-");
    try {
      fs.writeFileSync(path.join(ws, "README.md"), "# Small Library\nUsage: `npm test`.\n", "utf8");
      const routine = inspectDocumentDeliverables({
        workspaceRoot: ws,
        modifiedDocPaths: ["README.md"],
        userGoal: "Fix the bug in parser.ts and update README",
        usedWebResearch: false,
      });
      expect(routine.applicable).toBe(false);
      expect(routine.passed).toBe(true);
      expect(isTrackedDocumentDeliverablePath("docs/PRD.md")).toBe(true);
      expect(isTrackedDocumentDeliverablePath("dist/README.md")).toBe(false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("flags bare README, shallow outline PRD, missing web research placeholders, and broken code fences", () => {
    const ws = mkTmp("dc-docgate-fail-");
    try {
      fs.mkdirSync(path.join(ws, "docs"), { recursive: true });
      fs.writeFileSync(path.join(ws, "README.md"), "# 方案包\n- docs/PRD.md\n- docs/竞品对比矩阵.md\n", "utf8");
      fs.writeFileSync(
        path.join(ws, "docs", "PRD.md"),
        "# PRD\n## 1. 概述\n这是一个产品。\n## 2. 功能\n- 预约\n- 随访\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(ws, "docs", "竞品对比矩阵.md"),
        "# 竞品\n| 维度 | 传统诊所软件 | 通用 CRM |\n| --- | --- | --- |\n| 预约 | 基础 | 无 |\n```mermaid\nflowchart TD\n",
        "utf8",
      );

      const audit = inspectDocumentDeliverables({
        workspaceRoot: ws,
        modifiedDocPaths: ["README.md", "docs/PRD.md", "docs/竞品对比矩阵.md"],
        userGoal: "请输出完整的产品需求文档（PRD）与竞品对比矩阵方案包",
        usedWebResearch: false,
      });

      expect(audit.applicable).toBe(true);
      expect(audit.passed).toBe(false);
      const codes = new Set(audit.issues.map((i) => i.code));
      expect(codes.has("bare_readme")).toBe(true);
      expect(codes.has("shallow_deliverable")).toBe(true);
      expect(codes.has("missing_research")).toBe(true);
      expect(codes.has("broken_fence")).toBe(true);

      const reminder = buildDeliverableQualityReminder(audit);
      expect(reminder).toContain("Deliverable Quality Gate");
      expect(reminder).toContain("web_search");
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("passes a deep, web-researched, executive-ready document package cleanly", () => {
    const ws = mkTmp("dc-docgate-pass-");
    try {
      fs.mkdirSync(path.join(ws, "docs"), { recursive: true });
      const execReadme = Array.from({ length: 36 }, (_, i) =>
        i === 0
          ? "# ClinicFlow 产品评审方案包"
          : `第 ${i} 行：包含一页纸执行摘要、核心商业 ROI 测算假设、竞品差异化摘要与立项评审决策清单内容详述。`,
      ).join("\n");
      fs.writeFileSync(path.join(ws, "README.md"), execReadme, "utf8");

      const tableRows = Array.from({ length: 14 }, (_, i) => `| R${i + 1} | 业务规则 ${i + 1} | 异常处理与兜底降级策略 | 字段校验 |`).join("\n");
      const deepPrd = [
        "# 完整产品需求文档（PRD）",
        "## 1. 背景、商业 ROI 测算与量化指标",
        "详述单店月度爽约损失测算公式与 90 天试点验收门槛。".repeat(45),
        "## 2. 核心业务规则、字段规格与异常兜底矩阵",
        "| 编号 | 规则 | 异常/兜底 | 字段 |",
        "| --- | --- | --- | --- |",
        tableRows,
        "## 3. 边界条件与合规审计",
        "覆盖跨店医生排班冲突、夜间高风险自动外呼兜底、权限矩阵与数据留存合规细节。".repeat(45),
      ].join("\n");
      fs.writeFileSync(path.join(ws, "docs", "PRD.md"), deepPrd, "utf8");
      fs.writeFileSync(
        path.join(ws, "docs", "竞品对比矩阵.md"),
        "# 竞品对比\n参考领健 e看牙 (https://example.com) 与 NexHealth 2025 公开资料。\n",
        "utf8",
      );

      const audit = inspectDocumentDeliverables({
        workspaceRoot: ws,
        modifiedDocPaths: ["README.md", "docs/PRD.md", "docs/竞品对比矩阵.md"],
        userGoal: "产出完整 PRD 与竞品对比矩阵方案包",
        usedWebResearch: true,
      });

      expect(audit.applicable).toBe(true);
      expect(audit.passed).toBe(true);
      expect(audit.issues).toEqual([]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("exposes web_search/web_fetch in built-in read-only roles and removes coder-only prompt bias", () => {
    const prompt = buildAdaptedBasePrompt({ model: "gpt-6.2-sol" });
    expect(prompt).toContain("General-Purpose Work Agent");
    expect(prompt).toContain("web_search and web_fetch are directly available");
    expect(prompt).toContain("NEVER Truncate Saved Deliverables");

    for (const id of ["explore", "plan", "verification", "code-reviewer"]) {
      const role = BUILTIN_AGENT_ROLES.find((r) => r.id === id);
      expect(role?.tools, `Expected ${id} role to include web_search`).toContain("web_search");
      expect(role?.tools, `Expected ${id} role to include web_fetch`).toContain("web_fetch");
    }
  });
});
