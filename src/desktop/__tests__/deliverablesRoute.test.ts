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
});
