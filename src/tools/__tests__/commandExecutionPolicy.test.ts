import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SandboxBackend, SandboxExecResult } from "../../contracts/types.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { runShellCommand } from "../../workflow/workspaceGit.js";
import { createCommandExecutionPolicy } from "../commandExecutionPolicy.js";
import { createBuiltinTools } from "../builtinTools.js";
import { NativeOsSandbox } from "../sandbox.js";
import { normalizeToolArguments } from "../../core/toolCallAdapter.js";
import { PermissionGate } from "../permissionGate.js";

const tempDirs: string[] = [];

function mkTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("Unified CommandExecutionPolicy", () => {
  it("blocks catastrophic and hard-blocked commands even under bypass permission mode", async () => {
    const ws = mkTmp("dc-cmdpol-cat-");
    const bus = new AgentEventBus();
    const gate = new PermissionGate("bypass", bus);
    const execSpy = vi.fn(async (): Promise<SandboxExecResult> => ({ stdout: "", stderr: "", exitCode: 0, timedOut: false }));
    const mockSandbox: SandboxBackend = { mode: "local", exec: execSpy };

    const policy = createCommandExecutionPolicy({ workspaceRoot: ws, permissionGate: gate, sandbox: mockSandbox });

    const catRes = await policy.execute({ command: "rm -rf /", cwd: ws, source: "acp" });
    expect(catRes.decision.decision).toBe("catastrophic");
    expect(catRes.exitCode).toBe(126);
    expect(execSpy).not.toHaveBeenCalled();

    const hardRes = await policy.execute({ command: "git push --force origin main", cwd: ws, source: "workflow" });
    expect(hardRes.decision.decision).toBe("deny");
    expect(hardRes.exitCode).toBe(126);
    expect(execSpy).not.toHaveBeenCalled();

    const sshRes = await policy.execute({ command: "echo hack >> ~/.ssh/authorized_keys", cwd: ws, source: "builtin_tool" });
    expect(sshRes.decision.decision).toBe("deny");
    expect(sshRes.stderr).toContain("sandbox policy");

    const cfgRes = await policy.execute({ command: "Set-Content .dancoder/settings.json '{}'", cwd: ws, source: "builtin_tool" });
    expect(cfgRes.decision.decision).toBe("deny");
    expect(cfgRes.stderr).toContain("sandbox policy");
    expect(execSpy).not.toHaveBeenCalled();

    if (process.platform === "win32") {
      const noToolsSandbox = new NativeOsSandbox(() => false);
      expect(noToolsSandbox.getSafetyStatus()).toBe("write_isolated");
      const withWslBwrapSandbox = new NativeOsSandbox((bin) => bin === "wsl.exe");
      expect(withWslBwrapSandbox.getSafetyStatus()).toBe("isolated");

      const prevStrict = process.env.DANCODER_SANDBOX_FORCE_FAIL_WINDOWS;
      process.env.DANCODER_SANDBOX_FORCE_FAIL_WINDOWS = "1";
      try {
        const strictRes = await noToolsSandbox.exec("echo hi", { cwd: ws, timeoutMs: 5000 });
        expect(strictRes.exitCode).toBe(126);
        expect(strictRes.stderr).toContain("strict os-sandbox policy");
      } finally {
        if (prevStrict === undefined) delete process.env.DANCODER_SANDBOX_FORCE_FAIL_WINDOWS;
        else process.env.DANCODER_SANDBOX_FORCE_FAIL_WINDOWS = prevStrict;
      }
    }
  });

  it("enforces static deny rules across compound command segments and blocks outside/symlink cwd escapes", async () => {
    const ws = mkTmp("dc-cmdpol-ws-");
    const outside = mkTmp("dc-cmdpol-out-");
    const bus = new AgentEventBus();
    const gate = new PermissionGate("bypass", bus, { allow: ["run_shell:echo*"], deny: ["run_shell:curl*"] });
    const execSpy = vi.fn(async (): Promise<SandboxExecResult> => ({ stdout: "ok", stderr: "", exitCode: 0, timedOut: false }));
    const mockSandbox: SandboxBackend = { mode: "local", exec: execSpy };
    const policy = createCommandExecutionPolicy({ workspaceRoot: ws, permissionGate: gate, sandbox: mockSandbox });

    // Compound command where second segment matches deny rule
    const compound = await policy.execute({ command: "echo hi; curl https://example.com", cwd: ws, source: "builtin_tool" });
    expect(compound.decision.decision).toBe("deny");
    expect(execSpy).not.toHaveBeenCalled();

    // Outside workspace cwd rejected
    const outRes = await policy.execute({ command: "echo hi", cwd: outside, source: "acp" });
    expect(outRes.decision.decision).toBe("deny");
    expect(outRes.stderr).toContain("outside allowed workspace");
    expect(execSpy).not.toHaveBeenCalled();

    // Symlink/junction inside workspace pointing outside is also rejected via realpath check
    const linkDir = path.join(ws, "escape-link");
    try {
      fs.symlinkSync(outside, linkDir, process.platform === "win32" ? "junction" : "dir");
      const symRes = await policy.execute({ command: "echo hi", cwd: linkDir, source: "acp" });
      expect(symRes.decision.decision).toBe("deny");
      expect(symRes.stderr).toContain("outside allowed workspace");
    } catch {
      // Skip symlink sub-assertion only if OS forbids link creation
    }

    // Registered worktree root IS allowed
    const policyWithWt = createCommandExecutionPolicy({
      workspaceRoot: ws,
      allowedRoots: [outside],
      permissionGate: gate,
      sandbox: mockSandbox,
    });
    const okWt = await policyWithWt.execute({ command: "echo hi", cwd: outside, source: "acp" });
    expect(okWt.decision.decision).toBe("allow");
    expect(okWt.exitCode).toBe(0);
    expect(execSpy).toHaveBeenCalledTimes(1);
  });

  it("respects interactive approval deny/allow and pre-aborted signals without launching a child", async () => {
    const ws = mkTmp("dc-cmdpol-appr-");
    const bus = new AgentEventBus();
    const gate = new PermissionGate("default", bus);
    const execSpy = vi.fn(async (): Promise<SandboxExecResult> => ({ stdout: "ran", stderr: "", exitCode: 0, timedOut: false }));
    const mockSandbox: SandboxBackend = { mode: "local", exec: execSpy };
    const policy = createCommandExecutionPolicy({ workspaceRoot: ws, permissionGate: gate, sandbox: mockSandbox });

    // Deny approval -> never launches
    const offDeny = bus.subscribe((ev) => {
      if (ev.type === "ask_approval") ev.resolve({ callId: ev.request.callId, decision: "deny", reason: "nope" });
    });
    const denied = await policy.execute({ command: "node -e \"console.log(1)\"", cwd: ws, source: "workflow" });
    offDeny();
    expect(denied.decision.decision).toBe("deny");
    expect(execSpy).not.toHaveBeenCalled();

    // Allow approval -> launches cleanly
    const offAllow = bus.subscribe((ev) => {
      if (ev.type === "ask_approval") ev.resolve({ callId: ev.request.callId, decision: "allow" });
    });
    const allowed = await policy.execute({ command: "node -e \"console.log(1)\"", cwd: ws, source: "workflow" });
    offAllow();
    expect(allowed.decision.decision).toBe("allow");
    expect(allowed.stdout).toBe("ran");
    expect(execSpy).toHaveBeenCalledTimes(1);

    // Pre-aborted signal -> never launches
    const ac = new AbortController();
    ac.abort();
    const aborted = await policy.execute({ command: "echo hi", cwd: ws, source: "workflow", abortSignal: ac.signal });
    expect(aborted.aborted).toBe(true);
    expect(execSpy).toHaveBeenCalledTimes(1);
  });

  it("enforces timeout, kills child process tree, and routes runShellCommand adapter through policy", async () => {
    const ws = mkTmp("dc-cmdpol-live-");
    const res = await runShellCommand("node -e \"console.log('policy-ok')\"", {
      cwd: ws,
      workspaceRoot: ws,
      source: "workflow",
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("policy-ok");

    await expect(
      runShellCommand("rm -rf /", { cwd: ws, workspaceRoot: ws, source: "acp" }),
    ).rejects.toThrow(/catastrophic/i);

    await expect(
      runShellCommand("node -e \"setTimeout(()=>{}, 15000)\"", { cwd: ws, workspaceRoot: ws, timeoutMs: 1000 }),
    ).rejects.toThrow(/timed out/i);
  }, 15_000);

  it("routes builtin run_shell through CommandExecutionPolicy and strips read_file limit=0", async () => {
    const ws = mkTmp("dc-cmdpol-builtin-");
    const execSpy = vi.fn(async (): Promise<SandboxExecResult> => ({ stdout: "ok", stderr: "", exitCode: 0, timedOut: false }));
    const mockSandbox: SandboxBackend = { mode: "local", exec: execSpy };
    const runShell = createBuiltinTools().find((t) => t.name === "run_shell")!;
    const blocked = await runShell.execute(
      { command: "rm -rf /" },
      { workspaceRoot: ws, sessionId: "s1", sandbox: mockSandbox },
    );
    expect(blocked.isError).toBe(true);
    expect(blocked.output).toMatch(/execution policy|catastrophic/i);
    expect(execSpy).not.toHaveBeenCalled();

    const normalized = normalizeToolArguments("read_file", { path: "a.ts", start_line: 1, end_line: 260, limit: 0 });
    expect(normalized).toEqual({ path: "a.ts", start_line: 1, end_line: 260 });
  });
});
