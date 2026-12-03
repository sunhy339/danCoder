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
  totalTokens: number;
  cachedTokens: number;
  durationMs: number;
}

export interface EvalSuiteReport {
  total: number;
  passed: number;
  passRate: number;
  avgSteps: number;
  totalTokens: number;
  cachedTokens: number;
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
    let finalText = "";
    let totalTokens = 0;
    let cachedTokens = 0;

    controller.eventBus.subscribe((ev) => {
      if (ev.type === "status_update" && ev.step > steps) steps = ev.step;
      if (ev.type === "tool_start") toolCalls += 1;
      if (ev.type === "turn_end") {
        finalText = ev.finalText;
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
    results.push({
      id: c.id,
      title: c.title,
      passed: verdict.passed,
      reason: verdict.reason,
      steps,
      toolCalls,
      totalTokens,
      cachedTokens,
      durationMs,
    });
  }

  const passed = results.filter((r) => r.passed).length;
  const totalTokens = results.reduce((s, r) => s + r.totalTokens, 0);
  const cachedTokens = results.reduce((s, r) => s + r.cachedTokens, 0);
  const avgSteps = results.length > 0 ? results.reduce((s, r) => s + r.steps, 0) / results.length : 0;

  return {
    total: results.length,
    passed,
    passRate: results.length > 0 ? passed / results.length : 0,
    avgSteps,
    totalTokens,
    cachedTokens,
    results,
  };
}

// CLI execution: `npm run eval` or `npm run eval -- --mock`
const isDirectRun = process.argv[1]?.replace(/\\/g, "/").endsWith("evalRunner.ts");
if (isDirectRun) {
  const useMock = process.argv.includes("--mock");
  runEvalSuite(BUILTIN_EVAL_CASES, {
    provider: useMock ? createDeterministicEvalMockProvider() : undefined,
  })
    .then((report) => {
      console.log(`\n=== DanCoder Eval Report (${useMock ? "mock" : "live"}) ===`);
      for (const r of report.results) {
        console.log(
          `[${r.passed ? "PASS" : "FAIL"}] ${r.id.padEnd(18)} | steps=${r.steps} | tools=${r.toolCalls} | tok=${r.totalTokens} (cache=${r.cachedTokens}) | ${r.durationMs}ms | ${r.reason}`,
        );
      }
      console.log(
        `\nSummary: ${report.passed}/${report.total} passed (${Math.round(report.passRate * 100)}%) | avgSteps=${report.avgSteps.toFixed(1)} | totalTokens=${report.totalTokens} (cached=${report.cachedTokens})`,
      );
      process.exit(report.passed === report.total ? 0 : 1);
    })
    .catch((err) => {
      console.error("Eval failed:", err);
      process.exit(1);
    });
}
