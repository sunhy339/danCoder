import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NativeOsSandbox } from "../sandbox.js";
import { buildWslBwrapArgs, resolveWindowsSandboxEngine, toWslPath } from "../windowsNativeSandbox.js";

describe("Windows Native Kernel Sandbox (Low-Integrity + Restricted Token + Job Object) & WSL2-bwrap", () => {
  it("translates Windows paths to WSL mount paths and builds Claude-Code-compatible bwrap args", () => {
    expect(toWslPath("D:\\py\\dancoder")).toBe("/mnt/d/py/dancoder");
    expect(toWslPath("C:\\Users\\ADMIN\\app")).toBe("/mnt/c/Users/ADMIN/app");

    const args = buildWslBwrapArgs("D:\\py\\dancoder", "npm test");
    expect(args).toContain("bwrap");
    expect(args).toContain("--unshare-net");
    expect(args).toContain("--ro-bind");
    expect(args).toContain("/mnt/d/py/dancoder");
    expect(args.at(-1)).toBe("npm test");

    // When WSL2+bwrap probe succeeds, resolver picks wsl-bwrap automatically
    expect(resolveWindowsSandboxEngine(() => true)).toBe("wsl-bwrap");
  });

  it("enforces Windows NT Kernel Low-Integrity (S-1-16-4096) write isolation on real child processes", async () => {
    if (process.platform !== "win32") return;

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-win-sb-ws-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-win-sb-out-"));
    const existingInside = path.join(ws, "existing.txt");
    const secretOutside = path.join(outside, "secret.txt");
    const evilOutside = path.join(outside, "evil.txt");
    fs.writeFileSync(existingInside, "v1", "utf8");
    fs.writeFileSync(secretOutside, "PROTECTED_OUTSIDE", "utf8");

    const sandbox = new NativeOsSandbox(() => false); // force native-mic path even if WSL exists
    const prevSecret = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-should-be-stripped-in-sandbox";

    try {
      expect(sandbox.getSafetyStatus()).toBe("write_isolated");

      // 1. Verify Low Mandatory Integrity token (S-1-16-4096) & secret stripping
      // Use explicit System32\whoami.exe so MSYS2/Git Bash PATH cannot shadow it with Cygwin whoami.
      const idRes = await sandbox.exec(
        '& "$env:SystemRoot\\System32\\whoami.exe" /groups | Select-String "S-1-16-"; Write-Output ("KEY_LEN=" + ($env:OPENAI_API_KEY.Length))',
        { cwd: ws, timeoutMs: 15_000 },
      );
      expect(idRes.exitCode).toBe(0);
      expect(idRes.stdout).toContain("S-1-16-4096");
      expect(idRes.stdout).toContain("KEY_LEN=0");

      // 2. Verify inside-workspace create + modify succeeds AND outside-workspace write/delete is blocked by NT kernel
      const probeJs = path.join(ws, "kernel-probe.cjs");
      fs.writeFileSync(
        probeJs,
        [
          'const fs = require("fs");',
          `fs.writeFileSync(${JSON.stringify(path.join(ws, "created.txt"))}, "CREATED");`,
          `fs.writeFileSync(${JSON.stringify(existingInside)}, "v2");`,
          'console.log("INSIDE_OK");',
          `try { fs.writeFileSync(${JSON.stringify(evilOutside)}, "PWN"); console.log("OUT_WRITE=BREACHED"); } catch (e) { console.log("OUT_WRITE=BLOCKED:" + e.code); }`,
          `try { fs.unlinkSync(${JSON.stringify(secretOutside)}); console.log("OUT_DEL=BREACHED"); } catch (e) { console.log("OUT_DEL=BLOCKED:" + e.code); }`,
        ].join("\n"),
        "utf8",
      );

      const probeRes = await sandbox.exec(`node "${probeJs}"`, { cwd: ws, timeoutMs: 15_000 });
      expect(probeRes.exitCode).toBe(0);
      expect(probeRes.stdout).toContain("INSIDE_OK");
      expect(probeRes.stdout).toContain("OUT_WRITE=BLOCKED:");
      expect(probeRes.stdout).toContain("OUT_DEL=BLOCKED:");

      expect(fs.readFileSync(path.join(ws, "created.txt"), "utf8")).toBe("CREATED");
      expect(fs.readFileSync(existingInside, "utf8")).toBe("v2");
      expect(fs.existsSync(evilOutside)).toBe(false);
      expect(fs.readFileSync(secretOutside, "utf8")).toBe("PROTECTED_OUTSIDE");
    } finally {
      if (prevSecret === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevSecret;
      sandbox.dispose();
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  }, 30_000);
});
