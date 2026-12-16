import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AgentEventBus } from "../../core/eventBus.js";
import { createBuiltinTools } from "../builtinTools.js";
import { sanitizeImageOutputPath } from "../imageGenTool.js";
import { PermissionGate, deriveAllScopeRules, deriveScopeRule, isSafeReadOnlyShellCommand } from "../permissionGate.js";
import { LocalGuardedSandbox, resolveSafePath, resolveSafeReadPath } from "../sandbox.js";
import { createWebTools, isBlockedIpAddress, isBlockedWebFetchUrl } from "../webTools.js";
import { buildCaptureWindowScript } from "../windowCaptureTool.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("Track 1 Hardening: Sandbox, Permissions, SSRF & Tool Safety", () => {
  it("blocks symlink/junction directory escapes in resolveSafePath, resolveSafeReadPath, and sanitizeImageOutputPath", () => {
    const workspace = makeTempDir("dancoder-ws-");
    const outside = makeTempDir("dancoder-outside-");
    fs.writeFileSync(path.join(outside, "secret.txt"), "SECRET", "utf8");

    const linkDir = path.join(workspace, "linked-out");
    // Use "junction" on Windows (works without admin privileges) and "dir" on POSIX
    fs.symlinkSync(outside, linkDir, process.platform === "win32" ? "junction" : "dir");

    expect(() => resolveSafePath(workspace, "linked-out/secret.txt")).toThrow(/Path escape blocked/);
    expect(() => resolveSafePath(workspace, "linked-out/new-subdir/evil.txt")).toThrow(/Path escape blocked/);
    expect(() => resolveSafeReadPath(workspace, "linked-out/secret.txt", [])).toThrow(/Path escape blocked/);
    expect(() => sanitizeImageOutputPath(workspace, "linked-out/out.png")).toThrow(/Refusing to write image outside workspace/);

    // Legitimate path inside workspace still resolves cleanly
    expect(resolveSafePath(workspace, "sub/ok.txt")).toBe(path.join(workspace, "sub", "ok.txt"));
  });

  it("preserves non-zero exit code when a PowerShell cmdlet fails ($? == false, $LASTEXITCODE == null)", async () => {
    if (process.platform !== "win32") return;
    const dir = makeTempDir("dancoder-ps-exit-");
    const sandbox = new LocalGuardedSandbox();

    const failRes = await sandbox.exec(
      `Get-Item -Path "${path.join(dir, "definitely-does-not-exist-xyz.txt")}"`,
      { cwd: dir, timeoutMs: 10_000 },
    );
    expect(failRes.exitCode).not.toBe(0);

    const okRes = await sandbox.exec(`Write-Output "ps-ok"`, { cwd: dir, timeoutMs: 10_000 });
    expect(okRes.exitCode).toBe(0);
    expect(okRes.stdout).toContain("ps-ok");
  });

  it("blocks $var = <cmd> bypass, path-spoofed binaries (./ls.exe, .\\git status), backticks, and process substitution", async () => {
    const bus = new AgentEventBus();
    const gate = new PermissionGate("default", bus, {
      allow: ["run_shell:git status", "run_shell:echo", "run_shell:ls"],
      deny: ["run_shell:rm"],
    });
    const shellTool = createBuiltinTools().find((t) => t.name === "run_shell")!;

    // 1. $var = <cmd> bypass blocked; strict literal assignment still allowed
    expect(deriveAllScopeRules("run_shell", { command: "$x = rm -rf src; git status" })).toEqual([
      "run_shell:rm",
      "run_shell:git status",
    ]);
    expect(gate.wouldAutoAllow(shellTool, { command: "$x = rm -rf src; git status" })).toBe(false);
    expect(deriveAllScopeRules("run_shell", { command: "$x = 'hello'; git status" })).toEqual(["run_shell:git status"]);
    expect(gate.wouldAutoAllow(shellTool, { command: "$x = 'hello'; git status" })).toBe(true);
    expect(gate.wouldAutoAllow(shellTool, { command: "$n = 42; git status" })).toBe(true);
    expect(gate.wouldAutoAllow(shellTool, { command: '$x = "$(whoami)"; git status' })).toBe(false);

    // 2. Local binary spoofing blocked in both isSafeReadOnlyShellCommand and scope rule derivation
    expect(isSafeReadOnlyShellCommand("./ls.exe")).toBe(false);
    expect(isSafeReadOnlyShellCommand(".\\git status")).toBe(false);
    expect(isSafeReadOnlyShellCommand("/tmp/ls")).toBe(false);
    expect(deriveScopeRule("run_shell", { command: "./ls.exe" })).toBe("run_shell:./ls.exe");
    expect(deriveScopeRule("run_shell", { command: ".\\git status" })).toBe("run_shell:.\\git");
    expect(gate.wouldAutoAllow(shellTool, { command: "./ls.exe" })).toBe(false);
    expect(gate.wouldAutoAllow(shellTool, { command: ".\\git status" })).toBe(false);

    // 3. Backtick command substitution and <(...) / >(...) process substitution blocked from auto-allow
    expect(gate.wouldAutoAllow(shellTool, { command: "echo `whoami`" })).toBe(false);
    expect(gate.wouldAutoAllow(shellTool, { command: "echo <(cat /etc/passwd)" })).toBe(false);
    expect(gate.wouldAutoAllow(shellTool, { command: "echo >(tee pwn.txt)" })).toBe(false);
  });

  it("hardens web_fetch SSRF checks across loopback, RFC1918, CGNAT, link-local, ULA, and redirects", async () => {
    expect(isBlockedWebFetchUrl("http://127.0.0.1:8080/")).toContain("loopback");
    expect(isBlockedWebFetchUrl("http://localhost:3000/")).toContain("loopback");
    expect(isBlockedWebFetchUrl("http://[::1]:8080/")).toContain("loopback");
    expect(isBlockedWebFetchUrl("http://[::ffff:127.0.0.1]/")).toContain("loopback");
    expect(isBlockedWebFetchUrl("http://10.0.0.1/")).toContain("RFC1918");
    expect(isBlockedWebFetchUrl("http://172.16.5.1/")).toContain("RFC1918");
    expect(isBlockedWebFetchUrl("http://192.168.1.1/")).toContain("RFC1918");
    expect(isBlockedWebFetchUrl("http://100.64.0.1/")).toContain("CGNAT");
    expect(isBlockedWebFetchUrl("http://169.254.169.254/latest/meta-data/")).toContain("Blocked cloud metadata");
    expect(isBlockedWebFetchUrl("http://0.0.0.0/")).toContain("unspecified");
    expect(isBlockedIpAddress("::")).toContain("unspecified");
    expect(isBlockedIpAddress("fe80::1")).toContain("link-local");
    expect(isBlockedIpAddress("fc00::1")).toContain("ULA");
    expect(isBlockedIpAddress("fd12:3456::1")).toContain("ULA");
    expect(isBlockedIpAddress("93.184.216.34")).toBeNull();

    // Redirect hop re-validation blocks redirect to blocked target (e.g. cloud metadata)
    const server = http.createServer((_req, res) => {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
      res.end("redirect");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
      const [, webFetch] = createWebTools({}, { allowLoopback: true });
      const ctx = { workspaceRoot: os.tmpdir(), sessionId: "s1", sandbox: new LocalGuardedSandbox() };
      const res = await webFetch.execute({ url: `http://127.0.0.1:${port}/redir` }, ctx);
      expect(res.isError).toBe(true);
      expect(res.output).toContain("Blocked cloud metadata");
    } finally {
      server.close();
    }
  });

  it("blocks Windows reserved device names in read_file, skips binary files/honors abort in grep, and uses GetImageEncoders in windowCaptureTool", async () => {
    const dir = makeTempDir("dancoder-builtin-hardening-");
    fs.writeFileSync(path.join(dir, "text.txt"), "needle_here\n", "utf8");
    fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.from([0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x00, 0x01]));

    const tools = createBuiltinTools();
    const readTool = tools.find((t) => t.name === "read_file")!;
    const grepTool = tools.find((t) => t.name === "grep")!;
    const ctx = { workspaceRoot: dir, sessionId: "s1", sandbox: new LocalGuardedSandbox() };

    for (const dev of ["CON", "NUL", "PRN", "AUX", "COM1", "LPT9", "CONIN$", "CONOUT$", "sub/CON.txt"]) {
      const res = await readTool.execute({ path: dev }, ctx);
      expect(res.isError).toBe(true);
      expect(res.output).toContain("device file");
    }

    const grepRes = await grepTool.execute({ pattern: "needle" }, ctx);
    expect(grepRes.isError).toBeFalsy();
    expect(grepRes.output).toContain("text.txt");
    expect(grepRes.output).not.toContain("bin.dat");

    const ac = new AbortController();
    ac.abort();
    const abortedGrep = await grepTool.execute({ pattern: "needle" }, { ...ctx, abortSignal: ac.signal });
    expect(abortedGrep.isError).toBe(true);
    expect(abortedGrep.output).toContain("cancelled");

    // Verify SaveJpeg uses GetImageEncoders() rather than GetImageDecoders()
    const psScript = buildCaptureWindowScript({ title: "Test", maxWidth: 1280, outPngPath: "out.png" });
    expect(psScript).toContain("ImageCodecInfo.GetImageEncoders()");
    expect(psScript).not.toContain("ImageCodecInfo.GetImageDecoders()");
  });
});
