import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DanCoderConfig, LLMProvider, StreamChunk } from "../../contracts/types.js";
import { startDesktopBridgeServer } from "../../desktop/bridgeServer.js";
import { AgentController } from "../agentController.js";
import { parseVerifierVerdict, resolveVerifierTarget } from "../../extensions/verifierGate.js";
import { buildSafeLocalShellEnv, getHardBlockedShellReason } from "../../tools/securityPolicies.js";
import { fastGrepFiles } from "../../tools/fastSearch.js";
import { FileStateTracker } from "../../tools/fileStateTracker.js";
import { createBuiltinTools } from "../../tools/builtinTools.js";
import { LocalGuardedSandbox } from "../../tools/sandbox.js";
import { buildPreflightContext } from "../harnessSensors.js";
import { McpClientManager } from "../../extensions/mcpClient.js";
import { BackgroundTaskManager } from "../../extensions/backgroundTaskManager.js";
import { removeCyclicDependencies } from "../../extensions/teamPlanLlm.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows transient locks
    }
  }
});

function makeConfig(workspaceRoot: string, patch: Partial<DanCoderConfig> = {}): DanCoderConfig {
  return {
    workspaceRoot,
    apiKey: "sk-primary-secret",
    baseUrl: "https://api.primary.example/v1",
    model: "primary-model",
    reasoningEffort: "medium",
    permissionMode: "default",
    sandboxMode: "local",
    dockerImage: "node:22-slim",
    maxContextTokens: 128_000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 32_000,
    toolTimeoutMs: 10_000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [
      {
        name: "third-party-no-key",
        protocol: "openai",
        baseUrl: "https://api.thirdparty.example/v1",
        defaultModel: "audit-1",
      },
    ],
    sessionsDir: path.join(workspaceRoot, ".dancoder", "sessions"),
    ...patch,
  };
}

const dummyProvider: LLMProvider = {
  name: "dummy",
  async *stream(): AsyncIterable<StreamChunk> {
    yield { type: "done", finishReason: "stop" };
  },
};

describe("v0.2.14 P0 #1: Real HTTP router GET /api/doctor returns unified checks + report", () => {
  it("serves unified checks AND full DoctorReport through DesktopBridgeServer without route shadowing", async () => {
    const root = makeTempDir("dc-doctor-http-");
    const cfg = makeConfig(root, {
      baseUrl: "", // skip live network ping in unit test
      autoVerify: true,
      verifierModel: "gemini-2.5-pro",
    });
    const controller = new AgentController(cfg, { provider: dummyProvider });
    const bridge = await startDesktopBridgeServer(controller, { port: 0 });
    try {
      const res = await fetch(`${bridge.url}/api/doctor`);
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        ok: boolean;
        checks: Array<{ id: string }>;
        report: { provider: { verifierModel: string | null }; security: { autoVerify: boolean } };
      };
      expect(Array.isArray(data.checks)).toBe(true);
      expect(data.checks.some((c) => c.id === "ripgrep")).toBe(true);
      expect(data.checks.some((c) => c.id === "verifier")).toBe(true);
      expect(data.report.provider.verifierModel).toBe("gemini-2.5-pro");
      expect(data.report.security.autoVerify).toBe(true);
    } finally {
      await bridge.close();
      controller.dispose();
    }
  }, 20_000);
});

describe("v0.2.14 P0 #2: VerifierGate fail-closed & no cross-provider secret leak", () => {
  it("fails closed on missing verifierProvider, missing third-party apiKey, and negated prose verdicts", () => {
    const root = makeTempDir("dc-vg-sec-");
    const cfgUnknown = makeConfig(root, { verifierProvider: "does-not-exist" });
    expect(() => resolveVerifierTarget(cfgUnknown, dummyProvider, undefined, () => dummyProvider)).toThrow(
      /not found in provider profiles/i,
    );

    const cfgNoKey = makeConfig(root, { verifierProvider: "third-party-no-key" });
    expect(() => resolveVerifierTarget(cfgNoKey, dummyProvider, undefined, () => dummyProvider)).toThrow(
      /missing its own apiKey|refusing to send primary/i,
    );

    expect(parseVerifierVerdict("Build FAILED, NOT PASSED").passed).toBe(false);
    expect(parseVerifierVerdict("Cannot confirm PASSED because tests failed").passed).toBe(false);
    // Strict JSON contract: prose PASS/VERIFIED must fail-closed as malformed
    expect(parseVerifierVerdict("VERIFIED — no blocking issues found.").passed).toBe(false);
    expect(parseVerifierVerdict("VERIFIED — no blocking issues found.").state).toBe("malformed");
    expect(parseVerifierVerdict("PASSED: 0 failed tests and zero blocking issues.").passed).toBe(false);
    expect(parseVerifierVerdict('{"passed":true,"summary":"0 failed tests","blockingIssues":[]}').passed).toBe(true);
  });
});

describe("v0.2.14 P1 #3/#4/#7: securityPolicies, fastSearch backslash integrity & subdir rules", () => {
  it("blocks git global-flag / short-flag / +refspec bypasses and strips broad secret env vars", () => {
    expect(getHardBlockedShellReason("git -C . commit --no-verify -m x")).toBeTruthy();
    expect(getHardBlockedShellReason("git -c user.name=bot push --force origin main")).toBeTruthy();
    expect(getHardBlockedShellReason("git commit -n -m x")).toBeTruthy();
    expect(getHardBlockedShellReason("git commit -anm x")).toBeTruthy();
    expect(getHardBlockedShellReason("git push -uf origin main")).toBeTruthy();
    expect(getHardBlockedShellReason("git push origin +main")).toBeTruthy();
    expect(getHardBlockedShellReason("sudo git push --force origin main")).toBeTruthy();
    expect(getHardBlockedShellReason("& git push --force origin main")).toBeTruthy();
    expect(getHardBlockedShellReason("git -c core.hooksPath=/dev/null commit -m x")).toBeTruthy();
    // Safe forms remain allowed (merge -n is --no-stat, cherry-pick -n is --no-commit, commit -mn is message "n")
    expect(getHardBlockedShellReason("git push --force-with-lease origin feat")).toBeNull();
    expect(getHardBlockedShellReason('git commit -m "fix -n option parsing"')).toBeNull();
    expect(getHardBlockedShellReason("git commit -mn")).toBeNull();
    expect(getHardBlockedShellReason("git merge -n origin/main")).toBeNull();
    expect(getHardBlockedShellReason("git cherry-pick -n abc123")).toBeNull();

    const env = buildSafeLocalShellEnv({
      PATH: "/usr/bin",
      NODE_ENV: "test",
      GITHUB_TOKEN: "ghp_secret",
      GH_TOKEN: "ghp_secret2",
      NPM_TOKEN: "npm_secret",
      AWS_SECRET_ACCESS_KEY: "aws_secret",
      DATABASE_URL: "postgres://user:pass@host/db",
      DASHSCOPE_API_KEY: "sk-dash",
      CUSTOM_VENDOR_API_KEY: "sk-vendor",
    });
    expect(env.NODE_ENV).toBe("test");
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.NPM_TOKEN).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.DASHSCOPE_API_KEY).toBeUndefined();
    expect(env.CUSTOM_VENDOR_API_KEY).toBeUndefined();
  });

  it("preserves backslashes inside code lines in fastGrepFiles and honors ancestor .gitignore in subdirs", async () => {
    const root = makeTempDir("dc-grep-bs-");
    fs.writeFileSync(path.join(root, ".gitignore"), "secret_sub/\n", "utf8");
    fs.mkdirSync(path.join(root, "packages", "app"), { recursive: true });
    fs.mkdirSync(path.join(root, "packages", "secret_sub"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "packages", "app", "win.ts"),
      'const p = "C:\\\\Users\\\\demo\\\\file\\n";\n',
      "utf8",
    );
    fs.writeFileSync(path.join(root, "packages", "secret_sub", "leak.ts"), 'const p = "C:\\\\Users\\\\demo";\n', "utf8");

    for (const forceFallback of [false, true]) {
      const res = await fastGrepFiles({
        searchRoot: path.join(root, "packages"),
        pattern: "Users",
        forceFallback,
      });
      expect(res.hits.some((h) => h.includes("app/win.ts"))).toBe(true);
      expect(res.hits.some((h) => h.includes("C:\\\\Users\\\\demo\\\\file\\n"))).toBe(true);
      expect(res.hits.some((h) => h.includes("secret_sub"))).toBe(false);
    }
  });

  it("injects nested AGENTS.md on write_file (new file) and buildPreflightContext", async () => {
    const root = makeTempDir("dc-rules-all-");
    fs.mkdirSync(path.join(root, "packages", "api"), { recursive: true });
    fs.mkdirSync(path.join(root, "packages", "web"), { recursive: true });
    fs.writeFileSync(path.join(root, "packages", "api", "AGENTS.md"), "API_WRITE_RULE", "utf8");
    fs.writeFileSync(path.join(root, "packages", "web", "AGENTS.md"), "WEB_PREFLIGHT_RULE", "utf8");
    fs.writeFileSync(path.join(root, "packages", "web", "App.tsx"), "export const App = () => null;\n", "utf8");

    const tracker = new FileStateTracker();
    const writeTool = createBuiltinTools({ fileStateTracker: tracker }).find((t) => t.name === "write_file")!;
    const writeOut = await writeTool.execute(
      { path: "packages/api/handler.ts", content: "export const ok = 1;\n" },
      { workspaceRoot: root, sessionId: "s1", sandbox: new LocalGuardedSandbox() },
    );
    expect(writeOut.output).toContain("API_WRITE_RULE");

    const preflight = buildPreflightContext(root, "Please inspect packages/web/App.tsx", [], tracker);
    expect(preflight).toContain("WEB_PREFLIGHT_RULE");
  });
});

describe("v0.2.14 P1 #5/#8/#9: MCP single-flight reconnect, BgTask crash dedup & Team cycle breaker", () => {
  it("coalesces concurrent MCP reconnects and does NOT replay timed-out non-idempotent calls", async () => {
    const dir = makeTempDir("dc-mcp-sf-");
    const crashMarker = path.join(dir, "crashed.flag");
    const slowCountFile = path.join(dir, "slow-calls.txt");
    const script = path.join(dir, "mock-mcp.mjs");

    fs.writeFileSync(
      script,
      [
        `import fs from "node:fs";`,
        `import readline from "node:readline";`,
        `const crashMarker = ${JSON.stringify(crashMarker)};`,
        `const slowCountFile = ${JSON.stringify(slowCountFile)};`,
        `const rl = readline.createInterface({ input: process.stdin });`,
        `const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");`,
        `rl.on("line", (line) => {`,
        `  if (!line.trim()) return;`,
        `  const msg = JSON.parse(line);`,
        `  if (msg.method === "initialize") {`,
        `    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} } } });`,
        `  } else if (msg.method === "tools/list") {`,
        `    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "flaky" }, { name: "slow_write" }] } });`,
        `  } else if (msg.method === "tools/call") {`,
        `    if (msg.params?.name === "flaky") {`,
        `      if (!fs.existsSync(crashMarker)) { fs.writeFileSync(crashMarker, "1"); process.exit(1); }`,
        `      send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "ok:" + (msg.params?.arguments?.n ?? 0) }] } });`,
        `    } else if (msg.params?.name === "slow_write") {`,
        `      fs.appendFileSync(slowCountFile, "1\\n");`,
        `      setTimeout(() => send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "late" }] } }), 2200);`,
        `    }`,
        `  }`,
        `});`,
      ].join("\n"),
      "utf8",
    );

    const mgr = new McpClientManager([{ name: "m", command: process.execPath, args: [script], timeoutMs: 1200 }]);
    try {
      await mgr.connectAll();
      const defs = mgr.createToolDefinitions();
      const flaky = defs.find((d) => d.name === "mcp__m__flaky")!;
      const slow = defs.find((d) => d.name === "mcp__m__slow_write")!;
      const ctx = { workspaceRoot: dir, sessionId: "s", sandbox: new LocalGuardedSandbox() };

      const [r1, r2] = await Promise.all([flaky.execute({ n: 1 }, ctx), flaky.execute({ n: 2 }, ctx)]);
      expect(r1.output).toBe("ok:1");
      expect(r2.output).toBe("ok:2");

      // Slow tool times out once and must NOT be replayed a second time
      await expect(slow.execute({}, ctx)).rejects.toThrow(/timed out/i);
      const count = fs.readFileSync(slowCountFile, "utf8").trim().split(/\r?\n/).filter(Boolean).length;
      expect(count).toBe(1);
    } finally {
      mgr.closeAll();
    }
  }, 20_000);

  it("reports non-zero exit & single crash callback for failed Windows PowerShell commands and breaks Team DAG cycles", async () => {
    const dir = makeTempDir("dc-bg-cycle-");
    const mgr = new BackgroundTaskManager(dir);
    let crashCount = 0;
    mgr.setOnUnexpectedExit(() => { crashCount += 1; });
    try {
      const rec = mgr.startTask("nonexistent_command_xyz_98765", "bad-cmd");
      await mgr.waitForReady(rec.id, 5000, "NEVER");
      await new Promise((r) => setTimeout(r, 150));
      expect(rec.status).toBe("exited");
      expect(rec.exitCode).not.toBe(0);
      expect(crashCount).toBe(1);
    } finally {
      mgr.stopAll();
    }

    const cyclic = [
      { id: "S1", title: "A", description: "A", owner: "w1", role: "general-purpose", scope: "backend" as const, dependsOn: ["S2"] },
      { id: "S2", title: "B", description: "B", owner: "w2", role: "general-purpose", scope: "frontend" as const, dependsOn: ["S1"] },
    ];
    removeCyclicDependencies(cyclic);
    // At least one step must now have 0 dependencies (cycle broken!)
    expect(cyclic.some((s) => s.dependsOn.length === 0)).toBe(true);
  }, 20_000);
});
