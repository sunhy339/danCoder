import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createWorkflowWorktree,
  enrichAgentNodeResult,
  extractNodeContractResult,
  inspectWorktreeDiff,
  mergeWorktreeBranch,
  parseContractResultObject,
  prepareAgentExecutionCwd,
  removeWorkflowWorktree,
  validateWorkflowDag,
} from "../src/workflow/index.js";

function initTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-wt-test-"));
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@dancoder.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "DanCoder Test"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "app.txt"), "hello\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" });
  return dir;
}

describe("Workflow Git Worktree Isolation & Hydra Result Contract", () => {
  it("creates isolated worktree, inspects live diff, merges winning branch, and cleans up", () => {
    const repo = initTempGitRepo();
    const wt = createWorkflowWorktree(repo, "run_001", "agent_codex");
    expect(wt).not.toBeNull();
    expect(fs.existsSync(wt!.worktreePath)).toBe(true);
    expect(wt!.branch).toBe("dancoder-wf/run_001-agent_codex");

    // Simulate agent modifying code inside its isolated worktree
    fs.writeFileSync(path.join(wt!.worktreePath, "app.txt"), "hello\nworld from codex\n", "utf8");
    expect(createWorkflowWorktree(repo, "run_001", "agent_codex")).toEqual(wt);
    const snap = inspectWorktreeDiff(wt!.worktreePath);
    expect(snap.branch).toBe("dancoder-wf/run_001-agent_codex");
    expect(snap.changedFiles.some((f) => f.path === "app.txt")).toBe(true);
    expect(snap.diffText).toContain("+world from codex");

    // Main repo remains untouched before merge
    expect(fs.readFileSync(path.join(repo, "app.txt"), "utf8")).toBe("hello\n");

    // Merge winning branch back to main repo
    const merged = mergeWorktreeBranch(repo, wt!.worktreePath, wt!.branch);
    expect(merged.ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, "app.txt"), "utf8")).toContain("world from codex");

    // Clean up temporary worktree
    const cleaned = removeWorkflowWorktree(repo, wt!.worktreePath, wt!.branch);
    expect(cleaned.ok).toBe(true);
    expect(fs.existsSync(wt!.worktreePath)).toBe(false);
  });

  it("refuses to run isolated nodes in a shared non-Git folder", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-no-git-'));
    try {
      const node = { id: 'a', name: 'a', agent: 'codex', promptTemplate: 'test', isolateWorktree: true };
      expect(() => prepareAgentExecutionCwd(dir, dir, 'test', node)).toThrow(/隔离/);
      expect(prepareAgentExecutionCwd(dir, dir, 'test', { ...node, isolateWorktree: false }).effectiveCwd).toBe(dir);
    } finally { fs.rmdirSync(dir); }
  });

  it('accepts only direct condition sources and valid branch labels', () => {
    const gate = { id: 'gate', kind: 'condition' as const, name: 'gate', agent: 'codex', promptTemplate: 'test' };
    const task = { ...gate, kind: 'agent' as const, id: 'task' };
    const check = (source: string, dependsOn: string[], label = 'false') => validateWorkflowDag([
      gate, task, { ...task, id: 'next', dependsOn, dependsOnBranches: { [source]: label as 'false' } },
    ]).ok;
    expect(check('gate', ['gate'])).toBe(true);
    expect(check('missing', ['gate'])).toBe(false);
    expect(check('gate', ['task'])).toBe(false);
    expect(check('task', ['task'])).toBe(false);
    expect(check('gate', ['gate'], 'invalid')).toBe(false);
  });

  it("parses Hydra-style structured result.json and fenced JSON blocks with stuck_reason", () => {
    const direct = parseContractResultObject({
      outcome: "stuck",
      stuck_reason: "needs_credentials",
      summary: "Missing API key for staging DB",
    });
    expect(direct?.outcome).toBe("stuck");
    expect(direct?.stuckReason).toBe("needs_credentials");

    const fromMarkdown = extractNodeContractResult(
      'Done implementing auth.\n```json\n{"outcome":"completed","summary":"All tests green"}\n```',
    );
    expect(fromMarkdown?.outcome).toBe("completed");
    expect(fromMarkdown?.summary).toBe("All tests green");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-contract-"));
    fs.writeFileSync(
      path.join(dir, "result.json"),
      JSON.stringify({ outcome: "stuck", stuck_reason: "needs_clarification", summary: "Which OAuth flow?" }),
      "utf8",
    );
    const fromDisk = extractNodeContractResult("prose output", dir);
    expect(fromDisk?.outcome).toBe("stuck");
    expect(fromDisk?.stuckReason).toBe("needs_clarification");
  });

  it("prepareAgentExecutionCwd & enrichAgentNodeResult wire worktree and contract end-to-end", () => {
    const repo = initTempGitRepo();
    const logs: string[] = [];
    const prepared = prepareAgentExecutionCwd(
      repo,
      repo,
      "run_e2e",
      {
        id: "coder_1",
        name: "Coder",
        agent: "codex",
        promptTemplate: "implement feature",
        isolateWorktree: true,
        permissionMode: "workspace-write",
      },
      (msg) => logs.push(msg),
    );
    expect(prepared.worktreePath).toBeTruthy();
    expect(prepared.worktreeBranch).toBe("dancoder-wf/run_e2e-coder_1");
    expect(logs.some((m) => m.includes("Worktree"))).toBe(true);

    const enriched = enrichAgentNodeResult(
      {
        nodeId: "coder_1",
        name: "Coder",
        agent: "codex",
        status: "done",
        output: 'Paused.\n```json\n{"outcome":"stuck","stuck_reason":"needs_context"}\n```',
        outputs: { text: "Paused." },
        durationMs: 120,
      },
      prepared,
    );
    expect(enriched.worktreePath).toBe(prepared.worktreePath);
    expect(enriched.worktreeBranch).toBe("dancoder-wf/run_e2e-coder_1");
    expect(enriched.contractOutcome).toBe("stuck");
    expect(enriched.stuckReason).toBe("needs_context");
    expect(enriched.outputs?.worktree_branch).toBe("dancoder-wf/run_e2e-coder_1");
    expect(enriched.outputs?.stuck_reason).toBe("needs_context");

    removeWorkflowWorktree(repo, prepared.worktreePath!, prepared.worktreeBranch);
  });
});
