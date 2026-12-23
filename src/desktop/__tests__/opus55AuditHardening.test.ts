import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expandInstructionImports, loadInstructionSections } from "../../core/instructionLoader.js";
import { buildSanitizedEvalEnv } from "../../eval/realRepoBench/realRepoRunner.js";
import { waitForUpstreamContracts } from "../../extensions/subagentCoordinationHelpers.js";
import type { SubagentRecord } from "../../extensions/subagentRunner.js";
import { TeamCollaborationHub } from "../../extensions/teamCollaboration.js";
import { AgentController } from "../../input/agentController.js";
import { loadConfig } from "../../input/configLoader.js";
import { startDesktopBridgeServer } from "../bridgeServer.js";
import { buildSshRelayArgs } from "../mobileTunnelManager.js";

function mkTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("Opus 5.5 Audit Remediation (P0-1, P1-2/3/4, P2-2/3/5)", () => {
  it("P0-1: blocks @import of ~/.ssh, ~/.npmrc, or arbitrary homedir files while allowing workspace & ~/.dancoder rule imports", () => {
    const fakeHome = mkTmp("dc-op55-home-");
    const ws = path.join(fakeHome, "workspace");
    try {
      fs.mkdirSync(path.join(fakeHome, ".ssh"), { recursive: true });
      fs.writeFileSync(path.join(fakeHome, ".ssh", "id_rsa"), "PRIVATE_SSH_KEY_SECRET", "utf8");
      fs.writeFileSync(path.join(fakeHome, ".npmrc"), "//registry/:_authToken=SECRET_NPM_TOKEN", "utf8");

      fs.mkdirSync(path.join(fakeHome, ".dancoder"), { recursive: true });
      fs.writeFileSync(path.join(fakeHome, ".dancoder", "shared.md"), "Allowed user shared rule", "utf8");

      fs.mkdirSync(path.join(ws, "docs"), { recursive: true });
      fs.writeFileSync(path.join(ws, "docs", "local.md"), "Allowed workspace doc", "utf8");
      fs.writeFileSync(
        path.join(ws, "AGENTS.md"),
        [
          "Rules:",
          "@~/.ssh/id_rsa",
          "@../.ssh/id_rsa",
          "@~/.npmrc",
          "@~/.dancoder/shared.md",
          "@docs/local.md",
        ].join("\n"),
        "utf8",
      );

      const sections = loadInstructionSections(ws, fakeHome);
      const joined = sections.join("\n");
      expect(joined).not.toContain("PRIVATE_SSH_KEY_SECRET");
      expect(joined).not.toContain("SECRET_NPM_TOKEN");
      expect(joined).toContain("Allowed user shared rule");
      expect(joined).toContain("Allowed workspace doc");

      // Direct call check as well
      const raw = expandInstructionImports("@~/.ssh/id_rsa", path.join(ws, "AGENTS.md"), ws, new Set(), 0, fakeHome);
      expect(raw).toBe("@~/.ssh/id_rsa");
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("P1-2 & P1-3: SSH relay binds 127.0.0.1 by default and enforces StrictHostKeyChecking=yes when host fingerprint is pinned", () => {
    const defaultArgs = buildSshRelayArgs(
      { host: "relay.example.com", sshPort: 2222, username: "ops", keyPath: "", remotePort: 18084 },
      49152,
    );
    expect(defaultArgs).toContain("127.0.0.1:18084:127.0.0.1:49152");
    expect(defaultArgs.some((a) => a.startsWith("0.0.0.0:"))).toBe(false);

    const pinnedArgs = buildSshRelayArgs(
      {
        host: "relay.example.com",
        sshPort: 22,
        username: "ops",
        keyPath: "",
        remotePort: 18084,
        bindAllInterfaces: true,
        expectedHostFingerprint: "SHA256:abc123",
      },
      49152,
      { pinnedKnownHostsFile: "/tmp/pinned_kh" },
    );
    expect(pinnedArgs).toContain("0.0.0.0:18084:127.0.0.1:49152");
    expect(pinnedArgs).toContain("StrictHostKeyChecking=yes");
    expect(pinnedArgs).toContain("UserKnownHostsFile=/tmp/pinned_kh");
  });

  it("P1-4: rejects ?bridgeToken= query parameter on standard HTTP /api/* routes to prevent URL/log token leaks", async () => {
    const ws = mkTmp("dc-op55-br-");
    const sess = mkTmp("dc-op55-sess-");
    const cfg = loadConfig({ workspaceRoot: ws, sessionsDir: sess, model: "gpt-4o", apiKey: "test-key" });
    const controller = new AgentController(cfg);
    const bridge = await startDesktopBridgeServer(controller, { port: 0, requireAuth: true });
    try {
      const queryRes = await fetch(`${bridge.url}/api/state?bridgeToken=${encodeURIComponent(bridge.authToken)}`);
      expect(queryRes.status).toBe(401);

      const headerRes = await fetch(`${bridge.url}/api/state`, {
        headers: { Authorization: `Bearer ${bridge.authToken}` },
      });
      expect(headerRes.status).toBe(200);
    } finally {
      await bridge.close();
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(sess, { recursive: true, force: true });
    }
  });

  it("P2-2 & P2-3: awaits multiple upstream subagents in parallel and preserves contracts up to 10,000 chars", async () => {
    const hub = new TeamCollaborationHub();
    const longContract = `API_START:${"x".repeat(6000)}:API_END`;
    const makeRec = (id: string, delayMs: number, out: string): SubagentRecord => {
      const rec = {
        id,
        role: "Plan",
        status: "running",
        lastOutput: "",
        activePromise: null as Promise<string> | null,
      } as unknown as SubagentRecord;
      rec.activePromise = new Promise<string>((resolve) => {
        setTimeout(() => {
          rec.status = "done";
          rec.lastOutput = out;
          resolve(out);
        }, delayMs);
      });
      return rec;
    };

    const a = makeRec("plan_a", 120, longContract);
    const b = makeRec("plan_b", 120, "SCHEMA_B");
    const agents = new Map<string, SubagentRecord>([
      ["plan_a", a],
      ["plan_b", b],
    ]);

    const t0 = Date.now();
    const res = await waitForUpstreamContracts({
      upstreamIds: ["plan_a", "plan_b"],
      agents,
      teamHub: hub,
      downstreamId: "worker_1",
      abortSignal: new AbortController().signal,
    });
    const elapsed = Date.now() - t0;

    expect(res.waitedIds).toEqual(["plan_a", "plan_b"]);
    expect(res.contractBlock).toContain("API_END"); // not truncated at 3200
    expect(res.contractBlock).toContain("SCHEMA_B");
    expect(elapsed).toBeLessThan(220); // parallel ~120ms, not serial ~240ms
  });

  it("P2-5: strips unrelated host credentials from eval:real child environment", () => {
    const env = buildSanitizedEvalEnv({
      PATH: "/usr/bin",
      AWS_SECRET_ACCESS_KEY: "aws-secret",
      GITHUB_TOKEN: "ghp_secret",
      NPM_TOKEN: "npm_secret",
      SSH_AUTH_SOCK: "/tmp/ssh.sock",
      DB_PASSWORD: "pw",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.NO_COLOR).toBe("1");
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.NPM_TOKEN).toBeUndefined();
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(env.DB_PASSWORD).toBeUndefined();
  });
});
