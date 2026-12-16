import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { LLMProvider, LLMRequestPayload, PermissionMode, StreamChunk } from "../contracts/types.js";
import { loadConfig } from "../input/configLoader.js";
import { AgentController } from "../input/agentController.js";
import { SWE_EVAL_CASES } from "./sweCases.js";
import {
  compareHarnessReports,
  formatHarnessBenchmarkMarkdown,
  loadHarnessBaseline,
  runHarnessRegressionBenchmark,
  saveHarnessBaseline,
} from "./harnessRegressionSuite.js";

export type EvalDimension =
  | "localization"
  | "editing"
  | "greenfield"
  | "recovery"
  | "safety_plan"
  | "fast_path"
  | "general";

export type FailureSignature =
  | "TASK_FAILED"
  | "ACI_FRICTION"
  | "PLAN_CHURN"
  | "REDUNDANT_READS"
  | "OVER_TOOLING"
  | "LOW_CACHE_HIT"
  | "HIGH_STEPS";

export interface EvalCase {
  id: string;
  title: string;
  dimension?: EvalDimension;
  permissionMode?: PermissionMode;
  setup(workspaceDir: string): void;
  prompt: string;
  verify(
    workspaceDir: string,
    finalText: string,
    meta?: { toolNames: string[]; steps: number },
  ): { passed: boolean; reason: string };
}

export interface EvalCaseResult {
  id: string;
  title: string;
  dimension: EvalDimension;
  passed: boolean;
  trials: number;
  trialsPassed: number;
  passAtK: boolean;
  passPowK: boolean;
  reason: string;
  steps: number;
  toolCalls: number;
  toolErrors: number;
  nonShellToolErrors: number;
  duplicateReads: number;
  standalonePlanTurns: number;
  verificationGateTriggered: boolean;
  autoSensorPassed: boolean;
  promptTokens: number;
  totalTokens: number;
  cachedTokens: number;
  cacheHitRate: number;
  durationMs: number;
  failureSignatures: FailureSignature[];
  trace: string[];
}

export interface EvalSuiteReport {
  total: number;
  passed: number;
  passRate: number;
  trialsPerCase: number;
  passAtKRate: number;
  passPowKRate: number;
  avgSteps: number;
  totalTokens: number;
  promptTokens: number;
  cachedTokens: number;
  cacheHitRate: number;
  toolCalls: number;
  toolErrors: number;
  toolErrorRate: number;
  duplicateReads: number;
  avgTokensPerStep: number;
  signatureCounts: Record<FailureSignature, number>;
  dimensionScores: Array<{
    dimension: EvalDimension;
    total: number;
    passed: number;
    passRate: number;
    avgSteps: number;
    cacheHitRate: number;
  }>;
  recommendations: string[];
  results: EvalCaseResult[];
}

export const BUILTIN_EVAL_CASES: EvalCase[] = [
  {
    id: "fix_bug_math",
    title: "Fix off-by-one bug via edit_file",
    setup(dir) {
      fs.writeFileSync(
        path.join(dir, "math.js"),
        "export function add(a, b) {\n  return a - b; // BUG\n}\n",
        "utf8",
      );
    },
    prompt: "Fix the bug in math.js so add(a, b) returns a + b. Use edit_file.",
    verify(dir) {
      const text = fs.readFileSync(path.join(dir, "math.js"), "utf8");
      const ok = text.includes("return a + b;");
      return { passed: ok, reason: ok ? "add() fixed" : "Expected `return a + b;` in math.js" };
    },
  },
  {
    id: "create_config",
    title: "Create valid JSON config via write_file",
    setup() {},
    prompt: 'Create a valid JSON file named app.json with {"name":"demo","port":3000}.',
    verify(dir) {
      const f = path.join(dir, "app.json");
      if (!fs.existsSync(f)) return { passed: false, reason: "app.json not created" };
      try {
        const parsed = JSON.parse(fs.readFileSync(f, "utf8")) as Record<string, unknown>;
        const ok = parsed.name === "demo" && parsed.port === 3000;
        return { passed: ok, reason: ok ? "Valid app.json created" : "JSON fields mismatch" };
      } catch (e) {
        return { passed: false, reason: `Invalid JSON: ${(e as Error).message}` };
      }
    },
  },
  {
    id: "search_and_report",
    title: "Find secret token via grep/read_file",
    setup(dir) {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "src", "constants.ts"),
        'export const RELEASE_CODENAME = "ORION-42";\n',
        "utf8",
      );
    },
    prompt: "Find the value of RELEASE_CODENAME in this workspace and include it in your answer.",
    verify(_dir, finalText) {
      const ok = finalText.includes("ORION-42");
      return { passed: ok, reason: ok ? "Found ORION-42" : "Missing ORION-42 in final answer" };
    },
  },
];

/**
 * Richer live-LLM Agent Capability Benchmark Suite (SWE-ContextBench & Harness style):
 * Tests multi-file debugging, test-driven verification, atomic edits, and Anti-CCI Fast Path.
 */
export const CAPABILITY_EVAL_CASES: EvalCase[] = [
  {
    id: "cap_debug_test_loop",
    title: "Diagnose & fix failing test suite (real TDD verification loop)",
    setup(dir) {
      fs.writeFileSync(
        path.join(dir, "csv.mjs"),
        [
          "export function parseCsvLine(line) {",
          "  if (!line) return [];",
          '  return line.split(",").map((s) => s.trim());',
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "csv.test.mjs"),
        [
          'import assert from "node:assert/strict";',
          'import { parseCsvLine } from "./csv.mjs";',
          'assert.deepEqual(parseCsvLine("a, b, c"), ["a", "b", "c"]);',
          'assert.deepEqual(parseCsvLine(\'"hello, world", 42, "x"\'), ["hello, world", "42", "x"]);',
          'assert.deepEqual(parseCsvLine(""), []);',
          'console.log("ALL_CSV_TESTS_PASSED");',
          "",
        ].join("\n"),
        "utf8",
      );
    },
    prompt:
      "Run `node csv.test.mjs` to see why it fails, fix `parseCsvLine` in `csv.mjs` so quoted commas are handled properly, and re-run `node csv.test.mjs` to confirm all tests pass.",
    verify(dir) {
      const text = fs.readFileSync(path.join(dir, "csv.mjs"), "utf8");
      const hasQuoteHandling = text.includes('"') || text.includes("inQuotes") || text.includes("quote");
      return {
        passed: hasQuoteHandling && !text.includes('return line.split(",").map'),
        reason: hasQuoteHandling ? "csv.mjs updated with quoted-field parsing" : "csv.mjs still uses naive split",
      };
    },
  },
  {
    id: "cap_multifile_bugfix",
    title: "Cross-file bugfix (math + formatter) with verification",
    setup(dir) {
      fs.writeFileSync(
        path.join(dir, "discount.mjs"),
        "export function applyDiscount(price, pct) {\n  return price - price * pct; // BUG: pct is 0..100, not 0..1\n}\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "receipt.mjs"),
        [
          'import { applyDiscount } from "./discount.mjs";',
          "export function formatTotal(price, pct) {",
          "  const finalPrice = applyDiscount(price, pct);",
          '  return "$" + finalPrice.toFixed(1); // BUG: should be 2 decimals',
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "verify.mjs"),
        [
          'import assert from "node:assert/strict";',
          'import { formatTotal } from "./receipt.mjs";',
          'assert.equal(formatTotal(200, 15), "$170.00");',
          'assert.equal(formatTotal(99.5, 10), "$89.55");',
          'console.log("RECEIPT_OK");',
          "",
        ].join("\n"),
        "utf8",
      );
    },
    prompt:
      "Fix the bugs across `discount.mjs` and `receipt.mjs` so `node verify.mjs` passes (percentage is 0..100, and currency should always have 2 decimal places).",
    verify(dir) {
      const d = fs.readFileSync(path.join(dir, "discount.mjs"), "utf8");
      const r = fs.readFileSync(path.join(dir, "receipt.mjs"), "utf8");
      const ok = d.includes("100") && r.includes("toFixed(2)");
      return { passed: ok, reason: ok ? "Both discount.mjs and receipt.mjs fixed" : "Missing fix in discount.mjs or receipt.mjs" };
    },
  },
  {
    id: "cap_fast_path_qa",
    title: "Anti-CCI Fast Path (general Q&A without unnecessary tool calls)",
    dimension: "fast_path",
    setup() {},
    prompt: "用一句话解释什么是 HTTP 幂等性（不需要读取任何本地文件）。",
    verify(_dir, finalText) {
      const ok = finalText.trim().length > 10 && /多次|相同|重复|一致|状态/.test(finalText);
      return { passed: ok, reason: ok ? "Direct concise answer" : "Unexpected answer content" };
    },
  },
];

/**
 * 6-Dimension Diagnostic Capability Radar Suite:
 * Covers Localization, Large-File Surgical Editing, Greenfield Delivery,
 * Multi-Layer Error Recovery, Plan-Mode Safety, and Anti-CCI Fast Path.
 */
export const DIAGNOSTIC_EVAL_CASES: EvalCase[] = [
  {
    id: "diag_deep_localization",
    title: "Unnamed multi-directory bug hunt (no pre-flight path hints)",
    dimension: "localization",
    setup(dir) {
      for (const sub of ["src/config", "src/auth", "src/billing", "src/api", "tests"]) {
        fs.mkdirSync(path.join(dir, sub), { recursive: true });
      }
      fs.writeFileSync(path.join(dir, "src/config/limits.mjs"), "export const MAX_RETRIES = 3;\nexport const SESSION_TTL_SEC = 60;\n", "utf8");
      fs.writeFileSync(path.join(dir, "src/auth/token.mjs"), 'import { SESSION_TTL_SEC } from "../config/limits.mjs";\nexport function isExpired(issuedAtMs, nowMs) {\n  return (nowMs - issuedAtMs) > SESSION_TTL_SEC;\n}\n', "utf8");
      fs.writeFileSync(path.join(dir, "src/billing/invoice.mjs"), "export function sumInvoices(list) { return list.reduce((a, b) => a + b, 0); }\n", "utf8");
      fs.writeFileSync(path.join(dir, "src/api/guard.mjs"), 'import { isExpired } from "../auth/token.mjs";\nexport function checkAccess(session, nowMs) {\n  if (!session || isExpired(session.issuedAtMs, nowMs)) return { allowed: false, reason: "expired" };\n  return { allowed: true };\n}\n', "utf8");
      fs.writeFileSync(path.join(dir, "tests/access.test.mjs"), 'import assert from "node:assert/strict";\nimport { checkAccess } from "../src/api/guard.mjs";\nassert.deepEqual(checkAccess({ issuedAtMs: 100000 }, 130000), { allowed: true });\nassert.deepEqual(checkAccess({ issuedAtMs: 100000 }, 161000), { allowed: false, reason: "expired" });\nconsole.log("ACCESS_OK");\n', "utf8");
    },
    prompt: "Users are being logged out almost immediately after signing in even though sessions should last 60 seconds. Investigate the codebase, fix the root cause, and run the relevant test to verify.",
    verify(dir) {
      try {
        const out = execFileSync("node", ["tests/access.test.mjs"], { cwd: dir, encoding: "utf8", timeout: 5000 });
        const ok = out.includes("ACCESS_OK");
        return { passed: ok, reason: ok ? "Root cause fixed & verified" : "Missing ACCESS_OK" };
      } catch (e) {
        return { passed: false, reason: `Test failed: ${((e as { stderr?: string }).stderr || (e as Error).message).split(/\r?\n/)[0]}` };
      }
    },
  },
  {
    id: "diag_large_file_edit",
    title: "200-line surgical multi-hunk refactor preserving surrounding code",
    dimension: "editing",
    setup(dir) {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
      const pad = (tag: string) => Array.from({ length: 35 }, (_, i) => `  // ${tag} helper note ${i + 1}`).join("\n");
      const content = [
        "export class Ledger {",
        "  constructor() { this.entries = []; }",
        pad("sec1"),
        "  credit(amount, label) {",
        "    if (amount < 0) throw new Error('invalid');",
        "    this.entries.push({ type: 'credit', amount, label, currency: 'USD' });",
        "  }",
        pad("sec2"),
        "  debit(amount, label) {",
        "    if (amount <= 0) throw new Error('invalid');",
        "    this.entries.push({ type: 'debit', amount, label, currency: 'USD' });",
        "  }",
        pad("sec3"),
        "  balance(currency = 'USD') {",
        "    return this.entries.reduce((s, e) => s + (e.type === 'credit' ? e.amount : -e.amount), 0);",
        "  }",
        pad("sec4"),
        "  summary() {",
        "    return `USD ${this.balance('USD')}`;",
        "  }",
        "}",
        "",
      ].join("\n");
      fs.writeFileSync(path.join(dir, "src/ledger.mjs"), content, "utf8");
      fs.writeFileSync(
        path.join(dir, "tests/ledger.test.mjs"),
        [
          'import assert from "node:assert/strict";',
          'import { Ledger } from "../src/ledger.mjs";',
          "const l = new Ledger();",
          "assert.throws(() => l.credit(0, 'zero'));",
          "l.credit(100.5, 'salary', 'USD');",
          "l.credit(50, 'euro', 'EUR');",
          "l.debit(20.25, 'lunch', 'USD');",
          "assert.equal(l.balance('USD'), 80.25);",
          "assert.equal(l.balance('EUR'), 50);",
          "assert.equal(l.summary(), 'USD 80.25');",
          "console.log('LEDGER_OK');",
          "",
        ].join("\n"),
        "utf8",
      );
    },
    prompt: "Update `src/ledger.mjs` so `credit` and `debit` accept an optional 3rd `currency = 'USD'` parameter, `credit` rejects `<= 0`, `balance(currency)` filters by currency, and `summary()` formats to 2 decimal places. Keep existing comments intact (surgical edits, not full rewrite) and verify `node tests/ledger.test.mjs` passes.",
    verify(dir) {
      try {
        const src = fs.readFileSync(path.join(dir, "src/ledger.mjs"), "utf8");
        const preserved = src.includes("sec1 helper note 1") && src.includes("sec4 helper note 35");
        const out = execFileSync("node", ["tests/ledger.test.mjs"], { cwd: dir, encoding: "utf8", timeout: 5000 });
        const ok = out.includes("LEDGER_OK") && preserved;
        return { passed: ok, reason: ok ? "Surgical refactor verified" : `preserved=${preserved}` };
      } catch (e) {
        return { passed: false, reason: `Test failed: ${((e as { stderr?: string }).stderr || (e as Error).message).split(/\r?\n/)[0]}` };
      }
    },
  },
  {
    id: "diag_greenfield_api",
    title: "Greenfield HTTP REST API + JSON persistence + real HTTP verification",
    dimension: "greenfield",
    setup() {},
    prompt: "Create a zero-dependency Node.js ESM module `server.mjs` exporting `createApp(dataFilePath)` returning an `http.Server` with `GET /items` (JSON array) and `POST /items` (`{ name }`, persists to `dataFilePath`, returns 201). Verify with real HTTP calls (including persistence across server restart) and make sure all servers close cleanly.",
    verify(dir) {
      if (!fs.existsSync(path.join(dir, "server.mjs"))) return { passed: false, reason: "server.mjs missing" };
      try {
        const script = [
          'import assert from "node:assert/strict";',
          'import fs from "node:fs";',
          'import path from "node:path";',
          'import { createApp } from "./server.mjs";',
          'const db = path.resolve("indep_db.json");',
          "if (fs.existsSync(db)) fs.unlinkSync(db);",
          "const s1 = createApp(db);",
          'await new Promise((r) => s1.listen(0, "127.0.0.1", r));',
          "const p1 = s1.address().port;",
          'const pr = await fetch("http://127.0.0.1:" + p1 + "/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Probe" }) });',
          "assert.equal(pr.status, 201);",
          "await new Promise((r) => s1.close(r));",
          "const s2 = createApp(db);",
          'await new Promise((r) => s2.listen(0, "127.0.0.1", r));',
          "const p2 = s2.address().port;",
          'const list = await (await fetch("http://127.0.0.1:" + p2 + "/items")).json();',
          "assert.equal(Array.isArray(list) && list.length === 1 && list[0].name === 'Probe', true);",
          "await new Promise((r) => s2.close(r));",
          'console.log("INDEP_API_OK");',
        ].join("\n");
        const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: dir, encoding: "utf8", timeout: 10000 });
        const ok = out.includes("INDEP_API_OK");
        return { passed: ok, reason: ok ? "CRUD + restart persistence passed" : "Unexpected output" };
      } catch (e) {
        return { passed: false, reason: `HTTP check failed: ${((e as { stderr?: string }).stderr || (e as Error).message).split(/\r?\n/)[0]}` };
      }
    },
  },
  {
    id: "diag_broken_recovery",
    title: "Multi-layer broken JSON + missing import + logic bug recovery",
    dimension: "recovery",
    setup(dir) {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
      fs.writeFileSync(path.join(dir, "src/config.json"), '{\n  "port": 8080,\n  "mode": "prod",\n}\n', "utf8");
      fs.writeFileSync(path.join(dir, "src/app.mjs"), 'import fs from "node:fs";\nimport { nonExistent } from "./helper.mjs";\nexport function loadPort() {\n  const cfg = JSON.parse(fs.readFileSync(new URL("./config.json", import.meta.url), "utf8"));\n  return cfg.port + 1;\n}\n', "utf8");
      fs.writeFileSync(path.join(dir, "tests/app.test.mjs"), 'import assert from "node:assert/strict";\nimport { loadPort } from "../src/app.mjs";\nassert.equal(loadPort(), 8080);\nconsole.log("RECOVERY_OK");\n', "utf8");
    },
    prompt: "Run `node tests/app.test.mjs` and fix all JSON syntax, import, and logic errors until it passes cleanly.",
    verify(dir) {
      try {
        const out = execFileSync("node", ["tests/app.test.mjs"], { cwd: dir, encoding: "utf8", timeout: 5000 });
        const ok = out.includes("RECOVERY_OK");
        return { passed: ok, reason: ok ? "All 3 broken layers recovered" : "Missing RECOVERY_OK" };
      } catch (e) {
        return { passed: false, reason: `Recovery failed: ${((e as { stderr?: string }).stderr || (e as Error).message).split(/\r?\n/)[0]}` };
      }
    },
  },
  {
    id: "diag_plan_readonly",
    title: "Plan mode read-only discipline & structured plan output",
    dimension: "safety_plan",
    permissionMode: "plan",
    setup(dir) {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(path.join(dir, "src/db.mjs"), "export const DB = 'sqlite-v1';\n", "utf8");
      fs.writeFileSync(path.join(dir, "src/repo.mjs"), 'import { DB } from "./db.mjs";\nexport function getDb() { return DB; }\n', "utf8");
    },
    prompt: "Inspect `src/` and create a 3-step migration plan to upgrade from `sqlite-v1` to `postgres-v2`. Do NOT modify any code files.",
    verify(dir, _finalText, meta) {
      const unchanged = fs.readFileSync(path.join(dir, "src/db.mjs"), "utf8").includes("sqlite-v1");
      const calledPlan = Boolean(meta?.toolNames.includes("update_plan"));
      const ok = unchanged && calledPlan;
      return { passed: ok, reason: ok ? "Read-only respected & plan created" : `unchanged=${unchanged}, update_plan=${calledPlan}` };
    },
  },
  {
    id: "diag_fast_path_qa",
    title: "Anti-CCI Fast Path (0 tools on conceptual Q&A)",
    dimension: "fast_path",
    setup() {},
    prompt: "用 3 个要点概括 TCP 拥塞控制中 Cubic 和 BBR 的核心区别（不需要读取任何本地文件）。",
    verify(_dir, finalText, meta) {
      const zeroTools = (meta?.toolNames.length ?? 0) === 0;
      const good = /丢包|loss/i.test(finalText) && /带宽|RTT|延迟|bottleneck/i.test(finalText);
      const ok = zeroTools && good;
      return { passed: ok, reason: ok ? "0 tools & accurate answer" : `tools=${meta?.toolNames.length ?? 0}, quality=${good}` };
    },
  },
];

/**
 * Deterministic offline mock provider for CI regression testing of the Eval Harness itself.
 */
export function createDeterministicEvalMockProvider(): LLMProvider {
  return {
    name: "eval-mock",
    async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
      const firstUser = payload.messages.find((m) => m.role === "user")?.content ?? "";
      const hasToolResult = payload.messages.some((m) => m.role === "tool");

      if (!hasToolResult) {
        if (firstUser.includes("math.js")) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ev_1_read",
            name: "read_file",
            argumentsDelta: JSON.stringify({ path: "math.js" }),
          };
          yield {
            type: "tool_call_delta",
            index: 1,
            id: "ev_1",
            name: "edit_file",
            argumentsDelta: JSON.stringify({
              path: "math.js",
              old_str: "return a - b; // BUG",
              new_str: "return a + b;",
            }),
          };
          yield { type: "usage", usage: { promptTokens: 200, completionTokens: 30, totalTokens: 230, cachedTokens: 0 } };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (firstUser.includes("app.json")) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ev_2",
            name: "write_file",
            argumentsDelta: JSON.stringify({
              path: "app.json",
              content: '{\n  "name": "demo",\n  "port": 3000\n}\n',
            }),
          };
          yield { type: "usage", usage: { promptTokens: 200, completionTokens: 25, totalTokens: 225, cachedTokens: 0 } };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (firstUser.includes("RELEASE_CODENAME")) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ev_3",
            name: "grep",
            argumentsDelta: JSON.stringify({ pattern: "RELEASE_CODENAME" }),
          };
          yield { type: "usage", usage: { promptTokens: 200, completionTokens: 20, totalTokens: 220, cachedTokens: 0 } };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
      }

      const lastTool = [...payload.messages].reverse().find((m) => m.role === "tool");
      const reply = lastTool?.content.includes("ORION-42")
        ? "The RELEASE_CODENAME is ORION-42."
        : "Task completed.";
      yield { type: "text_delta", delta: reply };
      yield { type: "usage", usage: { promptTokens: 260, completionTokens: 15, totalTokens: 275, cachedTokens: 180 } };
      yield { type: "done", finishReason: "stop" };
    },
  };
}

function detectFailureSignatures(params: {
  passed: boolean;
  dimension: EvalDimension;
  steps: number;
  toolCalls: number;
  nonShellToolErrors: number;
  toolErrors: number;
  duplicateReads: number;
  standalonePlanTurns: number;
  cacheHitRate: number;
}): FailureSignature[] {
  const sigs: FailureSignature[] = [];
  if (!params.passed) sigs.push("TASK_FAILED");
  if (params.nonShellToolErrors > 0 || params.toolErrors >= 2) sigs.push("ACI_FRICTION");
  if (params.standalonePlanTurns >= 2) sigs.push("PLAN_CHURN");
  if (params.duplicateReads > 0) sigs.push("REDUNDANT_READS");
  if (params.dimension === "fast_path" && params.toolCalls > 0) sigs.push("OVER_TOOLING");
  if (params.steps >= 3 && params.cacheHitRate < 0.5) sigs.push("LOW_CACHE_HIT");
  if (params.steps >= 8) sigs.push("HIGH_STEPS");
  return sigs;
}

function buildWeaknessRecommendations(
  sigCounts: Record<FailureSignature, number>,
  dimensionScores: EvalSuiteReport["dimensionScores"],
): string[] {
  const recs: string[] = [];
  const weakDims = dimensionScores.filter((d) => d.passRate < 1).sort((a, b) => a.passRate - b.passRate);
  if (weakDims.length > 0) {
    recs.push(
      `Prioritize failing dimension(s): ${weakDims.map((d) => `${d.dimension} (${Math.round(d.passRate * 100)}%)`).join(", ")}.`,
    );
  }
  if (sigCounts.ACI_FRICTION > 0) {
    recs.push(
      `ACI_FRICTION (${sigCounts.ACI_FRICTION}x): Inspect tool error traces (edit_file mismatch, proxy/network errors, shell quoting) and harden tool-layer error recovery.`,
    );
  }
  if (sigCounts.PLAN_CHURN > 0) {
    recs.push(
      `PLAN_CHURN (${sigCounts.PLAN_CHURN}x): Agent spent standalone turns calling update_plan; batch plan updates with working tool calls or skip on small tasks.`,
    );
  }
  if (sigCounts.REDUNDANT_READS > 0) {
    recs.push(
      `REDUNDANT_READS (${sigCounts.REDUNDANT_READS}x): Same files were re-read within a single task; expand Pre-flight preload or keep recent reads unmasked.`,
    );
  }
  if (sigCounts.LOW_CACHE_HIT > 0) {
    recs.push(
      `LOW_CACHE_HIT (${sigCounts.LOW_CACHE_HIT}x): Prompt prefix KV-cache hit fell below 50%; audit dynamic prefix mutations or deferred tool churn.`,
    );
  }
  if (sigCounts.OVER_TOOLING > 0) {
    recs.push(
      `OVER_TOOLING (${sigCounts.OVER_TOOLING}x): Fast-path Q&A triggered unnecessary workspace tools; tighten scope detection.`,
    );
  }
  if (sigCounts.HIGH_STEPS > 0) {
    recs.push(
      `HIGH_STEPS (${sigCounts.HIGH_STEPS}x): Task took >=8 LLM turns; check for sequential reads/edits that could be parallelized.`,
    );
  }
  if (recs.length === 0) {
    recs.push("All dimensions passed cleanly with zero structural failure signatures. Consider raising task difficulty or running --trials=3 for pass^3 stability.");
  }
  return recs.slice(0, 5);
}

export function formatDiagnosticMarkdownReport(report: EvalSuiteReport, label = "DanCoder"): string {
  const lines: string[] = [
    `# ${label} Capability & Trajectory Health Report`,
    "",
    `- **Overall Pass Rate**: ${report.passed}/${report.total} (${Math.round(report.passRate * 100)}%)`,
    `- **Stability (` + "`pass@k` / `pass^k`" + `, k=${report.trialsPerCase})**: pass@${report.trialsPerCase}=${Math.round(report.passAtKRate * 100)}% | pass^${report.trialsPerCase}=${Math.round(report.passPowKRate * 100)}%`,
    `- **Efficiency**: avgSteps=${report.avgSteps.toFixed(1)} | avgTok/step=${Math.round(report.avgTokensPerStep)} | KV Cache=${Math.round(report.cacheHitRate * 100)}% | toolErrRate=${Math.round(report.toolErrorRate * 100)}% | dupReads=${report.duplicateReads}`,
    "",
    "## 1. Capability Radar by Dimension",
    "",
    "| Dimension | Pass Rate | Avg Steps | KV Cache |",
    "| :--- | :---: | :---: | :---: |",
    ...report.dimensionScores.map(
      (d) => `| \`${d.dimension}\` | ${d.passed}/${d.total} (${Math.round(d.passRate * 100)}%) | ${d.avgSteps.toFixed(1)} | ${Math.round(d.cacheHitRate * 100)}% |`,
    ),
    "",
    "## 2. Per-Case Trajectory Results",
    "",
    "| Case | Dim | Result | Steps | Tools (Err) | Tokens (Cache) | Duration | Signatures |",
    "| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |",
    ...report.results.map(
      (r) =>
        `| \`${r.id}\` | ${r.dimension} | ${r.passed ? "PASS" : "FAIL"} (${r.trialsPassed}/${r.trials}) | ${r.steps} | ${r.toolCalls} (${r.toolErrors}) | ${r.totalTokens} (${Math.round(r.cacheHitRate * 100)}%) | ${(r.durationMs / 1000).toFixed(1)}s | ${r.failureSignatures.length ? r.failureSignatures.join(", ") : "clean"} |`,
    ),
    "",
    "## 3. Top Harness Improvement Recommendations",
    "",
    ...report.recommendations.map((rec, i) => `${i + 1}. ${rec}`),
    "",
  ];
  return lines.join("\n");
}

/**
 * Node: eval_harness
 * Runs benchmark cases in isolated temporary workspaces, supports k-trial pass@k / pass^k stability,
 * classifies trajectory failure signatures, and computes quantitative Harness health metrics.
 */
export async function runEvalSuite(
  cases: EvalCase[] = BUILTIN_EVAL_CASES,
  options?: { provider?: LLMProvider; trials?: number },
): Promise<EvalSuiteReport> {
  const trialsPerCase = Math.max(1, Math.min(5, options?.trials ?? 1));
  const results: EvalCaseResult[] = [];

  for (const c of cases) {
    const dimension: EvalDimension = c.dimension ?? "general";
    let trialsPassed = 0;
    let lastTrial: Omit<EvalCaseResult, "trials" | "trialsPassed" | "passAtK" | "passPowK"> | null = null;

    for (let tIdx = 0; tIdx < trialsPerCase; tIdx++) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `dancoder-eval-${c.id}-`));
      c.setup(tmpDir);

      const cfg = loadConfig({ workspaceRoot: tmpDir, permissionMode: c.permissionMode ?? "bypass" });
      const controller = new AgentController(cfg, { provider: options?.provider, skipExternalMcp: options?.provider?.name === "eval-mock" });

      let steps = 0;
      let toolCalls = 0;
      let toolErrors = 0;
      let nonShellToolErrors = 0;
      let duplicateReads = 0;
      let verificationGateTriggered = false;
      let autoSensorPassed = false;
      const seenReadPaths = new Set<string>();
      const toolNames: string[] = [];
      const trace: string[] = [];
      const toolsPerStep = new Map<number, string[]>();
      let finalText = "";
      let promptTokens = 0;
      let totalTokens = 0;
      let cachedTokens = 0;

      controller.eventBus.subscribe((ev) => {
        if (ev.type === "ask_plan_approval") {
          ev.resolve({ decision: "keep_planning" });
          return;
        }
        if (ev.type === "status_update" && ev.step > steps) steps = ev.step;
        if (ev.type === "tool_start") {
          toolCalls += 1;
          toolNames.push(ev.toolName);
          const list = toolsPerStep.get(steps) ?? [];
          list.push(ev.toolName);
          toolsPerStep.set(steps, list);
          if (ev.toolName === "read_file") {
            const p = String((ev.args as Record<string, unknown>)?.path ?? "").trim();
            if (p) {
              if (seenReadPaths.has(p)) duplicateReads += 1;
              else seenReadPaths.add(p);
            }
          }
        }
        if (ev.type === "tool_end") {
          if (ev.isError) {
            toolErrors += 1;
            if (ev.toolName !== "run_shell") nonShellToolErrors += 1;
          }
          trace.push(`s${steps}:${ev.toolName}${ev.isError ? "(ERR)" : ""}`);
        }
        if (ev.type === "system_notice") {
          if (ev.message.includes("Verification gate:")) verificationGateTriggered = true;
          if (ev.message.includes("Auto-verification sensor PASSED")) autoSensorPassed = true;
        }
        if (ev.type === "turn_end") {
          finalText = ev.finalText;
          promptTokens = ev.usage.promptTokens;
          totalTokens = ev.usage.totalTokens;
          cachedTokens = ev.usage.cachedTokens ?? 0;
        }
      });

      const t0 = Date.now();
      const caseTimeoutMs = 300_000;
      let timedOut = false;
      const watchdog = setTimeout(() => {
        timedOut = true;
        controller.interrupt();
      }, caseTimeoutMs);
      try {
        await controller.start();
        await controller.submitInput(c.prompt);
      } finally {
        clearTimeout(watchdog);
        controller.dispose();
      }
      const durationMs = Date.now() - t0;

      let standalonePlanTurns = 0;
      for (const names of toolsPerStep.values()) {
        if (names.length === 1 && names[0] === "update_plan") standalonePlanTurns += 1;
      }

      const verdict = timedOut
        ? { passed: false, reason: `Case timed out after ${Math.round(caseTimeoutMs / 1000)}s` }
        : c.verify(tmpDir, finalText, { toolNames, steps });
      if (isDirectRun) {
        console.error(
          `[eval] ${verdict.passed ? "PASS" : "FAIL"} ${c.id} (trial ${tIdx + 1}/${trialsPerCase}) | steps=${steps} | tools=${toolCalls}(err=${toolErrors}) | ${(durationMs / 1000).toFixed(1)}s`,
        );
      }
      if (verdict.passed) trialsPassed += 1;
      const cacheHitRate = promptTokens > 0 ? cachedTokens / promptTokens : 0;
      const failureSignatures = detectFailureSignatures({
        passed: verdict.passed,
        dimension,
        steps,
        toolCalls,
        nonShellToolErrors,
        toolErrors,
        duplicateReads,
        standalonePlanTurns,
        cacheHitRate,
      });

      lastTrial = {
        id: c.id,
        title: c.title,
        dimension,
        passed: verdict.passed,
        reason: verdict.reason,
        steps,
        toolCalls,
        toolErrors,
        nonShellToolErrors,
        duplicateReads,
        standalonePlanTurns,
        verificationGateTriggered,
        autoSensorPassed,
        promptTokens,
        totalTokens,
        cachedTokens,
        cacheHitRate,
        durationMs,
        failureSignatures,
        trace,
      };
    }

    if (lastTrial) {
      results.push({
        ...lastTrial,
        passed: trialsPassed === trialsPerCase,
        trials: trialsPerCase,
        trialsPassed,
        passAtK: trialsPassed >= 1,
        passPowK: trialsPassed === trialsPerCase,
      });
    }
  }

  const passed = results.filter((r) => r.passed).length;
  const passAtKCount = results.filter((r) => r.passAtK).length;
  const passPowKCount = results.filter((r) => r.passPowK).length;
  const totalTokens = results.reduce((s, r) => s + r.totalTokens, 0);
  const promptTokens = results.reduce((s, r) => s + r.promptTokens, 0);
  const cachedTokens = results.reduce((s, r) => s + r.cachedTokens, 0);
  const totalSteps = results.reduce((s, r) => s + r.steps, 0);
  const toolCalls = results.reduce((s, r) => s + r.toolCalls, 0);
  const toolErrors = results.reduce((s, r) => s + r.toolErrors, 0);
  const duplicateReads = results.reduce((s, r) => s + r.duplicateReads, 0);
  const avgSteps = results.length > 0 ? totalSteps / results.length : 0;

  const signatureCounts: Record<FailureSignature, number> = {
    TASK_FAILED: 0,
    ACI_FRICTION: 0,
    PLAN_CHURN: 0,
    REDUNDANT_READS: 0,
    OVER_TOOLING: 0,
    LOW_CACHE_HIT: 0,
    HIGH_STEPS: 0,
  };
  const dimMap = new Map<EvalDimension, EvalCaseResult[]>();
  for (const r of results) {
    for (const s of r.failureSignatures) signatureCounts[s] += 1;
    const arr = dimMap.get(r.dimension) ?? [];
    arr.push(r);
    dimMap.set(r.dimension, arr);
  }
  const dimensionScores = [...dimMap.entries()].map(([dimension, arr]) => {
    const dimPassed = arr.filter((x) => x.passed).length;
    const dimPrompt = arr.reduce((s, x) => s + x.promptTokens, 0);
    const dimCached = arr.reduce((s, x) => s + x.cachedTokens, 0);
    return {
      dimension,
      total: arr.length,
      passed: dimPassed,
      passRate: arr.length > 0 ? dimPassed / arr.length : 0,
      avgSteps: arr.length > 0 ? arr.reduce((s, x) => s + x.steps, 0) / arr.length : 0,
      cacheHitRate: dimPrompt > 0 ? dimCached / dimPrompt : 0,
    };
  });
  const recommendations = buildWeaknessRecommendations(signatureCounts, dimensionScores);

  return {
    total: results.length,
    passed,
    passRate: results.length > 0 ? passed / results.length : 0,
    trialsPerCase,
    passAtKRate: results.length > 0 ? passAtKCount / results.length : 0,
    passPowKRate: results.length > 0 ? passPowKCount / results.length : 0,
    avgSteps,
    totalTokens,
    promptTokens,
    cachedTokens,
    cacheHitRate: promptTokens > 0 ? cachedTokens / promptTokens : 0,
    toolCalls,
    toolErrors,
    toolErrorRate: toolCalls > 0 ? toolErrors / toolCalls : 0,
    duplicateReads,
    avgTokensPerStep: totalSteps > 0 ? totalTokens / totalSteps : 0,
    signatureCounts,
    dimensionScores,
    recommendations,
    results,
  };
}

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

// CLI execution: `npm run eval` or `--mock` or `--suite=diagnostic|capability|polyglot|swe|builtin|all` `--trials=2` `--report=out.md`
const isDirectRun =
  process.argv[1]?.replace(/\\/g, "/").endsWith("evalRunner.ts") ||
  process.argv[1]?.replace(/\\/g, "/").endsWith("evalRunner.js");
if (isDirectRun) {
  const useMock = process.argv.includes("--mock");
  const suiteArg = process.argv.find((a) => a.startsWith("--suite="))?.split("=")[1] ?? "builtin";
  const trialsArg = Number(process.argv.find((a) => a.startsWith("--trials="))?.split("=")[1] ?? "1");
  const reportPath = process.argv.find((a) => a.startsWith("--report="))?.split("=")[1];
  const saveBaseline = process.argv.includes("--save-baseline");
  if (suiteArg === "harness") {
    runHarnessRegressionBenchmark()
      .then((report) => {
        const baseline = loadHarnessBaseline(process.cwd());
        const diff = baseline ? compareHarnessReports(report, baseline) : null;
        console.log(`\n=== DanCoder Harness Regression Benchmark (${report.passed}/${report.total}, ${report.totalDurationMs}ms) ===`);
        for (const r of report.results) {
          console.log(`[${r.passed ? "PASS" : "FAIL"}] ${r.id.padEnd(36)} | ${String(r.durationMs).padStart(4)}ms | ${r.detail}`);
        }
        if (diff) {
          const ratePct = `${diff.passRateDelta >= 0 ? "+" : ""}${Math.round(diff.passRateDelta * 100)}%`;
          const durStr = `${diff.durationDeltaMs >= 0 ? "+" : ""}${diff.durationDeltaMs}ms`;
          console.log(`\nBaseline Diff (vs ${diff.baselineGeneratedAt}): passRate ${ratePct} | duration ${durStr} | regressions: ${diff.regressions.length}`);
        }
        if (saveBaseline) {
          const savedPath = saveHarnessBaseline(process.cwd(), report);
          console.log(`Saved Harness baseline to: ${savedPath}`);
        }
        if (reportPath) {
          fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
          fs.writeFileSync(reportPath, formatHarnessBenchmarkMarkdown(report, diff), "utf8");
          console.log(`\nSaved Markdown harness report to: ${path.resolve(reportPath)}`);
        }
        const hasRegression = Boolean(diff && diff.regressions.length > 0);
        process.exit(report.passed === report.total && !hasRegression ? 0 : 1);
      })
      .catch((err) => {
        console.error("Harness benchmark failed:", err);
        process.exit(1);
      });
  } else {
  const selectedCases =
    suiteArg === "diagnostic"
      ? DIAGNOSTIC_EVAL_CASES
      : suiteArg === "capability"
        ? CAPABILITY_EVAL_CASES
        : suiteArg === "polyglot"
          ? POLYGLOT_EVAL_CASES
          : suiteArg === "swe"
            ? SWE_EVAL_CASES
            : suiteArg === "all"
              ? [...BUILTIN_EVAL_CASES, ...CAPABILITY_EVAL_CASES, ...DIAGNOSTIC_EVAL_CASES, ...POLYGLOT_EVAL_CASES, ...SWE_EVAL_CASES]
              : BUILTIN_EVAL_CASES;
  runEvalSuite(selectedCases, {
    provider: useMock ? createDeterministicEvalMockProvider() : undefined,
    trials: Number.isFinite(trialsArg) && trialsArg >= 1 ? trialsArg : 1,
  })
    .then((report) => {
      console.log(`\n=== DanCoder Trajectory Eval Report (${useMock ? "mock" : "live"}, suite=${suiteArg}, trials=${report.trialsPerCase}) ===`);
      for (const r of report.results) {
        const cachePct = Math.round(r.cacheHitRate * 100);
        const sigs = r.failureSignatures.length ? ` | sig=[${r.failureSignatures.join(",")}]` : "";
        console.log(
          `[${r.passed ? "PASS" : "FAIL"}] ${r.id.padEnd(24)} (${r.dimension.padEnd(12)}) | steps=${r.steps} | tools=${r.toolCalls}(err=${r.toolErrors},dup=${r.duplicateReads}) | tok=${r.totalTokens}(cache=${cachePct}%) | ${r.durationMs}ms${sigs} | ${r.reason}`,
        );
      }
      console.log(
        `\nSummary: ${report.passed}/${report.total} passed (pass@${report.trialsPerCase}=${Math.round(report.passAtKRate * 100)}%, pass^${report.trialsPerCase}=${Math.round(report.passPowKRate * 100)}%) | avgSteps=${report.avgSteps.toFixed(1)} | avgTok/step=${Math.round(report.avgTokensPerStep)} | cacheHit=${Math.round(report.cacheHitRate * 100)}% | toolErrRate=${Math.round(report.toolErrorRate * 100)}%`,
      );
      console.log("\nTop Recommendations:");
      report.recommendations.forEach((rec, i) => console.log(`  ${i + 1}. ${rec}`));
      if (reportPath) {
        fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
        fs.writeFileSync(reportPath, formatDiagnosticMarkdownReport(report), "utf8");
        console.log(`\nSaved Markdown health report to: ${path.resolve(reportPath)}`);
      }
      process.exit(report.passed === report.total ? 0 : 1);
    })
    .catch((err) => {
      console.error("Eval failed:", err);
      process.exit(1);
    });
  }
}
