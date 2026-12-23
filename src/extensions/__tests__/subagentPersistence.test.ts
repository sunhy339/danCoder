import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildSubagentDetail, persistSubagentIndex } from "../subagentPersistence.js";
import { TeamCollaborationHub } from "../teamCollaboration.js";

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe("buildSubagentDetail historical disk fallback", () => {
  it("hydrates persisted subagent messages, trace, and lastOutput when not in live memory", () => {
    const parentDir = makeTmp("dc-sub-persist-");
    const childSid = "2026-12-22T03-26-07_38e69e";
    persistSubagentIndex(parentDir, [
      {
        id: "browser-verifier",
        sessionId: childSid,
        role: "Verification",
        task: "Verify ShipBoard UI",
        status: "done",
        startedAt: 1000,
        finishedAt: 2000,
        tokens: 12345,
        readOnly: false,
        traceCount: 2,
        lastStep: "[ok 1989ms] run_shell: STDOUT:",
      },
    ]);
    const childDir = path.join(parentDir, "subagents", childSid);
    fs.mkdirSync(childDir, { recursive: true });
    fs.writeFileSync(
      path.join(childDir, "session.jsonl"),
      [
        JSON.stringify({ message: { role: "user", content: "Verify ShipBoard UI" } }),
        JSON.stringify({ message: { role: "tool", toolName: "run_shell", content: "STDOUT:\nAll 12 tests passed" } }),
        JSON.stringify({ message: { role: "assistant", content: "PASS: 0 console errors, 0 NO-OP clicks." } }),
      ].join("\n") + "\n",
      "utf8",
    );

    const detail = buildSubagentDetail(new Map(), "browser-verifier", parentDir);
    expect(detail).not.toBeNull();
    expect(detail!.role).toBe("Verification");
    expect(detail!.status).toBe("done");
    expect(detail!.canFollowUp).toBe(true);
    expect(detail!.messages).toHaveLength(3);
    expect(detail!.trace).toEqual(["run_shell: All 12 tests passed"]);
    expect(detail!.lastOutput).toContain("PASS: 0 console errors");
  });

  it("isolates TeamCollaborationHub mailbox writes to birth sessionDir even after active session switches", () => {
    const sessionA = makeTmp("dc-sess-a-");
    const sessionB = makeTmp("dc-sess-b-");
    let currentDir = sessionA;
    const hub = new TeamCollaborationHub();
    hub.setSessionDirProvider(() => currentDir);

    hub.postMessage(
      { from: "coordinator", to: "redteam", topic: "task-dispatch", body: "Audit QuickClipV2" },
      { sessionDir: sessionA },
    );
    // Simulate desktop switching active session while subagent finishes asynchronously
    currentDir = sessionB;
    hub.postMessage(
      { from: "redteam", to: "coordinator", topic: "aborted", body: "(子代理已被中止)" },
      { noAutoWake: true, sessionDir: sessionA },
    );

    const mailboxA = fs.readFileSync(path.join(sessionA, "team-mailbox.jsonl"), "utf8");
    expect(mailboxA).toContain("Audit QuickClipV2");
    expect(mailboxA).toContain("aborted");
    expect(fs.existsSync(path.join(sessionB, "team-mailbox.jsonl"))).toBe(false);
  });
});
