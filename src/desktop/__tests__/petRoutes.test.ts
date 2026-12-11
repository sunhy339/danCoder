import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { handlePetRoutes } from "../routes/petRoutes.js";
import type { RouteContext } from "../routes/routeContext.js";

function createTestServer(fakeController: Record<string, unknown>) {
  return http.createServer((req, res) => {
    const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
    const ctx = {
      req,
      res,
      method: req.method || "GET",
      pathname: parsedUrl.pathname,
      parsedUrl,
      controller: fakeController,
    } as unknown as RouteContext;
    void handlePetRoutes(ctx).then((handled) => {
      if (!handled && !res.writableEnded) {
        res.writeHead(404);
        res.end("not found");
      }
    });
  });
}

describe("Desktop Pet fast-path routes (L0 / L1 / L2)", () => {
  it("handles L0 memo, L1 streaming quick chat, and L2 dispatch without touching main history", async () => {
    const writtenMemos: Array<{ topic: string; body: string }> = [];
    const dispatchedInputs: string[] = [];

    const fakeController = {
      config: { model: "fast-flash-model", fastModel: "slow-legacy-fast" },
      memoryStore: {
        readTopic: () => "# 桌面备忘与灵感\n",
        writeTopic: (topic: string, _summary: string, body: string) => {
          writtenMemos.push({ topic, body });
        },
      },
      getProvider: () => ({
        name: "mock-fast",
        async *stream(payload: { model: string; tools: unknown[]; reasoningEffort?: string }) {
          expect(payload.model).toBe("fast-flash-model");
          expect(payload.tools).toEqual([]);
          expect(payload.reasoningEffort).toBe("low");
          yield { type: "text_delta", delta: "极速" };
          yield { type: "text_delta", delta: "回复" };
          yield { type: "done", finishReason: "stop" };
        },
      }),
      submitInput: async (text: string) => {
        dispatchedInputs.push(text);
      },
    };

    const server = createTestServer(fakeController);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // L0 Memo
      const memoRes = await fetch(`${base}/api/pet/memo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "记得优化桌宠动效", tag: "idea" }),
      });
      expect(memoRes.status).toBe(200);
      const memoJson = (await memoRes.json()) as { ok: boolean; topic: string };
      expect(memoJson.ok).toBe(true);
      expect(memoJson.topic).toBe("pet-memos");
      expect(writtenMemos[0]?.body).toContain("#idea 记得优化桌宠动效");

      // L1 Fast-path SSE
      const quickRes = await fetch(`${base}/api/pet/quick`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "hello", mode: "translate", model: "fast-flash-model" }),
      });
      expect(quickRes.status).toBe(200);
      const sseText = await quickRes.text();
      expect(sseText).toContain('"model":"fast-flash-model"');
      expect(sseText).toContain('"text":"极速"');
      expect(sseText).toContain('"text":"极速回复"');

      // L2 Dispatch workflow & single external agent
      const dispRes = await fetch(`${base}/api/pet/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workflowId: "ai-image-asset", text: "画一张图标" }),
      });
      expect(dispRes.status).toBe(200);
      const dispAgentRes = await fetch(`${base}/api/pet/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: "claude-code", text: "分析这个文件" }),
      });
      expect(dispAgentRes.status).toBe(200);
      expect(dispatchedInputs).toEqual([
        "/wf ai-image-asset 画一张图标",
        "/acp run claude-code 分析这个文件",
      ]);

      // Config GET exposes effective model
      const cfgRes = await fetch(`${base}/api/pet/config`);
      expect(cfgRes.status).toBe(200);
      const cfgJson = (await cfgRes.json()) as { ok: boolean; fastModel: string };
      expect(cfgJson.ok).toBe(true);
      expect(cfgJson.fastModel.length).toBeGreaterThan(0);
    } finally {
      server.close();
      // Keep ~/.dancoder/pet.json untouched (no POST /api/pet/config called)
      void fs;
      void os;
      void path;
    }
  });
});
