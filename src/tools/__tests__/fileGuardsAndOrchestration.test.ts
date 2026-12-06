import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FileStateTracker } from "../fileStateTracker.js";
import { createBuiltinTools } from "../builtinTools.js";
import { partitionToolCallBatch } from "../toolPipeline.js";
import { HookEngine } from "../hookEngine.js";
import type { ToolCall } from "../../contracts/types.js";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-guard-test-"));
}

describe("Block 4: FileStateTracker, Ordered Partitioning & Lifecycle Hooks", () => {
  it("enforces read-before-edit/overwrite and allows creating new files or consecutive edits", async () => {
    const dir = makeTempDir();
    const existing = path.join(dir, "app.ts");
    fs.writeFileSync(existing, "export const v = 1;\n", "utf8");

    const tracker = new FileStateTracker();
    const tools = createBuiltinTools({ fileStateTracker: tracker });
    const readTool = tools.find((t) => t.name === "read_file")!;
    const editTool = tools.find((t) => t.name === "edit_file")!;
    const writeTool = tools.find((t) => t.name === "write_file")!;
    const ctx = {
      workspaceRoot: dir,
      sessionId: "s1",
      sandbox: {} as any,
      abortSignal: new AbortController().signal,
    };

    // Creating brand-new file is always allowed
    const createRes = await writeTool.execute({ path: "new.ts", content: "export const a = 1;\n" }, ctx);
    expect(createRes.isError).toBeFalsy();

    // Editing or overwriting unread existing file must be blocked
    const blindEdit = await editTool.execute(
      { path: "app.ts", old_str: "v = 1", new_str: "v = 2" },
      ctx,
    );
    expect(blindEdit.isError).toBe(true);
    expect(blindEdit.output).toContain("has not been read yet");

    const blindOverwrite = await writeTool.execute({ path: "app.ts", content: "export const v = 99;\n" }, ctx);
    expect(blindOverwrite.isError).toBe(true);
    expect(blindOverwrite.output).toContain("has not been read yet");

    // After read_file, edit and follow-up edit both succeed seamlessly
    const readRes = await readTool.execute({ path: "app.ts" }, ctx);
    expect(readRes.isError).toBeFalsy();

    const edit1 = await editTool.execute({ path: "app.ts", old_str: "v = 1", new_str: "v = 2" }, ctx);
    expect(edit1.isError).toBeFalsy();

    const edit2 = await editTool.execute({ path: "app.ts", old_str: "v = 2", new_str: "v = 3" }, ctx);
    expect(edit2.isError).toBeFalsy();
    expect(fs.readFileSync(existing, "utf8")).toContain("v = 3");
  });

  it("blocks edits after external content changes but ignores Windows mtime-only bumps", async () => {
    const dir = makeTempDir();
    const file = path.join(dir, "config.ts");
    fs.writeFileSync(file, "export const port = 3000;\n", "utf8");

    const tracker = new FileStateTracker();
    const tools = createBuiltinTools({ fileStateTracker: tracker });
    const readTool = tools.find((t) => t.name === "read_file")!;
    const editTool = tools.find((t) => t.name === "edit_file")!;
    const ctx = {
      workspaceRoot: dir,
      sessionId: "s1",
      sandbox: {} as any,
      abortSignal: new AbortController().signal,
    };

    await readTool.execute({ path: "config.ts" }, ctx);

    // Bump mtime without modifying bytes (simulating AV/OneDrive touch) -> must still pass
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(file, future, future);
    const sameContentEdit = await editTool.execute(
      { path: "config.ts", old_str: "3000", new_str: "3001" },
      ctx,
    );
    expect(sameContentEdit.isError).toBeFalsy();

    // External content modification + newer mtime -> must block until re-read
    fs.writeFileSync(file, "export const port = 8080;\n", "utf8");
    const later = new Date(Date.now() + 10000);
    fs.utimesSync(file, later, later);
    const staleEdit = await editTool.execute(
      { path: "config.ts", old_str: "8080", new_str: "9090" },
      ctx,
    );
    expect(staleEdit.isError).toBe(true);
    expect(staleEdit.output).toContain("modified on disk");
  });

  it("serializes concurrent writes to the exact same path via withPathLock", async () => {
    const tracker = new FileStateTracker();
    const trace: string[] = [];
    const target = path.join(os.tmpdir(), "lock-demo.txt");

    await Promise.all([
      tracker.withPathLock(target, async () => {
        trace.push("start-1");
        await new Promise((r) => setTimeout(r, 30));
        trace.push("end-1");
      }),
      tracker.withPathLock(target, async () => {
        trace.push("start-2");
        trace.push("end-2");
      }),
    ]);

    expect(trace).toEqual(["start-1", "end-1", "start-2", "end-2"]);
  });

  it("partitions tool batches strictly preserving read-after-write causality", () => {
    const reg = new Map<string, { readOnly: boolean }>([
      ["read_file", { readOnly: true }],
      ["grep", { readOnly: true }],
      ["edit_file", { readOnly: false }],
      ["run_shell", { readOnly: false }],
      ["task_create", { readOnly: true }],
    ]);
    const calls: ToolCall[] = [
      { id: "1", name: "read_file", arguments: { path: "a.ts" } },
      { id: "2", name: "grep", arguments: { pattern: "foo" } },
      { id: "3", name: "edit_file", arguments: { path: "a.ts" } },
      { id: "4", name: "edit_file", arguments: { path: "b.ts" } },
      { id: "5", name: "edit_file", arguments: { path: "a.ts" } },
      { id: "6", name: "read_file", arguments: { path: "a.ts" } },
      { id: "7", name: "task_create", arguments: { title: "step" } },
    ];

    const parts = partitionToolCallBatch(calls, reg, "auto-edit");
    expect(parts.map((p) => ({ kind: p.kind, mode: p.mode, ids: p.calls.map((c) => c.id) }))).toEqual([
      { kind: "read", mode: "parallel", ids: ["1", "2"] },
      { kind: "edit", mode: "parallel", ids: ["3", "4"] },
      { kind: "edit", mode: "parallel", ids: ["5"] },
      { kind: "read", mode: "parallel", ids: ["6"] },
      { kind: "serial", mode: "serial", ids: ["7"] },
    ]);
  });

  it("executes PreCompact and PostCompact lifecycle hooks cleanly", async () => {
    const dir = makeTempDir();
    const engine = new HookEngine(dir, [
      { event: "PreCompact", command: "echo preserve-schema-notes" },
      { event: "PostCompact", command: "echo post-compact-ok" },
    ]);
    const pre = await engine.runSimpleEvent("PreCompact", { session_id: "s1" });
    const post = await engine.runSimpleEvent("PostCompact", { session_id: "s1" });
    expect(pre.join("\n")).toContain("preserve-schema-notes");
    expect(post.join("\n")).toContain("post-compact-ok");
  });
});
