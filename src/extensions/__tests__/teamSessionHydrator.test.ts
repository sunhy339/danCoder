import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DanCoderConfig } from "../../contracts/types.js";
import { formatAvailableModelCatalog } from "../subagentLifecycle.js";
import { TeamCollaborationHub } from "../teamCollaboration.js";
import {
  hydrateSessionMailboxMessages,
  readSessionMetaModel,
  readSubagentMetaModel,
} from "../teamSessionHydrator.js";
import { TeamWorkbenchService } from "../teamWorkbenchService.js";
import type { SubagentRunner } from "../subagentRunner.js";

const tempDirs: string[] = [];

function mkTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Team session model & mailbox hydration + dynamic model catalog", () => {
  it("persists mailbox messages to team-mailbox.jsonl and hydrates them across restarts", () => {
    const sessionDir = mkTmp("dc-team-mb-");
    const hub = new TeamCollaborationHub();
    hub.setSessionDirProvider(() => sessionDir);
    hub.postMessage({ from: "disk", to: "cli", body: "Frame format v1 ready", topic: "contract" });
    hub.postMessage({ from: "cli", to: "coordinator", body: "CLI tests passing" });

    const mailboxFile = path.join(sessionDir, "team-mailbox.jsonl");
    expect(fs.existsSync(mailboxFile)).toBe(true);

    const hydrated = hydrateSessionMailboxMessages({
      parentSessionDir: sessionDir,
      members: [
        { agentId: "disk", sessionId: "s-disk" },
        { agentId: "cli", sessionId: "s-cli" },
      ],
      resolveName: (raw) => (raw === "coordinator" ? "team-lead" : raw),
      colorMap: new Map([
        ["disk", "blue"],
        ["cli", "purple"],
      ]),
    });

    expect(hydrated).toHaveLength(2);
    expect(hydrated[0]!.from).toBe("disk");
    expect(hydrated[0]!.to).toBe("cli");
    expect(hydrated[0]!.text).toBe("Frame format v1 ready");
    expect(hydrated[1]!.from).toBe("cli");
    expect(hydrated[1]!.to).toBe("team-lead");
  });

  it("retroactively hydrates models and team_post_message calls from legacy session.jsonl transcripts", () => {
    const root = mkTmp("dc-team-retro-");
    const sessionDir = path.join(root, "session-legacy");
    const teamsDir = path.join(root, "teams");
    fs.mkdirSync(path.join(sessionDir, "subagents", "sub-1"), { recursive: true });
    fs.mkdirSync(path.join(sessionDir, "subagents", "sub-2"), { recursive: true });

    fs.writeFileSync(
      path.join(sessionDir, "session.jsonl"),
      [
        JSON.stringify({ type: "meta", sessionId: "session-legacy", model: "model-main-x", createdAt: 1000 }),
        JSON.stringify({
          type: "message",
          step: 5,
          message: {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "tc-1", name: "send_subagent_message", arguments: { agent_id: "qa", message: "Please re-verify" } }],
          },
        }),
      ].join("\n") + "\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(sessionDir, "subagents", "sub-1", "session.jsonl"),
      [
        JSON.stringify({ type: "meta", sessionId: "sub-1", model: "model-coder-y", createdAt: 1100 }),
        JSON.stringify({
          type: "message",
          step: 2,
          message: {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "tc-2", name: "team_post_message", arguments: { to: "coordinator", body: "Engine built", topic: "done" } }],
          },
        }),
      ].join("\n") + "\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(sessionDir, "subagents", "sub-2", "session.jsonl"),
      JSON.stringify({ type: "meta", sessionId: "sub-2", model: "model-verifier-z", createdAt: 1500 }) + "\n",
      "utf8",
    );

    expect(readSessionMetaModel(path.join(sessionDir, "session.jsonl"))).toBe("model-main-x");
    expect(readSubagentMetaModel(sessionDir, "sub-2")).toBe("model-verifier-z");

    const emptyHub = new TeamCollaborationHub();
    const fakeRunner = {
      teamHub: emptyHub,
      listSummaries: () => [
        { id: "coder", sessionId: "sub-1", role: "general-purpose", task: "Build engine", status: "done", startedAt: 1100, finishedAt: 1400, tokens: 1000, readOnly: false, traceCount: 4 },
        { id: "qa", sessionId: "sub-2", role: "Verification", task: "Verify engine", status: "done", startedAt: 1500, finishedAt: 1900, tokens: 800, readOnly: false, traceCount: 3 },
      ],
      getDetail: () => undefined,
      canRevivePersisted: () => false,
    } as unknown as SubagentRunner;

    const svc = new TeamWorkbenchService({ dancoderTeamsDir: teamsDir, claudeTeamsDir: path.join(root, "ct"), claudeTasksDir: path.join(root, "ctk") });
    const snap = svc.buildLiveSnapshot({
      sessionId: "session-legacy",
      parentSessionDir: sessionDir,
      model: "default-desktop-model-should-not-override",
      subagentRunner: fakeRunner,
    });

    expect(snap).not.toBeNull();
    expect(snap!.team.leadModel).toBe("model-main-x");
    expect(snap!.team.members.find((m) => m.agentId === "coder")?.model).toBe("model-coder-y");
    expect(snap!.team.members.find((m) => m.agentId === "qa")?.model).toBe("model-verifier-z");
    expect(snap!.messages.length).toBe(2);
    expect(snap!.messages.some((m) => m.text === "Engine built" && m.to === "team-lead")).toBe(true);
    expect(snap!.messages.some((m) => m.text === "Please re-verify" && m.from === "team-lead")).toBe(true);
  });

  it("formats configured provider profiles and models dynamically with zero hardcoded names", () => {
    const catalog = formatAvailableModelCatalog({
      model: "primary-model",
      fastModel: "fast-model",
      providers: [
        { name: "work", baseUrl: "http://127.0.0.1", apiKey: "k", defaultModel: "alt-a" },
        { name: "local", baseUrl: "http://127.0.0.1", apiKey: "k" },
      ],
    } as unknown as DanCoderConfig);

    expect(catalog).toContain("main=primary-model");
    expect(catalog).toContain("fast=fast-model");
    expect(catalog).toContain("work:alt-a");
    expect(catalog).toContain("local:<model>");
  });
});
