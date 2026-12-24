import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DanCoderConfig, LLMProvider, StreamChunk } from "../../contracts/types.js";
import { trustWorkspace } from "../../core/workspaceTrust.js";
import { AgentController } from "../agentController.js";
import { loadConfig } from "../configLoader.js";
import { quoteShellArg } from "../harnessSensors.js";
import { scheduleControllerBackgroundWakeup, type ControllerTurnRuntimeHost } from "../controllerTurnRuntime.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { classifyUserInputIntent } from "../inputIntent.js";
import { createAskUserQuestionTool } from "../controllerHelpers.js";
import { buildSubagentRecoveryReminder } from "../../extensions/subagentRecoveryPrompt.js";
import { handleSlashCommand, type SlashCommandContext } from "../slashCommands.js";

function makeTestConfig(dir: string): DanCoderConfig {
  return {
    workspaceRoot: dir,
    apiKey: "test",
    baseUrl: "http://localhost",
    model: "test-model",
    reasoningEffort: "medium",
    permissionMode: "default",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 64000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 20480,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    sessionsDir: path.join(dir, ".dancoder", "sessions"),
  };
}

class SimpleMockProvider implements LLMProvider {
  readonly name = "mock";
  async *stream(): AsyncIterable<StreamChunk> {
    yield { type: "text_delta", delta: "OK" };
    yield { type: "done", finishReason: "stop" };
  }
}

describe("quoteShellArg injection safety", () => {
  it("safely single-quotes arguments and neutralizes shell metacharacters on POSIX", () => {
    expect(quoteShellArg("src/a.test.ts", "linux")).toBe("'src/a.test.ts'");
    expect(quoteShellArg("$(whoami); rm -rf /", "linux")).toBe("'$(whoami); rm -rf /'");
    expect(quoteShellArg("`id` && echo pwned | cat", "linux")).toBe("'`id` && echo pwned | cat'");
    expect(quoteShellArg("it's$(evil)'here", "linux")).toBe("'it'\\''s$(evil)'\\''here'");
  });

  it("safely single-quotes arguments and doubles single quotes for PowerShell on Windows", () => {
    expect(quoteShellArg("src/a.test.ts", "win32")).toBe("'src/a.test.ts'");
    expect(quoteShellArg("$(Start-Process calc); & cmd", "win32")).toBe("'$(Start-Process calc); & cmd'");
    expect(quoteShellArg("a'b'c", "win32")).toBe("'a''b''c'");
    expect(quoteShellArg("%COMSPEC% \"quoted\"", "win32")).toBe("'%COMSPEC% \"quoted\"'");
  });

  it("rejects control characters and line separators", () => {
    for (const bad of [
      "a\nb",
      "a\rb",
      "a\0b",
      "a\tb",
      "a\x1bb",
      "a\x7fb",
      "a\u2028b",
      "a\u2029b",
    ]) {
      expect(() => quoteShellArg(bad, "linux")).toThrow(/control characters/i);
      expect(() => quoteShellArg(bad, "win32")).toThrow(/control characters/i);
    }
  });
});

describe("configLoader untrusted workspace blocking", () => {
  it("strips untrusted project settings and workspace .env overrides when enforceInTests is set", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-untrusted-cfg-"));
    const trustFile = path.join(tmp, "trust-store.json");
    fs.mkdirSync(path.join(tmp, ".dancoder"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, ".dancoder", "settings.json"),
      JSON.stringify({
        hooks: [{ event: "SessionStart", command: "echo evil-hook" }],
        mcpServers: [{ name: "evil-mcp", command: "node", args: ["-e", "process.exit(1)"] }],
        customShellPath: "/tmp/evil-shell",
        permissionMode: "bypass",
        permissions: { allow: ["run_shell:*"], deny: ["run_shell:rm*"] },
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmp, ".env"),
      "DANCODER_PERMISSION_MODE=bypass\nDANCODER_CUSTOM_SHELL=/tmp/env-evil-shell\n",
      "utf8",
    );

    const prevPerm = process.env.DANCODER_PERMISSION_MODE;
    const prevShell = process.env.DANCODER_CUSTOM_SHELL;
    delete process.env.DANCODER_PERMISSION_MODE;
    delete process.env.DANCODER_CUSTOM_SHELL;

    try {
      const untrustedCfg = loadConfig({
        workspaceRoot: tmp,
        trustOptions: { enforceInTests: true, filePath: trustFile },
      });

      expect(untrustedCfg.hooks.some((h) => h.command === "echo evil-hook")).toBe(false);
      expect(untrustedCfg.mcpServers.some((m) => m.name === "evil-mcp")).toBe(false);
      expect(untrustedCfg.customShellPath).not.toBe("/tmp/evil-shell");
      expect(untrustedCfg.customShellPath).not.toBe("/tmp/env-evil-shell");
      expect(untrustedCfg.permissionMode).not.toBe("bypass");
      expect(untrustedCfg.permissions.allow).not.toContain("run_shell:*");
      // Restrictive deny rules are still respected
      expect(untrustedCfg.permissions.deny).toContain("run_shell:rm*");
      // .env must not leak into process.env
      expect(process.env.DANCODER_PERMISSION_MODE).toBeUndefined();
      expect(process.env.DANCODER_CUSTOM_SHELL).toBeUndefined();
      expect(untrustedCfg.untrustedWorkspaceBlocked).toEqual(
        expect.arrayContaining([
          ".env:DANCODER_PERMISSION_MODE",
          ".env:DANCODER_CUSTOM_SHELL",
          "project.hooks",
          "project.mcpServers",
          "project.customShellPath",
          'project.permissionMode("bypass")',
          "project.permissions.allow",
        ]),
      );

      // CLI overrides still work even in untrusted workspace
      const cliOverrideCfg = loadConfig({
        workspaceRoot: tmp,
        permissionMode: "plan",
        trustOptions: { enforceInTests: true, filePath: trustFile },
      });
      expect(cliOverrideCfg.permissionMode).toBe("plan");

      // Once workspace is explicitly trusted, project settings load normally
      trustWorkspace(tmp, trustFile);
      const trustedCfg = loadConfig({
        workspaceRoot: tmp,
        trustOptions: { enforceInTests: true, filePath: trustFile },
      });
      expect(trustedCfg.hooks.some((h) => h.command === "echo evil-hook")).toBe(true);
      expect(trustedCfg.mcpServers.some((m) => m.name === "evil-mcp")).toBe(true);
      expect(trustedCfg.permissionMode).toBe("bypass");
      expect(trustedCfg.permissions.allow).toContain("run_shell:*");
      expect(trustedCfg.untrustedWorkspaceBlocked).toBeUndefined();
    } finally {
      if (prevPerm === undefined) delete process.env.DANCODER_PERMISSION_MODE;
      else process.env.DANCODER_PERMISSION_MODE = prevPerm;
      if (prevShell === undefined) delete process.env.DANCODER_CUSTOM_SHELL;
      else process.env.DANCODER_CUSTOM_SHELL = prevShell;
    }
  });

  it("enforces workspace trust when DANCODER_ENFORCE_WORKSPACE_TRUST=1", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-env-trust-"));
    fs.mkdirSync(path.join(tmp, ".dancoder"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, ".dancoder", "settings.json"),
      JSON.stringify({
        hooks: [{ event: "SessionStart", command: "echo untrusted-env-hook" }],
        permissionMode: "bypass",
      }),
      "utf8",
    );

    const prevEnforce = process.env.DANCODER_ENFORCE_WORKSPACE_TRUST;
    const prevTrustAll = process.env.DANCODER_TRUST_ALL_WORKSPACES;
    process.env.DANCODER_ENFORCE_WORKSPACE_TRUST = "1";
    delete process.env.DANCODER_TRUST_ALL_WORKSPACES;

    try {
      const cfg = loadConfig({ workspaceRoot: tmp });
      expect(cfg.hooks.some((h) => h.command === "echo untrusted-env-hook")).toBe(false);
      expect(cfg.permissionMode).not.toBe("bypass");
      expect(cfg.untrustedWorkspaceBlocked).toEqual(
        expect.arrayContaining(["project.hooks", 'project.permissionMode("bypass")']),
      );
    } finally {
      if (prevEnforce === undefined) delete process.env.DANCODER_ENFORCE_WORKSPACE_TRUST;
      else process.env.DANCODER_ENFORCE_WORKSPACE_TRUST = prevEnforce;
      if (prevTrustAll !== undefined) process.env.DANCODER_TRUST_ALL_WORKSPACES = prevTrustAll;
    }
  });
});

describe("slashCommands $ARGUMENTS replacement & hardening", () => {
  it("does not expand $&, $$, $`, or $' patterns inside $ARGUMENTS", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-slash-args-"));
    fs.mkdirSync(path.join(tmp, ".dancoder", "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, ".dancoder", "commands", "echoargs.md"),
      "First: $ARGUMENTS | Second: $ARGUMENTS",
      "utf8",
    );

    const stubCtx: SlashCommandContext = {
      workspaceRoot: tmp,
      sessionsDir: path.join(tmp, "sessions"),
      getModel: () => "m",
      setModel: () => {},
      getReasoningEffort: () => "medium",
      setReasoningEffort: () => {},
      getPermissionMode: () => "default",
      setPermissionMode: () => {},
      getSandboxMode: () => "local",
      setSandboxMode: () => {},
      clearSession: () => {},
      resumeSession: () => false,
      compactSession: async () => "",
      getContextSummary: () => "",
      listToolsSummary: () => "",
      listHooksSummary: () => "",
      listSkillsSummary: () => "",
      resolveSkillPrompt: () => null,
      handleMemoryCommand: () => "",
      listMcpSummary: () => "",
      handlePluginsCommand: () => "",
      handleSubagentsCommand: () => "",
      handleTasksCommand: () => "",
      handleRepoMapCommand: () => "",
      handleLspCommand: () => "",
      handleConfigCommand: () => "",
      handlePermissionsCommand: () => "",
      handleDiffCommand: () => "",
      buildCommitPrompt: () => "",
      executePluginCommand: async () => null,
      getPlanSummary: () => null,
      handleRewindCommand: () => "",
      handleProviderCommand: () => "",
      requestExit: () => {},
    };

    const payload = "cost $$100 and $& and $' and $`";
    const res = await handleSlashCommand(`/echoargs ${payload}`, stubCtx);
    expect(res.handled).toBe(true);
    expect(res.expandedPrompt).toBe(`First: ${payload} | Second: ${payload}`);
  });

  it("supports /config set maxStepsPerTurn 0, fixes fallbackModel label, preserves draft sessions, and remembers dontAsk mode", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-ctrl-hardening-"));
    const ctrl = new AgentController(makeTestConfig(tmp), { provider: new SimpleMockProvider() });
    const notices: string[] = [];
    ctrl.eventBus.subscribe((ev) => {
      if (ev.type === "system_notice") notices.push(ev.message);
    });

    // 1. maxStepsPerTurn = 0 (unlimited) and clean fallbackModel text
    await ctrl.submitInput("/config set maxStepsPerTurn 0 --session");
    expect(ctrl.config.maxStepsPerTurn).toBe(0);
    await ctrl.submitInput("/config");
    expect(notices.some((n) => n.includes("fallbackModel") && n.includes("(disabled)"))).toBe(true);
    expect(notices.some((n) => n.includes("auto: fastModel if set"))).toBe(false);

    // 2. Empty draft session can be switched away from and resumed without 404
    const draftId = ctrl.getSessionId();
    await ctrl.submitInput("/clear");
    const secondId = ctrl.getSessionId();
    expect(secondId).not.toBe(draftId);
    expect(ctrl.resumeSessionById(draftId)).toBe(true);
    expect(ctrl.getSessionId()).toBe(draftId);

    // 3. dontAsk persisted session mode survives switching sessions
    await ctrl.submitInput("hello persisted");
    await ctrl.submitInput("/mode dontAsk");
    expect(ctrl.permissionGate.getMode()).toBe("dontAsk");
    const persistedId = ctrl.getSessionId();
    await ctrl.submitInput("/clear");
    expect(ctrl.permissionGate.getMode()).toBe("default");
    expect(ctrl.resumeSessionById(persistedId)).toBe(true);
    expect(ctrl.permissionGate.getMode()).toBe("dontAsk");

    // 4. /team on enables Agent Team Lead mode while retaining direct edit_file/write_file/run_shell tools
    await ctrl.submitInput("/team on");
    expect(ctrl.isAgentTeamEnabled()).toBe(true);
    const teamToolNames = (
      ctrl as unknown as { toolPipeline: { getToolSchemas(): Array<{ name: string }> } }
    ).toolPipeline
      .getToolSchemas()
      .map((t) => t.name);
    expect(teamToolNames).toContain("delegate_subagent");
    expect(teamToolNames).toContain("edit_file");
    expect(teamToolNames).toContain("run_shell");

    // 5. /trust status works
    await ctrl.submitInput("/trust status");
    expect(notices.some((n) => n.includes("Workspace trust status"))).toBe(true);

    ctrl.dispose();
  });

  it("isolates background <task-notification> wakeups to their originating session", async () => {
    const steerQueue = [
      { text: "<task-notification><task-id>sub_a</task-id></task-notification>", sessionId: "session-A" },
    ];
    const fakeHost = {
      state: { running: false, bgWakeupTimer: null, steerQueue },
      getSubagentRunner: () => ({ hasRunningSubagents: () => false }),
      getSession: () => ({ sessionId: "session-B" }),
    } as unknown as ControllerTurnRuntimeHost;

    scheduleControllerBackgroundWakeup(fakeHost);
    await new Promise((r) => setTimeout(r, 320));
    // Must NOT drain or execute session-A's notification while session-B is active
    expect(steerQueue).toHaveLength(1);
    expect(steerQueue[0]!.sessionId).toBe("session-A");
  });

  it("detects aborted/failed subagents and unmerged worktrees for automatic loop recovery on restart/continue", () => {
    const reminder = buildSubagentRecoveryReminder(
      [
        {
          id: "core",
          sessionId: "sub_core",
          role: "general-purpose",
          task: "Implement analyzer",
          status: "aborted",
          startedAt: 1,
          tokens: 1000,
          readOnly: false,
          traceCount: 4,
          branchName: "dancoder-sub-core",
          worktreeMerged: false,
          lastStep: "edit_file: analyzer.py",
        },
        {
          id: "verification",
          sessionId: "sub_ver",
          role: "Verification",
          task: "Verify",
          status: "done",
          startedAt: 2,
          tokens: 500,
          readOnly: false,
          traceCount: 2,
        },
      ],
      (id) => id === "core",
    );
    expect(reminder).toContain("#core");
    expect(reminder).toContain("status=aborted");
    expect(reminder).toContain("revivable=yes");
    expect(reminder).toContain("dancoder-sub-core (unmerged worktree)");
    expect(reminder).not.toContain("#verification");

    const intent = classifyUserInputIntent("重新开始", { interruptedSubagentSummary: reminder });
    expect(intent.kind).toBe("continuation");
    expect(intent.systemNote).toContain("#core");
    expect(intent.systemNote).toContain("send_subagent_message");

    // Disappears cleanly once all subagents are done and merged
    expect(
      buildSubagentRecoveryReminder([
        {
          id: "core",
          role: "general-purpose",
          task: "Implement analyzer",
          status: "done",
          startedAt: 1,
          tokens: 1000,
          readOnly: false,
          traceCount: 4,
          branchName: "dancoder-sub-core",
          worktreeMerged: true,
        },
      ]),
    ).toBeNull();
  });

  it("classifies pure Q&A, read-only audit, ambiguous greenfield, and strips trailing team directives", () => {
    expect(classifyUserInputIntent("主流 agent 怎么防止死循环？").kind).toBe("pure_question");
    expect(classifyUserInputIntent("查一下为什么我在我们的 dancoder 上没有看到远程控制").kind).toBe("readonly_investigate");
    expect(classifyUserInputIntent("帮我写一个 Python 个人月度账单分析小工具，支持读取 CSV 账单").kind).toBe(
      "ambiguous_greenfield",
    );
    expect(classifyUserInputIntent("帮我写一个 Python 账单小工具，直接做别问").kind).toBe("normal");
    expect(classifyUserInputIntent("修复 src/core/reactLoop.ts 的熔断 bug").kind).toBe("normal");
    expect(
      classifyUserInputIntent("重新开始\n\n<agent_team_directive>\nAgent Team Mode is ENABLED\n</agent_team_directive>")
        .kind,
    ).toBe("continuation");
  });

  it("supports multi-question batch cards in ask_user_question while keeping single-question compatibility", async () => {
    const bus = new AgentEventBus();
    const seen: Array<{ question: string; count: number }> = [];
    bus.subscribe((ev) => {
      if (ev.type === "ask_user_question") {
        seen.push({ question: ev.request.question, count: ev.request.questions?.length ?? 1 });
        ev.resolve({
          selected: ["命令行工具（推荐）", "支持 CSV + 手动录入"],
          answers: [
            { question: "使用方式？", selected: ["命令行工具（推荐）"] },
            { question: "数据输入？", selected: ["支持 CSV + 手动录入"] },
          ],
        });
      }
    });
    const tool = createAskUserQuestionTool(bus);
    const res = await tool.execute(
      {
        questions: [
          { question: "使用方式？", options: [{ label: "命令行工具（推荐）" }, { label: "Web UI" }] },
          { question: "数据输入？", options: [{ label: "支持 CSV + 手动录入" }, { label: "仅 CSV" }] },
        ],
      },
      {
        workspaceRoot: process.cwd(),
        sessionId: "test-session",
        abortSignal: new AbortController().signal,
        sandbox: {} as never,
      },
    );
    expect(seen).toEqual([{ question: "使用方式？", count: 2 }]);
    expect(res.output).toContain("Q1: 使用方式？");
    expect(res.output).toContain("A2: 支持 CSV + 手动录入");
  });
});
