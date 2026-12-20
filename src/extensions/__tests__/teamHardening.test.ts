import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SubagentRunner } from "../subagentRunner.js";
import { TeamPlanStore } from "../teamPlanStore.js";
import { hasBlockingOrUnfinishedOutput } from "../subagentLifecycle.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { HookEngine } from "../../tools/hookEngine.js";
import { PermissionGate } from "../../tools/permissionGate.js";
import { LocalGuardedSandbox } from "../../tools/sandbox.js";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeConfig(root: string, overrides?: Partial<DanCoderConfig>): DanCoderConfig {
  return {
    workspaceRoot: root,
    sessionsDir: path.join(root, "sessions"),
    baseUrl: "http://127.0.0.1:0",
    apiKey: "test-key",
    model: "model-alpha",
    reasoningEffort: "none",
    permissionMode: "bypass",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 64000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16384,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    ...overrides,
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("Agent Team Hardening (v0.2.10: hot model switch, revival, fork_context, fail-safe sync, LLM plans)", () => {
  it("hot-switches live subagent model, inherits fork_context, and revives persisted subagent across restarts", async () => {
    const ws = makeTmpDir("dc-team-hard-");
    const parentSessionDir = path.join(ws, "sessions", "sess_parent");
    fs.mkdirSync(parentSessionDir, { recursive: true });

    const seenPayloads: LLMRequestPayload[] = [];
    const mockProvider: LLMProvider = {
      name: "mock-team",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        seenPayloads.push(payload);
        yield { type: "text_delta", delta: `Reply from ${payload.model} (msgs=${payload.messages.length})` };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const cfg = makeConfig(ws);
    const bus = new AgentEventBus();
    const gate = new PermissionGate("bypass", bus, cfg.permissions);
    const hooks = new HookEngine(ws, []);
    const sandbox = new LocalGuardedSandbox();

    const runner1 = new SubagentRunner({
      config: cfg,
      getProvider: () => mockProvider,
      getSandbox: () => sandbox,
      hookEngine: hooks,
      parentPermissionGate: gate,
      parentEventBus: bus,
      getParentSessionDir: () => parentSessionDir,
      getParentMessages: () => [
        { role: "user", content: "Refactor auth middleware" },
        {
          role: "assistant",
          content: "Inspected auth.ts and found JWT verification logic.",
          toolCalls: [{ id: "r1", name: "read_file", arguments: { path: "src/auth.ts" } }],
        },
      ],
    });

    const delegate = runner1.createTools().find((t) => t.name === "delegate_subagent")!;
    await delegate.execute(
      {
        name: "auth-dev",
        role: "general-purpose",
        task: "Review JWT flow",
        read_only: true,
        fork_context: true,
      },
      { workspaceRoot: ws, sessionId: "sess_parent", sandbox },
    );

    // 1. fork_context injected coordinator's inspected file & summary
    expect(seenPayloads.length).toBe(1);
    expect(seenPayloads[0]!.model).toBe("model-alpha");
    expect(seenPayloads[0]!.messages[0]!.content).toContain("<forked-coordinator-context>");
    expect(seenPayloads[0]!.messages[0]!.content).toContain("src/auth.ts");

    // 2. Hot model switch updates live SubagentRecord immediately on next follow-up
    const switched = runner1.switchModel("auth-dev", "model-beta");
    expect(switched.liveUpdated).toBe(true);
    const f1 = await runner1.sendFollowUp("auth-dev", "Now check refresh tokens");
    expect(f1.ok).toBe(true);
    expect(seenPayloads.length).toBe(2);
    expect(seenPayloads[1]!.model).toBe("model-beta");
    expect(seenPayloads[1]!.messages.length).toBeGreaterThanOrEqual(3);

    // 3. Cross-restart revival: fresh SubagentRunner with empty in-memory map revives "auth-dev" from JSONL
    const runner2 = new SubagentRunner({
      config: cfg,
      getProvider: () => mockProvider,
      getSandbox: () => sandbox,
      hookEngine: hooks,
      parentPermissionGate: gate,
      parentEventBus: bus,
      getParentSessionDir: () => parentSessionDir,
    });
    expect(runner2.canRevivePersisted("auth-dev")).toBe(true);
    runner2.switchModel("auth-dev", "model-gamma");
    const f2 = await runner2.sendFollowUp("auth-dev", "Continue after restart");
    expect(f2.ok).toBe(true);
    expect(seenPayloads.length).toBe(3);
    expect(seenPayloads[2]!.model).toBe("model-gamma");
    // Prior conversation history from runner1 is preserved in revived session
    expect(seenPayloads[2]!.messages.some((m) => m.content.includes("Now check refresh tokens"))).toBe(true);
  });

  it("refuses to auto-mark owned tasks as done when subagent output signals blocker or empty output", async () => {
    expect(hasBlockingOrUnfinishedOutput("(empty output)")).toBe(true);
    expect(hasBlockingOrUnfinishedOutput("[Subagent Report] 无法完成：缺少数据库权限")).toBe(true);
    expect(hasBlockingOrUnfinishedOutput("[Subagent Report] 已实现登录接口并通过全部 6 条单测。")).toBe(false);

    const ws = makeTmpDir("dc-team-blocker-");
    const parentSessionDir = path.join(ws, "sessions", "sess_blk");
    fs.mkdirSync(parentSessionDir, { recursive: true });
    const cfg = makeConfig(ws);
    const bus = new AgentEventBus();
    const runner = new SubagentRunner({
      config: cfg,
      getProvider: () => { throw new Error("unused"); },
      getSandbox: () => new LocalGuardedSandbox(),
      hookEngine: new HookEngine(ws, []),
      parentPermissionGate: new PermissionGate("bypass", bus, cfg.permissions),
      parentEventBus: bus,
      getParentSessionDir: () => parentSessionDir,
      isTeamModeEnabled: () => true,
    });

    const t1 = runner.teamHub.createTask({ title: "Implement backend API", owner: "backend" });
    const t2 = runner.teamHub.createTask({ title: "Run E2E tests", owner: "tester", dependsOn: [t1.id] });
    runner.teamHub.claimTask(t1.id, "backend");

    await runner.autonomousCoordinator.onTurnFinished({
      agentId: "backend",
      role: "backend",
      status: "done",
      lastOutput: "[Subagent Report] 无法完成：缺少环境变量 DB_URL，等待人工提供。",
    });

    const tasks = runner.teamHub.listTasks();
    expect(tasks.find((t) => t.id === t1.id)?.status).toBe("blocked");
    expect(tasks.find((t) => t.id === t2.id)?.status).toBe("pending");
  });

  it("uses real LLM for TeamPlanStore draft/revise and persists drafts across store reloads", async () => {
    const ws = makeTmpDir("dc-llm-plan-");
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.writeFileSync(path.join(ws, "src", "server.ts"), "export {};\n", "utf8");

    let callIdx = 0;
    const mockProvider: LLMProvider = {
      name: "mock-architect",
      async *stream(): AsyncIterable<StreamChunk> {
        callIdx += 1;
        const json =
          callIdx === 1
            ? {
                title: "重构支付网关与幂等层",
                isolatedCopy: true,
                writeScope: ["src/payment", "tests/payment"],
                steps: [
                  { id: "S1", title: "拆分幂等键存储", description: "实现 Redis/内存幂等层", owner: "core", role: "general-purpose", scope: "backend", dependsOn: [] },
                  { id: "S2", title: "编写支付回调测试", description: "覆盖重复回调与超时场景", owner: "qa", role: "general-purpose", scope: "test", dependsOn: ["S1"] },
                ],
              }
            : {
                writeScope: ["src/payment", "src/audit", "tests/payment"],
                excludedScopes: [],
                isolatedCopy: true,
                steps: [
                  { id: "S1", title: "拆分幂等键存储", description: "实现 Redis/内存幂等层", owner: "core", role: "general-purpose", scope: "backend", dependsOn: [] },
                  { id: "S2", title: "补齐安全审计日志", description: "记录每笔回调签名校验", owner: "security", role: "general-purpose", scope: "backend", dependsOn: ["S1"] },
                  { id: "S3", title: "编写支付回调测试", description: "覆盖重复回调与审计日志", owner: "qa", role: "general-purpose", scope: "test", dependsOn: ["S2"] },
                ],
              };
        yield { type: "text_delta", delta: JSON.stringify(json) };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const store1 = new TeamPlanStore();
    const draft = await store1.createDraftAsync(
      { projectRoot: ws, prompt: "重构支付网关并补齐幂等测试", model: "gpt-4o" },
      { provider: mockProvider, model: "gpt-4o" },
    );
    expect(draft.title).toBe("重构支付网关与幂等层");
    expect(draft.steps.map((s) => s.owner)).toEqual(["core", "qa"]);
    expect(draft.isolatedCopy).toBe(true);

    const rev = await store1.reviseAsync(
      draft.planId,
      "在幂等层和测试中间插入一个安全审计日志成员",
      { provider: mockProvider, model: "gpt-4o" },
    );
    expect(rev.ok).toBe(true);
    if (rev.ok) {
      expect(rev.plan.version).toBe(2);
      expect(rev.plan.steps.map((s) => s.owner)).toEqual(["core", "security", "qa"]);
    }

    // Fresh store instance (simulating restart) loads persisted plan from disk
    const store2 = new TeamPlanStore();
    const reloaded = store2.get(draft.planId);
    expect(reloaded).not.toBeNull();
    expect(reloaded?.version).toBe(2);
    expect(reloaded?.steps.length).toBe(3);
  });
});
