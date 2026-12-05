import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LLMProvider, LLMRequestPayload, StreamChunk } from "../contracts/types.js";
import { loadConfig } from "../input/configLoader.js";
import { AgentController } from "../input/agentController.js";

export interface EvalCase {
  id: string;
  title: string;
  setup(workspaceDir: string): void;
  prompt: string;
  verify(workspaceDir: string, finalText: string): { passed: boolean; reason: string };
}

export interface EvalCaseResult {
  id: string;
  title: string;
  passed: boolean;
  reason: string;
  steps: number;
  toolCalls: number;
  toolErrors: number;
  duplicateReads: number;
  verificationGateTriggered: boolean;
  promptTokens: number;
  totalTokens: number;
  cachedTokens: number;
  cacheHitRate: number;
  durationMs: number;
}

export interface EvalSuiteReport {
  total: number;
  passed: number;
  passRate: number;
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
    setup() {},
    prompt: "用一句话解释什么是 HTTP 幂等性（不需要读取任何本地文件）。",
    verify(_dir, finalText) {
      const ok = finalText.trim().length > 10 && /多次|相同|重复|一致|状态/.test(finalText);
      return { passed: ok, reason: ok ? "Direct concise answer" : "Unexpected answer content" };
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

/**
 * Node: eval_harness
 * Runs benchmark cases in isolated temporary workspaces and computes quantitative Harness metrics.
 */
export async function runEvalSuite(
  cases: EvalCase[] = BUILTIN_EVAL_CASES,
  options?: { provider?: LLMProvider },
): Promise<EvalSuiteReport> {
  const results: EvalCaseResult[] = [];

  for (const c of cases) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `dancoder-eval-${c.id}-`));
    c.setup(tmpDir);

    const cfg = loadConfig({ workspaceRoot: tmpDir, permissionMode: "bypass" });
    const controller = new AgentController(cfg, { provider: options?.provider });

    let steps = 0;
    let toolCalls = 0;
    let toolErrors = 0;
    let duplicateReads = 0;
    let verificationGateTriggered = false;
    const seenReadPaths = new Set<string>();
    let finalText = "";
    let promptTokens = 0;
    let totalTokens = 0;
    let cachedTokens = 0;

    controller.eventBus.subscribe((ev) => {
      if (ev.type === "status_update" && ev.step > steps) steps = ev.step;
      if (ev.type === "tool_start") {
        toolCalls += 1;
        if (ev.toolName === "read_file") {
          const p = String((ev.args as Record<string, unknown>)?.path ?? "").trim();
          if (p) {
            if (seenReadPaths.has(p)) duplicateReads += 1;
            else seenReadPaths.add(p);
          }
        }
      }
      if (ev.type === "tool_end" && ev.isError) {
        toolErrors += 1;
      }
      if (ev.type === "system_notice" && ev.message.includes("Verification gate:")) {
        verificationGateTriggered = true;
      }
      if (ev.type === "turn_end") {
        finalText = ev.finalText;
        promptTokens = ev.usage.promptTokens;
        totalTokens = ev.usage.totalTokens;
        cachedTokens = ev.usage.cachedTokens ?? 0;
      }
    });

    const t0 = Date.now();
    await controller.start();
    await controller.submitInput(c.prompt);
    controller.dispose();
    const durationMs = Date.now() - t0;

    const verdict = c.verify(tmpDir, finalText);
    const cacheHitRate = promptTokens > 0 ? cachedTokens / promptTokens : 0;
    results.push({
      id: c.id,
      title: c.title,
      passed: verdict.passed,
      reason: verdict.reason,
      steps,
      toolCalls,
      toolErrors,
      duplicateReads,
      verificationGateTriggered,
      promptTokens,
      totalTokens,
      cachedTokens,
      cacheHitRate,
      durationMs,
    });
  }

  const passed = results.filter((r) => r.passed).length;
  const totalTokens = results.reduce((s, r) => s + r.totalTokens, 0);
  const promptTokens = results.reduce((s, r) => s + r.promptTokens, 0);
  const cachedTokens = results.reduce((s, r) => s + r.cachedTokens, 0);
  const totalSteps = results.reduce((s, r) => s + r.steps, 0);
  const toolCalls = results.reduce((s, r) => s + r.toolCalls, 0);
  const toolErrors = results.reduce((s, r) => s + r.toolErrors, 0);
  const duplicateReads = results.reduce((s, r) => s + r.duplicateReads, 0);
  const avgSteps = results.length > 0 ? totalSteps / results.length : 0;

  return {
    total: results.length,
    passed,
    passRate: results.length > 0 ? passed / results.length : 0,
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
    results,
  };
}

// CLI execution: `npm run eval` or `npm run eval -- --mock` or `--suite=capability`
const isDirectRun = process.argv[1]?.replace(/\\/g, "/").endsWith("evalRunner.ts") ||
  process.argv[1]?.replace(/\\/g, "/").endsWith("evalRunner.js");
if (isDirectRun) {
  const useMock = process.argv.includes("--mock");
  const suiteArg = process.argv.find((a) => a.startsWith("--suite="))?.split("=")[1] ?? "builtin";
  const selectedCases =
    suiteArg === "capability"
      ? CAPABILITY_EVAL_CASES
      : suiteArg === "all"
        ? [...BUILTIN_EVAL_CASES, ...CAPABILITY_EVAL_CASES]
        : BUILTIN_EVAL_CASES;
  runEvalSuite(selectedCases, {
    provider: useMock ? createDeterministicEvalMockProvider() : undefined,
  })
    .then((report) => {
      console.log(`\n=== DanCoder Trajectory Eval Report (${useMock ? "mock" : "live"}, suite=${suiteArg}) ===`);
      for (const r of report.results) {
        const cachePct = Math.round(r.cacheHitRate * 100);
        console.log(
          `[${r.passed ? "PASS" : "FAIL"}] ${r.id.padEnd(22)} | steps=${r.steps} | tools=${r.toolCalls} (err=${r.toolErrors}, dupRead=${r.duplicateReads}) | tok=${r.totalTokens} (cache=${cachePct}%) | ${r.durationMs}ms | ${r.reason}`,
        );
      }
      console.log(
        `\nSummary: ${report.passed}/${report.total} passed (${Math.round(report.passRate * 100)}%) | avgSteps=${report.avgSteps.toFixed(1)} | avgTok/step=${Math.round(report.avgTokensPerStep)} | cacheHit=${Math.round(report.cacheHitRate * 100)}% | toolErrRate=${Math.round(report.toolErrorRate * 100)}% | dupReads=${report.duplicateReads}`,
      );
      process.exit(report.passed === report.total ? 0 : 1);
    })
    .catch((err) => {
      console.error("Eval failed:", err);
      process.exit(1);
    });
}
