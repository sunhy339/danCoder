import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { HookEngine } from "../../tools/hookEngine.js";
import { PermissionGate } from "../../tools/permissionGate.js";
import { createSandboxBackend } from "../../tools/sandbox.js";
import { SubagentRunner } from "../subagentRunner.js";
import { createSubagentWorktree, pruneStaleOrphanWorktrees } from "../subagentWorktree.js";

function initTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-wt-merge-"));
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "hello.txt"), "initial line\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

function makeRunner(repoDir: string, provider: LLMProvider): SubagentRunner {
  const config: DanCoderConfig = {
    workspaceRoot: repoDir,
    sessionsDir: path.join(repoDir, ".dancoder", "sessions"),
    apiKey: "test-key",
    baseUrl: "http://127.0.0.1:1/v1",
    model: "test-model",
    reasoningEffort: "none",
    maxContextTokens: 32_000,
    compactThresholdRatio: 0.85,
    permissionMode: "bypass",
    sandboxMode: "local",
    dockerImage: "node:20",
    maxStepsPerTurn: 10,
    maxConcurrentSubagents: 4,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16384,
    toolTimeoutMs: 5000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
  };
  const sessionDir = path.join(repoDir, ".dancoder", "test-session");
  fs.mkdirSync(sessionDir, { recursive: true });
  const bus = new AgentEventBus();
  const sandbox = createSandboxBackend(config);
  return new SubagentRunner({
    config,
    getProvider: () => provider,
    getSandbox: () => sandbox,
    hookEngine: new HookEngine(repoDir),
    parentPermissionGate: new PermissionGate("bypass", bus),
    parentEventBus: bus,
    getParentSessionDir: () => sessionDir,
  });
}

describe("SubagentRunner worktree diff, merge, conflict rollback, and follow-up", () => {
  it("computes worktree diff, auto-commits dirty files, merges cleanly into main branch, and cleans up", async () => {
    const repoDir = initTempGitRepo();
    let callIdx = 0;
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(_req: LLMRequestPayload): AsyncIterable<StreamChunk> {
        callIdx++;
        if (callIdx === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "call_w1",
            name: "write_file",
            argumentsDelta: JSON.stringify({ path: "feature.txt", content: "from subagent worktree\n" }),
          };
          yield { type: "done", finishReason: "stop" };
        } else {
          yield { type: "text_delta", delta: "Done creating feature.txt in worktree." };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const runner = makeRunner(repoDir, mockProvider);
    const delegateTool = runner.createTools().find((t) => t.name === "delegate_subagent")!;
    const res = await delegateTool.execute(
      { role: "general-purpose", task: "Create feature.txt", read_only: false, use_worktree: true },
      { workspaceRoot: repoDir, sessionId: "p1", sandbox: createSandboxBackend({ workspaceRoot: repoDir, sandboxMode: "local" } as DanCoderConfig) },
    );
    expect(res.isError).toBeFalsy();
    const subId = runner.listSummaries()[0]!.id;

    // Main workspace does NOT have feature.txt yet
    expect(fs.existsSync(path.join(repoDir, "feature.txt"))).toBe(false);

    // Inspect worktree diff
    const wtDiff = runner.getWorktreeDiff(subId);
    expect(wtDiff.available).toBe(true);
    expect(wtDiff.hasChanges).toBe(true);
    expect(wtDiff.changedFiles.some((f) => f.path === "feature.txt")).toBe(true);
    expect(wtDiff.diff).toContain("from subagent worktree");

    // Merge into main branch and cleanup
    const mergeRes = runner.mergeWorktree(subId, { cleanup: true });
    expect(mergeRes.ok).toBe(true);
    expect(mergeRes.mergedFiles).toContain("feature.txt");
    expect(mergeRes.cleaned).toBe(true);
    expect(fs.readFileSync(path.join(repoDir, "feature.txt"), "utf8").trim()).toBe("from subagent worktree");

    // Subsequent diff reflects merged state
    const afterDiff = runner.getWorktreeDiff(subId);
    expect(afterDiff.available).toBe(false);
    expect(afterDiff.merged).toBe(true);
  });

  it("aborts merge cleanly on conflict without leaving main workspace half-merged, and supports discardWorktree", async () => {
    const repoDir = initTempGitRepo();
    let callIdx = 0;
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(_req: LLMRequestPayload): AsyncIterable<StreamChunk> {
        callIdx++;
        if (callIdx === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "call_w2",
            name: "write_file",
            argumentsDelta: JSON.stringify({ path: "hello.txt", content: "subagent conflicting line\n" }),
          };
          yield { type: "done", finishReason: "stop" };
        } else {
          yield { type: "text_delta", delta: "Updated hello.txt" };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const runner = makeRunner(repoDir, mockProvider);
    const delegateTool = runner.createTools().find((t) => t.name === "delegate_subagent")!;
    await delegateTool.execute(
      { role: "general-purpose", task: "Modify hello.txt", read_only: false, use_worktree: true },
      { workspaceRoot: repoDir, sessionId: "p2", sandbox: createSandboxBackend({ workspaceRoot: repoDir, sandboxMode: "local" } as DanCoderConfig) },
    );
    const subId = runner.listSummaries()[0]!.id;

    // Create a conflicting commit on main branch
    fs.writeFileSync(path.join(repoDir, "hello.txt"), "main branch conflicting line\n", "utf8");
    execFileSync("git", ["add", "hello.txt"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "main edit"], { cwd: repoDir, stdio: "ignore" });

    const mergeRes = runner.mergeWorktree(subId, { cleanup: true });
    expect(mergeRes.ok).toBe(false);
    expect(mergeRes.conflicts).toContain("hello.txt");
    // Main workspace must remain clean and intact
    expect(fs.readFileSync(path.join(repoDir, "hello.txt"), "utf8").trim()).toBe("main branch conflicting line");
    const status = execFileSync("git", ["status", "--porcelain", "-uno"], { cwd: repoDir, encoding: "utf8" }).trim();
    expect(status).toBe("");

    // Discard worktree cleanly
    const discRes = runner.discardWorktree(subId);
    expect(discRes.ok).toBe(true);
    expect(runner.getWorktreeDiff(subId).available).toBe(false);
  });

  it("supports direct sendFollowUp reusing prior subagent context", async () => {
    const repoDir = initTempGitRepo();
    let turns = 0;
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(_req: LLMRequestPayload): AsyncIterable<StreamChunk> {
        turns++;
        yield { type: "text_delta", delta: turns === 1 ? "Initial answer" : "Follow-up answer" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const runner = makeRunner(repoDir, mockProvider);
    const delegateTool = runner.createTools().find((t) => t.name === "delegate_subagent")!;
    await delegateTool.execute(
      { role: "explorer", task: "Inspect repo", read_only: true },
      { workspaceRoot: repoDir, sessionId: "p3", sandbox: createSandboxBackend({ workspaceRoot: repoDir, sandboxMode: "local" } as DanCoderConfig) },
    );
    const subId = runner.listSummaries()[0]!.id;

    const follow = await runner.sendFollowUp(subId, "Now summarize in one line", { background: false });
    expect(follow.ok).toBe(true);
    expect(follow.output).toContain("Follow-up answer");
    const detail = runner.getDetail(subId)!;
    expect(detail.canFollowUp).toBe(true);
    expect(detail.messages.some((m) => m.role === "user" && m.content.includes("Now summarize in one line"))).toBe(true);
  });

  it("marks subagent branch merged and removes its worktree via markBranchMerged after external safe-apply", async () => {
    const repoDir = initTempGitRepo();
    let callIdx = 0;
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(_req: LLMRequestPayload): AsyncIterable<StreamChunk> {
        callIdx++;
        if (callIdx === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "call_w3",
            name: "write_file",
            argumentsDelta: JSON.stringify({ path: "ext.txt", content: "via safe-apply\n" }),
          };
          yield { type: "done", finishReason: "stop" };
        } else {
          yield { type: "text_delta", delta: "Done." };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const runner = makeRunner(repoDir, mockProvider);
    const delegateTool = runner.createTools().find((t) => t.name === "delegate_subagent")!;
    await delegateTool.execute(
      { role: "general-purpose", task: "Write ext.txt", read_only: false, use_worktree: true },
      { workspaceRoot: repoDir, sessionId: "p4", sandbox: createSandboxBackend({ workspaceRoot: repoDir, sandboxMode: "local" } as DanCoderConfig) },
    );
    const summary = runner.listSummaries()[0]!;
    expect(summary.branchName).toBeTruthy();

    const markRes = runner.markBranchMerged(summary.branchName!, true);
    expect(markRes.marked).toBe(1);
    expect(markRes.cleaned).toBe(1);
    expect(runner.getWorktreeDiff(summary.id).merged).toBe(true);
    expect(runner.getWorktreeDiff(summary.id).available).toBe(false);
  });

  it("allocates a unique worktree branch suffix on stale branch collision and trims irrelevant browser/web schemas on pure backend tasks", async () => {
    const repoDir = initTempGitRepo();
    // Simulate a stale branch left over from an earlier session with the exact same teammate name
    execFileSync("git", ["branch", "dancoder-sub-backend-dev"], { cwd: repoDir, stdio: "ignore", windowsHide: true });

    const seenToolSets: string[][] = [];
    const mockProvider: LLMProvider = {
      name: "mock-trim",
      async *stream(req: LLMRequestPayload): AsyncIterable<StreamChunk> {
        seenToolSets.push(req.tools.map((t) => t.name));
        yield { type: "text_delta", delta: "Implemented." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const runner = makeRunner(repoDir, mockProvider);
    const delegateTool = runner.createTools().find((t) => t.name === "delegate_subagent")!;
    const ctx = { workspaceRoot: repoDir, sessionId: "p5", sandbox: createSandboxBackend({ workspaceRoot: repoDir, sandboxMode: "local" } as DanCoderConfig) };

    const res1 = await delegateTool.execute(
      { name: "backend-dev", role: "general-purpose", task: "Add median(nums) to src/stats.js", read_only: false, use_worktree: true },
      ctx,
    );
    expect(res1.isError).toBeFalsy();
    const s1 = runner.listSummaries().find((s) => s.id === "backend-dev")!;
    expect(s1.branchName).toMatch(/^dancoder-sub-backend-dev-[a-f0-9]{4}$/);
    expect(seenToolSets[0]).not.toContain("web_browser_open");
    expect(seenToolSets[0]).not.toContain("web_smoke_check");
    expect(seenToolSets[0]).not.toContain("web_search");

    // UI/browser task DOES receive browser & smoke tools
    await delegateTool.execute(
      { name: "ui-dev", role: "general-purpose", task: "Fix button layout in frontend page and take screenshot", read_only: false },
      ctx,
    );
    expect(seenToolSets[1]).toContain("web_smoke_check");
    expect(seenToolSets[1]).toContain("web_browser_open");

    // Partial isolated worktree UI subagent does NOT receive browser tools (lead verifies after merge)
    await delegateTool.execute(
      { name: "ui-wt", role: "general-purpose", task: "Build frontend index.html page", read_only: false, use_worktree: true },
      ctx,
    );
    expect(seenToolSets[2]).not.toContain("web_browser_open");
    runner.cleanupWorktrees();
  });

  it("blocks worktree spawn on uncommitted contract files and excludes __pycache__/*.pyc on worktree auto-commit", async () => {
    const repoDir = initTempGitRepo();
    fs.writeFileSync(path.join(repoDir, "TASKPULSE_CONTRACT.md"), "# Contract\n", "utf8");

    const mockProvider: LLMProvider = {
      name: "mock-contract-guard",
      async *stream(): AsyncIterable<StreamChunk> {
        yield { type: "text_delta", delta: "Done." };
        yield { type: "done", finishReason: "stop" };
      },
    };
    const runner = makeRunner(repoDir, mockProvider);
    const delegateTool = runner.createTools().find((t) => t.name === "delegate_subagent")!;
    const ctx = { workspaceRoot: repoDir, sessionId: "p6", sandbox: createSandboxBackend({ workspaceRoot: repoDir, sandboxMode: "local" } as DanCoderConfig) };

    const blocked = await delegateTool.execute(
      { name: "core", role: "general-purpose", task: "Implement backend per TASKPULSE_CONTRACT.md", read_only: false, use_worktree: true },
      ctx,
    );
    expect(blocked.isError).toBe(true);
    expect(blocked.output).toContain("TASKPULSE_CONTRACT.md");

    // Commit contract, then worktree spawn succeeds and merge skips __pycache__/*.pyc
    execFileSync("git", ["add", "TASKPULSE_CONTRACT.md"], { cwd: repoDir, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["commit", "-m", "chore: commit contract"], { cwd: repoDir, stdio: "ignore", windowsHide: true });

    const ok = await delegateTool.execute(
      { name: "core", role: "general-purpose", task: "Implement backend per TASKPULSE_CONTRACT.md", read_only: false, use_worktree: true },
      ctx,
    );
    expect(ok.isError).toBeFalsy();
    const s = runner.listSummaries().find((x) => x.id === "core")!;
    const diffBefore = runner.getWorktreeDiff(s.id);
    const wtDir = diffBefore.worktreePath!;
    fs.mkdirSync(path.join(wtDir, "backend", "__pycache__"), { recursive: true });
    fs.writeFileSync(path.join(wtDir, "backend", "models.py"), "x = 1\n", "utf8");
    fs.writeFileSync(path.join(wtDir, "backend", "__pycache__", "models.cpython-314.pyc"), "bytecode", "utf8");

    const merged = runner.mergeWorktree(s.id);
    expect(merged.ok).toBe(true);
    expect(merged.mergedFiles).toContain("backend/models.py");
    expect(merged.mergedFiles?.some((f) => f.includes("__pycache__") || f.endsWith(".pyc"))).toBe(false);
  });

  it("prunes stale clean orphan worktrees while preserving dirty unmerged worktrees", () => {
    const repoDir = initTempGitRepo();
    const cleanWt = createSubagentWorktree(repoDir, "orphan-clean");
    const dirtyWt = createSubagentWorktree(repoDir, "orphan-dirty");
    expect("error" in cleanWt).toBe(false);
    expect("error" in dirtyWt).toBe(false);
    if ("error" in cleanWt || "error" in dirtyWt) return;

    fs.writeFileSync(path.join(dirtyWt.worktreePath, "uncommitted.txt"), "keep me\n", "utf8");
    const futureNow = Date.now() + 10 * 24 * 60 * 60 * 1000;
    const pruned = pruneStaleOrphanWorktrees(repoDir, { maxAgeDays: 7, nowMs: futureNow });
    expect(pruned).toBe(1);
    expect(fs.existsSync(cleanWt.worktreePath)).toBe(false);
    expect(fs.existsSync(dirtyWt.worktreePath)).toBe(true);

    // Clean up dirty test fixture
    execFileSync("git", ["worktree", "remove", "--force", dirtyWt.worktreePath], { cwd: repoDir, stdio: "ignore", windowsHide: true });
  });
});
