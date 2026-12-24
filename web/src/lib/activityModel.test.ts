import { describe, expect, it } from "vitest";
import { numberedCodeLines, outputPreview } from "./outputPreview";
import {
  buildGroupSummary,
  countOutputLines,
  computeToolErrorSeverity,
  describeTool,
  extractTurnChangedFiles,
  fmtDuration,
  formatCompactTokens,
  formatSubagentDisplayName,
  formatSubagentPermissionLabel,
  formatSubagentStep,
  groupTimelineEntries,
  parseShellOutput,
  parseSubagentReport,
  parseToolImageAttachmentNotice,
  type ActivityTimelineItem,
} from "./activityModel";
import {
  looksLikeMermaidDiagram,
  resolveWorkspaceImageSrc,
  sanitizeMarkdownHref,
} from "./markdownUtils";
import type { TimelineItem } from "../types";

type ToolItem = Extract<TimelineItem, { kind: "tool" }>;

function makeTool(overrides: Partial<ToolItem> & Pick<ToolItem, "id" | "callId" | "toolName">): ToolItem {
  return {
    kind: "tool",
    args: {},
    status: "ok",
    output: "",
    ...overrides,
  };
}

it("bounds numbered code highlighting while keeping the preview eligible", () => {
  const text = Array.from({ length: 400 }, (_, i) => `${i}: code`).join("\r\n");
  expect(numberedCodeLines(text)).toHaveLength(400);
  expect(numberedCodeLines(text + "\n400: end")).toBeNull();
  const large = `File: a.ts\n${text}\n${"x".repeat(65536)}`;
  expect(numberedCodeLines(outputPreview(large, 14, true).preview)).toHaveLength(14);
  expect(numberedCodeLines(`File: a.ts\n${"x".repeat(65536)}`)).toBeNull();
  expect(numberedCodeLines("plain\ntext")).toBeNull();
});

it("preserves collapsed card lines and hidden counts including blank lines", () => {
  for (const limit of [10, 14]) {
    for (const text of ["", "\n".repeat(limit - 1), "x\r\n".repeat(limit), "a\r\nb\n".repeat(50000)]) {
      const file = limit === 14;
      const lines = text.split(file ? /\r?\n/ : /\n/);
      const { preview, hiddenCount } = outputPreview(text, limit, file);
      expect(file ? preview.replace(/\r\n/g, "\n") : preview).toBe(lines.slice(0, limit).join("\n"));
      expect(hiddenCount).toBe(Math.max(0, lines.length - limit));
    }
  }
});

it("counts complete output without treating a preview as the total", () => {
  expect(countOutputLines(" \r\n ")).toBe(0);
  expect(countOutputLines("\nA\r\n\r\nB\n")).toBe(3);
  expect(countOutputLines("line\n".repeat(100000))).toBe(100000);
  for (const toolName of ["read_file", "list_dir", "grep", "run_shell", "read_task_output"]) {
    const item = makeTool({ id: "t", callId: "c", toolName, output: "a\nb" });
    expect(describeTool(item).metaRight).toMatch(/^2 /);
    expect(describeTool({ ...item, detailUrl: "/detail" }).metaRight).toBeUndefined();
  }
});

describe("Block 7: Activity Model & Markdown Security Utilities", () => {
  it("groups consecutive thinking/tool items into activity groups without merging chat turns", () => {
    const timeline: TimelineItem[] = [
      { id: "u1", kind: "user", text: "Fix bug" },
      { id: "th1", kind: "thinking", text: "Checking..." },
      makeTool({ id: "t1", callId: "c1", toolName: "read_file", args: { path: "a.ts" } }),
      { id: "a1", kind: "assistant", text: "Found it" },
      makeTool({ id: "t2", callId: "c2", toolName: "edit_file", args: { path: "a.ts" } }),
    ];

    const grouped = groupTimelineEntries(timeline);
    expect(grouped.map((g) => g.kind)).toEqual(["single", "activity_group", "single", "activity_group"]);
    if (grouped[1].kind === "activity_group") {
      expect(grouped[1].items.length).toBe(2);
    }
  });

  it("distinguishes self-recovered intermediate tool errors from terminal blocking errors", () => {
    const items: ActivityTimelineItem[] = [
      makeTool({ id: "t1", callId: "c1", toolName: "run_shell", args: { command: "npm test" }, status: "error", durationMs: 120 }),
      makeTool({ id: "t2", callId: "c2", toolName: "edit_file", args: { path: "src/app.ts" }, status: "ok", durationMs: 40 }),
      makeTool({ id: "t3", callId: "c3", toolName: "edit_file", args: { path: "src/app.ts" }, status: "ok", durationMs: 30 }),
      makeTool({ id: "t4", callId: "c4", toolName: "run_shell", args: { command: "npm test" }, status: "error", durationMs: 90 }),
    ];

    expect(computeToolErrorSeverity(items, 0)).toBe("recovered");
    expect(computeToolErrorSeverity(items, 1)).toBe("none");
    expect(computeToolErrorSeverity(items, 3)).toBe("blocking");

    const summary = buildGroupSummary(items);
    expect(summary.hasBlockingError).toBe(true);
    expect(summary.recoveredErrorCount).toBe(1);
    expect(summary.title).toContain("编辑 1 个文件");
    expect(summary.title).toContain("运行 2 条命令");
    expect(summary.totalMs).toBe(280);
  });

  it("classifies all subagent tools cleanly under subagent category", () => {
    const delegate = describeTool(
      makeTool({
        id: "1",
        callId: "c1",
        toolName: "delegate_subagent",
        args: { role: "reviewer", task: "Check PR", background: true },
      }),
    );
    const check = describeTool(
      makeTool({
        id: "2",
        callId: "c2",
        toolName: "check_subagent",
        args: { agent_id: "sub_123", wait: true },
      }),
    );
    const send = describeTool(
      makeTool({
        id: "3",
        callId: "c3",
        toolName: "send_subagent_message",
        args: { agent_id: "sub_123" },
      }),
    );

    expect(delegate.category).toBe("subagent");
    expect(delegate.metaRight).toBe("后台并行");
    expect(check.category).toBe("subagent");
    expect(check.label).toContain("等待子代理");
    expect(send.category).toBe("subagent");
  });

  it("aggregates changed file line stats strictly for the latest user turn", () => {
    const timeline: TimelineItem[] = [
      { id: "u1", kind: "user", text: "Turn 1" },
      makeTool({
        id: "t1",
        callId: "c1",
        toolName: "edit_file",
        args: { path: "old.ts" },
        diff: "--- a/old.ts\n+++ b/old.ts\n+added\n",
      }),
      { id: "u2", kind: "user", text: "Turn 2" },
      makeTool({
        id: "t2",
        callId: "c2",
        toolName: "edit_file",
        args: { path: "src/index.ts" },
        diff: "--- a/src/index.ts\n+++ b/src/index.ts\n-old1\n+new1\n+new2\n",
      }),
      makeTool({
        id: "t3",
        callId: "c3",
        toolName: "edit_file",
        args: { path: "src/index.ts" },
        diff: "--- a/src/index.ts\n+++ b/src/index.ts\n+new3\n",
      }),
    ];

    const files = extractTurnChangedFiles(timeline);
    expect(files).toEqual([{ path: "src/index.ts", added: 3, removed: 1 }]);
  });

  it("sanitizes dangerous markdown links/images and detects Mermaid diagrams", () => {
    expect(sanitizeMarkdownHref("javascript:alert(1)").kind).toBe("unsafe");
    expect(sanitizeMarkdownHref("vbscript:msgbox(1)").kind).toBe("unsafe");
    expect(sanitizeMarkdownHref("data:text/html,<script>alert(1)</script>").kind).toBe("unsafe");
    expect(sanitizeMarkdownHref("https://example.com")).toEqual({ kind: "external", href: "https://example.com" });
    expect(sanitizeMarkdownHref("#section-1")).toEqual({ kind: "anchor", href: "#section-1" });
    expect(sanitizeMarkdownHref("file:///d:/py/app.ts")).toEqual({
      kind: "workspace_file",
      href: "d:/py/app.ts",
    });

    expect(resolveWorkspaceImageSrc("javascript:alert(1)")).toBeNull();
    expect(resolveWorkspaceImageSrc("data:text/html,foo")).toBeNull();
    expect(resolveWorkspaceImageSrc("data:image/png;base64,AAA")).toBe("data:image/png;base64,AAA");
    expect(resolveWorkspaceImageSrc("./assets/demo shot.png")).toBe("/api/preview/assets/demo%20shot.png");

    expect(looksLikeMermaidDiagram("%% comment\nflowchart TD\n  A --> B")).toBe(true);
    expect(looksLikeMermaidDiagram("sequenceDiagram\n  A->>B: hi")).toBe(true);
    expect(looksLikeMermaidDiagram("const x = 1;")).toBe(false);
  });

  it("strips NOTE lines in parseShellOutput and memoizes groupTimelineEntries by reference (F15-4)", () => {
    const parsed = parseShellOutput("NOTE: No matches found\n\nEXIT_CODE: 1", false);
    expect(parsed).toEqual({ cleanOutput: "", exitCode: 1, note: "No matches found" });

    const tl: TimelineItem[] = [
      { id: "u1", kind: "user", text: "hi" },
      makeTool({ id: "t1", callId: "c1", toolName: "read_file", args: { path: "a.ts" } }),
    ];
    const g1 = groupTimelineEntries(tl);
    const g2 = groupTimelineEntries(tl);
    expect(g2).toBe(g1);
  });

  it("summarizes consecutive memory_write calls as '保存了 N 条记忆'", () => {
    const m1 = makeTool({
      id: "m1",
      callId: "cm1",
      toolName: "memory_write",
      args: { topic: "feedback_novel_preferences", type: "feedback" },
    });
    const m2 = makeTool({
      id: "m2",
      callId: "cm2",
      toolName: "memory_write",
      args: { topic: "project_jiuxiao_dizun", type: "project" },
    });
    const d1 = describeTool(m1);
    expect(d1.category).toBe("memory");
    expect(d1.label).toBe("保存记忆 · feedback_novel_preferences.md");
    expect(d1.metaRight).toBe("偏好纠偏");
    expect(buildGroupSummary([m1, m2]).title).toBe("保存了 2 条记忆");
  });

  it("unwraps call_deferred_tool, formats Verification permission & empty STDOUT steps, and detects tool image notices", () => {
    const deferred = describeTool(
      makeTool({
        id: "d1",
        callId: "cd1",
        toolName: "call_deferred_tool",
        args: { name: "web_smoke_check", arguments: { url: "http://127.0.0.1:5173/" } },
      }),
    );
    expect(deferred.category).toBe("web");
    expect(deferred.label).toContain("页面检查");
    expect(deferred.label).toContain("127.0.0.1:5173");
    expect(buildGroupSummary([
      makeTool({ id: "d1", callId: "cd1", toolName: "call_deferred_tool", args: { name: "web_smoke_check", arguments: { url: "http://127.0.0.1:5173/" } } }),
    ]).title).toBe("页面检查 · 127.0.0.1:5173/");
    expect(buildGroupSummary([
      makeTool({ id: "d1", callId: "cd1", toolName: "call_deferred_tool", args: { name: "web_smoke_check", arguments: { url: "http://127.0.0.1:5173/" } } }),
      makeTool({ id: "d2", callId: "cd2", toolName: "web_browser_snapshot", args: { screenshot: true } }),
    ]).title).toBe("页面检查 2 次");

    expect(formatSubagentPermissionLabel("Verification", false)).toEqual({ label: "仅验货", isReadWrite: false });
    expect(formatSubagentDisplayName("Verification", "在工作区 D:\\py\\ShipBoard 做复验", "browser-verifier")).toBe("browser-verifier");
    expect(formatSubagentStep("[ok 1989ms] run_shell: STDOUT:")).toBe("命令执行完成");
    expect(formatSubagentStep('load_skill: <skill name="code-review" source="C:\\Users\\ADMIN\\.agents\\skills\\code-review\\SKILL.md">')).toBe("加载技能 code-review");
    expect(formatSubagentStep('[tool] load_skill({"name":"code-review"})')).toBe("加载技能 code-review");

    const notice = parseToolImageAttachmentNotice(
      "<tool-image-attachment>\nAttached 1 image(s) produced by tool call(s): web_smoke_check(call_123).\n</tool-image-attachment>",
    );
    expect(notice).toEqual({ toolName: "web_smoke_check", label: "页面截图", count: 1 });
    expect(parseToolImageAttachmentNotice("普通用户提问")).toBeNull();
  });

  it("produces clean mainstream group summaries without thinking-count noise, formats load_skill, and parses subagent reports", () => {
    const items: ActivityTimelineItem[] = [
      { id: "th1", kind: "thinking", text: "Checking...", durationMs: 400 },
      { id: "th2", kind: "thinking", text: "Verifying...", durationMs: 300 },
      makeTool({ id: "r1", callId: "cr1", toolName: "read_file", args: { path: "web/src/index.css" }, output: "a\nb\nc", durationMs: 100 }),
      makeTool({ id: "e1", callId: "ce1", toolName: "edit_file", args: { path: "web/src/index.css" }, durationMs: 120 }),
      makeTool({ id: "s1", callId: "cs1", toolName: "run_shell", args: { command: "npm test", toolSummary: "Inspect QuickClipV2 files" }, output: "ok", durationMs: 500 }),
    ];
    const readDesc = describeTool(items[2] as ToolItem);
    expect(readDesc.verb).toBe("读取");
    expect(readDesc.target).toBe("index.css");
    const shellDesc = describeTool(items[4] as ToolItem);
    expect(shellDesc.label).toBe("Inspect QuickClipV2 files");
    expect(buildGroupSummary(items).title).toBe("读取 1 个文件、编辑 1 个文件、运行 1 条命令");
    expect(buildGroupSummary([{ id: "thOnly", kind: "thinking", text: "Just thinking", durationMs: 200 }]).title).toBe("已思考");

    const skillItem = makeTool({ id: "sk1", callId: "csk1", toolName: "load_skill", args: { name: "code-review" } });
    expect(describeTool(skillItem)).toMatchObject({
      category: "read",
      verb: "加载技能",
      target: "code-review",
      label: "加载技能 code-review",
    });
    expect(buildGroupSummary([{ id: "thSk", kind: "thinking", text: "need skill" }, skillItem]).title).toBe("加载技能 code-review");

    const reportOutput =
      "[Subagent Report · Code-Reviewer (#redteam) | model: gpt-6.3-astra | tokens: 4862 | session: 2026-12-23T13-58-45_bfa21a]\n\n### Findings\n- Looks good";
    const subItem = makeTool({
      id: "sub1",
      callId: "csub1",
      toolName: "delegate_subagent",
      args: { role: "Code-Reviewer", name: "redteam", task: "审查工作区" },
      output: reportOutput,
    });
    expect(describeTool(subItem)).toMatchObject({
      category: "subagent",
      verb: "委派 红队审查",
      target: "redteam",
      label: "委派 红队审查 · redteam",
      metaRight: "4.9k tokens",
    });
    expect(formatCompactTokens(4862)).toBe("4.9k");
    expect(parseSubagentReport(reportOutput)).toEqual({
      role: "Code-Reviewer",
      agentId: "redteam",
      model: "gpt-6.3-astra",
      tokens: 4862,
      status: undefined,
      sessionId: "2026-12-23T13-58-45_bfa21a",
      body: "### Findings\n- Looks good",
      isEmptyOutput: false,
    });

    const abortedReport = parseSubagentReport(
      "[Subagent Report · Code-Reviewer (#redteam) | model: gpt-6.3-astra | tokens: 4862 | status: aborted | session: 2026-12-23T13-58-45_bfa21a]\n\n[Subagent aborted] 子代理任务已被中止",
    );
    expect(abortedReport?.status).toBe("aborted");
    expect(abortedReport?.isEmptyOutput).toBe(false);

    const legacyEmpty = parseSubagentReport(
      "[Subagent Report · Code-Reviewer (#redteam) | model: gpt-6.3-astra | tokens: 4862 | session: 2026-12-23T13-58-45_bfa21a]\n\n(empty output)",
    );
    expect(legacyEmpty?.isEmptyOutput).toBe(true);
    expect(legacyEmpty?.body).toBe("");

    // Duration rounding never produces 7m60s; check_subagent uses clean wait verb/target & group header; step strips English suffix
    expect(fmtDuration(479_800)).toBe("8m");
    expect(fmtDuration(59_960)).toBe("1m");
    expect(formatSubagentStep("edit_file: Edited src/bill_analyzer/analyzer.py successfully (1 edit, now 185 lines).")).toBe(
      "编辑 src/bill_analyzer/analyzer.py",
    );
    const wait1 = makeTool({ id: "w1", callId: "cw1", toolName: "check_subagent", args: { agent_id: "core", wait: true } });
    const wait2 = makeTool({ id: "w2", callId: "cw2", toolName: "check_subagent", args: { agent_id: "tests-docs", wait: true } });
    expect(describeTool(wait2)).toMatchObject({ verb: "等待子代理", target: "tests-docs", label: "等待子代理 · tests-docs" });
    expect(buildGroupSummary([wait1, wait2]).title).toBe("等待 2 个子代理");

    // manage_subagent_worktree reports branch diff/merge cleanly instead of "委派 N 个子代理", and team messages render in Chinese
    const wt1 = makeTool({ id: "wt1", callId: "cwt1", toolName: "manage_subagent_worktree", args: { agent_id: "core", action: "diff" } });
    const wt2 = makeTool({ id: "wt2", callId: "cwt2", toolName: "manage_subagent_worktree", args: { agent_id: "frontend", action: "diff" } });
    const wt3 = makeTool({ id: "wt3", callId: "cwt3", toolName: "manage_subagent_worktree", args: { agent_id: "core", action: "merge" } });
    const wt4 = makeTool({ id: "wt4", callId: "cwt4", toolName: "manage_subagent_worktree", args: { agent_id: "frontend", action: "merge" } });
    expect(buildGroupSummary([wt1, wt2]).title).toBe("检查 2 个子代理分支");
    expect(buildGroupSummary([wt3, wt4]).title).toBe("合并 2 个子代理分支");
    expect(formatSubagentStep("team_post_message: Delivered message msg-91bcfeff (to coordinator)")).toBe("已向团队汇报进度");
  });
});
