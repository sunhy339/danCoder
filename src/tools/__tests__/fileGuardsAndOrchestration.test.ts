import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FileStateTracker } from "../fileStateTracker.js";
import { createBuiltinTools } from "../builtinTools.js";
import { partitionToolCallBatch } from "../toolPipeline.js";
import { HookEngine } from "../hookEngine.js";
import { PermissionGate, deriveAllScopeRules } from "../permissionGate.js";
import {
  LocalGuardedSandbox,
  getDestructiveCommandWarning,
  interpretShellExitCode,
  isCatastrophicCommand,
} from "../sandbox.js";
import { AgentEventBus } from "../../core/eventBus.js";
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

  it("deduplicates unchanged read_file ranges, guards binary/empty/out-of-range reads, and suggests similar filenames (F11-2/F11-3/F11-4)", async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, "empty.txt"), "", "utf8");
    fs.writeFileSync(path.join(dir, "notes.ts"), "line1\nline2\nline3\n", "utf8");
    fs.writeFileSync(path.join(dir, "raw.dat"), Buffer.from([0x41, 0x00, 0x42, 0x43]));
    fs.writeFileSync(path.join(dir, "pic.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const tracker = new FileStateTracker();
    const tools = createBuiltinTools({ fileStateTracker: tracker });
    const readTool = tools.find((t) => t.name === "read_file")!;
    const editTool = tools.find((t) => t.name === "edit_file")!;
    const ctx = {
      workspaceRoot: dir,
      sessionId: "s_f11",
      sandbox: {} as any,
      abortSignal: new AbortController().signal,
    };

    // Blocked device path
    const devRes = await readTool.execute({ path: "/dev/zero" }, ctx);
    expect(devRes.isError).toBe(true);
    expect(devRes.output).toContain("device file");

    // Supported multimodal image + binary extension & NUL byte detection
    const pngRes = await readTool.execute({ path: "pic.png" }, ctx);
    expect(pngRes.isError).toBeFalsy();
    expect(pngRes.images?.[0]?.mimeType).toBe("image/png");
    fs.writeFileSync(path.join(dir, "archive.zip"), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const zipRes = await readTool.execute({ path: "archive.zip" }, ctx);
    expect(zipRes.isError).toBe(true);
    expect(zipRes.output).toContain("binary file");
    const datRes = await readTool.execute({ path: "raw.dat" }, ctx);
    expect(datRes.isError).toBe(true);
    expect(datRes.output).toContain("NUL bytes");

    // Empty file & out-of-range start_line warnings
    const emptyRes = await readTool.execute({ path: "empty.txt" }, ctx);
    expect(emptyRes.isError).toBeFalsy();
    expect(emptyRes.output).toContain("contents are empty");

    const oobRes = await readTool.execute({ path: "notes.ts", start_line: 50 }, ctx);
    expect(oobRes.isError).toBeFalsy();
    expect(oobRes.output).toContain("shorter than start_line (50)");

    // ENOENT similar file suggestion
    const missingRes = await readTool.execute({ path: "notes.js" }, ctx);
    expect(missingRes.isError).toBe(true);
    expect(missingRes.output).toContain('Did you mean "notes.ts"');

    // Same-range unchanged dedup, invalidated after edit_file
    const r1 = await readTool.execute({ path: "notes.ts" }, ctx);
    expect(r1.output).toContain("1: line1");
    const r2 = await readTool.execute({ path: "notes.ts" }, ctx);
    expect(r2.output).toContain("unchanged since your earlier read_file");

    const ed = await editTool.execute({ path: "notes.ts", old_str: "line2", new_str: "LINE_TWO" }, ctx);
    expect(ed.isError).toBeFalsy();
    const r3 = await readTool.execute({ path: "notes.ts" }, ctx);
    expect(r3.output).toContain("2: LINE_TWO");
  });

  it("preserves tab indentation, curly quotes, CRLF endings, supports replace_all, and blocks partial-read full overwrite (F11-1/F11-4/F11-5)", async () => {
    const dir = makeTempDir();
    // Tab-indented + CRLF file
    const tabFile = path.join(dir, "tabs.ts");
    fs.writeFileSync(tabFile, "function demo() {\r\n\tconst x = 1;\r\n\treturn x;\r\n}\r\n", "utf8");
    // Curly-quote + multi-occurrence file
    const quoteFile = path.join(dir, "copy.md");
    fs.writeFileSync(quoteFile, "Say \u201chello\u201d to foo and foo.\n", "utf8");
    // Multi-line file for partial read guard
    const bigFile = path.join(dir, "big.txt");
    fs.writeFileSync(bigFile, Array.from({ length: 20 }, (_, i) => `row ${i + 1}`).join("\n"), "utf8");

    const tracker = new FileStateTracker();
    const tools = createBuiltinTools({ fileStateTracker: tracker });
    const readTool = tools.find((t) => t.name === "read_file")!;
    const editTool = tools.find((t) => t.name === "edit_file")!;
    const writeTool = tools.find((t) => t.name === "write_file")!;
    const ctx = {
      workspaceRoot: dir,
      sessionId: "s_f11_edit",
      sandbox: {} as any,
      abortSignal: new AbortController().signal,
    };

    // Identical old_str === new_str rejected cleanly
    await readTool.execute({ path: "tabs.ts" }, ctx);
    const noopRes = await editTool.execute({ path: "tabs.ts", old_str: "const x = 1;", new_str: "const x = 1;" }, ctx);
    expect(noopRes.isError).toBe(true);
    expect(noopRes.output).toContain("identical");

    // Spaces in old_str matching tabs on disk -> preserves tab indentation AND CRLF
    const tabEdit = await editTool.execute(
      { path: "tabs.ts", old_str: "  const x = 1;\n  return x;", new_str: "  const x = 42;\n  return x;" },
      ctx,
    );
    expect(tabEdit.isError).toBeFalsy();
    const updatedTab = fs.readFileSync(tabFile, "utf8");
    expect(updatedTab).toBe("function demo() {\r\n\tconst x = 42;\r\n\treturn x;\r\n}\r\n");

    // Curly quotes preserved + replace_all works
    await readTool.execute({ path: "copy.md" }, ctx);
    const curlyEdit = await editTool.execute(
      { path: "copy.md", old_str: 'Say "hello"', new_str: 'Say "world"' },
      ctx,
    );
    expect(curlyEdit.isError).toBeFalsy();
    expect(fs.readFileSync(quoteFile, "utf8")).toContain("Say \u201cworld\u201d");

    const multiFail = await editTool.execute({ path: "copy.md", old_str: "foo", new_str: "bar" }, ctx);
    expect(multiFail.isError).toBe(true);
    expect(multiFail.output).toContain("replace_all: true");

    const multiOk = await editTool.execute(
      { path: "copy.md", old_str: "foo", new_str: "bar", replace_all: true },
      ctx,
    );
    expect(multiOk.isError).toBeFalsy();
    expect(fs.readFileSync(quoteFile, "utf8")).toContain("bar and bar.");

    // Partial read blocks full write_file overwrite; full read allows it
    await readTool.execute({ path: "big.txt", start_line: 1, end_line: 5 }, ctx);
    const partialOverwrite = await writeTool.execute({ path: "big.txt", content: "wiped\n" }, ctx);
    expect(partialOverwrite.isError).toBe(true);
    expect(partialOverwrite.output).toContain("partial range");

    await readTool.execute({ path: "big.txt" }, ctx);
    const fullOverwrite = await writeTool.execute({ path: "big.txt", content: "updated\n" }, ctx);
    expect(fullOverwrite.isError).toBeFalsy();
  });

  it("blocks compound-command allow/deny bypass, detects PowerShell catastrophic/destructive commands, and preserves exit semantics (F12-1..F12-4)", async () => {
    const dir = makeTempDir();
    const bus = new AgentEventBus();
    const gate = new PermissionGate("default", bus, {
      allow: ["run_shell:git status", "run_shell:echo"],
      deny: ["run_shell:rm"],
    });
    const tools = createBuiltinTools();
    const shellTool = tools.find((t) => t.name === "run_shell")!;

    // F12-1: compound command extracts all segments; deny wins on any segment; allow requires ALL segments
    expect(deriveAllScopeRules("run_shell", { command: "git status; rm -rf src" })).toEqual([
      "run_shell:git status",
      "run_shell:rm",
    ]);
    const smuggledDeny = await gate.authorize(
      { id: "c_deny", name: "run_shell", arguments: { command: "echo ok; rm foo" } },
      shellTool,
      { command: "echo ok; rm foo" },
    );
    expect(smuggledDeny.decision).toBe("deny");
    expect(smuggledDeny.reason).toContain("run_shell:rm");

    // Allow rule for first segment must NOT auto-allow unapproved second segment or dangerous primitive
    expect(gate.wouldAutoAllow(shellTool, { command: "git status" })).toBe(true);
    expect(gate.wouldAutoAllow(shellTool, { command: "git status; npm publish" })).toBe(false);
    expect(gate.wouldAutoAllow(shellTool, { command: "git status; iex $payload" })).toBe(false);
    expect(gate.wouldAutoAllow(shellTool, { command: "echo $(whoami)" })).toBe(false);

    // F12-2: PowerShell catastrophic commands & destructive warnings
    expect(isCatastrophicCommand("Remove-Item -Recurse -Force C:\\")).toBe(true);
    expect(isCatastrophicCommand("Format-Volume -DriveLetter D")).toBe(true);
    expect(isCatastrophicCommand("Clear-Disk -Number 0")).toBe(true);
    expect(getDestructiveCommandWarning("git reset --hard HEAD~1")).toContain("uncommitted changes");
    expect(getDestructiveCommandWarning("git push origin main --force")).toContain("remote git history");
    expect(getDestructiveCommandWarning("Start-Process cmd -Verb RunAs")).toContain("elevated privileges");

    // F12-3: semantic exit codes for grep/rg/findstr and robocopy
    expect(interpretShellExitCode("rg nonexistent src/", 1)).toEqual({ isError: false, note: "No matches found" });
    expect(interpretShellExitCode("rg --bad-flag", 2).isError).toBe(true);
    expect(interpretShellExitCode("robocopy a b", 1).isError).toBe(false);
    expect(interpretShellExitCode("robocopy a b", 7).isError).toBe(false);
    expect(interpretShellExitCode("robocopy a b", 8).isError).toBe(true);

    // F12-4: LocalGuardedSandbox preserves native child exit code 2 on Windows PowerShell 5.1
    const sandbox = new LocalGuardedSandbox();
    const res = await sandbox.exec(`node -e "process.exit(2)"`, { cwd: dir, timeoutMs: 5000 });
    expect(res.exitCode).toBe(2);
  });
});
