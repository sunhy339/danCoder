import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { LLMProvider, StreamChunk } from "../../contracts/types.js";
import { SkillLoader } from "../skillLoader.js";
import {
  SelfEvolver,
  analyzeRecentTrajectories,
  normalizeErrorSignature,
  scrubSensitiveText,
  validateSkillMarkdown,
} from "../selfEvolver.js";

describe("SelfEvolver (lightweight controlled RSI)", () => {
  it("scrubs secrets, normalizes error signatures, and validates SKILL.md frontmatter", () => {
    expect(scrubSensitiveText("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef")).toContain("Bearer ***");
    expect(scrubSensitiveText("api_key=sk-1234567890abcdefghij")).not.toContain("sk-1234567890");
    expect(normalizeErrorSignature("read_file", 'Path escape blocked: "C:\\Users\\x\\SKILL.md"')).toContain(
      "read_file: Path escape blocked",
    );

    expect(validateSkillMarkdown("no frontmatter").ok).toBe(false);
    expect(
      validateSkillMarkdown("---\nname: demo-skill\ndescription: Helps verify builds cleanly.\n---\n\nAlways run npm test before finishing.").ok,
    ).toBe(true);
  });

  it("clusters recurring tool errors from session.jsonl and runs full evolve -> apply -> rollback lifecycle", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-evolve-"));
    const sessionsDir = path.join(tmp, ".dancoder", "sessions");
    const sess1Dir = path.join(sessionsDir, "2026-12-08T01-00-00_aaa111");
    fs.mkdirSync(sess1Dir, { recursive: true });

    const records = [
      { role: "user", content: "帮我运行本地脚本" },
      { role: "assistant", content: "", toolCalls: [{ id: "tc1", name: "run_shell", arguments: {} }] },
      { role: "tool", toolCallId: "tc1", name: "run_shell", isError: true, content: "SyntaxError: invalid character U+FEFF at line 1\nEXIT_CODE: 1" },
      { role: "assistant", content: "", toolCalls: [{ id: "tc2", name: "run_shell", arguments: {} }] },
      { role: "tool", toolCallId: "tc2", name: "run_shell", isError: true, content: "SyntaxError: invalid character U+FEFF at line 4\nEXIT_CODE: 1" },
      { role: "user", content: "这里不对，怎么老是报编码错误" },
    ];
    fs.writeFileSync(
      path.join(sess1Dir, "session.jsonl"),
      records.map((r) => JSON.stringify(r)).join("\n") + "\n",
      "utf8",
    );

    const audit = analyzeRecentTrajectories(sessionsDir, 5, 1);
    expect(audit.scannedSessions).toBe(1);
    expect(audit.totalToolCalls).toBe(2);
    expect(audit.totalToolErrors).toBe(2);
    expect(audit.failureClusters[0].count).toBe(2);
    expect(audit.userCorrections.length).toBe(1);

    const skillLoader = new SkillLoader(tmp);
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(): AsyncIterable<StreamChunk> {
        yield {
          type: "text_delta",
          delta: JSON.stringify({
            summary: "发现 Windows PowerShell UTF-8 BOM 导致 Python 管道报错，建议沉淀检查清单。",
            skillProposals: [
              {
                slug: "win-utf8-check",
                title: "Windows UTF-8 管道检查",
                action: "create",
                rationale: "避免 PowerShell 管道向 Python 写入 BOM。",
                skillMarkdown:
                  "---\nname: win-utf8-check\ndescription: Verify BOM-less UTF-8 encoding when piping scripts on Windows.\n---\n\nAlways ensure UTF-8 without BOM when passing inline scripts to Python on Windows.",
              },
            ],
            harnessIssues: [
              {
                title: "PowerShell 管道编码带 BOM",
                severity: "high",
                evidence: "run_shell 连续 2 次报 U+FEFF",
                suggestedFix: "使用 UTF8Encoding($false)",
              },
            ],
            pruneSuggestions: [],
          }),
        };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const evolver = new SelfEvolver(tmp);
    const report = await evolver.runEvolutionCycle({
      workspaceRoot: tmp,
      sessionsDir,
      skillLoader,
      provider: mockProvider,
      model: "mock",
    });

    expect(report.skillProposals.length).toBe(1);
    expect(report.harnessIssues.length).toBe(1);
    expect(evolver.listReports(5).length).toBe(1);

    // Apply proposal -> validates, writes SKILL.md, reloads SkillLoader
    const applyRes = evolver.applySkillProposal(report.id, "win-utf8-check", skillLoader);
    expect(applyRes.ok).toBe(true);
    expect(applyRes.path && fs.existsSync(applyRes.path)).toBe(true);
    expect(skillLoader.listSkills().some((s) => s.name === "win-utf8-check")).toBe(true);

    // Rollback -> removes newly created skill cleanly
    const rbRes = evolver.rollbackSkill("win-utf8-check", skillLoader);
    expect(rbRes.ok).toBe(true);
    expect(applyRes.path && fs.existsSync(applyRes.path)).toBe(false);
    expect(skillLoader.listSkills().some((s) => s.name === "win-utf8-check")).toBe(false);
  });
});
