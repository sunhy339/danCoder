import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { AgentController } from "../../input/agentController.js";
import { loadConfig } from "../../input/configLoader.js";
import { AcpHarnessManager } from "../../extensions/acpHarnessManager.js";
import type { ResumeTarget } from "../../workflow/resume.js";
import { startDesktopBridgeServer } from "../bridgeServer.js";
import { ImBotManager, ImMessageBuffer } from "../imBotManager.js";
import { MobileGateway } from "../mobileGateway.js";
import { renderMobileH5Html } from "../mobileH5Template.js";
import { handleAcpWorkflowRoutes } from "../routes/acpWorkflowRoutes.js";
import type { RouteContext } from "../routes/routeContext.js";
import { matchesCron } from "../schedulerEngine.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

describe("Track 4 Pre-Freeze Hardening Regressions", () => {
  it("preserves •••• masked secrets in ImBotManager.updateConfig and updates ImMessageBuffer onFlush", async () => {
    const manager = new ImBotManager({
      getStatusText: () => "ok",
      interruptCurrent: () => {},
      startNewSession: () => "s1",
      runPromptAndGetReply: async () => "ok",
    });
    cleanups.push(() => manager.dispose());

    // Stub saveConfig so test never touches user's ~/.dancoder/im-config.json
    vi.spyOn(manager as unknown as { saveConfig: () => void }, "saveConfig").mockImplementation(() => {});

    // Set real secrets directly in memory
    await manager.updateConfig({
      telegram: { enabled: false, botToken: "123456:ABCDEF-real-secret-token", allowedChatIds: "", proxyUrl: "", autoStart: false },
      feishu: { enabled: false, webhookUrl: "", secret: "shortsec" },
      feishuApp: { enabled: false, appId: "cli_123", appSecret: "real-feishu-app-secret-9999", domain: "feishu", autoStart: false },
      dingtalk: { enabled: false, webhookUrl: "", secret: "SEC-real-dingtalk-secret-42" },
    });

    const snap = manager.getStatus();
    expect(snap.config.telegram.botToken).toContain("••••");
    expect(snap.config.feishu.secret).toBe("••••");
    expect(snap.config.feishuApp.appSecret).toContain("••••");
    expect(snap.config.dingtalk.secret).toContain("••••");

    // Re-submit masked values as the UI does on save
    await manager.updateConfig({
      telegram: { ...snap.config.telegram, allowedChatIds: "1001" },
      feishu: { ...snap.config.feishu },
      feishuApp: { ...snap.config.feishuApp },
      dingtalk: { ...snap.config.dingtalk },
    });

    const internalCfg = (manager as unknown as {
      config: {
        telegram: { botToken: string; allowedChatIds: string };
        feishu: { secret: string };
        feishuApp: { appSecret: string };
        dingtalk: { secret: string };
      };
    }).config;
    expect(internalCfg.telegram.botToken).toBe("123456:ABCDEF-real-secret-token");
    expect(internalCfg.telegram.allowedChatIds).toBe("1001");
    expect(internalCfg.feishu.secret).toBe("shortsec");
    expect(internalCfg.feishuApp.appSecret).toBe("real-feishu-app-secret-9999");
    expect(internalCfg.dingtalk.secret).toBe("SEC-real-dingtalk-secret-42");

    // ImMessageBuffer uses the latest onFlush callback on burst pushes
    const buf = new ImMessageBuffer(25);
    cleanups.push(() => buf.clear());
    const calls: string[] = [];
    await new Promise<void>((resolve) => {
      buf.push("chat1", "first", (m) => calls.push(`cb1:${m}`));
      buf.push("chat1", "second", (m) => {
        calls.push(`cb2:${m}`);
        resolve();
      });
    });
    expect(calls).toEqual(["cb2:first\nsecond"]);
  });

  it("renders mobile H5 without escHtml ReferenceError and allows /api/search-files on MobileGateway", async () => {
    const html = renderMobileH5Html();
    expect(html).not.toContain("escHtml");
    expect(html).toContain("&quot;");
    expect(html).toContain("&#39;");
    expect(html).toContain("history.replaceState");

    const localBridge = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/search-files" || url.pathname === "/api/git-diff" || url.pathname === "/api/git-changes") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, path: url.pathname }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => localBridge.listen(0, "127.0.0.1", resolve));
    const localPort = (localBridge.address() as { port: number }).port;
    cleanups.push(() => new Promise<void>((resolve) => localBridge.close(() => resolve())));

    const gateway = new MobileGateway({ getLocalPort: () => localPort });
    cleanups.push(async () => { await gateway.stop(); });
    const status = await gateway.start();
    const base = `http://127.0.0.1:${status.port}`;
    const token = gateway.getToken();

    const searchRes = await fetch(`${base}/api/search-files?q=foo`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(searchRes.status).toBe(200);
    expect(await searchRes.json()).toEqual({ ok: true, path: "/api/search-files" });

    const diffRes = await fetch(`${base}/api/git-diff`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(diffRes.status).toBe(200);

    const changesRes = await fetch(`${base}/api/git-changes`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(changesRes.status).toBe(200);

    // Removed dead paths must be blocked with 403
    const oldDiff = await fetch(`${base}/api/diff`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(oldDiff.status).toBe(403);

    const oldGitStatus = await fetch(`${base}/api/git/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(oldGitStatus.status).toBe(403);

    // Secure attribute added when x-forwarded-proto is https
    const httpsM = await fetch(`${base}/m?token=${encodeURIComponent(token)}`, {
      headers: { "x-forwarded-proto": "https" },
    });
    expect(httpsM.status).toBe(200);
    expect(httpsM.headers.get("set-cookie") ?? "").toContain("Secure");

    // SSH relay validation rejects leading hyphen option injection
    await expect(
      gateway.saveSshRelayConfig({ host: "-oProxyCommand=calc", username: "root", sshPort: 22, remotePort: 18084 }),
    ).rejects.toThrow();
    await expect(
      gateway.saveSshRelayConfig({ host: "example.com", username: "bad user", sshPort: 22, remotePort: 18084 }),
    ).rejects.toThrow();
    await expect(
      gateway.saveSshRelayConfig({ host: "example.com", username: "root", sshPort: 99999, remotePort: 18084 }),
    ).rejects.toThrow();
  });

  it("rejects cross-origin POST and WS upgrades on bridgeServer and returns truncated/totalBytes on GET /api/file", async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-bridge-sec-"));
    cleanups.push(() => fs.rmSync(tmpWs, { recursive: true, force: true }));

    const bigText = "A".repeat(45_000);
    fs.writeFileSync(path.join(tmpWs, "big.txt"), bigText, "utf8");
    fs.mkdirSync(path.join(tmpWs, "sub"), { recursive: true });

    const cfg = loadConfig({ workspaceRoot: tmpWs });
    const controller = new AgentController(cfg);
    const bridge = await startDesktopBridgeServer(controller, {
      port: 0,
      host: "127.0.0.1",
      workspacesFilePath: path.join(tmpWs, "workspaces.json"),
    });
    cleanups.push(async () => {
      await bridge.close();
      controller.dispose();
    });

    // Cross-origin POST must be blocked with 403
    const evilPost = await fetch(`${bridge.url}/api/interrupt`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    expect(evilPost.status).toBe(403);

    // Loopback Origin (e.g. Vite dev server) must be allowed
    const localPost = await fetch(`${bridge.url}/api/interrupt`, {
      method: "POST",
      headers: { Origin: "http://localhost:5173" },
    });
    expect(localPost.status).toBe(200);

    // Cross-origin WebSocket upgrade must be rejected (403)
    const wsEvilStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}/api/term/ws`, {
        headers: { Origin: "https://evil.example" },
      });
      ws.once("unexpected-response", (_req, res) => {
        ws.terminate();
        resolve(res.statusCode ?? 0);
      });
      ws.once("open", () => {
        ws.close();
        resolve(101);
      });
      ws.once("error", (err) => {
        if (/403/.test(err.message)) resolve(403);
        else reject(err);
      });
    });
    expect(wsEvilStatus).toBe(403);

    // Proxied WebSocket upgrade must also be rejected (403)
    const wsProxiedStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}/api/term/ws`, {
        headers: { "X-Forwarded-For": "203.0.113.5" },
      });
      ws.once("unexpected-response", (_req, res) => {
        ws.terminate();
        resolve(res.statusCode ?? 0);
      });
      ws.once("open", () => {
        ws.close();
        resolve(101);
      });
      ws.once("error", (err) => {
        if (/403/.test(err.message)) resolve(403);
        else reject(err);
      });
    });
    expect(wsProxiedStatus).toBe(403);

    // GET /api/file returns truncated=true & totalBytes for >40k chars by default
    const previewRes = await fetch(`${bridge.url}/api/file?path=big.txt`);
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      path: string;
      content: string;
      truncated: boolean;
      totalBytes: number;
    };
    expect(previewJson.truncated).toBe(true);
    expect(previewJson.totalBytes).toBe(45_000);
    expect(previewJson.content.length).toBe(40_000);

    // GET /api/file?full=1 returns full untruncated content up to 2MB
    const fullRes = await fetch(`${bridge.url}/api/file?path=big.txt&full=1`);
    expect(fullRes.status).toBe(200);
    const fullJson = (await fullRes.json()) as { content: string; truncated: boolean; totalBytes: number };
    expect(fullJson.truncated).toBe(false);
    expect(fullJson.totalBytes).toBe(45_000);
    expect(fullJson.content.length).toBe(45_000);

    // GET /api/file rejects directories cleanly with 400
    const dirRes = await fetch(`${bridge.url}/api/file?path=sub`);
    expect(dirRes.status).toBe(400);
  });

  it("handles streaming ACP resume cleanly when rerunFromNodeId is omitted", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-stream-resume-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const harness = new AcpHarnessManager(dir);
    const target: ResumeTarget = {
      workflowId: "wf-omit",
      goal: "demo",
      nodes: [
        { id: "start", name: "start", agent: "dancoder", kind: "start", promptTemplate: "" },
        { id: "end", name: "end", agent: "dancoder", kind: "end", promptTemplate: "{{goal}}", dependsOn: ["start"] },
      ],
    };
    const report = await harness.runPipeline(target);
    expect(report.ok).toBe(true);

    const runSpy = vi.spyOn(harness, "runPipeline");
    const res = { writeHead: vi.fn(), end: vi.fn(), on: vi.fn(), write: vi.fn(), writableEnded: false };
    const body = { ...target, resumeFromRunId: report.runId };
    await handleAcpWorkflowRoutes({
      method: "POST",
      pathname: "/api/acp/pipeline/stream",
      req: Readable.from([Buffer.from(JSON.stringify(body))]),
      res,
      controller: { acpHarness: harness },
    } as unknown as RouteContext);

    expect(res.writeHead).toHaveBeenCalledWith(200, expect.any(Object));
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(Object.keys(runSpy.mock.calls[0]![0].pinnedOutputs!).sort()).toEqual(["end", "start"]);
  });

  it("evaluates cron expressions in the configured IANA timezone", () => {
    // 2026-04-15T01:30:00Z is 09:30 in Asia/Shanghai (UTC+8) and 01:30 in UTC
    const utcDate = new Date("2026-04-15T01:30:00Z");
    expect(matchesCron("30 9 * * *", utcDate, "Asia/Shanghai")).toBe(true);
    expect(matchesCron("30 1 * * *", utcDate, "Asia/Shanghai")).toBe(false);
    expect(matchesCron("30 1 * * *", utcDate, "UTC")).toBe(true);
  });
});
