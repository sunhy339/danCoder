import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkMinifiedSourceGuard,
  collectStaticQualityDiagnostics,
  formatStaticQualityDiagnostics,
} from "../codeQualityGuards.js";
import { createBuiltinTools } from "../builtinTools.js";
import { LocalGuardedSandbox } from "../sandbox.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    try {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("Layer-3 deterministic code quality guards", () => {
  it("blocks single-line pseudo-minified source dumps while allowing normal multi-line code and .min.js assets", () => {
    const packedJs =
      "let token=localStorage.getItem('t');const api=async(p)=>{const r=await fetch(p);return r.json()};" +
      "function a(){console.log(1);console.log(2);}function b(){console.log(3);console.log(4);}" +
      "function c(){console.log(5);console.log(6);}function d(){console.log(7);console.log(8);}" +
      "function e(){console.log(9);console.log(10);}function f(){console.log(11);console.log(12);}" +
      "function g(){console.log(13);console.log(14);}function h(){console.log(15);console.log(16);}";
    expect(packedJs.length).toBeGreaterThan(400);

    expect(checkMinifiedSourceGuard("public/app.js", packedJs)).toContain("appears minified");
    expect(checkMinifiedSourceGuard("public/vendor.min.js", packedJs)).toBeNull();

    const packedHtml =
      "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>CloudDrive App</title><link rel='stylesheet' href='app.css'></head>" +
      "<body><header><h1>CloudDrive</h1><button id='theme'>Theme</button><button id='logout'>Logout</button></header><main><div id='auth'><input id='email'><input id='password'><button id='login'>Login</button></div>" +
      "<section id='app'><div id='crumb'></div><div id='drop'>Drop files here</div><div id='list'></div></section></main>" +
      "<script src='app.js'></script></body></html>";
    expect(packedHtml.length).toBeGreaterThan(400);
    expect(checkMinifiedSourceGuard("public/index.html", packedHtml)).toContain("appears minified");

    const cleanJs = [
      "export async function loadTree(token, parentId) {",
      "  const res = await fetch(`/api/tree?parentId=${encodeURIComponent(parentId || '')}`, {",
      "    headers: { Authorization: `Bearer ${token}` },",
      "  });",
      "  if (!res.ok) throw new Error('Failed to load tree');",
      "  return res.json();",
      "}",
      "// Additional helper lines to exceed 400 bytes cleanly",
      "export function formatBytes(n) {",
      "  if (n < 1024) return `${n} B`;",
      "  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;",
      "  return `${(n / (1024 * 1024)).toFixed(1)} MB`;",
      "}",
      "export function renderEmptyState(el) {",
      "  el.textContent = 'No files yet';",
      "}",
    ].join("\n");
    expect(cleanJs.length).toBeGreaterThan(400);
    expect(checkMinifiedSourceGuard("public/app.js", cleanJs)).toBeNull();
  });

  it("detects DOM XSS, Bearer-protected location.href /api navigation, and unchecked path.join", () => {
    const buggyFrontend = [
      "const token = localStorage.getItem('cd_token');",
      "async function api(p) {",
      "  return fetch(p, { headers: { Authorization: `Bearer ${token}` } });",
      "}",
      "function renderRow(el, name, id) {",
      "  el.innerHTML = `<span class=\"name\">${name}</span>`;",
      "  el.onclick = () => { location.href = `/api/files/${id}/download`; };",
      "}",
    ].join("\n");

    const findings = collectStaticQualityDiagnostics("public/app.js", buggyFrontend);
    const codes = findings.map((f) => f.code);
    expect(codes).toContain("XSS_INNER_HTML");
    expect(codes).toContain("UNAUTH_API_NAV");

    const cleanFrontend = [
      "const token = localStorage.getItem('cd_token');",
      "async function downloadFile(id, name) {",
      "  const res = await fetch(`/api/files/${id}/download`, { headers: { Authorization: `Bearer ${token}` } });",
      "  const blob = await res.blob();",
      "  const url = URL.createObjectURL(blob);",
      "  const a = document.createElement('a');",
      "  a.href = url; a.download = name; a.click();",
      "}",
      "function renderRow(el, name) {",
      "  const span = document.createElement('span');",
      "  span.textContent = name;",
      "  el.appendChild(span);",
      "}",
    ].join("\n");
    expect(collectStaticQualityDiagnostics("public/app.js", cleanFrontend)).toEqual([]);

    const unsafeStorage = [
      "import fs from 'node:fs/promises';",
      "import path from 'node:path';",
      "export function readKey(root, key) {",
      "  return fs.readFile(path.join(root, ...key.split('/')));",
      "}",
    ].join("\n");
    expect(collectStaticQualityDiagnostics("src/storage.js", unsafeStorage).map((f) => f.code)).toContain(
      "PATH_TRAVERSAL_RISK",
    );
    expect(formatStaticQualityDiagnostics("src/storage.js", unsafeStorage)).toContain("<quality-diagnostics");
  });

  it("enforces minified guard and attaches quality diagnostics directly in builtin write_file", async () => {
    const dir = makeTempDir("dc-quality-tool-");
    const tools = createBuiltinTools();
    const writeTool = tools.find((t) => t.name === "write_file")!;
    const ctx = {
      workspaceRoot: dir,
      sessionId: "s-qual",
      abortSignal: new AbortController().signal,
      sandbox: new LocalGuardedSandbox(),
    };

    const packedJs =
      "const a=1;const b=2;const c=3;const d=4;function x(){return a+b+c+d;}" +
      "function y(){return x()+1;}function z(){return y()+2;}" +
      "const longText='" +
      "0123456789".repeat(35) +
      "';console.log(y(),z(),longText);";
    expect(packedJs.length).toBeGreaterThan(400);
    const blocked = await writeTool.execute({ path: "public/app.js", content: packedJs }, ctx);
    expect(blocked.isError).toBe(true);
    expect(blocked.output).toContain("appears minified");
    expect(fs.existsSync(path.join(dir, "public/app.js"))).toBe(false);

    const multiLineWithXss = [
      "export function render(el, title) {",
      "  el.innerHTML = `<b>${title}</b>`;",
      "}",
    ].join("\n");
    const written = await writeTool.execute({ path: "public/ui.js", content: multiLineWithXss }, ctx);
    expect(written.isError).toBeFalsy();
    expect(written.output).toContain("XSS_INNER_HTML");
  });

  it("blocks 75-line pseudo-minified CSS dumps and warns on 50+ line multi-statement crammed JS", () => {
    // 75-line heavily packed CSS (avg > 200 chars/line, >3 braces/semicolons per line)
    const packedCssLines = Array.from({ length: 75 }, (_, i) =>
      `.card-${i}{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border:1px solid #cbd5e1;border-radius:10px;background:#ffffff;color:#0f172a;box-shadow:0 2px 6px rgba(0,0,0,.06);margin-bottom:8px;}` +
      `.card-${i}:hover{background:#f8fafc;border-color:#94a3b8;}`,
    ).join("\n");
    expect(checkMinifiedSourceGuard("public/styles.css", packedCssLines)).toContain("appears minified");

    // 45-line moderately crammed JS (~150 chars/line, 4 statements/line) -> diagnostic warning
    const crammedJs = Array.from({ length: 45 }, (_, i) =>
      `function step${i}(a,b){const x=a+b;const y=x*2;const z=y-1;if(!z){return 0;}console.log('step',${i},x,y,z);return z+a+b+${i};}`,
    ).join("\n");
    const findings = collectStaticQualityDiagnostics("public/app.js", crammedJs);
    expect(findings.map((f) => f.code)).toContain("CRAMMED_MULTI_STATEMENT_LINES");

    // Clean multi-line JS (50 lines) must NOT trigger either guard
    const cleanMultiLine = Array.from({ length: 15 }, (_, i) => [
      `export function computeItem${i}(input) {`,
      `  const normalized = String(input ?? '').trim();`,
      `  if (!normalized) return null;`,
      `  return { id: ${i}, value: normalized };`,
      `}`,
    ].join("\n")).join("\n");
    expect(checkMinifiedSourceGuard("public/clean.js", cleanMultiLine)).toBeNull();
    expect(collectStaticQualityDiagnostics("public/clean.js", cleanMultiLine)).toEqual([]);
  });
});
