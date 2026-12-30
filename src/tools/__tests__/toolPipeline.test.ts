import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DanCoderConfig } from "../../contracts/types.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { createBuiltinTools } from "../builtinTools.js";
import { HookEngine } from "../hookEngine.js";
import { PermissionGate, deriveScopeRule } from "../permissionGate.js";
import { LocalGuardedSandbox, NativeOsSandbox, resolveSafePath, resolveSafeReadPath, sanitizeEnvForSandbox } from "../sandbox.js";
import { ToolPipeline } from "../toolPipeline.js";
import { guardToolOutput } from "../../core/outputGuard.js";

function makeConfig(dir: string): DanCoderConfig {
  return {
    workspaceRoot: dir,
    apiKey: "test",
    baseUrl: "http://localhost",
    model: "mock",
    reasoningEffort: "medium",
    permissionMode: "default",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 8000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 20,
    toolOutputMaxBytes: 1024,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    sessionsDir: path.join(dir, ".dancoder", "sessions"),
  };
}

describe("tool_pipeline subsystem", () => {
  it("blocks workspace path traversal escapes while allowing read-only access to trusted skill roots", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-safe-"));
    const skillRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-skill-"));
    const refFile = path.join(skillRoot, "references", "guide.md");
    fs.mkdirSync(path.dirname(refFile), { recursive: true });
    fs.writeFileSync(refFile, "# guide\n", "utf8");

    expect(() => resolveSafePath(tmp, "../outside.txt")).toThrow(/Path escape blocked/);
    expect(() => resolveSafePath(tmp, refFile)).toThrow(/Path escape blocked/);
    expect(resolveSafePath(tmp, "sub/a.txt")).toBe(path.join(tmp, "sub", "a.txt"));

    expect(resolveSafeReadPath(tmp, refFile, [skillRoot])).toBe(refFile);
    expect(() => resolveSafeReadPath(tmp, "../outside.txt", [skillRoot])).toThrow(/Path escape blocked/);
  });

  it("validates schemas, runs Pre/Post hooks, enforces permissions, and executes tools", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-tools-"));
    fs.writeFileSync(path.join(tmp, "hello.txt"), "line1\nhello world\nline3\n", "utf8");

    const cfg = makeConfig(tmp);
    const bus = new AgentEventBus();
    const hooks = new HookEngine(tmp);
    const gate = new PermissionGate("default", bus);
    const sandbox = new LocalGuardedSandbox();
    const outputsDir = path.join(tmp, "outputs");

    // PreToolUse blocks any write to forbidden.txt
    hooks.registerPreTool(({ toolName, args }) => {
      if (toolName === "write_file" && args.path === "forbidden.txt") {
        return { action: "block", reason: "Policy forbids writing forbidden.txt" };
      }
      return { action: "allow" };
    });

    // PostToolUse appends a lint note after edit_file
    hooks.registerPostTool(({ toolName }) => {
      if (toolName === "edit_file") {
        return { extraNotes: ["[PostHook] lint passed"] };
      }
    });

    // Auto-approve edit_file via event bus
    bus.subscribe((ev) => {
      if (ev.type === "ask_approval") {
        ev.resolve({ callId: ev.request.callId, decision: "allow" });
      }
    });

    const pipeline = new ToolPipeline(
      cfg,
      createBuiltinTools(),
      hooks,
      gate,
      sandbox,
      bus,
      () => outputsDir,
      () => "sess_1",
    );

    const batch = await pipeline.executeBatch({
      turnId: "t1",
      step: 1,
      calls: [
        { id: "c1", name: "read_file", arguments: { path: "hello.txt" } },
        { id: "c2", name: "read_file", arguments: {} }, // schema error
        { id: "c3", name: "write_file", arguments: { path: "forbidden.txt", content: "x" } },
        {
          id: "c4",
          name: "edit_file",
          arguments: { path: "hello.txt", old_str: "hello world", new_str: "hi dancoder" },
        },
      ],
    });

    expect(batch.results).toHaveLength(4);
    expect(batch.results[0].isError).toBe(false);
    expect(batch.results[0].content).toContain("hello world");

    expect(batch.results[1].isError).toBe(true);
    expect(batch.results[1].content).toContain("Schema validation failed");

    expect(batch.results[2].isError).toBe(true);
    expect(batch.results[2].content).toContain("Blocked by PreToolUse hook");

    expect(batch.results[3].isError).toBe(false);
    expect(batch.results[3].content).toContain("[PostHook] lint passed");
    expect(fs.readFileSync(path.join(tmp, "hello.txt"), "utf8")).toContain("hi dancoder");
  });

  it("truncates oversized output keeping head+tail and spills full log to disk", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-trunc-"));
    const lines = Array.from({ length: 100 }, (_, i) => `log line ${i + 1}`);
    lines[99] = "FINAL ERROR: build failed at line 100";
    const guarded = guardToolOutput(lines.join("\n"), "call_big", tmp, {
      maxLines: 20,
      maxBytes: 10000,
    });

    expect(guarded.truncated).toBe(true);
    expect(guarded.truncatedRef).toBeDefined();
    expect(fs.existsSync(guarded.truncatedRef!)).toBe(true);
    expect(guarded.content).toContain("log line 1");
    expect(guarded.content).toContain("FINAL ERROR: build failed at line 100");
  });

  it("enforces fine-grained command-prefix session rules without blanket-allowing other commands", async () => {
    expect(deriveScopeRule("run_shell", { command: "Set-Location 'd:\\py'; git status" })).toBe(
      "run_shell:git status",
    );
    expect(deriveScopeRule("run_shell", { command: "winget install VideoLAN.VLC" })).toBe(
      "run_shell:winget install",
    );

    const bus = new AgentEventBus();
    const prompts: string[] = [];
    bus.subscribe((ev) => {
      if (ev.type === "ask_approval") {
        prompts.push(ev.request.scopeRule);
        // Allow python for session, deny winget
        ev.resolve({
          callId: ev.request.callId,
          decision: ev.request.scopeRule === "run_shell:python" ? "allow_session" : "deny",
        });
      }
    });

    const gate = new PermissionGate("default", bus, {
      allow: ["run_shell:git status"],
      deny: ["run_shell:git push"],
    });
    const shellTool = createBuiltinTools().find((t) => t.name === "run_shell")!;

    // Static allow
    const r1 = await gate.authorize({ id: "1", name: "run_shell", arguments: {} }, shellTool, {
      command: "git status",
    });
    expect(r1.decision).toBe("allow");

    // Static deny
    const r2 = await gate.authorize({ id: "2", name: "run_shell", arguments: {} }, shellTool, {
      command: "git push origin main",
    });
    expect(r2.decision).toBe("deny");

    // First python call prompts and grants run_shell:python for session
    const r3 = await gate.authorize({ id: "3", name: "run_shell", arguments: {} }, shellTool, {
      command: "python --version",
    });
    expect(r3.decision).toBe("allow_session");

    // Second python call is auto-allowed without prompting again
    const r4 = await gate.authorize({ id: "4", name: "run_shell", arguments: {} }, shellTool, {
      command: "python app.py",
    });
    expect(r4.decision).toBe("allow");

    // winget install STILL prompts and is denied!
    const r5 = await gate.authorize({ id: "5", name: "run_shell", arguments: {} }, shellTool, {
      command: "winget install VideoLAN.VLC",
    });
    expect(r5.decision).toBe("deny");
    expect(prompts).toEqual(["run_shell:python", "run_shell:winget install"]);
  });

  it("supports atomic multi-edit batching and rolls back completely if any edit fails", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-multiedit-"));
    const file = path.join(tmp, "app.ts");
    fs.writeFileSync(file, "const a = 1;\nconst b = 2;\nconst c = 3;\n", "utf8");

    const editTool = createBuiltinTools().find((t) => t.name === "edit_file")!;
    const ctx = { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() };

    // Failing second edit must leave file completely untouched
    const failRes = await editTool.execute(
      {
        path: "app.ts",
        edits: [
          { old_str: "const a = 1;", new_str: "const a = 10;" },
          { old_str: "const missing = 99;", new_str: "const x = 0;" },
        ],
      },
      ctx,
    );
    expect(failRes.isError).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toContain("const a = 1;");

    // Near-miss edit returns nearest-line snippet to help self-correction
    const nearMissRes = await editTool.execute(
      {
        path: "app.ts",
        old_str: "const b = 2;\nconst wrong_next = 999;",
        new_str: "const b = 20;",
      },
      ctx,
    );
    expect(nearMissRes.isError).toBe(true);
    expect(nearMissRes.output).toContain("Nearest match around line 2");

    // Valid multi-edit applies both atomically
    const okRes = await editTool.execute(
      {
        path: "app.ts",
        edits: [
          { old_str: "const a = 1;", new_str: "const a = 10;" },
          { old_str: "const c = 3;", new_str: "const c = 30;" },
        ],
      },
      ctx,
    );
    expect(okRes.isError).toBeFalsy();
    const updated = fs.readFileSync(file, "utf8");
    expect(updated).toContain("const a = 10;");
    expect(updated).toContain("const b = 2;");
    expect(updated).toContain("const c = 30;");
  });

  it("hides deferred tools from top-level schemas, returns full schema via tool_search without busting KV cache, and executes via call_deferred_tool", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-defer-"));
    const cfg = makeConfig(tmp);
    const bus = new AgentEventBus();
    const hooks = new HookEngine(tmp);
    const gate = new PermissionGate("bypass", bus);
    const sandbox = new LocalGuardedSandbox();

    const pipeline = new ToolPipeline(
      cfg,
      createBuiltinTools(),
      hooks,
      gate,
      sandbox,
      bus,
      () => tmp,
      () => "s1",
    );

    const { z } = await import("zod");
    pipeline.registerTools([
      {
        name: "mcp__github__create_issue",
        description: "Create a GitHub issue in a repository",
        readOnly: false,
        riskLevel: "moderate",
        deferred: true,
        schema: z.object({ title: z.string() }),
        jsonSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
        execute: async (args) => ({ output: `created:${args.title}` }),
      },
    ]);

    const schemasBefore = JSON.stringify(pipeline.getToolSchemas());
    expect(pipeline.getToolSchemas().some((s) => s.name === "mcp__github__create_issue")).toBe(false);
    expect(pipeline.getToolSchemas().some((s) => s.name === "call_deferred_tool")).toBe(true);

    // Search returns full schema in append-only tool_result WITHOUT mutating top-level tool schemas
    const res = await pipeline.executeBatch({
      turnId: "t1",
      step: 1,
      calls: [{ id: "c1", name: "tool_search", arguments: { query: "github issue" } }],
    });
    expect(res.results[0].isError).toBe(false);
    expect(res.results[0].content).toContain("mcp__github__create_issue");
    expect(res.results[0].content).toContain('"title"');
    expect(res.results[0].content).toContain("call_deferred_tool");

    // Top-level schemas stay 100% byte-identical -> zero prompt KV-cache invalidation!
    expect(JSON.stringify(pipeline.getToolSchemas())).toBe(schemasBefore);

    // Invoke via call_deferred_tool seamlessly
    const execRes = await pipeline.executeBatch({
      turnId: "t1",
      step: 2,
      calls: [
        {
          id: "c2",
          name: "call_deferred_tool",
          arguments: { name: "mcp__github__create_issue", arguments: { title: "Fix cache" } },
        },
      ],
    });
    expect(execRes.results[0].isError).toBe(false);
    expect(execRes.results[0].toolName).toBe("mcp__github__create_issue");
    expect(execRes.results[0].content).toBe("created:Fix cache");
  });

  it("supports indentation-tolerant edit_file matching and transactional syntax rollback on broken JSON/JS", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-txedit-"));
    const cfg = makeConfig(tmp);
    const bus = new AgentEventBus();
    const gate = new PermissionGate("bypass", bus);
    const hooks = new HookEngine(tmp, []);
    const sandbox = new LocalGuardedSandbox();
    const pipeline = new ToolPipeline(
      cfg,
      createBuiltinTools(),
      hooks,
      gate,
      sandbox,
      bus,
      () => tmp,
      () => "s1",
    );

    const jsPath = path.join(tmp, "demo.mjs");
    fs.writeFileSync(jsPath, "export function greet(name) {\n    return 'hi ' + name;\n}\n", "utf8");

    // 1. Indentation-insensitive unique match succeeds even when indentation differs
    const okRes = await pipeline.executeBatch({
      turnId: "t1",
      step: 1,
      calls: [
        {
          id: "e1",
          name: "edit_file",
          arguments: {
            path: "demo.mjs",
            old_str: "  return 'hi ' + name;",
            new_str: "    return 'hello ' + name;",
          },
        },
      ],
    });
    expect(okRes.results[0].isError).toBe(false);
    expect(fs.readFileSync(jsPath, "utf8")).toContain("hello ");

    // 2. Syntax-breaking edit triggers transactional rollback and preserves valid file on disk
    const badRes = await pipeline.executeBatch({
      turnId: "t1",
      step: 2,
      calls: [
        {
          id: "e2",
          name: "edit_file",
          arguments: {
            path: "demo.mjs",
            old_str: "return 'hello ' + name;",
            new_str: "return 'hello ' + (((;",
          },
        },
      ],
    });
    expect(badRes.results[0].isError).toBe(true);
    expect(badRes.results[0].content).toContain("Transactional rollback");
    expect(fs.readFileSync(jsPath, "utf8")).toContain("return 'hello ' + name;");

    // Smart Code Outline for large files in read_file
    const bigLines: string[] = [];
    for (let i = 1; i <= 320; i++) bigLines.push(`// filler line ${i}`);
    bigLines.push("export function targetReconciler(items) {");
    bigLines.push("  return items.length;");
    bigLines.push("}");
    fs.writeFileSync(path.join(tmp, "big.mjs"), bigLines.join("\n"), "utf8");
    const readRes = await pipeline.executeBatch({
      turnId: "t_outline",
      step: 1,
      calls: [{ id: "c_read_big", name: "read_file", arguments: { path: "big.mjs" } }],
      abortSignal: new AbortController().signal,
    });
    expect(readRes.results[0].isError).toBe(false);
    expect(readRes.results[0].content).toContain("Outline of remaining lines");
    expect(readRes.results[0].content).toContain("L321: export function targetReconciler");
  });

  it("strips secret environment variables and executes safely in NativeOsSandbox (os-sandbox)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-ossb-test-"));
    const prevSecret = process.env.DANCODER_API_KEY;
    const prevCustom = process.env.TEST_SUPER_SECRET_TOKEN;
    process.env.DANCODER_API_KEY = "sk-leak-check-123";
    process.env.TEST_SUPER_SECRET_TOKEN = "tok-leak-check-456";

    const sb = new NativeOsSandbox();
    try {
      const sanitized = sanitizeEnvForSandbox(tmp);
      expect(sanitized.DANCODER_API_KEY).toBeUndefined();
      expect(sanitized.TEST_SUPER_SECRET_TOKEN).toBeUndefined();
      expect(sanitized.DANCODER_SANDBOX).toBe("os-sandbox");

      const cmd =
        process.platform === "win32"
          ? 'Write-Output ("KEY=" + $env:DANCODER_API_KEY + ";SB=" + $env:DANCODER_SANDBOX)'
          : 'echo "KEY=$DANCODER_API_KEY;SB=$DANCODER_SANDBOX"';
      const res = await sb.exec(cmd, { cwd: tmp, timeoutMs: 10000 });
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toContain("KEY=;SB=os-sandbox");
      expect(res.stdout).not.toContain("sk-leak-check-123");
    } finally {
      sb.dispose();
      if (prevSecret === undefined) delete process.env.DANCODER_API_KEY;
      else process.env.DANCODER_API_KEY = prevSecret;
      if (prevCustom === undefined) delete process.env.TEST_SUPER_SECRET_TOKEN;
      else process.env.TEST_SUPER_SECRET_TOKEN = prevCustom;
    }
  });

  it("supports safe relative cwd in run_shell and rejects escaping or missing cwd", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-shell-cwd-"));
    const sub = path.join(tmp, "backend");
    fs.mkdirSync(sub, { recursive: true });
    const cfg = makeConfig(tmp);
    const bus = new AgentEventBus();
    const gate = new PermissionGate("bypass", bus);
    const hooks = new HookEngine(tmp, []);
    const sandbox = new LocalGuardedSandbox();
    const pipeline = new ToolPipeline(
      cfg,
      createBuiltinTools(),
      hooks,
      gate,
      sandbox,
      bus,
      () => tmp,
      () => "s1",
    );

    const pwdCmd = process.platform === "win32" ? "(Get-Location).Path" : "pwd";
    const okRes = await pipeline.executeBatch({
      turnId: "t_cwd_ok",
      step: 1,
      calls: [{ id: "c1", name: "run_shell", arguments: { command: pwdCmd, cwd: "backend" } }],
    });
    expect(okRes.results[0].isError).toBe(false);
    expect(okRes.results[0].content.toLowerCase()).toContain("backend");

    const missingRes = await pipeline.executeBatch({
      turnId: "t_cwd_missing",
      step: 2,
      calls: [{ id: "c2", name: "run_shell", arguments: { command: pwdCmd, cwd: "does-not-exist" } }],
    });
    expect(missingRes.results[0].isError).toBe(true);
    expect(missingRes.results[0].content).toContain("Working directory does not exist");

    const escapeRes = await pipeline.executeBatch({
      turnId: "t_cwd_escape",
      step: 3,
      calls: [{ id: "c3", name: "run_shell", arguments: { command: pwdCmd, cwd: ".." } }],
    });
    expect(escapeRes.results[0].isError).toBe(true);
    expect(escapeRes.results[0].content).toContain("Path escape blocked");
  });

  it("skips no-op entries inside multi-edit batches and falls back invalid grep regex to literal search", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-edit-grep-"));
    fs.writeFileSync(
      path.join(dir, "sample.gd"),
      'func play():\n\tvar x = card.get("art")\n\treturn x\n',
      "utf8",
    );
    const cfg = makeConfig(dir);
    const bus = new AgentEventBus();
    const gate = new PermissionGate("bypass", bus);
    const hooks = new HookEngine(dir, []);
    const sandbox = new LocalGuardedSandbox();
    const pipeline = new ToolPipeline(
      cfg,
      createBuiltinTools(),
      hooks,
      gate,
      sandbox,
      bus,
      () => dir,
      () => "s1",
    );

    // 1. grep with unclosed parenthesis falls back to literal substring search instead of failing
    const grepRes = await pipeline.executeBatch({
      turnId: "t_grep_literal",
      step: 1,
      calls: [{ id: "g1", name: "grep", arguments: { pattern: 'card.get("art"' } }],
    });
    expect(grepRes.results[0].isError).toBe(false);
    expect(grepRes.results[0].content).toContain("fell back to literal substring search");
    expect(grepRes.results[0].content).toContain('sample.gd:2: var x = card.get("art")');

    // 2. edit_file batch with one no-op item + one real edit succeeds and skips the no-op
    await pipeline.executeBatch({
      turnId: "t_read_first",
      step: 2,
      calls: [{ id: "r1", name: "read_file", arguments: { path: "sample.gd" } }],
    });
    const editRes = await pipeline.executeBatch({
      turnId: "t_batch_noop",
      step: 3,
      calls: [
        {
          id: "e1",
          name: "edit_file",
          arguments: {
            path: "sample.gd",
            edits: [
              { old_str: "func play():", new_str: "func play():" },
              { old_str: "    return x", new_str: "    return x + 1" },
            ],
          },
        },
      ],
    });
    expect(editRes.results[0].isError).toBe(false);
    expect(editRes.results[0].content).toContain("skipped 1 no-op edit");
    const updated = fs.readFileSync(path.join(dir, "sample.gd"), "utf8");
    expect(updated).toContain("\treturn x + 1");
  });

  it("replaces static permission rules cleanly on workspace switch and refuses persisting compound/protected/dangerous rules", async () => {
    const bus = new AgentEventBus();
    const persisted: string[] = [];
    const gate = new PermissionGate("default", bus, { allow: ["run_shell:python"], deny: [] }, (r) => persisted.push(r));
    const shellTool = { name: "run_shell", description: "sh", readOnly: false, riskLevel: "high" as const, schema: {} as any, jsonSchema: {}, execute: async () => ({ output: "ok" }) };
    const writeTool = { name: "write_file", description: "wf", readOnly: false, riskLevel: "moderate" as const, schema: {} as any, jsonSchema: {}, execute: async () => ({ output: "ok" }) };

    // 1. replaceStaticRules drops old project allow rules and enforces new project deny rules
    expect(gate.wouldAutoAllow(shellTool, { command: "python a.py" })).toBe(true);
    gate.replaceStaticRules({ allow: [], deny: ["run_shell:python"] });
    expect(gate.wouldAutoAllow(shellTool, { command: "python a.py" })).toBe(false);
    const denied = await gate.authorize({ id: "c1", name: "run_shell", arguments: { command: "python a.py" } }, shellTool, { command: "python a.py" });
    expect(denied.decision).toBe("deny");
    expect(denied.decisionSource).toBe("static_deny");

    // 2. Compound command shows ALL segment scope rules and refuses allow_always persistence
    gate.replaceStaticRules({ allow: [], deny: [] });
    const seenScopes: string[] = [];
    const unsub = bus.subscribe((ev) => {
      if (ev.type === "ask_approval") {
        seenScopes.push(ev.request.scopeRule);
        ev.resolve({ callId: ev.request.callId, decision: "allow_always" });
      }
    });
    const comp = await gate.authorize(
      { id: "c2", name: "run_shell", arguments: { command: "git status; rm temp.txt" } },
      shellTool,
      { command: "git status; rm temp.txt" },
    );
    expect(comp.decision).toBe("allow_always");
    expect(seenScopes[0]).toBe("run_shell:git status + run_shell:rm");
    expect(persisted).toHaveLength(0);
    expect(gate.getSessionAllowed()).toHaveLength(0);

    // 3. Protected path (.env & .husky/pre-commit) also refuses allow_always persistence
    await gate.authorize(
      { id: "c3", name: "write_file", arguments: { path: ".env" } },
      writeTool,
      { path: ".env" },
    );
    await gate.authorize(
      { id: "c4", name: "write_file", arguments: { path: ".husky/pre-commit" } },
      writeTool,
      { path: ".husky/pre-commit" },
    );
    expect(persisted).toHaveLength(0);

    // 4. npm run <script> derives 3-word scope rule (so allowing build never auto-allows deploy)
    expect(deriveScopeRule("run_shell", { command: "npm run build" })).toBe("run_shell:npm run build");
    expect(deriveScopeRule("run_shell", { command: "pnpm run test" })).toBe("run_shell:pnpm run test");
    unsub();
  });

  it("blocks catastrophic commands in DockerSandbox and protects .husky/git config core.hooksPath without false-positiving quoted commit messages", async () => {
    const { DockerSandbox } = await import("../sandbox.js");
    const { getHardBlockedShellReason, getProtectedWritePathReason } = await import("../securityPolicies.js");
    const docker = new DockerSandbox("node:20");
    const cat = await docker.exec("rm -rf /", { cwd: process.cwd(), timeoutMs: 2000 });
    expect(cat.exitCode).toBe(126);
    expect(cat.stderr).toContain("catastrophic");

    expect(getProtectedWritePathReason(".husky/pre-commit")).toContain(".husky");
    expect(getHardBlockedShellReason("git config core.hooksPath /dev/null")).toContain("core.hooksPath");
    // Quoted commit message mentioning "; git push -f" must NOT false-positive
    expect(getHardBlockedShellReason('git commit -m "docs: mention ; git push -f in guide"')).toBeNull();
  });
});
