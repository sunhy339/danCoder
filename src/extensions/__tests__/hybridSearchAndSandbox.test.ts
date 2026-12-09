import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  RepoMapEngine,
  computeHashedVector,
  expandBilingualQueryTokens,
} from "../repoMap.js";
import {
  buildDockerRunArgs,
  resolveContainerWorkdir,
  sanitizeEnvForSandbox,
} from "../../tools/sandbox.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("Stage 6: Hybrid Bilingual Code Search (RRF) & Unattended Sandbox Hardening", () => {
  it("retrieves English code files accurately from Chinese engineering intent queries and fuzzy abbreviations via RRF", () => {
    const dir = makeTempDir("dancoder-hybrid-search-");
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "src", "circuitBreaker.ts"),
        [
          "export class RateLimitCircuitBreaker {",
          "  private failures = 0;",
          "  checkThrottleAndTrip(limit: number): boolean {",
          "    return this.failures >= limit;",
          "  }",
          "}",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "src", "authService.ts"),
        [
          "export async function authenticateUser(token: string): Promise<boolean> {",
          "  if (!token.startsWith('Bearer ')) return false;",
          "  return verifyOAuthCredential(token);",
          "}",
          "function verifyOAuthCredential(t: string): boolean { return t.length > 10; }",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "src", "mathUtils.ts"),
        "export function addNumbers(a: number, b: number): number { return a + b; }\n",
        "utf8",
      );

      // Verify bilingual expansion
      const exp = expandBilingualQueryTokens("限流熔断");
      expect(exp.expanded).toContain("breaker");
      expect(exp.expanded).toContain("limit");

      // Verify vector normalization
      const v = computeHashedVector(["authenticate", "token"]);
      let normSq = 0;
      for (const x of v) normSq += x * x;
      expect(normSq).toBeCloseTo(1, 3);

      const engine = new RepoMapEngine(dir);

      // Chinese intent query -> hits English circuitBreaker.ts at #1
      const breakerHits = engine.searchCodebase("限流熔断", 5);
      expect(breakerHits.length).toBeGreaterThan(0);
      expect(breakerHits[0].relPath).toBe("src/circuitBreaker.ts");

      // Chinese intent query -> hits English authService.ts at #1
      const authHits = engine.searchCodebase("登录鉴权", 5);
      expect(authHits.length).toBeGreaterThan(0);
      expect(authHits[0].relPath).toBe("src/authService.ts");

      // Fuzzy/abbreviation English query -> hits authenticateUser
      const fuzzyHits = engine.searchCodebase("auth credential", 5);
      expect(fuzzyHits.length).toBeGreaterThan(0);
      expect(fuzzyHits[0].relPath).toBe("src/authService.ts");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hardens Docker sandbox run args, maps nested container workdirs safely, and strips provider/tool secrets", () => {
    const root = path.resolve(os.tmpdir(), "dancoder-sbx-root");

    // 1. Hardened default docker args (network none + cap-drop ALL + no-new-privileges + pids/mem/cpu/tmpfs)
    const args = buildDockerRunArgs(root, "node:22-alpine");
    expect(args).toContain("--cap-drop");
    expect(args).toContain("ALL");
    expect(args).toContain("no-new-privileges:true");
    expect(args).toContain("--pids-limit");
    expect(args).toContain("256");
    expect(args).toContain("--memory");
    expect(args).toContain("2g");
    expect(args).toContain("--cpus");
    expect(args).toContain("--network");
    expect(args).toContain("none");
    expect(args.some((a) => a.startsWith("/tmp:rw,noexec,nosuid"))).toBe(true);

    // Optional network allow omits --network none
    const netArgs = buildDockerRunArgs(root, "node:22-alpine", { allowNetwork: true, memoryLimit: "4g", pidsLimit: 512 });
    expect(netArgs).not.toContain("--network");
    expect(netArgs).toContain("4g");
    expect(netArgs).toContain("512");

    // 2. Container workdir mapping + escape rejection
    expect(resolveContainerWorkdir(root, root)).toBe("/workspace");
    expect(resolveContainerWorkdir(root, path.join(root, "web", "src"))).toBe("/workspace/web/src");
    expect(() => resolveContainerWorkdir(root, path.resolve(root, "..", "escape"))).toThrow(/outside mounted workspace/i);

    // 3. Expanded secret stripping in NativeOsSandbox
    const prevEnv = {
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
      NPM_TOKEN: process.env.NPM_TOKEN,
      SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
      DOCKER_AUTH_CONFIG: process.env.DOCKER_AUTH_CONFIG,
    };
    try {
      process.env.GEMINI_API_KEY = "gem-secret";
      process.env.DEEPSEEK_API_KEY = "ds-secret";
      process.env.DASHSCOPE_API_KEY = "qwen-secret";
      process.env.NPM_TOKEN = "npm-secret";
      process.env.SSH_AUTH_SOCK = "/tmp/ssh.sock";
      process.env.DOCKER_AUTH_CONFIG = "{}";

      const clean = sanitizeEnvForSandbox(os.tmpdir());
      expect(clean.GEMINI_API_KEY).toBeUndefined();
      expect(clean.DEEPSEEK_API_KEY).toBeUndefined();
      expect(clean.DASHSCOPE_API_KEY).toBeUndefined();
      expect(clean.NPM_TOKEN).toBeUndefined();
      expect(clean.SSH_AUTH_SOCK).toBeUndefined();
      expect(clean.DOCKER_AUTH_CONFIG).toBeUndefined();
      expect(clean.DANCODER_SANDBOX).toBe("os-sandbox");
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
