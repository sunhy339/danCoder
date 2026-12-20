import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";
import { FileStateTracker } from "../../tools/fileStateTracker.js";
import { createBuiltinTools } from "../../tools/builtinTools.js";
import { LocalGuardedSandbox } from "../../tools/sandbox.js";
import { VerifierGate, resolveVerifierTarget } from "../../extensions/verifierGate.js";
import { buildDoctorReport, formatDoctorReport } from "../harnessSensors.js";
import { loadConfig } from "../configLoader.js";
import { handleStudioExtrasRoutes } from "../../desktop/routes/studioExtrasRoutes.js";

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
      // ignore
    }
  }
});

function makeConfig(workspaceRoot: string, patch: Partial<DanCoderConfig> = {}): DanCoderConfig {
  return {
    workspaceRoot,
    apiKey: "test-key",
    baseUrl: "http://127.0.0.1:9999/v1",
    model: "primary-coder-model",
    fastModel: "cheap-fast-model",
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
        name: "gemini-auditor",
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "gem-key",
        defaultModel: "gemini-2.5-pro",
      },
    ],
    sessionsDir: path.join(workspaceRoot, ".dancoder", "sessions"),
    ...patch,
  };
}

function makeMockProvider(name: string, onRequest?: (p: LLMRequestPayload) => void): LLMProvider {
  return {
    name,
    async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
      onRequest?.(payload);
      yield {
        type: "text_delta",
        delta: JSON.stringify({
          passed: true,
          summary: `Verified cleanly by ${name}:${payload.model}`,
          blockingIssues: [],
          suggestions: [],
        }),
      };
      yield { type: "done", finishReason: "stop" };
    },
  };
}

describe("v0.2.13 Module A: monorepo subdirectory AGENTS.md/CLAUDE.md dynamic layering", () => {
  it("injects nested directory rules once per session (outermost-first) without duplicating root rules", async () => {
    const root = makeTempDir("dc-monorepo-rules-");
    fs.writeFileSync(path.join(root, "AGENTS.md"), "ROOT_RULE_SHOULD_NOT_REPEAT", "utf8");
    fs.mkdirSync(path.join(root, "packages", "api", "routes"), { recursive: true });
    fs.mkdirSync(path.join(root, "packages", "web"), { recursive: true });
    fs.writeFileSync(path.join(root, "packages", "api", "AGENTS.md"), "API_LAYER_RULE: Always validate Zod schemas.", "utf8");
    fs.writeFileSync(path.join(root, "packages", "api", "routes", "CLAUDE.md"), "ROUTES_RULE: Return 404 on missing ID.", "utf8");
    fs.writeFileSync(path.join(root, "packages", "api", "routes", "users.ts"), "export const users = [];\n", "utf8");
    fs.writeFileSync(path.join(root, "packages", "api", "routes", "orders.ts"), "export const orders = [];\n", "utf8");
    fs.writeFileSync(path.join(root, "packages", "web", "AGENTS.md"), "WEB_RULE: No native select.", "utf8");

    const tracker = new FileStateTracker();
    const readTool = createBuiltinTools({ fileStateTracker: tracker }).find((t) => t.name === "read_file")!;
    const ctx = { workspaceRoot: root, sessionId: "s1", sandbox: new LocalGuardedSandbox() };

    const first = await readTool.execute({ path: "packages/api/routes/users.ts" }, ctx);
    expect(first.output).not.toContain("ROOT_RULE_SHOULD_NOT_REPEAT");
    expect(first.output).toContain('<directory-rules path="packages/api/AGENTS.md">');
    expect(first.output).toContain("API_LAYER_RULE");
    expect(first.output).toContain('<directory-rules path="packages/api/routes/CLAUDE.md">');
    expect(first.output).toContain("ROUTES_RULE");
    // Outermost parent rule appears before innermost leaf rule
    expect(first.output.indexOf("API_LAYER_RULE")).toBeLessThan(first.output.indexOf("ROUTES_RULE"));

    // Second read in same subdir must be deduplicated
    const second = await readTool.execute({ path: "packages/api/routes/orders.ts" }, ctx);
    expect(second.output).not.toContain("<directory-rules");

    // Reading a rule file directly must not self-duplicate as <directory-rules>
    const directRule = await readTool.execute({ path: "packages/web/AGENTS.md" }, ctx);
    expect(directRule.output).toContain("WEB_RULE");
    expect(directRule.output).not.toContain("<directory-rules");
  });
});

describe("v0.2.13 Module B: cross-model & cross-provider VerifierGate", () => {
  it("resolves verifierProvider + verifierModel + per-call model override and audits via independent provider", async () => {
    const root = makeTempDir("dc-cross-verifier-");
    fs.writeFileSync(path.join(root, "index.ts"), "export const ok = true;\n", "utf8");
    const primaryCalls: LLMRequestPayload[] = [];
    const auditorCalls: LLMRequestPayload[] = [];

    const primaryProvider = makeMockProvider("openai-primary", (p) => primaryCalls.push(p));
    const auditorProvider = makeMockProvider("gemini-auditor", (p) => auditorCalls.push(p));

    const cfg = makeConfig(root, {
      verifierProvider: "gemini-auditor",
      verifierModel: "gemini-2.5-pro-exp",
    });

    // 1. Target resolution priority
    const t1 = resolveVerifierTarget(cfg, primaryProvider, undefined, () => auditorProvider);
    expect(t1.provider).toBe(auditorProvider);
    expect(t1.model).toBe("gemini-2.5-pro-exp");
    expect(t1.providerLabel).toBe("gemini-auditor");

    const tOverride = resolveVerifierTarget(cfg, primaryProvider, "claude-opus-4", () => auditorProvider);
    expect(tOverride.model).toBe("claude-opus-4");

    // 2. End-to-end verify_work tool routes to independent provider & reports model/provider
    const gate = new VerifierGate();
    const verifyTool = gate.createTool({
      config: cfg,
      getProvider: () => primaryProvider,
      resolveProvider: () => auditorProvider,
      getPlanSnapshot: () => null,
    });

    const out = await verifyTool.execute(
      { goal: "Verify index.ts", modified_files: ["index.ts"], model: "gemini-3-pro" },
      { workspaceRoot: root, sessionId: "s1", sandbox: new LocalGuardedSandbox() },
    );
    expect(out.isError).toBe(false);
    expect(primaryCalls).toHaveLength(0);
    expect(auditorCalls).toHaveLength(1);
    expect(auditorCalls[0].model).toBe("gemini-3-pro");
    expect(out.output).toContain("model=gemini-3-pro, provider=gemini-auditor");

    // 3. loadConfig picks up DANCODER_VERIFIER_MODEL / DANCODER_VERIFIER_PROVIDER env vars
    const prevModel = process.env.DANCODER_VERIFIER_MODEL;
    const prevProv = process.env.DANCODER_VERIFIER_PROVIDER;
    process.env.DANCODER_VERIFIER_MODEL = "o3-verifier";
    process.env.DANCODER_VERIFIER_PROVIDER = "gemini-auditor";
    try {
      const loaded = loadConfig({ workspaceRoot: root });
      expect(loaded.verifierModel).toBe("o3-verifier");
      expect(loaded.verifierProvider).toBe("gemini-auditor");
    } finally {
      if (prevModel === undefined) delete process.env.DANCODER_VERIFIER_MODEL;
      else process.env.DANCODER_VERIFIER_MODEL = prevModel;
      if (prevProv === undefined) delete process.env.DANCODER_VERIFIER_PROVIDER;
      else process.env.DANCODER_VERIFIER_PROVIDER = prevProv;
    }
  });
});

describe("v0.2.13 Module C: deep /doctor diagnostics report & GET /api/doctor", () => {
  it("builds structured DoctorReport with actionable warnings and serves GET /api/doctor", async () => {
    const root = makeTempDir("dc-doctor-");
    const cfg = makeConfig(root, {
      autoVerify: true,
      verifierModel: "gemini-2.5-pro",
      verifierProvider: "nonexistent-profile",
      verifyCommands: ["npm test"],
    });

    const report = buildDoctorReport({
      config: cfg,
      providerName: "openai",
      activeToolsCount: 12,
      deferredToolsCount: 18,
      agentTeamEnabled: true,
      permissionMode: "auto-edit",
      lspServers: [
        { languageId: "typescript", extensions: [".ts"], command: "typescript-language-server", resolvedCommand: "typescript-language-server", available: true, source: "local", active: true },
      ],
      mcpSummary: "  [error]     broken-mcp: connection refused",
    });

    expect(report.provider.verifierModel).toBe("gemini-2.5-pro");
    expect(report.security.verifyCommands).toEqual(["npm test"]);
    expect(report.lsp.runningCount).toBe(1);
    expect(report.warnings.some((w) => w.includes("nonexistent-profile"))).toBe(true);
    expect(report.warnings.some((w) => w.includes("MCP"))).toBe(true);

    const formatted = formatDoctorReport(report);
    expect(formatted).toContain("Verifier Gate : autoVerify=ON | model=gemini-2.5-pro | provider=nonexistent-profile");
    expect(formatted).toContain("LSP Servers   : 1/1 active");
    expect(formatted).toContain("Warnings:");

    // Verify GET /api/doctor unified route in studioExtrasRoutes
    let statusCode = 0;
    let body = "";
    const fakeRes = {
      writeHead(code: number) { statusCode = code; },
      end(chunk?: string) { body = chunk ?? ""; },
    } as any;
    const handled = await handleStudioExtrasRoutes({
      method: "GET",
      pathname: "/api/doctor",
      parsedUrl: new URL("http://127.0.0.1/api/doctor"),
      res: fakeRes,
      controller: {
        config: { ...cfg, baseUrl: "" },
        getDoctorReportAsync: async () => report,
      } as any,
    } as any);
    expect(handled).toBe(true);
    expect(statusCode).toBe(200);
    const parsed = JSON.parse(body);
    expect(Array.isArray(parsed.checks)).toBe(true);
    expect(parsed.checks.some((c: { id: string }) => c.id === "verifier")).toBe(true);
    expect(parsed.report.provider.verifierModel).toBe("gemini-2.5-pro");
  });
});
