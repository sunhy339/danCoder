import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  HeadlessBrowserSession,
  resolveHeadlessTargetSelector,
} from "../headlessBrowserSession.js";

describe("HeadlessBrowserSession @eN ref resolution and clickable-card E2E", () => {
  it("resolves @eN and eN snapshot refs while passing through CSS/Playwright selectors", () => {
    expect(resolveHeadlessTargetSelector("@e12")).toBe('[data-dc-ref="e12"]');
    expect(resolveHeadlessTargetSelector("E7")).toBe('[data-dc-ref="e7"]');
    expect(resolveHeadlessTargetSelector("  @e3  ")).toBe('[data-dc-ref="e3"]');
    expect(resolveHeadlessTargetSelector("button.primary")).toBe("button.primary");
    expect(resolveHeadlessTargetSelector("text=Create")).toBe("text=Create");
    expect(resolveHeadlessTargetSelector("")).toBeNull();
    expect(resolveHeadlessTargetSelector(undefined)).toBeNull();
  });

  it("tags visible clickable cards with @eN refs and clicks them reliably via web_browser_act", async () => {
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Ref Test</title>
  <style>
    .card { cursor: pointer; padding: 12px; border: 1px solid #ccc; width: 260px; }
    .hidden { display: none; }
  </style>
</head>
<body>
  <button id="new-btn" onclick="document.getElementById('status-msg').textContent='clicked'">新建任务</button>
  <button id="toggle-btn" aria-pressed="false" onclick="const on=this.classList.toggle('active'); this.setAttribute('aria-pressed', String(on))">切换高亮</button>
  <button id="dead-btn">工作区设置</button>
  <form onsubmit="event.preventDefault(); document.getElementById('status-msg').textContent='submitted'">
    <button id="submit-btn" type="submit">保存</button>
  </form>
  <div id="status-msg"></div>
  <article class="card" id="task-card">SB-10 验证详情抽屉与实时评论联动</article>
  <div id="drawer" class="hidden">
    <span id="drawer-title"></span>
    <input id="comment-input" placeholder="输入评论" />
    <button id="send-comment">发送</button>
    <div id="comment-list"></div>
  </div>
  <script>
    document.getElementById("task-card").addEventListener("click", () => {
      document.getElementById("drawer").classList.remove("hidden");
      document.getElementById("drawer-title").textContent = "Drawer Open: SB-10";
    });
    document.getElementById("send-comment").addEventListener("click", () => {
      const val = document.getElementById("comment-input").value;
      document.getElementById("comment-list").textContent = "Comment: " + val;
    });
  </script>
</body>
</html>`;

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    const session = new HeadlessBrowserSession();
    const [openTool, snapshotTool, actTool, closeTool] = session.createTools({ deferred: false });
    const ctx = {
      workspaceRoot: process.cwd(),
      sessionId: "test-headless-refs",
      abortSignal: new AbortController().signal,
      sandbox: undefined as never,
    };

    try {
      const opened = await openTool!.execute({ url: `http://127.0.0.1:${port}/` }, ctx);
      expect(opened.isError).toBeFalsy();

      const snap1 = await snapshotTool!.execute({ screenshot: false }, ctx);
      expect(snap1.isError).toBeFalsy();
      expect(snap1.output).toContain("新建任务");
      expect(snap1.output).toContain("SB-10 验证详情抽屉与实时评论联动");
      // Dead button with no handler is flagged [no-handler?], while onclick & form submit buttons are not
      expect(snap1.output).toMatch(/- @e\d+ \[button\] "工作区设置" \[no-handler\?\]/);
      expect(snap1.output).not.toMatch(/"新建任务" \[no-handler\?\]/);
      expect(snap1.output).not.toMatch(/"保存" \[no-handler\?\]/);

      const deadMatch = /- (@e\d+) \[button\] "工作区设置" \[no-handler\?\]/.exec(snap1.output);
      expect(deadMatch).not.toBeNull();
      const deadClick = await actTool!.execute(
        { steps: [{ action: "click", ref: deadMatch![1]! }], screenshot: false },
        ctx,
      );
      expect(deadClick.output).toContain("NO-OP CLICK");

      const wiredMatch = /- (@e\d+) \[button\] "新建任务"/.exec(snap1.output);
      expect(wiredMatch).not.toBeNull();
      const wiredClick = await actTool!.execute(
        { steps: [{ action: "click", ref: wiredMatch![1]! }], screenshot: false },
        ctx,
      );
      expect(wiredClick.output).not.toContain("NO-OP CLICK");

      // Pure class/aria-pressed toggle button should NOT trigger a false-positive NO-OP CLICK
      const toggleMatch = /- (@e\d+) \[button\] "切换高亮"/.exec(snap1.output);
      expect(toggleMatch).not.toBeNull();
      const toggleClick = await actTool!.execute(
        { steps: [{ action: "click", ref: toggleMatch![1]! }], screenshot: false },
        ctx,
      );
      expect(toggleClick.output).not.toContain("NO-OP CLICK");

      const cardMatch = /- (@e\d+) \[clickable\] "SB-10 验证详情抽屉与实时评论联动"/.exec(snap1.output);
      expect(cardMatch).not.toBeNull();
      const cardRef = cardMatch![1]!;

      const clicked = await actTool!.execute(
        { steps: [{ action: "click", ref: cardRef }], screenshot: false },
        ctx,
      );
      expect(clicked.isError).toBeFalsy();

      const snap2 = await snapshotTool!.execute({ screenshot: false }, ctx);
      expect(snap2.output).toContain("Drawer Open: SB-10");

      const inputMatch = /- (@e\d+) \[input\] "输入评论"/.exec(snap2.output);
      const sendMatch = /- (@e\d+) \[button\] "发送"/.exec(snap2.output);
      expect(inputMatch).not.toBeNull();
      expect(sendMatch).not.toBeNull();

      const acted = await actTool!.execute(
        {
          steps: [
            { action: "fill", ref: inputMatch![1]!, value: "端到端通过" },
            { action: "click", ref: sendMatch![1]! },
          ],
          screenshot: false,
        },
        ctx,
      );
      expect(acted.isError).toBeFalsy();

      const snap3 = await snapshotTool!.execute({ screenshot: false }, ctx);
      expect(snap3.output).toContain("Comment: 端到端通过");

      // Missing ref should return structured error with hint instead of throwing
      const badAct = await actTool!.execute(
        { steps: [{ action: "click", ref: "@e999" }], screenshot: false },
        ctx,
      );
      expect(badAct.isError).toBe(true);
      expect(badAct.output).toContain("web_browser_snapshot()");

      await closeTool!.execute({}, ctx);
    } finally {
      await session.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);
});
