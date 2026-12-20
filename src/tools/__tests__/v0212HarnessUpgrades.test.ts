import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fastGlobFiles, fastGrepFiles } from "../fastSearch.js";
import { createBuiltinTools } from "../builtinTools.js";
import { LocalGuardedSandbox } from "../sandbox.js";
import { BackgroundTaskManager } from "../../extensions/backgroundTaskManager.js";
import { McpClientManager } from "../../extensions/mcpClient.js";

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

describe("v0.2.12 Module A: ripgrep + .gitignore-aware fast search", () => {
  it("respects .gitignore in both default and JS fallback paths for glob and grep", async () => {
    const dir = makeTempDir("dc-fastsearch-");
    fs.writeFileSync(path.join(dir, ".gitignore"), "ignored_dir/\n*.secret.txt\n", "utf8");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "ignored_dir"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "src", "app.ts"),
      "const header = 1;\nconst NeedleToken = 'alpha[beta]';\nconst footer = 2;\n",
      "utf8",
    );
    fs.writeFileSync(path.join(dir, "src", "other.ts"), "const needleToken = 'lower';\n", "utf8");
    fs.writeFileSync(path.join(dir, "ignored_dir", "hidden.ts"), "const NeedleToken = 'ignored';\n", "utf8");
    fs.writeFileSync(path.join(dir, "leak.secret.txt"), "NeedleToken in ignored file\n", "utf8");

    for (const forceFallback of [false, true]) {
      const globRes = await fastGlobFiles({ searchRoot: dir, pattern: "**/*", forceFallback });
      expect(globRes.files).toContain("src/app.ts");
      expect(globRes.files.some((f) => f.includes("ignored_dir") || f.includes("leak.secret.txt"))).toBe(false);

      // Case-sensitive + filesOnly
      const filesOnlyRes = await fastGrepFiles({
        searchRoot: dir,
        pattern: "NeedleToken",
        filesOnly: true,
        caseSensitive: true,
        forceFallback,
      });
      expect(filesOnlyRes.hits).toEqual(["src/app.ts"]);

      // Context lines
      const ctxRes = await fastGrepFiles({
        searchRoot: dir,
        pattern: "NeedleToken",
        contextLines: 1,
        caseSensitive: true,
        forceFallback,
      });
      const joined = ctxRes.hits.join("\n");
      expect(joined).toContain("const header = 1;");
      expect(joined).toContain("const NeedleToken");
      expect(joined).toContain("const footer = 2;");

      // Invalid regex graceful literal fallback
      const litRes = await fastGrepFiles({
        searchRoot: dir,
        pattern: "alpha[beta",
        forceFallback,
      });
      expect(litRes.hits.some((l) => l.includes("src/app.ts"))).toBe(true);
    }

    // Verify wired builtin tools expose files_only & context_lines
    const tools = createBuiltinTools();
    const grepTool = tools.find((t) => t.name === "grep")!;
    const out = await grepTool.execute(
      { pattern: "NeedleToken", files_only: true, case_sensitive: true },
      { workspaceRoot: dir, sessionId: "test", sandbox: new LocalGuardedSandbox() },
    );
    expect(out.isError).toBeFalsy();
    expect(out.output).toContain("src/app.ts");
    expect(out.output).not.toContain("ignored_dir");
  }, 20_000);
});

describe("v0.2.12 Module B: background task security, wait_for_ready_ms & crash wakeup", () => {
  it("strips API keys from child env and hard-blocks --no-verify", async () => {
    const dir = makeTempDir("dc-bgtask-sec-");
    const mgr = new BackgroundTaskManager(dir);
    expect(() => mgr.startTask("git commit --no-verify -m x")).toThrow(/--no-verify|blocked/i);

    const prevKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-test-secret-should-not-leak";
    try {
      const rec = mgr.startTask(`node -e "console.log('KEY=' + (process.env.OPENAI_API_KEY || 'REDACTED'))"`, "env-check");
      await mgr.waitForReady(rec.id, 5000, "KEY=");
      const out = mgr.getTaskOutput(rec.id, 20);
      expect(out?.output).toContain("KEY=REDACTED");
      expect(out?.output).not.toContain("sk-test-secret-should-not-leak");
    } finally {
      mgr.stopAll();
      if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevKey;
    }
  }, 20_000);

  it("waits for preview URL or ready_pattern and notifies only on unexpected non-zero crash", async () => {
    const dir = makeTempDir("dc-bgtask-ready-");
    const mgr = new BackgroundTaskManager(dir);
    const crashedIds: string[] = [];
    mgr.setOnUnexpectedExit((r) => crashedIds.push(r.id));

    try {
      const tools = mgr.createTools();
      const startTool = tools.find((t) => t.name === "start_background_task")!;
      const res = await startTool.execute(
        {
          label: "mock-dev",
          command: `node -e "setTimeout(() => console.log('Local: http://127.0.0.1:4321/'), 80); setTimeout(() => {}, 5000);"`,
          wait_for_ready_ms: 5000,
        },
        { workspaceRoot: dir, sessionId: "test", sandbox: new LocalGuardedSandbox() },
      );
      expect(res.output).toContain("Detected preview URL: http://127.0.0.1:4321/");
      expect(res.isError).toBe(false);

      // Manually stopping should NOT trigger unexpected exit callback
      mgr.stopTask("mock-dev");
      await new Promise((r) => setTimeout(r, 250));
      expect(crashedIds).not.toContain("mock-dev");

      // Non-zero crash SHOULD trigger unexpected exit callback
      const crashRec = mgr.startTask(`node -e "console.error('boom'); process.exit(2)"`, "crash-job");
      await mgr.waitForReady(crashRec.id, 5000, "NEVER_MATCH");
      await new Promise((r) => setTimeout(r, 100));
      expect(crashedIds).toContain("crash-job");
    } finally {
      mgr.stopAll();
    }
  }, 20_000);
});

describe("v0.2.12 Module C: MCP auto-reconnect, image content blocks & deferred resources", () => {
  it("auto-reconnects after stdio server crash, preserves images, and reads MCP resources", async () => {
    const dir = makeTempDir("dc-mcp-");
    const markerFile = path.join(dir, "crashed-once.flag");
    const serverScript = path.join(dir, "mock-mcp-server.mjs");

    fs.writeFileSync(
      serverScript,
      [
        `import fs from "node:fs";`,
        `import readline from "node:readline";`,
        `const marker = ${JSON.stringify(markerFile)};`,
        `const rl = readline.createInterface({ input: process.stdin });`,
        `const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");`,
        `rl.on("line", (line) => {`,
        `  if (!line.trim()) return;`,
        `  const msg = JSON.parse(line);`,
        `  if (msg.method === "initialize") {`,
        `    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "mock", version: "1.0.0" } } });`,
        `  } else if (msg.method === "tools/list") {`,
        `    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "snap", description: "Return image" }, { name: "crash_once", description: "Crash first time" }] } });`,
        `  } else if (msg.method === "tools/call") {`,
        `    if (msg.params?.name === "snap") {`,
        `      send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "Captured screen" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }] } });`,
        `    } else if (msg.params?.name === "crash_once") {`,
        `      if (!fs.existsSync(marker)) {`,
        `        fs.writeFileSync(marker, "1");`,
        `        process.exit(1);`,
        `      }`,
        `      send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "recovered-after-reconnect" }] } });`,
        `    }`,
        `  } else if (msg.method === "resources/list") {`,
        `    send({ jsonrpc: "2.0", id: msg.id, result: { resources: [{ uri: "memo://status", name: "Status Doc", mimeType: "text/plain" }, { uri: "memo://logo", name: "Logo", mimeType: "image/png" }] } });`,
        `  } else if (msg.method === "resources/read") {`,
        `    if (msg.params?.uri === "memo://status") {`,
        `      send({ jsonrpc: "2.0", id: msg.id, result: { contents: [{ uri: "memo://status", mimeType: "text/plain", text: "All systems green" }] } });`,
        `    } else {`,
        `      send({ jsonrpc: "2.0", id: msg.id, result: { contents: [{ uri: "memo://logo", mimeType: "image/png", blob: "iVBORw0KGgo=" }] } });`,
        `    }`,
        `  }`,
        `});`,
      ].join("\n"),
      "utf8",
    );

    const manager = new McpClientManager([
      { name: "mock", command: process.execPath, args: [serverScript], timeoutMs: 8000 },
    ]);

    try {
      const summary = await manager.connectAll();
      expect(summary.connectedCount).toBe(1);
      expect(summary.toolCount).toBe(2);

      const defs = manager.createToolDefinitions();
      const snapTool = defs.find((d) => d.name === "mcp__mock__snap")!;
      const crashTool = defs.find((d) => d.name === "mcp__mock__crash_once")!;
      const listResTool = defs.find((d) => d.name === "mcp_list_resources")!;
      const readResTool = defs.find((d) => d.name === "mcp_read_resource")!;

      expect(listResTool.deferred).toBe(true);
      expect(readResTool.deferred).toBe(true);
      expect(listResTool.readOnly).toBe(true);

      const ctx = { workspaceRoot: dir, sessionId: "test", sandbox: new LocalGuardedSandbox() };

      // 1. Multimodal image passthrough
      const snapOut = await snapTool.execute({}, ctx);
      expect(snapOut.isError).toBe(false);
      expect(snapOut.output).toContain("Captured screen");
      expect(snapOut.output).toContain("[image: image/png]");
      expect(snapOut.images).toHaveLength(1);
      expect(snapOut.images![0].dataUrl).toBe("data:image/png;base64,iVBORw0KGgo=");

      // 2. Crash + transparent single auto-reconnect
      const recoveredOut = await crashTool.execute({}, ctx);
      expect(recoveredOut.isError).toBe(false);
      expect(recoveredOut.output).toContain("recovered-after-reconnect");

      // 3. MCP resources/list + resources/read (text + image blob)
      const listed = await listResTool.execute({}, ctx);
      expect(listed.output).toContain("memo://status");
      expect(listed.output).toContain("memo://logo");

      const textRes = await readResTool.execute({ server: "mock", uri: "memo://status" }, ctx);
      expect(textRes.output).toContain("All systems green");

      const imgRes = await readResTool.execute({ server: "mock", uri: "memo://logo" }, ctx);
      expect(imgRes.images).toHaveLength(1);
      expect(imgRes.images![0].dataUrl).toBe("data:image/png;base64,iVBORw0KGgo=");
    } finally {
      manager.closeAll();
    }
  }, 20_000);
});
