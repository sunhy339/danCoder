import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { handleFileAndPreviewRoutes } from "../routes/fileAndPreviewRoutes.js";
import type { RouteContext } from "../routes/routeContext.js";

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe("GET /api/deliverables", () => {
  it("discovers and prioritizes README, HTML prototypes, and Mermaid markdown deliverables while skipping ignored dirs", async () => {
    const ws = makeTmp("dc-deliv-");
    fs.writeFileSync(path.join(ws, "README.md"), "# Overview\n", "utf8");
    fs.mkdirSync(path.join(ws, "docs"), { recursive: true });
    fs.writeFileSync(path.join(ws, "docs", "PRD.md"), "# PRD\n", "utf8");
    fs.writeFileSync(path.join(ws, "docs", "arch.md"), "# Arch\n```mermaid\nflowchart TD\nA-->B\n```\n", "utf8");
    fs.mkdirSync(path.join(ws, "prototype"), { recursive: true });
    fs.writeFileSync(path.join(ws, "prototype", "index.html"), "<html><body>Demo</body></html>", "utf8");
    fs.mkdirSync(path.join(ws, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(ws, "node_modules", "pkg", "README.md"), "ignored", "utf8");

    let statusCode = 0;
    let body = "";
    const res = {
      writeHead(code: number) {
        statusCode = code;
        return res;
      },
      end(chunk?: string) {
        if (chunk) body += chunk;
      },
    } as unknown as http.ServerResponse;

    const handled = await handleFileAndPreviewRoutes({
      req: {} as http.IncomingMessage,
      res,
      method: "GET",
      pathname: "/api/deliverables",
      parsedUrl: new URL("http://127.0.0.1:3847/api/deliverables"),
      controller: { config: { workspaceRoot: ws } } as unknown as RouteContext["controller"],
    } as RouteContext);

    expect(handled).toBe(true);
    expect(statusCode).toBe(200);
    const parsed = JSON.parse(body) as {
      items: Array<{ path: string; kind: string; hasMermaid: boolean }>;
    };
    const paths = parsed.items.map((i) => i.path);
    expect(paths).not.toContain("node_modules/pkg/README.md");
    expect(paths[0]).toBe("README.md");
    expect(paths[1]).toBe("prototype/index.html");
    expect(paths).toContain("docs/PRD.md");
    const arch = parsed.items.find((i) => i.path === "docs/arch.md");
    expect(arch?.kind).toBe("markdown");
    expect(arch?.hasMermaid).toBe(true);
  });

  it("rewrites built Vite SPA asset URLs to tokenized /workspace-preview with CORS headers and blocks invalid tokens", async () => {
    const ws = makeTmp("dc-prev-");
    fs.mkdirSync(path.join(ws, "dist", "assets"), { recursive: true });
    fs.writeFileSync(
      path.join(ws, "dist", "index.html"),
      '<!doctype html><html><head><script type="module" crossorigin src="/assets/app.js"></script></head><body><div id="app"></div></body></html>',
      "utf8",
    );
    fs.writeFileSync(path.join(ws, "dist", "assets", "app.js"), "console.log('ok');", "utf8");

    const runPreview = async (pathname: string) => {
      let statusCode = 0;
      let headers: Record<string, string> = {};
      let body = "";
      const mockRes = {
        headersSent: false,
        writeHead(code: number, hdrs?: Record<string, string>) {
          statusCode = code;
          headers = hdrs ?? {};
          mockRes.headersSent = true;
          return mockRes;
        },
        write(chunk: Buffer | string) {
          body += chunk.toString();
          return true;
        },
        end(chunk?: Buffer | string) {
          if (chunk) body += chunk.toString();
        },
        on() { return mockRes; },
        once() { return mockRes; },
        emit() { return false; },
      };
      const res = mockRes as unknown as http.ServerResponse;

      await handleFileAndPreviewRoutes({
        req: {} as http.IncomingMessage,
        res,
        method: "GET",
        pathname,
        parsedUrl: new URL(`http://127.0.0.1:3847${pathname}`),
        controller: { config: { workspaceRoot: ws } } as unknown as RouteContext["controller"],
        previewToken: "tok_test_12345",
      } as RouteContext);
      await new Promise((r) => setTimeout(r, 30));
      return { statusCode, headers, body };
    };

    const htmlRes = await runPreview("/api/preview/dist/index.html");
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.body).toContain('src="/workspace-preview/tok_test_12345/dist/assets/app.js"');
    expect(htmlRes.body).toContain('<base href="/workspace-preview/tok_test_12345/dist/">');

    const okAsset = await runPreview("/workspace-preview/tok_test_12345/dist/assets/app.js");
    expect(okAsset.statusCode).toBe(200);
    expect(okAsset.headers["Access-Control-Allow-Origin"]).toBe("*");

    const badAsset = await runPreview("/workspace-preview/wrong_token/dist/assets/app.js");
    expect(badAsset.statusCode).toBe(401);
  });
});
