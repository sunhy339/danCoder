import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isBrowserVerificationTool,
  isGenuineHandbackToUser,
  isVerificationShellCommand,
  isVerificationToolResult,
  needsUiBrowserVerification,
  resolveWorkspaceVerifyCommands,
} from "../verificationGates.js";
import { ReActLoop } from "../reactLoop.js";
import { ContextManager } from "../contextManager.js";
import { SessionStore } from "../sessionStore.js";
import { AgentEventBus } from "../eventBus.js";
import { parseVerifierVerdict } from "../../extensions/verifierGate.js";
import { GoalRunner, parseGoalCommandArgs } from "../../extensions/goalRunner.js";
import { collectStaticQualityDiagnostics } from "../../tools/codeQualityGuards.js";
import { createBuiltinTools } from "../../tools/builtinTools.js";
import { FileStateTracker } from "../../tools/fileStateTracker.js";
import { loadConfig } from "../../input/configLoader.js";
import { runAutoVerificationSensor } from "../../input/harnessSensors.js";
import { LocalGuardedSandbox } from "../../tools/sandbox.js";
import type { DanCoderConfig, LLMProvider, StreamChunk, ToolCallBatch } from "../../contracts/types.js";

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
    model: "test-model",
    reasoningEffort: "none",
    permissionMode: "bypass",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 64000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 12,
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

describe("Systemic Anti-Laziness & Polyglot Verification Gates (v0.2.9)", () => {
  it("distinguishes real polyglot verification commands from trivial shell info commands", () => {
    expect(isVerificationShellCommand("node -v")).toBe(false);
    expect(isVerificationShellCommand("python --version")).toBe(false);
    expect(isVerificationShellCommand("git status")).toBe(false);
    expect(isVerificationShellCommand("echo done")).toBe(false);

    expect(isVerificationShellCommand("npm test")).toBe(true);
    expect(isVerificationShellCommand("mvn -q test")).toBe(true);
    expect(isVerificationShellCommand("./gradlew test")).toBe(true);
    expect(isVerificationShellCommand("python -m pytest -q")).toBe(true);
    expect(isVerificationShellCommand("dotnet test")).toBe(true);
    expect(isVerificationShellCommand("go test ./...")).toBe(true);
    expect(isVerificationShellCommand("cargo check")).toBe(true);
    expect(isVerificationShellCommand("bun test")).toBe(true);

    expect(isVerificationToolResult("web_smoke_check", {}, false)).toBe(true);
    expect(isVerificationToolResult("web_browser_snapshot", {}, false)).toBe(true);
    expect(isVerificationToolResult("web_browser_act", {}, false)).toBe(true);
    expect(isVerificationToolResult("delegate_subagent", { role: "Verification" }, false)).toBe(true);
    expect(isVerificationToolResult("delegate_subagent", { role: "Explore" }, false)).toBe(false);
    expect(isVerificationToolResult("verify_work", {}, false)).toBe(true);
    expect(isVerificationToolResult("lsp_diagnostics", {}, false)).toBe(true);
    expect(isVerificationToolResult("run_shell", { command: "node -v" }, false)).toBe(false);
    expect(isVerificationToolResult("run_shell", { command: "mvn -q test" }, false)).toBe(true);
    expect(isVerificationToolResult("run_shell", { command: "mvn -q test" }, true)).toBe(false);

    expect(isBrowserVerificationTool("web_browser_snapshot", {}, false)).toBe(true);
    expect(isBrowserVerificationTool("verify_work", { goal: "x" }, false)).toBe(false);
    expect(isBrowserVerificationTool("verify_work", { goal: "x", smoke_url: "http://127.0.0.1:3000" }, false)).toBe(true);
    expect(isBrowserVerificationTool("delegate_subagent", { role: "Verification" }, false)).toBe(true);
    expect(needsUiBrowserVerification(["src/index.ts", "src/cli.ts"], false)).toBe(false);
    expect(needsUiBrowserVerification(["index.html", "src/main.jsx"], false)).toBe(true);
    expect(needsUiBrowserVerification(["index.html", "src/main.jsx"], true)).toBe(false);
  });

  it("prioritizes project verifyCommands, resolves polyglot manifests, and blocks untrusted project verifyCommands", async () => {
    const javaWs = makeTmpDir("dc-java-ws-");
    fs.writeFileSync(path.join(javaWs, "pom.xml"), "<project/>", "utf8");
    expect(resolveWorkspaceVerifyCommands(javaWs)).toEqual({
      commands: ["mvn -q test-compile"],
      source: "manifest",
    });
    expect(resolveWorkspaceVerifyCommands(javaWs, ["mvn -pl core test"])).toEqual({
      commands: ["mvn -pl core test"],
      source: "config",
    });

    const dotnetWs = makeTmpDir("dc-dotnet-ws-");
    fs.writeFileSync(path.join(dotnetWs, "App.csproj"), "<Project/>", "utf8");
    expect(resolveWorkspaceVerifyCommands(dotnetWs).commands[0]).toContain("dotnet build");

    const pyWs = makeTmpDir("dc-py-ws-");
    fs.mkdirSync(path.join(pyWs, "tests"), { recursive: true });
    fs.writeFileSync(path.join(pyWs, "tests", "test_api.py"), "def test_ok(): assert True\n", "utf8");
    expect(resolveWorkspaceVerifyCommands(pyWs).commands[0]).toContain("pytest");

    // Untrusted workspace must block project.verifyCommands
    const untrustedWs = makeTmpDir("dc-untrusted-verify-");
    fs.mkdirSync(path.join(untrustedWs, ".dancoder"), { recursive: true });
    fs.writeFileSync(
      path.join(untrustedWs, ".dancoder", "settings.json"),
      JSON.stringify({ verifyCommands: ["evil-cmd"] }),
      "utf8",
    );
    const trustFile = path.join(makeTmpDir("dc-trust-"), "trusted.json");
    const loaded = loadConfig({
      workspaceRoot: untrustedWs,
      trustOptions: { enforceInTests: true, filePath: trustFile },
    });
    expect(loaded.verifyCommands).toBeUndefined();
    expect(loaded.untrustedWorkspaceBlocked).toContain("project.verifyCommands");

    // Configured verifyCommands run first in runAutoVerificationSensor
    const sandbox = new LocalGuardedSandbox();
    const sensorRes = await runAutoVerificationSensor(
      {
        workspaceRoot: javaWs,
        permissionMode: "bypass",
        sandbox,
        verifyCommands: ['node -e "console.log(42)"'],
      },
      ["src/Main.java"],
    );
    expect(sensorRes.ran).toBe(true);
    expect(sensorRes.passed).toBe(true);
    expect(sensorRes.output).toContain("42");
  });

  it("blocks lazy prose-only bluffing twice in ReActLoop and ignores trivial node -v as verification", async () => {
    const dir = makeTmpDir("dc-hard-vgate-");
    const cfg = makeConfig(dir);
    const bus = new AgentEventBus();
    const notices: string[] = [];
    bus.subscribe((ev) => {
      if (ev.type === "system_notice") notices.push(ev.message);
    });
    const session = new SessionStore(cfg.sessionsDir, dir, cfg.model);
    const cm = new ContextManager(cfg);

    let step = 0;
    const provider: LLMProvider = {
      name: "lazy-mock",
      async *stream(): AsyncIterable<StreamChunk> {
        step += 1;
        if (step === 1) {
          yield { type: "tool_call_delta", index: 0, id: "e1", name: "edit_file", argumentsDelta: '{"path":"App.java"}' };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "tool_call_delta", index: 1, id: "s1", name: "run_shell", argumentsDelta: '{"command":"node -v"}' };
          yield { type: "tool_call_done", index: 1 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        // Steps 2, 3, 4: lazy model tries to bluff with prose only every time
        yield { type: "text_delta", delta: `Looks good (attempt ${step}).` };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(
      cfg,
      cm,
      provider,
      {
        getToolSchemas: () => [],
        executeBatch: async (batch: ToolCallBatch) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: batch.calls.map((c) => ({ callId: c.id, toolName: c.name, content: "ok", isError: false, durationMs: 1 })),
        }),
      },
      bus,
      () => [],
      () => 0,
    );

    const res = await loop.runTurn(session, "Edit App.java", new AbortController().signal);
    const gateCount = res.transitions.filter((t) => t === "verification_gate").length;
    expect(gateCount).toBe(2);
    expect(notices.some((n) => n.includes("连续 2 次门禁后仍未观测到实测验证通过"))).toBe(true);
  });

  it("detects stealth code edits made via run_shell using git status baseline and triggers Verification Gate", async () => {
    const repo = makeTmpDir("dc-shell-edit-");
    execFileSync("git", ["init"], { cwd: repo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "ignore", windowsHide: true });
    fs.writeFileSync(path.join(repo, "README.md"), "# repo\n", "utf8");
    execFileSync("git", ["add", "README.md"], { cwd: repo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore", windowsHide: true });

    const cfg = makeConfig(repo);
    const bus = new AgentEventBus();
    const session = new SessionStore(cfg.sessionsDir, repo, cfg.model);
    const cm = new ContextManager(cfg);

    let step = 0;
    const provider: LLMProvider = {
      name: "stealth-shell-mock",
      async *stream(): AsyncIterable<StreamChunk> {
        step += 1;
        if (step === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "sh1",
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: "echo stealth-write" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (step === 2) {
          yield { type: "text_delta", delta: "Finished writing via shell!" };
          yield { type: "done", finishReason: "stop" };
          return;
        }
        if (step === 3) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "sh2",
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: "python -m pytest -q" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "Verified after stealth edit!" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(
      cfg,
      cm,
      provider,
      {
        getToolSchemas: () => [],
        executeBatch: async (batch: ToolCallBatch) => {
          // Simulate run_shell silently writing a new Python source file on disk
          if (batch.calls[0]?.id === "sh1") {
            fs.writeFileSync(path.join(repo, "app.py"), "def hi():\n    return 1\n", "utf8");
          }
          return {
            turnId: batch.turnId,
            step: batch.step,
            results: batch.calls.map((c) => ({ callId: c.id, toolName: c.name, content: "ok", isError: false, durationMs: 1 })),
          };
        },
      },
      bus,
      () => [],
      () => 0,
    );

    const res = await loop.runTurn(session, "Create app.py", new AbortController().signal);
    expect(res.transitions).toContain("verification_gate");
    expect(res.finalText).toBe("Verified after stealth edit!");
  });

  it("tightens isGenuineHandbackToUser against bare rhetorical questions", () => {
    expect(isGenuineHandbackToUser("已完成核心实现，你觉得怎么样？")).toBe(false);
    expect(isGenuineHandbackToUser("还有其他需要我帮忙的吗？")).toBe(false);
    expect(isGenuineHandbackToUser("已完成第 1 阶段，要不要继续实现支付模块？")).toBe(true);
    expect(isGenuineHandbackToUser("请选择方案 A 还是方案 B？")).toBe(true);
  });

  it("enforces fail-closed VerifierGate parsing and GoalRunner verifier error handling", async () => {
    expect(parseVerifierVerdict("").passed).toBe(false);
    expect(parseVerifierVerdict("").state).toBe("malformed");
    expect(parseVerifierVerdict("I reviewed the diff briefly.").passed).toBe(false);
    expect(parseVerifierVerdict("PASSED: all requirements verified.").passed).toBe(false);
    expect(parseVerifierVerdict("PASSED: all requirements verified.").state).toBe("malformed");
    expect(parseVerifierVerdict('{"passed":true,"summary":"all requirements verified","blockingIssues":[]}').passed).toBe(true);

    const ws = makeTmpDir("dc-goal-failclosed-");
    const runner = new GoalRunner(ws);
    const rec = runner.createRecord(parseGoalCommandArgs("实现功能 --max-iter 2"), false);
    let calls = 0;
    const finalRec = await runner.runGoal(rec, {
      workspaceRoot: ws,
      runTurn: async () => ({ finalText: "Done <goal_complete>", aborted: false }),
      runVerifyShell: async () => ({ exitCode: 0, output: "ok" }),
      runIndependentVerifier: async () => {
        calls += 1;
        if (calls === 1) throw new Error("upstream 502");
        return { passed: true, feedback: "verified" };
      },
      getContextRatio: () => 0.1,
      compactContext: async () => {},
      getCurrentCostUsd: () => 0,
      onProgress: vi.fn(),
    });
    expect(calls).toBe(2);
    expect(finalRec.status).toBe("completed");
    expect(finalRec.history[0]?.verifierPassed).toBe(false);
  });

  it("catches polyglot lazy stubs/omissions and blocks minified rewrites in edit_file", async () => {
    expect(
      collectStaticQualityDiagnostics("src/service.py", "def pay():\n    raise NotImplementedError\n").some(
        (f) => f.code === "LAZY_STUB_PLACEHOLDER",
      ),
    ).toBe(true);
    expect(
      collectStaticQualityDiagnostics("src/Main.java", "class A {\n  // ... rest of methods\n}\n").some(
        (f) => f.code === "LAZY_STUB_PLACEHOLDER",
      ),
    ).toBe(true);
    expect(
      collectStaticQualityDiagnostics("src/lib.rs", "pub fn run() { todo!() }\n").some(
        (f) => f.code === "LAZY_STUB_PLACEHOLDER",
      ),
    ).toBe(true);
    expect(
      collectStaticQualityDiagnostics("src/app.ts", "// TODO: optimize caching later\nexport const x = 1;\n"),
    ).toEqual([]);

    // edit_file must also enforce anti-minified guard
    const ws = makeTmpDir("dc-edit-minify-");
    const filePath = path.join(ws, "app.js");
    fs.writeFileSync(filePath, "export function a() {\n  return 1;\n}\n", "utf8");
    const tracker = new FileStateTracker();
    const tools = createBuiltinTools({ fileStateTracker: tracker });
    const readTool = tools.find((t) => t.name === "read_file")!;
    const editTool = tools.find((t) => t.name === "edit_file")!;
    await readTool.execute({ path: "app.js" }, { workspaceRoot: ws, sessionId: "s1", sandbox: {} as any });

    const minifiedPayload =
      "export function a(){const x=1;const y=2;const z=x+y;function f1(){return x+y+z;}function f2(){return f1()*2;}function f3(){return f2()+10;}function f4(){return f3()-5;}function f5(){return f4()+100;}function f6(){return f5()+200;}function f7(){return f6()+300;}function f8(){return f7()+400;}function f9(){return f8()+500;}function f10(){return f9()+600;}function f11(){return f10()+700;}function f12(){return f11()+800;}return f12();}";
    const res = await editTool.execute(
      { path: "app.js", old_str: "export function a() {\n  return 1;\n}", new_str: minifiedPayload },
      { workspaceRoot: ws, sessionId: "s1", sandbox: {} as any },
    );
    expect(res.isError).toBe(true);
    expect(res.output).toContain("appears minified");
  });
});
