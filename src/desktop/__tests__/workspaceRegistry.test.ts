import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceRegistry } from "../workspaceRegistry.js";
import { loadConfig } from "../../input/configLoader.js";
import { AgentController } from "../../input/agentController.js";
import { startDesktopBridgeServer } from "../bridgeServer.js";

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows handle delay
    }
  }
});

describe("WorkspaceRegistry", () => {
  it("adds, deduplicates, pins (sorted first), removes, and persists workspaces", async () => {
    const root = makeTmpDir("dancoder-ws-reg-");
    const filePath = path.join(root, "workspaces.json");
    const dirA = path.join(root, "alpha");
    const dirB = path.join(root, "beta");
    const dirC = path.join(root, "gamma");
    fs.mkdirSync(dirA);
    fs.mkdirSync(dirB);
    fs.mkdirSync(dirC);

    const reg = new WorkspaceRegistry({ filePath });
    expect(reg.list()).toEqual([]);

    reg.add(dirA);
    await new Promise((r) => setTimeout(r, 10));
    reg.add(dirB);
    await new Promise((r) => setTimeout(r, 10));
    reg.add(dirC);

    // Most recently opened comes first
    expect(reg.list().map((w) => w.name)).toEqual(["gamma", "beta", "alpha"]);

    // Dedupe re-adding dirA updates its timestamp without duplicating
    await new Promise((r) => setTimeout(r, 10));
    reg.add(dirA);
    expect(reg.list().length).toBe(3);
    expect(reg.list()[0].name).toBe("alpha");

    // Pinning beta puts it ahead of alpha
    const pinned = reg.togglePin(dirB);
    expect(pinned?.pinned).toBe(true);
    expect(reg.list().map((w) => w.name)).toEqual(["beta", "alpha", "gamma"]);

    // Re-adding pinned beta preserves pinned flag
    reg.add(dirB);
    expect(reg.list()[0].pinned).toBe(true);

    // Persists across fresh instances
    const reloaded = new WorkspaceRegistry({ filePath });
    expect(reloaded.list().map((w) => w.name)).toEqual(["beta", "alpha", "gamma"]);
    expect(reloaded.list()[0].pinned).toBe(true);

    // Unpinning restores recency order
    reloaded.togglePin(dirB);
    expect(reloaded.list().find((w) => w.name === "beta")?.pinned).toBeUndefined();

    // Removing deletes entry and returns boolean
    expect(reloaded.remove(dirC)).toBe(true);
    expect(reloaded.remove(dirC)).toBe(false);
    expect(reloaded.list().map((w) => w.name)).not.toContain("gamma");
  });
});

describe("AgentController.switchWorkspace & Bridge /api/workspaces", () => {
  it("switches workspace root, sessionsDir, and session cleanly via controller and bridge API", async () => {
    const root = makeTmpDir("dancoder-ws-switch-");
    const ws1 = path.join(root, "proj-one");
    const ws2 = path.join(root, "proj-two");
    fs.mkdirSync(ws1);
    fs.mkdirSync(ws2);

    const config = loadConfig({ workspaceRoot: ws1 });
    const controller = new AgentController(config);
    const initialSessionId = controller.getSessionId();
    const initialSessionsDir = controller.config.sessionsDir;

    const switched = controller.switchWorkspace(ws2);
    expect(switched.workspaceRoot).toBe(path.resolve(ws2));
    expect(controller.config.workspaceRoot).toBe(path.resolve(ws2));
    expect(controller.config.sessionsDir).not.toBe(initialSessionsDir);
    expect(switched.sessionId).not.toBe(initialSessionId);

    const regFile = path.join(root, "workspaces.json");
    const bridge = await startDesktopBridgeServer(controller, {
      port: 0,
      workspacesFilePath: regFile,
    });

    try {
      // Spatial state endpoint enforces stale-project 409 guard when ?root= mismatches active workspace
      const stateUrl = `${bridge.url}/api/spatial/state?root=${encodeURIComponent(controller.config.workspaceRoot)}`;
      const emptyScene = { windows: [], edges: [] };
      expect(
        (await fetch(stateUrl, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(emptyScene) })).status,
      ).toBe(200);
      const getStateRes = await fetch(stateUrl);
      expect(getStateRes.status).toBe(200);
      expect((await getStateRes.json()).scene).toEqual(expect.objectContaining(emptyScene));
      expect((await fetch(`${bridge.url}/api/spatial/state?root=${encodeURIComponent(ws1)}`)).status).toBe(409);
      expect(
        (await fetch(`${bridge.url}/api/spatial/state?root=${encodeURIComponent(ws1)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(emptyScene) })).status,
      ).toBe(409);

      // Active directory and explicitly registered projects are independent.
      const listRes = await fetch(`${bridge.url}/api/workspaces`);
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        active: string;
        workspaces: Array<{ path: string; name: string; pinned?: boolean }>;
      };
      expect(listJson.active).toBe(path.resolve(ws2));
      expect(listJson.workspaces).toEqual([]);
      const opened = await fetch(`${bridge.url}/api/workspaces/add`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: ws2 }),
      });
      expect(opened.status).toBe(200);
      expect((await opened.json()).workspaces).toContainEqual(expect.objectContaining({ name: 'proj-two' }));

      // POST /api/workspaces/add adds ws1
      const addRes = await fetch(`${bridge.url}/api/workspaces/add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: ws1 }),
      });
      expect(addRes.status).toBe(200);

      // POST /api/workspaces/pin pins ws1
      const pinRes = await fetch(`${bridge.url}/api/workspaces/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: ws1 }),
      });
      expect(pinRes.status).toBe(200);
      const pinJson = (await pinRes.json()) as { workspaces: Array<{ name: string; pinned?: boolean }> };
      expect(pinJson.workspaces[0].name).toBe("proj-one");
      expect(pinJson.workspaces[0].pinned).toBe(true);

      // POST /api/workspaces/switch switches back to ws1
      const swRes = await fetch(`${bridge.url}/api/workspaces/switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: ws1 }),
      });
      expect(swRes.status).toBe(200);
      const swJson = (await swRes.json()) as { ok: boolean; state: { workspaceRoot: string } };
      expect(swJson.ok).toBe(true);
      expect(swJson.state.workspaceRoot).toBe(path.resolve(ws1));

      // DELETE /api/workspaces removes ws2
      const delRes = await fetch(`${bridge.url}/api/workspaces`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: ws2 }),
      });
      expect(delRes.status).toBe(200);
      const delJson = (await delRes.json()) as { workspaces: Array<{ name: string }> };
      expect(delJson.workspaces.some((w) => w.name === "proj-two")).toBe(false);
    } finally {
      await bridge.close();
      controller.dispose();
    }
  });

  it("refreshes Git changes when a workspace becomes a repository", async () => {
    const root = makeTmpDir("dan-status-");
    const controller = new AgentController(loadConfig({ workspaceRoot: root }));
    const bridge = await startDesktopBridgeServer(controller, { port: 0, workspacesFilePath: path.join(root, 'workspaces.json') });
    const changes = async () => (await fetch(`${bridge.url}/api/git-changes`)).json();
    try {
      expect(await changes()).toEqual({ isGitRepo: false, files: [] });
      execFileSync('git', ['init', '-q'], { cwd: root });
      fs.writeFileSync(path.join(root, 'sample.txt'), 'sample');
      expect(await changes()).toMatchObject({ isGitRepo: true, files: expect.arrayContaining([{ status: '??', path: 'sample.txt' }]) });
      const prefix = '中'.repeat(80_000);
      fs.writeFileSync(path.join(root, 'sample.txt'), prefix + 'tail'.repeat(250_000));
      const preview = await (await fetch(`${bridge.url}/api/git-diff?path=sample.txt`)).json();
      expect(preview.synthetic).toBe(true);
      expect(preview.diff.split('\n').at(-1)).toBe('+' + prefix);
      const file = path.join(root, 'sample.txt');
      fs.writeFileSync(file, 'staged\n');
      execFileSync('git', ['add', '--', 'sample.txt'], { cwd: root });
      const diff = async () => (await fetch(`${bridge.url}/api/git-diff?path=sample.txt`)).json();
      expect(await diff()).toMatchObject({ synthetic: false, diff: expect.stringContaining('+staged') });
      fs.writeFileSync(file, 'working\n');
      const results = await Promise.all(Array.from({ length: 6 }, diff));
      for (const result of results) {
        expect(result.synthetic).toBe(false);
        expect(result.diff).toContain('-staged');
        expect(result.diff).toContain('+working');
      }
    } finally {
      await bridge.close();
      controller.dispose();
    }
  });

  it("supports resumable SSE replay, chat clientMessageId deduplication, and interrupt cleanup of pending approvals (File #14)", async () => {
    const root = makeTmpDir("dancoder-sse-resume-");
    const config = loadConfig({ workspaceRoot: root });
    const controller = new AgentController(config);
    const bridge = await startDesktopBridgeServer(controller, {
      port: 0,
      workspacesFilePath: path.join(root, "workspaces.json"),
    });

    const readSseChunks = async (url: string, minDataLines: number): Promise<Array<Record<string, any>>> => {
      const ac = new AbortController();
      const res = await fetch(url, { signal: ac.signal });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const events: Array<Record<string, any>> = [];
      try {
        while (events.length < minDataLines) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const parts = buf.split("\n\n");
          buf = parts.pop() ?? "";
          for (const part of parts) {
            const dataLine = part
              .split("\n")
              .find((l) => l.startsWith("data: "));
            if (dataLine) {
              events.push(JSON.parse(dataLine.slice(6)));
            }
          }
        }
      } finally {
        ac.abort();
        await reader.cancel().catch(() => {});
      }
      return events;
    };

    try {
      // 1. Initial SSE handshake delivers sync_state with _epoch and _seq
      const initial = await readSseChunks(`${bridge.url}/api/events`, 1);
      expect(initial[0].type).toBe("sync_state");
      const epoch = String(initial[0]._epoch);
      const seq0 = Number(initial[0]._seq);
      expect(epoch.length).toBeGreaterThan(4);

      // 2. Emit two events while client is disconnected
      controller.eventBus.emit({ type: "system_notice", level: "info", message: "missed-event-1" });
      controller.eventBus.emit({ type: "system_notice", level: "info", message: "missed-event-2" });

      // 3. Reconnect with ?after & epoch -> receives stream_resumed + both missed events in order
      const resumed = await readSseChunks(
        `${bridge.url}/api/events?after=${seq0}&epoch=${encodeURIComponent(epoch)}`,
        3,
      );
      expect(resumed[0].type).toBe("stream_resumed");
      expect(resumed[0].replayed).toBe(2);
      expect(resumed[1].message).toBe("missed-event-1");
      expect(resumed[2].message).toBe("missed-event-2");

      // 4. POST /api/chat deduplicates repeated clientMessageId
      const c1 = await fetch(`${bridge.url}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "/help", clientMessageId: "msg_dedup_1" }),
      });
      expect(((await c1.json()) as { deduplicated?: boolean }).deduplicated).toBeUndefined();
      const c2 = await fetch(`${bridge.url}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "/help", clientMessageId: "msg_dedup_1" }),
      });
      expect(((await c2.json()) as { deduplicated?: boolean }).deduplicated).toBe(true);

      // 5. Pending approval is cleared cleanly on POST /api/interrupt
      const approvalPromise = controller.eventBus.requestApproval({
        callId: "stale_call_1",
        toolName: "run_shell",
        args: { command: "echo hi" },
        riskLevel: "high",
        summary: "Run command: echo hi",
        scopeRule: "run_shell:echo",
      });
      const stBefore = (await (await fetch(`${bridge.url}/api/state`)).json()) as {
        pendingApprovals: Array<unknown>;
      };
      expect(stBefore.pendingApprovals.length).toBe(1);

      await fetch(`${bridge.url}/api/interrupt`, { method: "POST" });
      const resolvedDecision = await approvalPromise;
      expect(resolvedDecision.decision).toBe("deny");

      const stAfter = (await (await fetch(`${bridge.url}/api/state`)).json()) as {
        pendingApprovals: Array<unknown>;
        runtimeCapabilities?: {
          modelFamily: string;
          shadowedRuleCount: number;
          coordinatorMode: boolean;
        };
      };
      expect(stAfter.pendingApprovals.length).toBe(0);
      expect(stAfter.runtimeCapabilities?.modelFamily).toBeTruthy();

      // 6. /api/permissions GET/POST/DELETE + shadowed rule detection
      await fetch(`${bridge.url}/api/permissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "allow", rule: "run_shell:npm test" }),
      });
      await fetch(`${bridge.url}/api/permissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "deny", rule: "run_shell:*" }),
      });
      const permRes = (await (await fetch(`${bridge.url}/api/permissions`)).json()) as {
        allow: string[];
        deny: string[];
        shadowed: Array<{ allowRule: string; shadowedBy: string; fix: string }>;
      };
      expect(permRes.allow).toContain("run_shell:npm test");
      expect(permRes.deny).toContain("run_shell:*");
      expect(permRes.shadowed.length).toBeGreaterThanOrEqual(1);
      expect(permRes.shadowed[0]?.fix).toBeTruthy();

      await fetch(`${bridge.url}/api/permissions`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "allow", rule: "run_shell:npm test" }),
      });
      const permAfterDel = (await (await fetch(`${bridge.url}/api/permissions`)).json()) as {
        allow: string[];
        shadowed: Array<unknown>;
      };
      expect(permAfterDel.allow).not.toContain("run_shell:npm test");
      expect(permAfterDel.shadowed.length).toBe(0);

      // 7. GET /api/open-in-editor/targets returns file_manager + terminal, and POST rejects unknown target
      const targetsRes = (await (await fetch(`${bridge.url}/api/open-in-editor/targets`)).json()) as {
        targets: Array<{ id: string; kind: string }>;
      };
      expect(targetsRes.targets.some((t) => t.id === "explorer")).toBe(true);
      expect(targetsRes.targets.some((t) => t.id === "terminal")).toBe(true);
      const badOpenRes = await fetch(`${bridge.url}/api/open-in-editor`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "malicious-unknown-bin" }),
      });
      expect(badOpenRes.status).toBe(400);
    } finally {
      await bridge.close();
      controller.dispose();
    }
  });
});
