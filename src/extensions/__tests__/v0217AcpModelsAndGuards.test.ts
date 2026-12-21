import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAcpSessionPreferences,
  parseAcpSessionMeta,
  resolveAcpModelSelection,
} from "../acpSessionOptions.js";
import { parseAgyModelsOutput } from "../localRuntimeAuth.js";
import { AcpClient } from "../acpProtocol.js";
import { executeAcpSlashCommand } from "../../input/commands/acpSlashCommand.js";
import { executeAcpChatTurn, handleEngineSlashCommand } from "../../input/acpChatTurn.js";
import { buildSessionTimeline } from "../../input/sessionTimelineBuilder.js";
import {
  buildAcpPromptBlocks,
  buildBridgedAcpMcpServers,
  evaluateAcpPermissionViaEventBus,
  parseAcpPermissionParams,
} from "../acpClientHelpers.js";
import { renderMobileH5Html } from "../../desktop/mobileH5Template.js";
import { clearWorkspaceGitCache, readSessionEngineTag, readWorkspaceGitInfo } from "../../desktop/routes/workspaceGitHelper.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { SessionStore } from "../../core/sessionStore.js";
import type { AgentEvent } from "../../contracts/types.js";
import { checkMinifiedSourceGuard, collectStaticQualityDiagnostics } from "../../tools/codeQualityGuards.js";
import { fastGlobFiles } from "../../tools/fastSearch.js";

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

describe("v0.2.17 Antigravity ACP native model discovery & protocol switching", () => {
  it("parses `agy models` TSV output into grouped families with sorted effort variants", () => {
    const sample = [
      "gemini-4-neon-high\tGemini Neon (High)",
      "gemini-4-neon-xhigh\tGemini Neon (XHigh)",
      "gemini-4-neon-low\tGemini Neon (Low)",
      "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
      "claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
      "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
    ].join("\n");

    const parsed = parseAgyModelsOutput(sample);
    expect(parsed.groups).toHaveLength(3);
    expect(parsed.groups[0]).toEqual({
      id: "gemini-4-neon",
      name: "Gemini Neon",
      efforts: ["low", "high", "xhigh"],
      variantIds: {
        high: "gemini-4-neon-high",
        xhigh: "gemini-4-neon-xhigh",
        low: "gemini-4-neon-low",
      },
    });
    expect(parsed.groups[1]).toEqual({
      id: "gemini-pro-orchestrator-neon",
      name: "Orchestrator (Neon)",
      efforts: [],
    });
    expect(parsed.groups[2].efforts).toEqual(["medium", "high"]);
  });

  it("resolves family+effort & applies session/set_model and session/set_mode over real ACP stdio", async () => {
    const rawNew = {
      sessionId: "s-1",
      models: {
        currentModelId: "gemini-4-neon-high",
        availableModels: [
          { modelId: "gemini-4-neon-high", name: "Gemini Neon (High)" },
          { modelId: "gemini-4-neon-xhigh", name: "Gemini Neon (XHigh)" },
          { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
        ],
      },
      modes: {
        currentModeId: "default",
        availableModes: [{ id: "default" }, { id: "accept-edits" }, { id: "plan" }],
      },
      configOptions: [
        {
          id: "model",
          category: "model",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-4-neon", name: "Gemini Neon" },
            { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
          ],
        },
        {
          id: "thought_level",
          category: "thought_level",
          currentValue: "high",
          options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "xhigh", name: "Extra" }],
        },
      ],
    };
    const meta = parseAcpSessionMeta("s-1", rawNew);
    expect(resolveAcpModelSelection(meta, "Gemini Neon", "xhigh").modelId).toBe("gemini-4-neon-xhigh");
    expect(resolveAcpModelSelection(meta, "claude-opus-5-5", "high").modelId).toBe("claude-opus-5-5-high");

    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const applied = await applyAcpSessionPreferences(
      async (method, params) => {
        calls.push({ method, params });
        return {};
      },
      "s-1",
      meta,
      { model: "claude-opus-5-5", effort: "high", permissionMode: "auto-edit" },
    );
    expect(applied).toEqual({ appliedModel: "claude-opus-5-5-high", appliedMode: "accept-edits" });
    expect(calls).toEqual([
      { method: "session/set_model", params: { sessionId: "s-1", modelId: "claude-opus-5-5-high" } },
      { method: "session/set_mode", params: { sessionId: "s-1", modeId: "accept-edits" } },
    ]);

    // End-to-end stdio AcpClient test
    const dir = makeTempDir("dc-acp-model-");
    const serverScript = path.join(dir, "mock-agy-acp.mjs");
    fs.writeFileSync(
      serverScript,
      [
        `import readline from "node:readline";`,
        `const rl = readline.createInterface({ input: process.stdin });`,
        `const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");`,
        `let curModel = "gemini-4-neon-high", curMode = "default";`,
        `rl.on("line", (line) => {`,
        `  if (!line.trim()) return;`,
        `  const m = JSON.parse(line);`,
        `  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentInfo: { name: "MockAGY", version: "1.6.1" } } });`,
        `  else if (m.method === "session/new") send({ jsonrpc: "2.0", id: m.id, result: ${JSON.stringify(rawNew)} });`,
        `  else if (m.method === "session/set_model") { curModel = m.params.modelId; send({ jsonrpc: "2.0", id: m.id, result: {} }); }`,
        `  else if (m.method === "session/set_mode") { curMode = m.params.modeId; send({ jsonrpc: "2.0", id: m.id, result: {} }); }`,
        `  else if (m.method === "session/prompt") send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn", text: curModel + "|" + curMode } });`,
        `});`,
      ].join("\n"),
      "utf8",
    );

    const client = new AcpClient({ id: "antigravity", name: "Antigravity", command: process.execPath, args: [serverScript] }, dir);
    try {
      const sid = await client.createSession(dir);
      expect(client.getSessionMeta(sid)?.availableModels).toHaveLength(3);
      await client.applySessionPreferences(sid, { model: "gemini-4-neon", effort: "xhigh", permissionMode: "bypass" });
      const res = await client.prompt(sid, "hi");
      expect(res.text).toBe("gemini-4-neon-xhigh|accept-edits");
    } finally {
      client.dispose();
    }
  }, 20_000);

  it("parses --model, --effort, --mode in `/acp run` and omits BYOK prefix for antigravity", async () => {
    let seenOpts: Record<string, unknown> | undefined;
    const out = await executeAcpSlashCommand(
      {
        config: { permissionMode: "default", reasoningEffort: "medium" } as any,
        getRecentSessionMessages: () => [],
        getActiveAbortSignal: () => undefined,
        acpHarness: {
          async runAgent(_id: string, prompt: string, opts: Record<string, unknown>) {
            seenOpts = { prompt, ...opts };
            return { sessionId: "s", stopReason: "end_turn", text: "done", thoughts: "", toolEvents: [], durationMs: 100 };
          },
        } as any,
      },
      "run antigravity --model claude-opus-5-5-high --effort high --mode plan review code",
    );
    expect(seenOpts?.model).toBe("claude-opus-5-5-high");
    expect(seenOpts?.effort).toBe("high");
    expect(seenOpts?.permissionMode).toBe("plan");
    expect(seenOpts?.prompt).toBe("review code");
    expect(out).toContain("[ACP:antigravity · claude-opus-5-5-high");
    expect(out).not.toContain("BYOK:");
  });

  it("streams native thinking_delta, tool_start/tool_end, text_delta and persists clean user/assistant turns via executeAcpChatTurn", async () => {
    const dir = makeTempDir("dc-acp-chatturn-");
    const sessionsDir = path.join(dir, "sessions");
    const session = new SessionStore(sessionsDir, dir, "gpt-6-luna");
    const eventBus = new AgentEventBus();
    const events: AgentEvent[] = [];
    eventBus.subscribe((ev) => events.push(ev));

    let started = false;
    let ended = false;
    let finishedTitleSid = "";
    let capturedSessionKey: string | undefined;
    let capturedImagesCount = 0;
    await executeAcpChatTurn(
      {
        config: { maxContextTokens: 128_000, permissionMode: "default", reasoningEffort: "high" } as any,
        eventBus,
        session,
        getCumulativeUsage: () => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0 }),
        getEstimatedContextTokens: () => 0,
        beginTurnLifecycle: () => {
          started = true;
          return new AbortController();
        },
        endTurnLifecycle: () => {
          ended = true;
        },
        onTurnFinished: (sid) => {
          finishedTitleSid = sid;
        },
        acpHarness: {
          async runAgent(_agentId: string, prompt: string, opts: any) {
            capturedSessionKey = opts.sessionKey;
            capturedImagesCount = opts.images?.length ?? 0;
            opts.onUpdate?.({ sessionId: "s", kind: "agent_thought_chunk", text: "Thinking step..." });
            opts.onUpdate?.({
              sessionId: "s",
              kind: "tool_call",
              toolName: "read_file",
              status: "in_progress",
              raw: { toolCallId: "tc-1", title: "read_file", rawInput: { path: "README.md" }, status: "in_progress" },
            });
            opts.onUpdate?.({
              sessionId: "s",
              kind: "tool_call_update",
              toolName: "read_file",
              status: "completed",
              raw: { toolCallId: "tc-1", title: "read_file", status: "completed", rawOutput: "README content" },
            });
            opts.onUpdate?.({ sessionId: "s", kind: "agent_message_chunk", text: `Reply to ${prompt}` });
            return { sessionId: "s", stopReason: "end_turn", text: `Reply to ${prompt}`, thoughts: "Thinking step...", toolEvents: [], durationMs: 42 };
          },
        } as any,
      },
      "你好，介绍一下项目",
      { agentId: "antigravity", model: "gemini-4-neon-high", effort: "high" },
      [{ path: "shot.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }],
    );

    expect(started).toBe(true);
    expect(ended).toBe(true);
    expect(finishedTitleSid).toBe(session.sessionId);
    expect(capturedImagesCount).toBe(1);
    expect(events.some((e) => e.type === "turn_start" && e.userText === "你好，介绍一下项目")).toBe(true);
    expect(events.some((e) => e.type === "thinking_delta" && e.delta === "Thinking step...")).toBe(true);
    expect(events.some((e) => e.type === "tool_start" && e.toolName === "read_file")).toBe(true);
    expect(events.some((e) => e.type === "tool_end" && e.callId === "tc-1" && !e.isError)).toBe(true);
    expect(events.some((e) => e.type === "text_delta" && e.delta === "Reply to 你好，介绍一下项目")).toBe(true);
    expect(events.some((e) => e.type === "turn_end" && !e.aborted)).toBe(true);

    // Tool calls, tool results, thinking, images, and assistant text all survive JSONL reload
    const timeline = buildSessionTimeline(session.getRecords());
    expect(timeline.some((it) => it.kind === "user" && it.text === "你好，介绍一下项目" && it.imagesCount === 1)).toBe(true);
    expect(timeline.some((it) => it.kind === "thinking" && it.text === "Thinking step...")).toBe(true);
    expect(timeline.some((it) => it.kind === "tool" && it.toolName === "read_file" && it.output === "README content")).toBe(true);
    expect(timeline.some((it) => it.kind === "assistant" && it.text === "Reply to 你好，介绍一下项目")).toBe(true);

    const msgs = session.getActiveViewMessages();
    expect(msgs[0].role).toBe("user");
    expect(msgs[0].content).toBe("你好，介绍一下项目");
    expect(msgs[0].content).not.toContain("/acp run");
    expect(msgs.some((m) => m.role === "tool" && m.toolName === "read_file" && m.content === "README content")).toBe(true);
    expect(msgs[msgs.length - 1].role).toBe("assistant");
    expect(msgs[msgs.length - 1].content).toBe("Reply to 你好，介绍一下项目");

    // TUI /engine command + Mobile H5 dual-engine script injection + engine.txt + sessionKey isolation
    expect(capturedSessionKey).toBe(session.sessionId);
    expect(readSessionEngineTag(sessionsDir, session.sessionId)).toBe("antigravity");
    const sw = handleEngineSlashCommand("/engine antigravity gemini-4-neon-high high", null);
    expect(sw.nextEngine).toEqual({ agentId: "antigravity", model: "gemini-4-neon-high", effort: "high" });
    expect(handleEngineSlashCommand("/engine dancoder", sw.nextEngine).nextEngine).toBeNull();
    expect(renderMobileH5Html()).toContain("__dcGetMobileAcpEngine");

    // Fast workspace git branch & worktree reader
    const nonGit = makeTempDir("dc-nongit-");
    expect(readWorkspaceGitInfo(nonGit)).toEqual({ gitBranch: "", isWorktree: false });
    fs.mkdirSync(path.join(nonGit, ".git"), { recursive: true });
    fs.writeFileSync(path.join(nonGit, ".git", "HEAD"), "ref: refs/heads/feat/test\n", "utf8");
    clearWorkspaceGitCache(nonGit);
    expect(readWorkspaceGitInfo(nonGit)).toEqual({ gitBranch: "feat/test", isWorktree: false });
    const wtDir = makeTempDir("dc-wt-");
    const fakeGitWt = path.join(nonGit, ".git", "worktrees", "wt1");
    fs.mkdirSync(fakeGitWt, { recursive: true });
    fs.writeFileSync(path.join(fakeGitWt, "HEAD"), "ref: refs/heads/wt-branch\n", "utf8");
    fs.writeFileSync(path.join(wtDir, ".git"), `gitdir: ${fakeGitWt}\n`, "utf8");
    expect(readWorkspaceGitInfo(wtDir)).toEqual({ gitBranch: "wt-branch", isWorktree: true });
  });

  it("enforces DanCoder permissionMode via EventBus on ACP session/request_permission, bridges MCP servers, and formats image blocks", async () => {
    const parsed = parseAcpPermissionParams({
      sessionId: "s1",
      toolCall: { toolCallId: "tc_sh", title: "run_shell", kind: "execute", rawInput: { command: "rm -rf tmp" } },
      options: [
        { optionId: "allow_once", kind: "allow_once" },
        { optionId: "allow_always", kind: "allow_always" },
        { optionId: "reject_once", kind: "reject_once" },
      ],
    });

    // plan & dontAsk deny mutating calls without blocking
    const bus = new AgentEventBus();
    const allowList = new Set<string>();
    expect(
      await evaluateAcpPermissionViaEventBus(parsed, {
        agentId: "antigravity",
        permissionMode: "plan",
        eventBus: bus,
        sessionAllowList: allowList,
      }),
    ).toEqual({ outcome: "selected", optionId: "reject_once" });

    // default mode prompts EventBus approval modal and honors user decision + session allow_always cache
    let promptedCount = 0;
    const waitingStates: boolean[] = [];
    const unsub = bus.subscribe((ev) => {
      if (ev.type === "ask_approval") {
        promptedCount += 1;
        ev.resolve({ callId: ev.request.callId, decision: "allow_always" });
      }
    });
    const first = await evaluateAcpPermissionViaEventBus(parsed, {
      agentId: "antigravity",
      permissionMode: "default",
      eventBus: bus,
      sessionAllowList: allowList,
      onWaitingChange: (w) => waitingStates.push(w),
    });
    expect(first).toEqual({ outcome: "selected", optionId: "allow_always" });
    expect(promptedCount).toBe(1);
    expect(waitingStates).toEqual([true, false]);

    // Second identical call reuses session allow list without prompting again
    const second = await evaluateAcpPermissionViaEventBus(parsed, {
      agentId: "antigravity",
      permissionMode: "default",
      eventBus: bus,
      sessionAllowList: allowList,
    });
    expect(second).toEqual({ outcome: "selected", optionId: "allow_once" });
    expect(promptedCount).toBe(1);
    unsub();

    // allow_session must ALSO allow & cache in sessionAllowList (never fall through to reject)
    const allowList2 = new Set<string>();
    const unsub2 = bus.subscribe((ev) => {
      if (ev.type === "ask_approval") ev.resolve({ callId: ev.request.callId, decision: "allow_session" });
    });
    const sessionRes = await evaluateAcpPermissionViaEventBus(parsed, {
      agentId: "antigravity",
      permissionMode: "default",
      eventBus: bus,
      sessionAllowList: allowList2,
    });
    expect(sessionRes).toEqual({ outcome: "selected", optionId: "allow_once" });
    expect(allowList2.size).toBe(1);
    unsub2();

    // Multimodal ACP prompt blocks + fallback when image=false
    const imgBlocks = buildAcpPromptBlocks("look at this", [{ path: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,QUFB" }], true);
    expect(imgBlocks[0]).toEqual({ type: "image", data: "QUFB", mimeType: "image/png" });
    expect(imgBlocks[1]).toEqual({ type: "text", text: "look at this" });
    const fallbackBlocks = buildAcpPromptBlocks("look at this", [{ path: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,QUFB" }], false);
    expect(fallbackBlocks).toHaveLength(1);
    expect(String(fallbackBlocks[0].text)).toContain("omitted");

    // Bridged MCP server formatting
    const bridged = buildBridgedAcpMcpServers(
      [
        { name: "desktop", command: "node", args: ["mcp.js"], env: { A: "1" } },
        { name: "off", command: "node", disabled: true },
        { name: "remote", url: "http://127.0.0.1:9999/mcp", headers: { Authorization: "Bearer x" } },
      ],
      true,
    );
    expect(bridged).toHaveLength(2);
    expect(bridged[0]).toEqual({ name: "desktop", command: "node", args: ["mcp.js"], env: [{ name: "A", value: "1" }] });
    expect(bridged[1]).toEqual({ type: "http", name: "remote", url: "http://127.0.0.1:9999/mcp", headers: [{ name: "Authorization", value: "Bearer x" }] });
    expect(buildBridgedAcpMcpServers([{ name: "desktop", command: "node" }], false)).toEqual([]);
  });
});

describe("v0.2.17 CloudDrive benchmark guards (dense-packed minify, .map innerHTML XSS, hidden .arch glob)", () => {
  it("blocks multi-line dense-packed JS/HTML and flags .map template innerHTML XSS", () => {
    const packedLine = "router.get('/x', auth, (req, res) => { const a = 1; const b = 2; const c = 3; const d = 4; res.json({ a, b, c, d, extra: 'padding-to-exceed-threshold-cleanly' }); });";
    const denseJs = Array.from({ length: 18 }, () => packedLine + " " + packedLine).join("\n");
    expect(checkMinifiedSourceGuard("src/routes.js", denseJs)).toContain("Guard blocked write_file");

    const xssHtml = `<script>\n$('list').innerHTML = x.items.map(n => \`<div onclick="rename('\${n.id}')">\${n.name}</div>\`).join('');\n</script>`;
    const findings = collectStaticQualityDiagnostics("public/index.html", xssHtml);
    expect(findings.some((f) => f.code === "XSS_INNER_HTML")).toBe(true);
  });

  it("surfaces .arch/graph.json via fastGlobFiles while still skipping .git and .gitignore entries", async () => {
    const dir = makeTempDir("dc-glob-arch-");
    fs.writeFileSync(path.join(dir, ".gitignore"), "ignored_out/\n", "utf8");
    fs.mkdirSync(path.join(dir, ".arch"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
    fs.mkdirSync(path.join(dir, "ignored_out"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".arch", "graph.json"), '{"nodes":[]}\n', "utf8");
    fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/master\n", "utf8");
    fs.writeFileSync(path.join(dir, "ignored_out", "junk.txt"), "junk\n", "utf8");

    const res = await fastGlobFiles({ searchRoot: dir, pattern: "**/*" });
    expect(res.files).toContain(".arch/graph.json");
    expect(res.files.some((f) => f.startsWith(".git/"))).toBe(false);
    expect(res.files.some((f) => f.includes("ignored_out"))).toBe(false);
  });
});
