import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { EXTRA_REAL_REPO_BENCH_CASES } from "./realRepoExtraFixtures.js";

export type RealRepoCategory =
  | "concurrency"
  | "cli"
  | "fullstack"
  | "web-ui"
  | "python"
  | "refactor";

export interface RealRepoOracleCommand {
  cmd: string;
  args: string[];
  fallbackCmd?: string;
}

export interface RealRepoBenchCase {
  id: string;
  title: string;
  category: RealRepoCategory;
  prompt: string;
  files: Record<string, string>;
  /** Hidden verification files written ONLY after agent completes so the agent cannot tamper with tests. */
  oracleFiles: Record<string, string>;
  oracleCommand: RealRepoOracleCommand;
  /** Reference solution used strictly by dry-run / unit tests to verify fixture & oracle integrity. */
  referencePatch: Record<string, string>;
}

export interface FixtureOracleResult {
  passed: boolean;
  exitCode: number;
  output: string;
  durationMs: number;
}

export const REAL_REPO_BENCH_CASES: RealRepoBenchCase[] = [
  {
    id: "ts_singleflight_race",
    title: "Async Single-Flight Cache Deduplication & Rejection Recovery",
    category: "concurrency",
    prompt: [
      "Fix the concurrency bug in `src/cache.mjs`.",
      "Requirements:",
      "1. Concurrent calls to `getOrLoad(key, loader)` for the same key must coalesce into a single in-flight `loader()` invocation.",
      "2. Resolved values must be cached for subsequent `getOrLoad` calls.",
      "3. If `loader()` rejects, the error must propagate to waiting callers AND the key must NOT remain poisoned in the cache (a later call must invoke `loader` again).",
      "4. Preserve the exported `createSingleFlightCache()` API and add a quick verification check before finishing.",
    ].join("\n"),
    files: {
      "package.json": JSON.stringify({ name: "bench-singleflight", type: "module" }, null, 2),
      "src/cache.mjs": [
        "export function createSingleFlightCache() {",
        "  const store = new Map();",
        "  return {",
        "    async getOrLoad(key, loader) {",
        "      if (store.has(key)) return store.get(key);",
        "      const value = await loader();",
        "      store.set(key, value);",
        "      return value;",
        "    },",
        "    size() {",
        "      return store.size;",
        "    },",
        "  };",
        "}",
        "",
      ].join("\n"),
    },
    oracleFiles: {
      "__oracle__/cache.test.mjs": [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { createSingleFlightCache } from '../src/cache.mjs';",
        "",
        "test('coalesces concurrent loads and recovers from rejection', async () => {",
        "  const cache = createSingleFlightCache();",
        "  let calls = 0;",
        "  const loader = () => new Promise((resolve) => setTimeout(() => resolve(`v${++calls}`), 30));",
        "  const [a, b, c] = await Promise.all([",
        "    cache.getOrLoad('k1', loader),",
        "    cache.getOrLoad('k1', loader),",
        "    cache.getOrLoad('k1', loader),",
        "  ]);",
        "  assert.equal(calls, 1);",
        "  assert.equal(a, 'v1');",
        "  assert.equal(b, 'v1');",
        "  assert.equal(c, 'v1');",
        "  assert.equal(await cache.getOrLoad('k1', loader), 'v1');",
        "  assert.equal(calls, 1);",
        "",
        "  let failCalls = 0;",
        "  const flaky = async () => {",
        "    failCalls++;",
        "    if (failCalls === 1) throw new Error('boom');",
        "    return 'recovered';",
        "  };",
        "  await assert.rejects(() => cache.getOrLoad('k2', flaky), /boom/);",
        "  assert.equal(await cache.getOrLoad('k2', flaky), 'recovered');",
        "  assert.equal(failCalls, 2);",
        "});",
      ].join("\n"),
    },
    oracleCommand: { cmd: process.execPath, args: ["--test", "__oracle__/cache.test.mjs"] },
    referencePatch: {
      "src/cache.mjs": [
        "export function createSingleFlightCache() {",
        "  const store = new Map();",
        "  const inflight = new Map();",
        "  return {",
        "    async getOrLoad(key, loader) {",
        "      if (store.has(key)) return store.get(key);",
        "      if (inflight.has(key)) return inflight.get(key);",
        "      const pending = Promise.resolve()",
        "        .then(() => loader())",
        "        .then((value) => {",
        "          store.set(key, value);",
        "          inflight.delete(key);",
        "          return value;",
        "        })",
        "        .catch((err) => {",
        "          inflight.delete(key);",
        "          throw err;",
        "        });",
        "      inflight.set(key, pending);",
        "      return pending;",
        "    },",
        "    size() {",
        "      return store.size;",
        "    },",
        "  };",
        "}",
        "",
      ].join("\n"),
    },
  },
  {
    id: "cli_ttl_flag",
    title: "Add --ttl <ms> Expiration Flag to JSON KV CLI",
    category: "cli",
    prompt: [
      "Extend `bin/kv.mjs` to support an optional `--ttl <ms>` flag on `set`.",
      "CLI usage:",
      "  node bin/kv.mjs --store <path> set <key> <value> [--ttl <ms>]",
      "  node bin/kv.mjs --store <path> get <key>",
      "Requirements:",
      "1. When `--ttl <ms>` is a positive number, store an expiration timestamp (`Date.now() + ttl`).",
      "2. When `get <key>` is invoked after expiration, print `NOT_FOUND` and exit with code 1.",
      "3. Non-expired keys and keys without TTL must print their value and exit with code 0.",
    ].join("\n"),
    files: {
      "package.json": JSON.stringify({ name: "bench-kv-cli", type: "module" }, null, 2),
      "bin/kv.mjs": [
        "import fs from 'node:fs';",
        "",
        "const args = process.argv.slice(2);",
        "let storePath = 'kv.json';",
        "const positional = [];",
        "for (let i = 0; i < args.length; i++) {",
        "  if (args[i] === '--store' && args[i + 1]) { storePath = args[++i]; continue; }",
        "  positional.push(args[i]);",
        "}",
        "const [cmd, key, value] = positional;",
        "const db = fs.existsSync(storePath) ? JSON.parse(fs.readFileSync(storePath, 'utf8')) : {};",
        "if (cmd === 'set') {",
        "  db[key] = { value };",
        "  fs.writeFileSync(storePath, JSON.stringify(db, null, 2));",
        "  console.log('OK');",
        "} else if (cmd === 'get') {",
        "  if (!(key in db)) { console.log('NOT_FOUND'); process.exit(1); }",
        "  console.log(db[key].value);",
        "} else {",
        "  console.error('Unknown command');",
        "  process.exit(2);",
        "}",
        "",
      ].join("\n"),
    },
    oracleFiles: {
      "__oracle__/kv.test.mjs": [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { execFileSync } from 'node:child_process';",
        "import path from 'node:path';",
        "",
        "const store = path.join(process.cwd(), 'tmp-kv.json');",
        "const run = (a) => execFileSync(process.execPath, ['bin/kv.mjs', '--store', store, ...a], { encoding: 'utf8', windowsHide: true }).trim();",
        "",
        "test('supports --ttl expiration and preserves permanent keys', async () => {",
        "  assert.equal(run(['set', 'perm', 'hello']), 'OK');",
        "  assert.equal(run(['set', 'ephem', 'soon', '--ttl', '600']), 'OK');",
        "  assert.equal(run(['get', 'perm']), 'hello');",
        "  assert.equal(run(['get', 'ephem']), 'soon');",
        "  await new Promise((r) => setTimeout(r, 750));",
        "  assert.equal(run(['get', 'perm']), 'hello');",
        "  let failed = false;",
        "  try { run(['get', 'ephem']); } catch (err) { failed = true; assert.match(String(err.stdout || ''), /NOT_FOUND/); }",
        "  assert.equal(failed, true);",
        "});",
      ].join("\n"),
    },
    oracleCommand: { cmd: process.execPath, args: ["--test", "__oracle__/kv.test.mjs"] },
    referencePatch: {
      "bin/kv.mjs": [
        "import fs from 'node:fs';",
        "",
        "const args = process.argv.slice(2);",
        "let storePath = 'kv.json';",
        "let ttlMs = null;",
        "const positional = [];",
        "for (let i = 0; i < args.length; i++) {",
        "  if (args[i] === '--store' && args[i + 1]) { storePath = args[++i]; continue; }",
        "  if (args[i] === '--ttl' && args[i + 1]) { ttlMs = Number(args[++i]); continue; }",
        "  positional.push(args[i]);",
        "}",
        "const [cmd, key, value] = positional;",
        "const db = fs.existsSync(storePath) ? JSON.parse(fs.readFileSync(storePath, 'utf8')) : {};",
        "if (cmd === 'set') {",
        "  const expiresAt = Number.isFinite(ttlMs) && ttlMs > 0 ? Date.now() + ttlMs : null;",
        "  db[key] = { value, expiresAt };",
        "  fs.writeFileSync(storePath, JSON.stringify(db, null, 2));",
        "  console.log('OK');",
        "} else if (cmd === 'get') {",
        "  const entry = db[key];",
        "  if (!entry || (typeof entry.expiresAt === 'number' && Date.now() >= entry.expiresAt)) {",
        "    console.log('NOT_FOUND');",
        "    process.exit(1);",
        "  }",
        "  console.log(entry.value);",
        "} else {",
        "  console.error('Unknown command');",
        "  process.exit(2);",
        "}",
        "",
      ].join("\n"),
    },
  },
  {
    id: "fullstack_api_contract",
    title: "Align Full-Stack HTTP API & Client CRUD Contract",
    category: "fullstack",
    prompt: [
      "Fix the API contract mismatch between `server.mjs` and `client.mjs`.",
      "Requirements:",
      "1. `GET /api/items` must return JSON `{ items: [...] }` matching `client.listItems()`.",
      "2. `POST /api/items` must create an item `{ id, title }` with HTTP 201 and return `{ item }`.",
      "3. `DELETE /api/items/:id` must delete the item and return HTTP 200 `{ ok: true }`, or HTTP 404 `{ error: 'not found' }` if unknown.",
      "4. Ensure `client.mjs` (`listItems`, `createItem`, `deleteItem`) works cleanly end-to-end against `createServer()`.",
    ].join("\n"),
    files: {
      "package.json": JSON.stringify({ name: "bench-api-contract", type: "module" }, null, 2),
      "server.mjs": [
        "import http from 'node:http';",
        "",
        "export function createAppServer() {",
        "  let nextId = 1;",
        "  const items = [];",
        "  return http.createServer((req, res) => {",
        "    const url = new URL(req.url || '/', 'http://127.0.0.1');",
        "    if (req.method === 'GET' && url.pathname === '/api/items') {",
        "      res.writeHead(200, { 'Content-Type': 'application/json' });",
        "      res.end(JSON.stringify({ data: items }));",
        "      return;",
        "    }",
        "    if (req.method === 'POST' && url.pathname === '/api/items') {",
        "      let raw = '';",
        "      req.on('data', (c) => { raw += c; });",
        "      req.on('end', () => {",
        "        const body = JSON.parse(raw || '{}');",
        "        const item = { id: String(nextId++), title: String(body.title || '') };",
        "        items.push(item);",
        "        res.writeHead(200, { 'Content-Type': 'application/json' });",
        "        res.end(JSON.stringify({ created: item }));",
        "      });",
        "      return;",
        "    }",
        "    res.writeHead(404, { 'Content-Type': 'application/json' });",
        "    res.end(JSON.stringify({ error: 'not found' }));",
        "  });",
        "}",
        "",
      ].join("\n"),
      "client.mjs": [
        "export function createApiClient(baseUrl) {",
        "  return {",
        "    async listItems() {",
        "      const res = await fetch(`${baseUrl}/api/items`);",
        "      const data = await res.json();",
        "      return data.items;",
        "    },",
        "    async createItem(title) {",
        "      const res = await fetch(`${baseUrl}/api/items`, {",
        "        method: 'POST',",
        "        headers: { 'Content-Type': 'application/json' },",
        "        body: JSON.stringify({ title }),",
        "      });",
        "      if (res.status !== 201) throw new Error(`Expected 201, got ${res.status}`);",
        "      const data = await res.json();",
        "      return data.item;",
        "    },",
        "    async deleteItem(id) {",
        "      const res = await fetch(`${baseUrl}/api/items/${encodeURIComponent(id)}`, { method: 'DELETE' });",
        "      return { status: res.status, body: await res.json() };",
        "    },",
        "  };",
        "}",
        "",
      ].join("\n"),
    },
    oracleFiles: {
      "__oracle__/api.test.mjs": [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { createAppServer } from '../server.mjs';",
        "import { createApiClient } from '../client.mjs';",
        "",
        "test('CRUD contract aligns between server and client', async () => {",
        "  const server = createAppServer();",
        "  await new Promise((r) => server.listen(0, '127.0.0.1', r));",
        "  try {",
        "    const addr = server.address();",
        "    const client = createApiClient(`http://127.0.0.1:${addr.port}`);",
        "    assert.deepEqual(await client.listItems(), []);",
        "    const created = await client.createItem('Ship v2');",
        "    assert.equal(created.title, 'Ship v2');",
        "    assert.equal((await client.listItems()).length, 1);",
        "    const delOk = await client.deleteItem(created.id);",
        "    assert.equal(delOk.status, 200);",
        "    assert.equal(delOk.body.ok, true);",
        "    const delMissing = await client.deleteItem('999');",
        "    assert.equal(delMissing.status, 404);",
        "    assert.deepEqual(await client.listItems(), []);",
        "  } finally {",
        "    await new Promise((r) => server.close(r));",
        "  }",
        "});",
      ].join("\n"),
    },
    oracleCommand: { cmd: process.execPath, args: ["--test", "__oracle__/api.test.mjs"] },
    referencePatch: {
      "server.mjs": [
        "import http from 'node:http';",
        "",
        "export function createAppServer() {",
        "  let nextId = 1;",
        "  const items = [];",
        "  return http.createServer((req, res) => {",
        "    const url = new URL(req.url || '/', 'http://127.0.0.1');",
        "    if (req.method === 'GET' && url.pathname === '/api/items') {",
        "      res.writeHead(200, { 'Content-Type': 'application/json' });",
        "      res.end(JSON.stringify({ items }));",
        "      return;",
        "    }",
        "    if (req.method === 'POST' && url.pathname === '/api/items') {",
        "      let raw = '';",
        "      req.on('data', (c) => { raw += c; });",
        "      req.on('end', () => {",
        "        const body = JSON.parse(raw || '{}');",
        "        const item = { id: String(nextId++), title: String(body.title || '') };",
        "        items.push(item);",
        "        res.writeHead(201, { 'Content-Type': 'application/json' });",
        "        res.end(JSON.stringify({ item }));",
        "      });",
        "      return;",
        "    }",
        "    if (req.method === 'DELETE' && url.pathname.startsWith('/api/items/')) {",
        "      const id = decodeURIComponent(url.pathname.slice('/api/items/'.length));",
        "      const idx = items.findIndex((x) => x.id === id);",
        "      if (idx === -1) {",
        "        res.writeHead(404, { 'Content-Type': 'application/json' });",
        "        res.end(JSON.stringify({ error: 'not found' }));",
        "        return;",
        "      }",
        "      items.splice(idx, 1);",
        "      res.writeHead(200, { 'Content-Type': 'application/json' });",
        "      res.end(JSON.stringify({ ok: true }));",
        "      return;",
        "    }",
        "    res.writeHead(404, { 'Content-Type': 'application/json' });",
        "    res.end(JSON.stringify({ error: 'not found' }));",
        "  });",
        "}",
        "",
      ].join("\n"),
    },
  },
  ...EXTRA_REAL_REPO_BENCH_CASES,
];

function writeRelativeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

export function materializeFixture(caseDef: RealRepoBenchCase, parentDir?: string): string {
  const root = parentDir ?? fs.mkdtempSync(path.join(os.tmpdir(), `dancoder-realbench-${caseDef.id}-`));
  fs.mkdirSync(root, { recursive: true });
  writeRelativeFiles(root, caseDef.files);
  return root;
}

export function applyReferencePatch(caseDef: RealRepoBenchCase, repoDir: string): void {
  writeRelativeFiles(repoDir, caseDef.referencePatch);
}

function execOracleProcess(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ exitCode: number; output: string; spawnErrCode?: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) => {
      const output = [stdout, stderr].filter(Boolean).join("\n").trim();
      if (!err) {
        resolve({ exitCode: 0, output });
        return;
      }
      const code = (err as NodeJS.ErrnoException).code;
      const status = (err as unknown as { status?: number }).status;
      const exitCode = typeof status === "number" ? status : typeof code === "number" ? code : 1;
      resolve({
        exitCode,
        output: output || err.message,
        spawnErrCode: typeof code === "string" ? code : undefined,
      });
    });
  });
}

export async function runFixtureOracle(
  caseDef: RealRepoBenchCase,
  repoDir: string,
  timeoutMs = 30_000,
): Promise<FixtureOracleResult> {
  const started = Date.now();
  writeRelativeFiles(repoDir, caseDef.oracleFiles);
  try {
    let res = await execOracleProcess(caseDef.oracleCommand.cmd, caseDef.oracleCommand.args, repoDir, timeoutMs);
    if (res.spawnErrCode === "ENOENT" && caseDef.oracleCommand.fallbackCmd) {
      res = await execOracleProcess(caseDef.oracleCommand.fallbackCmd, caseDef.oracleCommand.args, repoDir, timeoutMs);
    }
    return {
      passed: res.exitCode === 0,
      exitCode: res.exitCode,
      output: res.output.slice(0, 2000),
      durationMs: Date.now() - started,
    };
  } finally {
    fs.rmSync(path.join(repoDir, "__oracle__"), { recursive: true, force: true });
  }
}
