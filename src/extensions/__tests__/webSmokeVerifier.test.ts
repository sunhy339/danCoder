import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertLoopbackSmokeUrl,
  createWebSmokeTool,
  formatWebSmokeReport,
  runHeadlessWebSmoke,
} from "../webSmokeVerifier.js";
import {
  VerifierGate,
  buildVerifierPrompt,
  extractRecentTestEvidence,
} from "../verifierGate.js";
import type { ChatMessage, DanCoderConfig } from "../../contracts/types.js";

const openServers: http.Server[] = [];

function startTempServer(handler: http.RequestListener): Promise<string> {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    openServers.push(srv);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as AddressInfo;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

describe("Layer-4 headless web smoke verifier", () => {
  it("blocks non-loopback hosts and unsupported protocols to prevent SSRF", () => {
    expect(() => assertLoopbackSmokeUrl("https://example.com/")).toThrow(/non-loopback/i);
    expect(() => assertLoopbackSmokeUrl("file:///etc/passwd")).toThrow(/Unsupported protocol/i);
    expect(assertLoopbackSmokeUrl("http://127.0.0.1:3000/app").hostname).toBe("127.0.0.1");
    expect(assertLoopbackSmokeUrl("http://localhost:5173/").hostname).toBe("localhost");
  });

  it("passes on a clean local web page and catches 401/console errors headlessly", async () => {
    const baseUrl = await startTempServer((req, res) => {
      if (req.url === "/clean") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><head><title>Clean App</title></head><body><h1>CloudDrive Ready</h1></body></html>");
        return;
      }
      if (req.url === "/api/download") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      if (req.url === "/buggy") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><head><title>Buggy App</title></head><body>
          <button id="dl">Download</button>
          <script>
            document.getElementById('dl').onclick = () => {
              fetch('/api/download').then(r => { if (!r.ok) console.error('Download failed:', r.status); });
            };
          </script>
        </body></html>`);
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    });

    const cleanRes = await runHeadlessWebSmoke({ url: `${baseUrl}/clean`, timeoutMs: 12_000 });
    expect(cleanRes.ok).toBe(true);
    expect(cleanRes.title).toBe("Clean App");
    expect(cleanRes.bodyTextLength).toBeGreaterThan(5);
    expect(formatWebSmokeReport(cleanRes)).toContain("PASSED");

    const buggyRes = await runHeadlessWebSmoke({
      url: `${baseUrl}/buggy`,
      clickSelectors: ["#dl"],
      timeoutMs: 12_000,
    });
    expect(buggyRes.ok).toBe(false);
    expect(buggyRes.failedRequests.some((r) => r.status === 401)).toBe(true);
    expect(buggyRes.consoleErrors.some((m) => m.includes("401"))).toBe(true);
    expect(formatWebSmokeReport(buggyRes)).toContain("FAILED");
  }, 20_000);

  it("registers web_smoke_check as deferred in VerifierGate.createTools and feeds test evidence into prompt", () => {
    const smokeTool = createWebSmokeTool();
    expect(smokeTool.name).toBe("web_smoke_check");
    expect(smokeTool.deferred).toBe(true);

    const gate = new VerifierGate();
    const tools = gate.createTools({
      config: {} as DanCoderConfig,
      getProvider: () => { throw new Error("unused"); },
      getPlanSnapshot: () => null,
    });
    expect(tools.map((t) => t.name)).toEqual(["verify_work", "web_smoke_check"]);
    expect(tools[0].deferred).toBeFalsy();
    expect(tools[1].deferred).toBe(true);

    const messages: ChatMessage[] = [
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "c1", name: "run_shell", arguments: { command: "dir" } },
          { id: "c2", name: "run_shell", arguments: { command: "npm test" } },
          { id: "c3", name: "run_shell", arguments: { command: "npx vitest run" } },
        ],
      },
      { role: "tool", toolCallId: "c1", content: "file1.js\nfile2.js" },
      { role: "tool", toolCallId: "c2", content: "EXIT_CODE: 0\n4 passing (120ms)" },
      { role: "tool", toolCallId: "c3", isError: true, content: "EXIT_CODE: 1\nFAIL src/a.test.ts" },
    ];
    const evidence = extractRecentTestEvidence(messages);
    expect(evidence).not.toContain("dir");
    expect(evidence).toContain("`npm test` (exit=0)");
    expect(evidence).toContain("`npx vitest run` (exit=1)");

    const prompt = buildVerifierPrompt(
      { workspaceRoot: process.cwd(), userGoal: "Ship feature", modifiedPaths: ["src/a.ts"] },
      "+export const ok = true;",
      { recentTestEvidence: evidence },
    );
    expect(prompt).toContain("Recent Test & Build Evidence (observed in this session):");
    expect(prompt).toContain("`npm test` (exit=0)");
  });
});
