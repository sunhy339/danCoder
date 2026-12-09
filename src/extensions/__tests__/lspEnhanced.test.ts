import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PersistentLspManager } from "../persistentLsp.js";

function createTsWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-lsp25-"));
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*"],
      },
      null,
      2,
    ),
    "utf8",
  );
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "src", "math.ts"),
    [
      "export function computeTotal(a: number, b: number): number {",
      "  return a + b;",
      "}",
      "",
      "export class Calculator {",
      "  multiply(x: number, y: number): number {",
      "    return x * y;",
      "  }",
      "}",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "src", "app.ts"),
    [
      'import { computeTotal } from "./math.js";',
      "",
      "export function runApp(): number {",
      '  const label = "computeTotal";',
      "  const val: number = computeTotal(2, 3);",
      "  return label.length + val;",
      "}",
    ].join("\n"),
    "utf8",
  );
  return dir;
}

describe("LSP 2.5 Enhanced Tools (diagnostics, semantic rename, symbols)", () => {
  it("diagnoses real TS type errors, extracts hierarchical document & workspace symbols, and renames atomically across files", async () => {
    const dir = createTsWorkspace();
    // Use a nonexistent external TS LSP command so we deterministically exercise InProcessTsLspEngine
    const mgr = new PersistentLspManager(dir, [
      {
        languageId: "typescript",
        extensions: [".ts", ".tsx"],
        command: "__nonexistent_ts_lsp_for_test__",
        args: [],
      },
    ]);

    try {
      // 1. Clean diagnostics initially
      const cleanDiag = await mgr.diagnoseFiles(["src/app.ts", "src/math.ts"]);
      expect(cleanDiag.engine).toBe("ts-language-service");
      expect(cleanDiag.diagnostics).toHaveLength(0);

      // Introduce a type error in src/app.ts
      const brokenApp = [
        'import { computeTotal } from "./math.js";',
        "",
        "export function runApp(): number {",
        '  const label = "computeTotal";',
        '  const val: number = computeTotal("bad", 3);',
        "  return label.length + val;",
        "}",
      ].join("\n");
      fs.writeFileSync(path.join(dir, "src", "app.ts"), brokenApp, "utf8");

      const errDiag = await mgr.diagnoseFiles(["src/app.ts"]);
      expect(errDiag.diagnostics.length).toBeGreaterThan(0);
      expect(errDiag.diagnostics[0].severity).toBe("error");
      expect(errDiag.diagnostics[0].code).toMatch(/^TS\d+/);
      expect(errDiag.diagnostics[0].line).toBe(5);

      // Restore valid src/app.ts
      fs.writeFileSync(
        path.join(dir, "src", "app.ts"),
        brokenApp.replace('"bad"', "2"),
        "utf8",
      );

      // 2. Document symbols & workspace symbols
      const docSyms = await mgr.documentSymbols("src/math.ts");
      expect(docSyms.engine).toBe("ts-language-service");
      expect(docSyms.symbols.some((s) => s.name === "computeTotal")).toBe(true);
      expect(docSyms.symbols.some((s) => s.name === "Calculator")).toBe(true);
      expect(
        docSyms.symbols.some((s) => s.name === "multiply" && s.containerName === "Calculator"),
      ).toBe(true);

      const wsSyms = await mgr.workspaceSymbols("Calculator");
      expect(wsSyms.symbols.some((s) => s.name === "Calculator" && s.file === "src/math.ts")).toBe(true);

      // 3. Dry-run rename preview (does NOT modify disk)
      const dryRes = await mgr.rename("src/math.ts", 1, 17, "calculateSum", true);
      expect(dryRes.error).toBeUndefined();
      expect(dryRes.applied).toBe(false);
      expect(dryRes.dryRun).toBe(true);
      expect(dryRes.totalEdits).toBeGreaterThanOrEqual(3);
      expect(dryRes.files.map((f) => f.file).sort()).toEqual(["src/app.ts", "src/math.ts"]);
      expect(fs.readFileSync(path.join(dir, "src", "math.ts"), "utf8")).toContain("computeTotal");

      // 4. Real atomic rename across both files (string literal "computeTotal" stays untouched!)
      const applyRes = await mgr.rename("src/math.ts", 1, 17, "calculateSum", false);
      expect(applyRes.error).toBeUndefined();
      expect(applyRes.applied).toBe(true);
      expect(applyRes.totalEdits).toBeGreaterThanOrEqual(3);

      const mathAfter = fs.readFileSync(path.join(dir, "src", "math.ts"), "utf8");
      const appAfter = fs.readFileSync(path.join(dir, "src", "app.ts"), "utf8");
      expect(mathAfter).toContain("export function calculateSum(");
      expect(appAfter).toContain('import { calculateSum } from "./math.js";');
      expect(appAfter).toContain("const val: number = calculateSum(2, 3);");
      // String literal must NOT be blindly regex-replaced!
      expect(appAfter).toContain('const label = "computeTotal";');

      // 5. Post-rename diagnostics remain 0 errors
      const afterDiag = await mgr.diagnoseFiles(["src/math.ts", "src/app.ts"]);
      expect(afterDiag.diagnostics).toHaveLength(0);
    } finally {
      mgr.dispose();
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
      } catch {
        // best-effort temp dir cleanup on Windows
      }
    }
  }, 15_000);

  it("supports event-driven publishDiagnostics, textDocument/rename, and documentSymbol over real Stdio LSP 2.0", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-lsp-stdio-"));
    const targetFile = path.join(dir, "demo.py");
    fs.writeFileSync(targetFile, "def old_fn(x):\n    return old_fn(x)\n", "utf8");

    const mockServerPath = path.join(dir, "mock-lsp.mjs");
    fs.writeFileSync(
      mockServerPath,
      `
import { pathToFileURL } from "node:url";
let buf = Buffer.alloc(0);
function send(obj) {
  const s = JSON.stringify(obj);
  process.stdout.write("Content-Length: " + Buffer.byteLength(s, "utf8") + "\\r\\n\\r\\n" + s);
}
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const idx = buf.indexOf("\\r\\n\\r\\n");
    if (idx === -1) break;
    const hdr = buf.subarray(0, idx).toString("ascii");
    const m = /Content-Length:\\s*(\\d+)/i.exec(hdr);
    if (!m) { buf = buf.subarray(idx + 4); continue; }
    const len = Number(m[1]);
    if (buf.length < idx + 4 + len) break;
    const msg = JSON.parse(buf.subarray(idx + 4, idx + 4 + len).toString("utf8"));
    buf = buf.subarray(idx + 4 + len);

    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { capabilities: { renameProvider: true, documentSymbolProvider: true } } });
    } else if (msg.method === "textDocument/didOpen" || msg.method === "textDocument/didChange") {
      const uri = msg.params.textDocument.uri;
      send({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: {
          uri,
          diagnostics: [
            { range: { start: { line: 0, character: 4 }, end: { line: 0, character: 10 } }, severity: 1, code: "E101", message: "Mock type error" }
          ]
        }
      });
    } else if (msg.method === "textDocument/documentSymbol") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: [
          {
            name: "old_fn",
            kind: 12,
            range: { start: { line: 0, character: 0 }, end: { line: 1, character: 20 } },
            selectionRange: { start: { line: 0, character: 4 }, end: { line: 0, character: 10 } },
          }
        ]
      });
    } else if (msg.method === "textDocument/rename") {
      const uri = msg.params.textDocument.uri;
      const newName = msg.params.newName;
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          changes: {
            [uri]: [
              { range: { start: { line: 0, character: 4 }, end: { line: 0, character: 10 } }, newText: newName },
              { range: { start: { line: 1, character: 11 }, end: { line: 1, character: 17 } }, newText: newName },
            ]
          }
        }
      });
    }
  }
});
`,
      "utf8",
    );

    const mgr = new PersistentLspManager(dir, [
      {
        languageId: "python",
        extensions: [".py"],
        command: process.execPath,
        args: [mockServerPath],
      },
    ]);

    try {
      // Event-driven diagnostics arrival
      const diag = await mgr.diagnoseFiles(["demo.py"]);
      expect(diag.engine).toBe("lsp:python");
      expect(diag.diagnostics).toHaveLength(1);
      expect(diag.diagnostics[0]).toMatchObject({
        file: "demo.py",
        line: 1,
        column: 5,
        severity: "error",
        code: "E101",
        message: "Mock type error",
      });

      // Document symbols
      const syms = await mgr.documentSymbols("demo.py");
      expect(syms.engine).toBe("lsp:python");
      expect(syms.symbols).toEqual([
        expect.objectContaining({ name: "old_fn", kind: "function", file: "demo.py", line: 1, endLine: 2 }),
      ]);

      // Semantic rename over stdio LSP
      const ren = await mgr.rename("demo.py", 1, 5, "new_fn", false);
      expect(ren.error).toBeUndefined();
      expect(ren.applied).toBe(true);
      expect(ren.totalEdits).toBe(2);
      expect(fs.readFileSync(targetFile, "utf8")).toBe("def new_fn(x):\n    return new_fn(x)\n");
    } finally {
      mgr.dispose();
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
      } catch {
        // best-effort temp dir cleanup on Windows
      }
    }
  }, 15_000);
});
