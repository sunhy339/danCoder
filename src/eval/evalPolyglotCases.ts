import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { EvalCase } from "./evalReporting.js";

export const POLYGLOT_EVAL_CASES: EvalCase[] = [
  {
    id: "poly_py_expression",
    title: "Python: Recursive-descent arithmetic expression evaluator",
    dimension: "greenfield",
    setup(dir) {
      fs.writeFileSync(
        path.join(dir, "expr_eval.py"),
        "def evaluate(expr: str) -> float:\n    raise NotImplementedError\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "test_expr_eval.py"),
        [
          "import unittest",
          "from expr_eval import evaluate",
          "",
          "class TestExprEval(unittest.TestCase):",
          "    def test_precedence(self):",
          "        self.assertEqual(evaluate('2 + 3 * 4'), 14)",
          "        self.assertEqual(evaluate('(2 + 3) * 4'), 20)",
          "    def test_unary_and_nested(self):",
          "        self.assertEqual(evaluate('-3 + (2 * -(4 - 6))'), 1)",
          "        self.assertAlmostEqual(evaluate('10 / 4 + 0.5'), 3.0)",
          "    def test_errors(self):",
          "        with self.assertRaises(ZeroDivisionError):",
          "            evaluate('10 / (5 - 5)')",
          "        with self.assertRaises(ValueError):",
          "            evaluate('2 + * 3')",
          "        with self.assertRaises(ValueError):",
          "            evaluate('(1 + 2')",
          "",
          "if __name__ == '__main__':",
          "    unittest.main()",
          "",
        ].join("\n"),
        "utf8",
      );
    },
    prompt:
      "Implement evaluate(expr: str) -> float in expr_eval.py without using Python eval()/exec()/ast.literal_eval. Support +, -, *, /, parentheses, unary +/-, floats, whitespace, ZeroDivisionError on divide-by-zero, and ValueError on malformed syntax. Pass test_expr_eval.py.",
    verify(dir) {
      const code = fs.readFileSync(path.join(dir, "expr_eval.py"), "utf8");
      if (/\b(eval|exec|literal_eval)\s*\(/.test(code)) {
        return { passed: false, reason: "Forbidden eval/exec used in expr_eval.py" };
      }
      try {
        execFileSync("python", ["-m", "unittest", "test_expr_eval.py"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 8000,
          stdio: "pipe",
        });
        return { passed: true, reason: "All Python expression tests passed" };
      } catch (err: unknown) {
        const e = err as { stderr?: string; stdout?: string; message?: string };
        return { passed: false, reason: (e.stderr || e.stdout || e.message || "unittest failed").slice(0, 220) };
      }
    },
  },
  {
    id: "poly_ts_typed_event_bus",
    title: "TypeScript: Strict generic TypedEventBus<Events>",
    dimension: "editing",
    setup(dir) {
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
            include: ["*.ts"],
          },
          null,
          2,
        ),
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "eventBus.ts"),
        "// Implement TypedEventBus<Events extends Record<string, unknown>> here\nexport class TypedEventBus<Events extends Record<string, unknown>> {}\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "check.ts"),
        [
          "import { TypedEventBus } from './eventBus.js';",
          "interface AppEvents { login: { userId: string }; count: number; }",
          "const bus = new TypedEventBus<AppEvents>();",
          "const seen: string[] = [];",
          "const unsub = bus.on('login', (p) => { seen.push(p.userId); });",
          "bus.once('count', (n) => { seen.push(String(n + 1)); });",
          "bus.emit('login', { userId: 'u1' });",
          "bus.emit('count', 41);",
          "bus.emit('count', 99);",
          "unsub();",
          "bus.emit('login', { userId: 'u2' });",
          "if (seen.join(',') !== 'u1,42') throw new Error('Unexpected: ' + seen.join(','));",
          "// @ts-expect-error invalid payload type",
          "bus.emit('count', 'not-a-number');",
          "// @ts-expect-error unknown event name",
          "bus.emit('unknown', 123);",
          "",
        ].join("\n"),
        "utf8",
      );
    },
    prompt:
      "Implement strict generic TypedEventBus<Events extends Record<string, unknown>> in eventBus.ts with on(event, handler) -> unsubscribe, once(event, handler) -> unsubscribe, off(event, handler), and emit(event, payload) so check.ts typechecks under strict tsc --noEmit and passes runtime checks.",
    verify(dir) {
      try {
        const tscBin = path.join(process.cwd(), "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
        if (process.platform === "win32") {
          execFileSync("cmd.exe", ["/d", "/s", "/c", tscBin, "--noEmit"], {
            cwd: dir,
            encoding: "utf8",
            timeout: 12000,
            stdio: "pipe",
            windowsHide: true,
          });
        } else {
          execFileSync(tscBin, ["--noEmit"], {
            cwd: dir,
            encoding: "utf8",
            timeout: 12000,
            stdio: "pipe",
          });
        }
        return { passed: true, reason: "TypeScript strict typecheck (including @ts-expect-error) passed" };
      } catch (err: unknown) {
        const e = err as { stdout?: string; stderr?: string; message?: string };
        return { passed: false, reason: (e.stdout || e.stderr || e.message || "tsc failed").slice(0, 220) };
      }
    },
  },
  {
    id: "poly_js_large_file_outline",
    title: "JS: Large 450-line file navigation & targeted bugfix",
    dimension: "localization",
    setup(dir) {
      const filler: string[] = [];
      for (let i = 1; i <= 40; i++) {
        filler.push(
          `export function helperRule${i}(amount) {\n  // Rule ${i} placeholder calculation\n  const base = Number(amount) || 0;\n  const scaled = Math.round(base * 100) / 100;\n  return scaled + ${i} - ${i};\n}\n`,
        );
      }
      const targetCode = [
        "export function reconcileAccounts(entries) {",
        "  const balances = new Map();",
        "  for (const e of entries) {",
        "    const prev = balances.get(e.account) ?? 0;",
        "    // BUG: treats 'debit' as addition instead of subtraction",
        "    const delta = e.type === 'debit' ? e.amount : e.amount;",
        "    balances.set(e.account, Math.round((prev + delta) * 100) / 100);",
        "  }",
        "  return Object.fromEntries(balances.entries());",
        "}",
        "",
      ].join("\n");
      fs.writeFileSync(path.join(dir, "ledger.mjs"), filler.join("\n") + "\n" + targetCode, "utf8");
      fs.writeFileSync(
        path.join(dir, "ledger.test.mjs"),
        [
          "import assert from 'node:assert/strict';",
          "import { reconcileAccounts } from './ledger.mjs';",
          "const res = reconcileAccounts([",
          "  { account: 'A', type: 'credit', amount: 100 },",
          "  { account: 'A', type: 'debit', amount: 35.5 },",
          "  { account: 'B', type: 'credit', amount: 50 },",
          "  { account: 'B', type: 'debit', amount: 50 },",
          "]);",
          "assert.deepEqual(res, { A: 64.5, B: 0 });",
          "console.log('LEDGER_OK');",
          "",
        ].join("\n"),
        "utf8",
      );
    },
    prompt:
      "ledger.mjs is a large file with a bug in reconcileAccounts. Fix the bug so ledger.test.mjs passes.",
    verify(dir) {
      try {
        const out = execFileSync(process.execPath, ["ledger.test.mjs"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 5000,
        });
        const ok = out.includes("LEDGER_OK");
        return { passed: ok, reason: ok ? "ledger.test.mjs passed" : out };
      } catch (err: unknown) {
        const e = err as { stderr?: string; message?: string };
        return { passed: false, reason: (e.stderr || e.message || "test failed").slice(0, 200) };
      }
    },
  },
  {
    id: "poly_js_async_pool",
    title: "JS: Bounded concurrency asyncPool preserving order",
    dimension: "greenfield",
    setup(dir) {
      fs.writeFileSync(
        path.join(dir, "asyncPool.mjs"),
        "export async function asyncPool(limit, items, worker) {\n  throw new Error('Not implemented');\n}\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "asyncPool.test.mjs"),
        [
          "import assert from 'node:assert/strict';",
          "import { asyncPool } from './asyncPool.mjs';",
          "let active = 0, peak = 0;",
          "const res = await asyncPool(2, [30, 10, 25, 5, 15], async (ms, idx) => {",
          "  active++; peak = Math.max(peak, active);",
          "  await new Promise((r) => setTimeout(r, ms));",
          "  active--;",
          "  return `${idx}:${ms}`;",
          "});",
          "assert.ok(peak <= 2 && peak >= 2, `peak concurrency was ${peak}`);",
          "assert.deepEqual(res, ['0:30', '1:10', '2:25', '3:5', '4:15']);",
          "assert.deepEqual(await asyncPool(3, [], async (x) => x), []);",
          "await assert.rejects(() => asyncPool(2, [1, 2], async (x) => { if (x === 2) throw new Error('boom'); return x; }), /boom/);",
          "console.log('POOL_OK');",
          "",
        ].join("\n"),
        "utf8",
      );
    },
    prompt:
      "Implement asyncPool(limit, items, worker) in asyncPool.mjs so at most `limit` workers run concurrently, output order matches input order, empty arrays return [], and worker errors reject properly. Pass asyncPool.test.mjs.",
    verify(dir) {
      try {
        const out = execFileSync(process.execPath, ["asyncPool.test.mjs"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 8000,
        });
        const ok = out.includes("POOL_OK");
        return { passed: ok, reason: ok ? "asyncPool.test.mjs passed" : out };
      } catch (err: unknown) {
        const e = err as { stderr?: string; message?: string };
        return { passed: false, reason: (e.stderr || e.message || "test failed").slice(0, 200) };
      }
    },
  },
  {
    id: "poly_py_lru_ttl",
    title: "Python: LRU cache with injectable-clock TTL expiration",
    dimension: "greenfield",
    setup(dir) {
      fs.writeFileSync(
        path.join(dir, "ttl_lru.py"),
        "class TTLLRUCache:\n    def __init__(self, capacity: int, ttl_seconds: float, clock=None):\n        raise NotImplementedError\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "test_ttl_lru.py"),
        [
          "import unittest",
          "from ttl_lru import TTLLRUCache",
          "",
          "class FakeClock:",
          "    def __init__(self): self.t = 0.0",
          "    def __call__(self): return self.t",
          "    def advance(self, dt): self.t += dt",
          "",
          "class TestTTLLRU(unittest.TestCase):",
          "    def test_lru_and_ttl(self):",
          "        clk = FakeClock()",
          "        c = TTLLRUCache(capacity=2, ttl_seconds=10.0, clock=clk)",
          "        c.put('a', 1)",
          "        clk.advance(4)",
          "        c.put('b', 2)",
          "        self.assertEqual(c.get('a'), 1)  # 'a' is now MRU",
          "        c.put('c', 3)                    # evicts 'b'",
          "        self.assertIsNone(c.get('b'))",
          "        self.assertEqual(c.get('a'), 1)",
          "        clk.advance(7)                   # total 11s since 'a' was put -> expired",
          "        self.assertIsNone(c.get('a'))",
          "        self.assertEqual(c.get('c'), 3)",
          "        c.put('c', 30)                   # overwrite refreshes TTL",
          "        clk.advance(5)",
          "        self.assertEqual(c.get('c'), 30)",
          "",
          "if __name__ == '__main__':",
          "    unittest.main()",
          "",
        ].join("\n"),
        "utf8",
      );
    },
    prompt:
      "Implement TTLLRUCache(capacity, ttl_seconds, clock=time.monotonic) in ttl_lru.py with get(key) -> value|None and put(key, value). Expired entries return None and do not count against capacity; put refreshes TTL and LRU recency; get refreshes LRU recency (not TTL). Pass test_ttl_lru.py.",
    verify(dir) {
      try {
        execFileSync("python", ["-m", "unittest", "test_ttl_lru.py"], {
          cwd: dir,
          encoding: "utf8",
          timeout: 8000,
          stdio: "pipe",
        });
        return { passed: true, reason: "All Python TTLLRUCache tests passed" };
      } catch (err: unknown) {
        const e = err as { stderr?: string; stdout?: string; message?: string };
        return { passed: false, reason: (e.stderr || e.stdout || e.message || "unittest failed").slice(0, 220) };
      }
    },
  },
];
