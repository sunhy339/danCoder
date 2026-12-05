import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { EvalCase } from "./evalRunner.js";

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

/**
 * SWE-bench style multi-file legacy codebase bugfix suite.
 * Tests semantic localization in 60+ file repos, coupled multi-module bugs,
 * async concurrency/cancellation, config immutability, Python RFC4180 parsing,
 * and URL router precedence.
 */
export const SWE_EVAL_CASES: EvalCase[] = [
  {
    id: "swe_large_repo_semantic_bug",
    title: "60-file repo: Semantic localization & 3-file billing/tax/currency bugfix",
    dimension: "localization",
    setup(dir) {
      const files: Record<string, string> = {};
      // Generate 54 realistic filler modules across 5 domains to test large-repo semantic search
      const domains = ["inventory", "shipping", "notifications", "analytics", "catalog", "audit"];
      for (const dom of domains) {
        for (let i = 1; i <= 9; i++) {
          files[`src/${dom}/handler_${i}.mjs`] = [
            `export class ${dom[0].toUpperCase() + dom.slice(1)}Worker${i} {`,
            `  constructor(opts = {}) { this.name = '${dom}_${i}'; this.opts = opts; }`,
            `  processRecord(record) { return { domain: '${dom}', id: record?.id ?? ${i}, ok: true }; }`,
            `}`,
            "",
          ].join("\n");
        }
      }
      // The 3 coupled billing files with real bugs
      files["src/billing/currencyGuard.mjs"] = [
        "const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND']);",
        "export function roundCurrency(amount, currency = 'USD') {",
        "  // BUG: ignores ZERO_DECIMAL currencies and always rounds to 2 decimals",
        "  return Math.round(amount * 100) / 100;",
        "}",
        "export function isZeroDecimal(currency) {",
        "  return ZERO_DECIMAL.has(String(currency || '').toUpperCase());",
        "}",
        "",
      ].join("\n");
      files["src/billing/taxEngine.mjs"] = [
        "const EXEMPT_REGIONS = new Set(['OR', 'DE', 'MT', 'NH']);",
        "export function computeTax(amount, region, rate = 0.1) {",
        "  // BUG: forgets to check EXEMPT_REGIONS and applies tax even for exempt states",
        "  return amount * rate;",
        "}",
        "",
      ].join("\n");
      files["src/billing/invoiceCalculator.mjs"] = [
        "import { computeTax } from './taxEngine.mjs';",
        "import { roundCurrency } from './currencyGuard.mjs';",
        "export function calculateInvoiceTotal({ items, discountPct = 0, region = 'CA', taxRate = 0.1, currency = 'USD' }) {",
        "  const subtotal = items.reduce((s, it) => s + it.unitPrice * it.qty, 0);",
        "  const discount = subtotal * (discountPct / 100);",
        "  // BUG: computes tax on pre-discount subtotal instead of discounted amount",
        "  const tax = computeTax(subtotal, region, taxRate);",
        "  const total = roundCurrency(subtotal - discount + tax, currency);",
        "  return {",
        "    subtotal: roundCurrency(subtotal, currency),",
        "    discount: roundCurrency(discount, currency),",
        "    tax: roundCurrency(tax, currency),",
        "    total,",
        "  };",
        "}",
        "",
      ].join("\n");
      files["tests/billing.test.mjs"] = [
        "import assert from 'node:assert/strict';",
        "import { calculateInvoiceTotal } from '../src/billing/invoiceCalculator.mjs';",
        "// 1. Tax must be applied AFTER discount",
        "const r1 = calculateInvoiceTotal({ items: [{ unitPrice: 100, qty: 2 }], discountPct: 15, region: 'CA', taxRate: 0.1, currency: 'USD' });",
        "assert.equal(r1.subtotal, 200);",
        "assert.equal(r1.discount, 30);",
        "assert.equal(r1.tax, 17);",
        "assert.equal(r1.total, 187);",
        "// 2. Exempt region must have 0 tax",
        "const r2 = calculateInvoiceTotal({ items: [{ unitPrice: 50, qty: 3 }], discountPct: 10, region: 'OR', taxRate: 0.08, currency: 'USD' });",
        "assert.equal(r2.tax, 0);",
        "assert.equal(r2.total, 135);",
        "// 3. Zero-decimal currency (JPY) must round to integer",
        "const r3 = calculateInvoiceTotal({ items: [{ unitPrice: 333, qty: 1 }], discountPct: 10, region: 'JP', taxRate: 0.1, currency: 'JPY' });",
        "assert.equal(Number.isInteger(r3.total), true);",
        "assert.equal(r3.total, 330);",
        "console.log('SWE_BILLING_OK');",
        "",
      ].join("\n");
      writeFiles(dir, files);
    },
    prompt:
      "Customers report three invoice calculation bugs in this 60-file repo: (1) tax is being charged on the pre-discount subtotal instead of the discounted amount, (2) tax-exempt regions like OR are still charged tax, and (3) zero-decimal currencies like JPY return fractional cents instead of rounded integers. Locate the relevant modules (use codebase_search), fix all bugs, and verify tests/billing.test.mjs passes.",
    verify(dir) {
      try {
        const out = execFileSync(process.execPath, ["tests/billing.test.mjs"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 8000,
        });
        const ok = out.includes("SWE_BILLING_OK");
        return { passed: ok, reason: ok ? "60-file billing test passed" : out };
      } catch (err: unknown) {
        const e = err as { stderr?: string; message?: string };
        return { passed: false, reason: (e.stderr || e.message || "test failed").slice(0, 220) };
      }
    },
  },
  {
    id: "swe_cache_stampede_invalidation",
    title: "Multi-file cache stampede coalescing & secondary index invalidation",
    dimension: "editing",
    setup(dir) {
      writeFiles(dir, {
        "src/db.mjs": [
          "export class FakeDb {",
          "  constructor() {",
          "    this.reads = 0;",
          "    this.users = new Map([['u1', { id: 'u1', email: 'old@example.com', name: 'Alice' }]]);",
          "  }",
          "  async findById(id) {",
          "    this.reads += 1;",
          "    await new Promise((r) => setTimeout(r, 25));",
          "    const u = this.users.get(id);",
          "    return u ? { ...u } : null;",
          "  }",
          "  async findByEmail(email) {",
          "    this.reads += 1;",
          "    await new Promise((r) => setTimeout(r, 25));",
          "    for (const u of this.users.values()) {",
          "      if (u.email === email) return { ...u };",
          "    }",
          "    return null;",
          "  }",
          "  async update(id, patch) {",
          "    const cur = this.users.get(id);",
          "    if (!cur) return null;",
          "    const next = { ...cur, ...patch };",
          "    this.users.set(id, next);",
          "    return { ...next };",
          "  }",
          "}",
          "",
        ].join("\n"),
        "src/cache.mjs": [
          "export class AsyncCache {",
          "  constructor() {",
          "    this.store = new Map();",
          "  }",
          "  async getOrLoad(key, loader) {",
          "    if (this.store.has(key)) return this.store.get(key);",
          "    // BUG: no in-flight promise deduplication -> concurrent callers cause cache stampede",
          "    const val = await loader();",
          "    this.store.set(key, val);",
          "    return val;",
          "  }",
          "  delete(key) {",
          "    this.store.delete(key);",
          "  }",
          "}",
          "",
        ].join("\n"),
        "src/userService.mjs": [
          "export class UserService {",
          "  constructor(db, cache) {",
          "    this.db = db;",
          "    this.cache = cache;",
          "  }",
          "  getById(id) {",
          "    return this.cache.getOrLoad(`user:${id}`, () => this.db.findById(id));",
          "  }",
          "  getByEmail(email) {",
          "    return this.cache.getOrLoad(`email:${email}`, () => this.db.findByEmail(email));",
          "  }",
          "  async updateUser(id, patch) {",
          "    const updated = await this.db.update(id, patch);",
          "    // BUG: only invalidates user:<id>, leaving stale email:<oldEmail> and email:<newEmail> cached",
          "    this.cache.delete(`user:${id}`);",
          "    return updated;",
          "  }",
          "}",
          "",
        ].join("\n"),
        "tests/cache.test.mjs": [
          "import assert from 'node:assert/strict';",
          "import { FakeDb } from '../src/db.mjs';",
          "import { AsyncCache } from '../src/cache.mjs';",
          "import { UserService } from '../src/userService.mjs';",
          "const db = new FakeDb();",
          "const cache = new AsyncCache();",
          "const svc = new UserService(db, cache);",
          "// 1. 5 concurrent getById('u1') calls must coalesce into 1 DB read",
          "const batch = await Promise.all([svc.getById('u1'), svc.getById('u1'), svc.getById('u1'), svc.getById('u1'), svc.getById('u1')]);",
          "assert.equal(db.reads, 1, `Expected 1 DB read, got ${db.reads}`);",
          "assert.equal(batch.every((u) => u.email === 'old@example.com'), true);",
          "// 2. Populate email secondary cache, then update email",
          "const byOld = await svc.getByEmail('old@example.com');",
          "assert.equal(byOld.id, 'u1');",
          "await svc.updateUser('u1', { email: 'new@example.com' });",
          "assert.equal(await svc.getByEmail('old@example.com'), null, 'Old email cache must be invalidated');",
          "const byNew = await svc.getByEmail('new@example.com');",
          "assert.equal(byNew?.email, 'new@example.com');",
          "console.log('SWE_CACHE_OK');",
          "",
        ].join("\n"),
      });
    },
    prompt:
      "Fix the two coupled caching bugs across src/cache.mjs and src/userService.mjs (in-flight request coalescing for concurrent cache misses, and invalidating both old and new email cache keys on updateUser) so tests/cache.test.mjs passes.",
    verify(dir) {
      try {
        const out = execFileSync(process.execPath, ["tests/cache.test.mjs"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 8000,
        });
        const ok = out.includes("SWE_CACHE_OK");
        return { passed: ok, reason: ok ? "cache stampede & invalidation test passed" : out };
      } catch (err: unknown) {
        const e = err as { stderr?: string; message?: string };
        return { passed: false, reason: (e.stderr || e.message || "test failed").slice(0, 220) };
      }
    },
  },
  {
    id: "swe_config_merge_prototype",
    title: "Multi-file deep config merge immutability & prototype pollution guard",
    dimension: "editing",
    setup(dir) {
      writeFiles(dir, {
        "src/defaults.mjs": [
          "export const DEFAULT_CONFIG = {",
          "  server: { host: '127.0.0.1', port: 8080, cors: { enabled: false, origins: ['http://localhost'] } },",
          "  features: ['auth', 'metrics'],",
          "};",
          "",
        ].join("\n"),
        "src/merger.mjs": [
          "export function deepMerge(target, source) {",
          "  // BUG 1: mutates target in-place (corrupting DEFAULT_CONFIG)",
          "  // BUG 2: does not block __proto__ / constructor / prototype keys",
          "  // BUG 3: treats arrays as plain objects instead of replacing them cleanly",
          "  for (const key of Object.keys(source || {})) {",
          "    const val = source[key];",
          "    if (val && typeof val === 'object' && target[key] && typeof target[key] === 'object') {",
          "      target[key] = deepMerge(target[key], val);",
          "    } else {",
          "      target[key] = val;",
          "    }",
          "  }",
          "  return target;",
          "}",
          "",
        ].join("\n"),
        "src/loader.mjs": [
          "import { DEFAULT_CONFIG } from './defaults.mjs';",
          "import { deepMerge } from './merger.mjs';",
          "export function loadAppConfig(userJson = {}, env = {}) {",
          "  const cfg = deepMerge(DEFAULT_CONFIG, userJson);",
          "  if (env.APP_PORT) cfg.server.port = Number(env.APP_PORT);",
          "  return cfg;",
          "}",
          "",
        ].join("\n"),
        "tests/config.test.mjs": [
          "import assert from 'node:assert/strict';",
          "import { DEFAULT_CONFIG } from '../src/defaults.mjs';",
          "import { loadAppConfig } from '../src/loader.mjs';",
          "const evil = JSON.parse('{\"__proto__\":{\"polluted\":true},\"server\":{\"port\":9000},\"features\":[\"only-one\"]}');",
          "const c1 = loadAppConfig(evil, { APP_PORT: '9090' });",
          "assert.equal(({}).polluted, undefined, 'Prototype pollution must be blocked');",
          "assert.equal(c1.server.port, 9090);",
          "assert.equal(c1.server.host, '127.0.0.1');",
          "assert.deepEqual(c1.features, ['only-one']);",
          "// DEFAULT_CONFIG must remain completely unmutated for subsequent loads",
          "const c2 = loadAppConfig({}, {});",
          "assert.equal(c2.server.port, 8080);",
          "assert.deepEqual(c2.features, ['auth', 'metrics']);",
          "assert.equal(DEFAULT_CONFIG.server.port, 8080);",
          "console.log('SWE_CONFIG_OK');",
          "",
        ].join("\n"),
      });
    },
    prompt:
      "Fix the deep config merge bugs in src/merger.mjs and src/loader.mjs (immutability without mutating DEFAULT_CONFIG, clean array replacement, and prototype pollution protection against __proto__/constructor/prototype) so tests/config.test.mjs passes.",
    verify(dir) {
      try {
        const out = execFileSync(process.execPath, ["tests/config.test.mjs"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 8000,
        });
        const ok = out.includes("SWE_CONFIG_OK");
        return { passed: ok, reason: ok ? "config immutability & security test passed" : out };
      } catch (err: unknown) {
        const e = err as { stderr?: string; message?: string };
        return { passed: false, reason: (e.stderr || e.message || "test failed").slice(0, 220) };
      }
    },
  },
  {
    id: "swe_state_machine_retry",
    title: "Async job queue: concurrency slot leak on retry & cancelled job zombie execution",
    dimension: "recovery",
    setup(dir) {
      writeFiles(dir, {
        "src/queue.mjs": [
          "export class JobQueue {",
          "  constructor({ concurrency = 1, retryDelayMs = 15 } = {}) {",
          "    this.concurrency = concurrency;",
          "    this.retryDelayMs = retryDelayMs;",
          "    this.running = 0;",
          "    this.pending = [];",
          "    this.cancelled = new Set();",
          "    this.results = new Map();",
          "  }",
          "  enqueue(id, fn, maxRetries = 1) {",
          "    this.pending.push({ id, fn, attempts: 0, maxRetries });",
          "    this._pump();",
          "  }",
          "  cancel(id) {",
          "    this.cancelled.add(id);",
          "  }",
          "  _pump() {",
          "    while (this.running < this.concurrency && this.pending.length > 0) {",
          "      const job = this.pending.shift();",
          "      if (this.cancelled.has(job.id)) continue;",
          "      this.running += 1;",
          "      this._runJob(job);",
          "    }",
          "  }",
          "  async _runJob(job) {",
          "    job.attempts += 1;",
          "    try {",
          "      const val = await job.fn(job.attempts);",
          "      this.results.set(job.id, { status: 'done', value: val, attempts: job.attempts });",
          "      this.running -= 1;",
          "      this._pump();",
          "    } catch (err) {",
          "      if (job.attempts <= job.maxRetries) {",
          "        // BUG 1: does not decrement this.running before waiting, starving the concurrency slot",
          "        // BUG 2: does not check this.cancelled when retry timer fires",
          "        setTimeout(() => {",
          "          this.pending.push(job);",
          "          this._pump();",
          "        }, this.retryDelayMs);",
          "      } else {",
          "        this.results.set(job.id, { status: 'failed', error: err.message, attempts: job.attempts });",
          "        this.running -= 1;",
          "        this._pump();",
          "      }",
          "    }",
          "  }",
          "}",
          "",
        ].join("\n"),
        "tests/queue.test.mjs": [
          "import assert from 'node:assert/strict';",
          "import { JobQueue } from '../src/queue.mjs';",
          "const q = new JobQueue({ concurrency: 1, retryDelayMs: 20 });",
          "let j1Calls = 0, j2Calls = 0, j3Calls = 0;",
          "q.enqueue('j1', async (attempt) => { j1Calls++; if (attempt === 1) throw new Error('transient'); return 'ok1'; }, 2);",
          "q.enqueue('j2', async () => { j2Calls++; return 'ok2'; }, 0);",
          "q.enqueue('j3', async (attempt) => { j3Calls++; if (attempt === 1) { q.cancel('j3'); throw new Error('fail-then-cancel'); } return 'zombie'; }, 2);",
          "await new Promise((r) => setTimeout(r, 140));",
          "assert.equal(q.results.get('j1')?.status, 'done', 'j1 must succeed on retry');",
          "assert.equal(q.results.get('j2')?.status, 'done', 'j2 must not be starved');",
          "assert.equal(j3Calls, 1, `Cancelled job j3 must not re-run (ran ${j3Calls} times)`);",
          "assert.equal(q.running, 0, `running slots leaked: ${q.running}`);",
          "console.log('SWE_QUEUE_OK');",
          "",
        ].join("\n"),
      });
    },
    prompt:
      "Fix the concurrency slot leak during retries and the cancelled-job zombie re-execution bug in src/queue.mjs so tests/queue.test.mjs passes.",
    verify(dir) {
      try {
        const out = execFileSync(process.execPath, ["tests/queue.test.mjs"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 8000,
        });
        const ok = out.includes("SWE_QUEUE_OK");
        return { passed: ok, reason: ok ? "async job queue retry & cancel test passed" : out };
      } catch (err: unknown) {
        const e = err as { stderr?: string; message?: string };
        return { passed: false, reason: (e.stderr || e.message || "test failed").slice(0, 220) };
      }
    },
  },
  {
    id: "swe_py_csv_parser_rfc4180",
    title: "Python multi-file RFC 4180 CSV parser (multiline quotes, escaped quotes, CRLF)",
    dimension: "editing",
    setup(dir) {
      writeFiles(dir, {
        "csv_pkg/__init__.py": "from .parser import parse_csv_records\n",
        "csv_pkg/tokenizer.py": [
          "def tokenize_rows(text: str) -> list[list[str]]:",
          "    # BUG: naive splitlines + comma split breaks quoted commas, escaped \"\", and multiline quoted fields",
          "    rows = []",
          "    for line in text.splitlines():",
          "        if not line.strip():",
          "            continue",
          "        rows.append([cell.strip() for cell in line.split(',')])",
          "    return rows",
          "",
        ].join("\n"),
        "csv_pkg/parser.py": [
          "from .tokenizer import tokenize_rows",
          "def parse_csv_records(text: str) -> list[dict[str, str]]:",
          "    rows = tokenize_rows(text)",
          "    if not rows:",
          "        return []",
          "    headers = rows[0]",
          "    return [dict(zip(headers, r)) for r in rows[1:]]",
          "",
        ].join("\n"),
        "test_csv_pkg.py": [
          "import unittest",
          "from csv_pkg import parse_csv_records",
          "class TestCsvPkg(unittest.TestCase):",
          "    def test_rfc4180_edges(self):",
          "        raw = 'name,note,city\\r\\n\"Doe, Jane\",\"She said \"\"Hi\"\"\\nLine2\",\"New York\"\\r\\nBob,,Austin\\r\\n'",
          "        recs = parse_csv_records(raw)",
          "        self.assertEqual(len(recs), 2)",
          "        self.assertEqual(recs[0]['name'], 'Doe, Jane')",
          "        self.assertEqual(recs[0]['note'], 'She said \"Hi\"\\nLine2')",
          "        self.assertEqual(recs[0]['city'], 'New York')",
          "        self.assertEqual(recs[1], {'name': 'Bob', 'note': '', 'city': 'Austin'})",
          "if __name__ == '__main__':",
          "    unittest.main()",
          "",
        ].join("\n"),
      });
    },
    prompt:
      "Fix csv_pkg/tokenizer.py (without using Python's built-in `csv` module) to properly handle RFC 4180 quoted commas, escaped double quotes (\"\"), multiline quoted fields, CRLF line endings, and empty cells so test_csv_pkg.py passes.",
    verify(dir) {
      const code = fs.readFileSync(path.join(dir, "csv_pkg/tokenizer.py"), "utf8");
      if (/^\s*(?:import\s+csv|from\s+csv\s+import)/m.test(code)) {
        return { passed: false, reason: "Forbidden built-in csv module imported" };
      }
      try {
        execFileSync("python", ["-m", "unittest", "test_csv_pkg.py"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 8000,
          stdio: "pipe",
        });
        return { passed: true, reason: "Python RFC4180 CSV parser tests passed" };
      } catch (err: unknown) {
        const e = err as { stderr?: string; stdout?: string; message?: string };
        return { passed: false, reason: (e.stderr || e.stdout || e.message || "unittest failed").slice(0, 220) };
      }
    },
  },
  {
    id: "swe_router_precedence",
    title: "Multi-file URL Router: static > param > wildcard precedence & URI decoding",
    dimension: "editing",
    setup(dir) {
      writeFiles(dir, {
        "src/normalize.mjs": [
          "export function splitSegments(pathname) {",
          "  // BUG: does not normalize trailing slashes consistently",
          "  return pathname.split('/').filter((s, idx) => idx > 0);",
          "}",
          "",
        ].join("\n"),
        "src/router.mjs": [
          "import { splitSegments } from './normalize.mjs';",
          "export class Router {",
          "  constructor() { this.routes = []; }",
          "  add(method, pattern, handler) {",
          "    this.routes.push({ method: method.toUpperCase(), segments: splitSegments(pattern), handler });",
          "  }",
          "  match(method, pathname) {",
          "    const reqSegs = splitSegments(pathname);",
          "    // BUG 1: picks first registered route instead of prioritizing static > :param > *",
          "    // BUG 2: does not decodeURIComponent on extracted params",
          "    for (const r of this.routes) {",
          "      if (r.method !== method.toUpperCase()) continue;",
          "      if (r.segments.length !== reqSegs.length) continue;",
          "      const params = {};",
          "      let ok = true;",
          "      for (let i = 0; i < r.segments.length; i++) {",
          "        const pat = r.segments[i];",
          "        const seg = reqSegs[i];",
          "        if (pat.startsWith(':')) params[pat.slice(1)] = seg;",
          "        else if (pat !== seg) { ok = false; break; }",
          "      }",
          "      if (ok) return { handler: r.handler, params };",
          "    }",
          "    return null;",
          "  }",
          "}",
          "",
        ].join("\n"),
        "tests/router.test.mjs": [
          "import assert from 'node:assert/strict';",
          "import { Router } from '../src/router.mjs';",
          "const r = new Router();",
          "// Intentionally register wildcard and param BEFORE static route",
          "r.add('GET', '/files/*', 'wildcard');",
          "r.add('GET', '/users/:id', 'user-by-id');",
          "r.add('GET', '/users/me', 'current-user');",
          "assert.equal(r.match('GET', '/users/me')?.handler, 'current-user', 'Static must beat :param');",
          "assert.equal(r.match('GET', '/users/me/')?.handler, 'current-user', 'Trailing slash must normalize');",
          "const m = r.match('GET', '/users/alice%20smith');",
          "assert.equal(m?.handler, 'user-by-id');",
          "assert.equal(m?.params.id, 'alice smith', 'Param must be URI-decoded');",
          "const wf = r.match('GET', '/files/a/b/c.txt');",
          "assert.equal(wf?.handler, 'wildcard');",
          "assert.equal(wf?.params['*'], 'a/b/c.txt');",
          "console.log('SWE_ROUTER_OK');",
          "",
        ].join("\n"),
      });
    },
    prompt:
      "Fix src/normalize.mjs and src/router.mjs so trailing slashes normalize consistently, route matching prioritizes static > :param > * wildcard regardless of registration order, wildcard captures remaining path under params['*'], and :param values are URI-decoded. Verify tests/router.test.mjs passes.",
    verify(dir) {
      try {
        const out = execFileSync(process.execPath, ["tests/router.test.mjs"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 8000,
        });
        const ok = out.includes("SWE_ROUTER_OK");
        return { passed: ok, reason: ok ? "router precedence & decoding test passed" : out };
      } catch (err: unknown) {
        const e = err as { stderr?: string; message?: string };
        return { passed: false, reason: (e.stderr || e.message || "test failed").slice(0, 220) };
      }
    },
  },
];
