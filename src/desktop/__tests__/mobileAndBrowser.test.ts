import http from "node:http";
import os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import type { DanCoderConfig, SandboxBackend } from "../../contracts/types.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { HookEngine } from "../../tools/hookEngine.js";
import { PermissionGate } from "../../tools/permissionGate.js";
import { ToolPipeline } from "../../tools/toolPipeline.js";
import { BROWSER_TOOL_NAMES, BrowserController } from "../../tools/browserController.js";
import { MobileGateway } from "../mobileGateway.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function startMockLocalBridge(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/api/state") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true, model: "test-model", sessionId: "sess_test" }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  return {
    port: addr.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function createTestToolPipeline(): ToolPipeline {
  const workspaceRoot = os.tmpdir();
  const config: DanCoderConfig = {
    workspaceRoot,
    apiKey: "test",
    baseUrl: "http://127.0.0.1:9999/v1",
    model: "test-model",
    reasoningEffort: "none",
    permissionMode: "bypass",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 128000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 32000,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    sessionsDir: workspaceRoot,
  };
  const eventBus = new AgentEventBus();
  const hookEngine = new HookEngine(workspaceRoot, []);
  const permissionGate = new PermissionGate("bypass", eventBus, { allow: [], deny: [] });
  const sandbox: SandboxBackend = {
    mode: "local",
    exec: async () => ({ stdout: "", stderr: "", exitCode: 0, timedOut: false }),
  };

  return new ToolPipeline(
    config,
    [],
    hookEngine,
    permissionGate,
    sandbox,
    eventBus,
    () => workspaceRoot,
    () => "sess_test",
  );
}

describe("MobileGateway", () => {
  it("enforces token auth, proxies /api/state, generates QR code, and rotates tokens cleanly", async () => {
    const localBridge = await startMockLocalBridge();
    cleanups.push(() => localBridge.close());

    const gateway = new MobileGateway({ getLocalPort: () => localBridge.port });
    cleanups.push(async () => {
      await gateway.stop();
    });

    const initial = await gateway.getStatus();
    expect(initial.enabled).toBe(false);
    expect(initial.lanUrl).toBeNull();
    expect(initial.qrDataUrl).toBeNull();

    const started = await gateway.start();
    expect(started.enabled).toBe(true);
    expect(started.port).toBeGreaterThan(0);
    expect(started.lanUrl).toContain(`/m?token=${encodeURIComponent(gateway.getToken())}`);
    expect(started.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    const baseUrl = `http://127.0.0.1:${started.port}`;
    const token = gateway.getToken();

    // Unauthenticated requests must be rejected with 401
    const unauthM = await fetch(`${baseUrl}/m`);
    expect(unauthM.status).toBe(401);

    const unauthApi = await fetch(`${baseUrl}/api/state`);
    expect(unauthApi.status).toBe(401);

    // Authenticated /m returns H5 page and sets HttpOnly cookie
    const authM = await fetch(`${baseUrl}/m?token=${encodeURIComponent(token)}`);
    expect(authM.status).toBe(200);
    const html = await authM.text();
    expect(html).toContain("DanCoder Mobile");
    const setCookie = authM.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("dc_mobile_token=");
    expect(setCookie).toContain("HttpOnly");

    // Proxied /api/state with Bearer header returns local bridge JSON
    const bearerRes = await fetch(`${baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(bearerRes.status).toBe(200);
    const stateJson = (await bearerRes.json()) as { ok: boolean; model: string };
    expect(stateJson.ok).toBe(true);
    expect(stateJson.model).toBe("test-model");

    // Proxied /api/state with Cookie also succeeds
    const cookieRes = await fetch(`${baseUrl}/api/state`, {
      headers: { Cookie: `dc_mobile_token=${encodeURIComponent(token)}` },
    });
    expect(cookieRes.status).toBe(200);

    // Rotate token invalidates old token and activates new token + QR
    const oldToken = token;
    const rotated = await gateway.rotateToken();
    const newToken = gateway.getToken();
    expect(newToken).not.toBe(oldToken);
    expect(rotated.lanUrl).toContain(encodeURIComponent(newToken));
    expect(rotated.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    const oldTokenRes = await fetch(`${baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${oldToken}` },
    });
    expect(oldTokenRes.status).toBe(401);

    const newTokenRes = await fetch(`${baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${newToken}` },
    });
    expect(newTokenRes.status).toBe(200);

    const stopped = await gateway.stop();
    expect(stopped.enabled).toBe(false);
    expect(stopped.port).toBeNull();
  });
});

describe("BrowserController", () => {
  it("keeps zero browser tools registered by default, dynamically registers 5 tools when enabled, and unregisters cleanly when disabled", async () => {
    const pipeline = createTestToolPipeline();
    const browserCtrl = new BrowserController(pipeline, os.tmpdir());
    cleanups.push(async () => {
      await browserCtrl.dispose();
    });

    // Default-off invariant: zero browser tools registered (zero LLM token overhead)
    expect(browserCtrl.getStatus().enabled).toBe(false);
    const initialBrowserTools = pipeline
      .getToolSchemas()
      .filter((t) => t.name.startsWith("browser_"));
    expect(initialBrowserTools).toHaveLength(0);

    // Enable -> 5 browser tools dynamically registered
    const enabledStatus = await browserCtrl.setEnabled(true, {
      headless: true,
      channel: "chrome",
      cdpUrl: "http://127.0.0.1:9222",
    });
    expect(enabledStatus.enabled).toBe(true);
    expect(enabledStatus.headless).toBe(true);
    expect(enabledStatus.channel).toBe("chrome");
    expect(enabledStatus.cdpUrl).toBe("http://127.0.0.1:9222");

    const activeBrowserNames = pipeline
      .getToolSchemas()
      .map((t) => t.name)
      .filter((n) => n.startsWith("browser_"))
      .sort();
    expect(activeBrowserNames).toEqual([...BROWSER_TOOL_NAMES].sort());
    expect(activeBrowserNames).toHaveLength(5);

    // Disable -> all 5 browser tools cleanly unregistered
    const disabledStatus = await browserCtrl.setEnabled(false);
    expect(disabledStatus.enabled).toBe(false);
    const remainingBrowserTools = pipeline
      .getToolSchemas()
      .filter((t) => t.name.startsWith("browser_"));
    expect(remainingBrowserTools).toHaveLength(0);
    expect(pipeline.listTools().filter((t) => t.name.startsWith("browser_"))).toHaveLength(0);
  });
});
