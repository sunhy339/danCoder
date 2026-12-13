import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import type { DanCoderConfig, ToolCall, ToolDefinition } from "../../contracts/types.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { HookEngine } from "../hookEngine.js";
import { PermissionGate } from "../permissionGate.js";
import { LocalGuardedSandbox } from "../sandbox.js";
import { ToolPipeline } from "../toolPipeline.js";

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const call = (name: string, id: string, path = id): ToolCall => ({ id, name, arguments: { path } });
const batch = (calls: ToolCall[], abortSignal?: AbortSignal) => ({ calls, turnId: "test", step: 1, abortSignal });
function fixture(run: (name: string, path: string) => Promise<void>) {
  const bus = new AgentEventBus();
  const hooks = new HookEngine(process.cwd());
  const gate = new PermissionGate("bypass", bus);
  const tools = ["read_file", "web_fetch", "web_search", "run_shell", "edit_file", "write_file"].map(
    (name): ToolDefinition<any> => ({
      name, description: name, jsonSchema: { type: "object" }, schema: z.object({ path: z.string() }),
      readOnly: name.startsWith("web_") || name === "read_file", riskLevel: "safe",
      async execute(args) { await run(name, args.path); return { output: args.path }; },
    }),
  );
  const pipeline = new ToolPipeline({ workspaceRoot: process.cwd(), toolOutputMaxBytes: 1024,
    toolOutputMaxLines: 20 } as DanCoderConfig, tools, hooks, gate, new LocalGuardedSandbox(), bus,
    () => process.cwd(), () => "test");
  return { pipeline, hooks, gate };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it("measures queue and service across streaming, batch and independent pipelines", async () => {
  vi.useFakeTimers();
  vi.stubEnv("DANCODER_MAX_TOOL_CONCURRENCY", "10");
  const origin = Date.now();
  const groups = ["read_file", "web_fetch", "run_shell"];
  const active = [0, 0, 0], peak = [0, 0, 0], queue = [0, 0, 0], service = [0, 0, 0];
  let totalPeak = 0;
  const run = async (name: string) => {
    const i = groups.indexOf(name);
    const start = Date.now();
    queue[i] += start - origin;
    peak[i] = Math.max(peak[i], ++active[i]);
    totalPeak = Math.max(totalPeak, active.reduce((a, b) => a + b));
    await delay([5, 80, 120][i]);
    service[i] += Date.now() - start;
    active[i]--;
  };
  const { pipeline } = fixture(run);
  const stream = pipeline.createStreamingExecutor();
  const calls = (i: number, n: number) => Array.from({ length: n }, (_, j) => call(groups[i], `${i}-${j}`));
  const early = [...calls(1, 4), ...calls(0, 6)];
  early.forEach(c => stream.enqueue(c));
  const pending = Promise.all([stream.finalize(early, "test", 1),
    pipeline.executeBatch(batch([...calls(1, 8).slice(4), ...calls(0, 12).slice(6)])),
    ...calls(2, 4).map(c => fixture(run).pipeline.executeBatch(batch([c])))]);
  await vi.runAllTimersAsync();
  const results = (await pending).flatMap(b => b.results);
  console.info({ peak, totalPeak, queue, service });
  expect(results).toHaveLength(24);
  expect(stream.getEarlyStartedCount()).toBe(10);
  expect(peak).toEqual([6, 2, 2]);
  expect(totalPeak).toBe(10);
  expect(queue).toEqual([30, 960, 240]);
  expect(service).toEqual([60, 640, 480]);
  expect(results.reduce((sum, r) => sum + r.durationMs, 0)).toBe(1180);
});

it("keeps FIFO through slow approval and hook retargeting, releasing on throw and queued cancellation", async () => {
  vi.useFakeTimers();
  vi.stubEnv("DANCODER_MAX_TOOL_CONCURRENCY", "3");
  const started: string[] = [];
  const run = async (name: string, path: string) => {
    started.push(`${name}:${path}`);
    await delay(10);
    if (name === "write_file") throw new Error("simulated");
  };
  const first = fixture(run), other = fixture(run);
  const authorize = first.gate.authorize.bind(first.gate);
  vi.spyOn(first.gate, "authorize").mockImplementation(async (...args) => {
    await delay(20);
    return authorize(...args);
  });
  other.hooks.registerPreTool(({ args }) => args.path === "redirect"
    ? { action: "allow", modifiedArgs: { path: "sub/../a" } } : { action: "allow" });
  const approvals = vi.spyOn(other.gate, "authorize");
  const ac = new AbortController();
  const pending = Promise.all([
    first.pipeline.executeBatch(batch([call("write_file", "1", "a")])),
    other.pipeline.executeBatch(batch([call("edit_file", "2", "./a")], ac.signal)),
    other.pipeline.executeBatch(batch([call("edit_file", "3", "redirect"), call("edit_file", "4", "b")])),
  ]);
  await vi.advanceTimersByTimeAsync(1);
  ac.abort();
  await vi.advanceTimersByTimeAsync(25);
  expect(started).toEqual(["edit_file:b", "write_file:a"]);
  expect(approvals).toHaveBeenCalledTimes(1);
  await vi.runAllTimersAsync();
  const results = (await pending).flatMap(b => b.results);
  expect(results.map(r => r.isError)).toEqual([true, true, false, false]);
  expect(started.at(-1)).toBe("edit_file:sub/../a");
});

it("shares a single slot with CodeMode subcalls and removes discarded or aborted waiters", async () => {
  vi.useFakeTimers();
  vi.stubEnv("DANCODER_MAX_TOOL_CONCURRENCY", "1");
  const started: string[] = [];
  const { pipeline } = fixture(async name => { started.push(name); await delay(50); });
  const parent = new AbortController();
  const stream = pipeline.createStreamingExecutor(parent.signal);
  const live = pipeline.executeBatch(batch([call("run_shell", "live")]));
  await vi.advanceTimersByTimeAsync(1);
  const read = call("read_file", "discard");
  stream.enqueue(read);
  const ac = new AbortController();
  const aborted = pipeline.executeBatch(batch([call("web_search", "cancel")], ac.signal));
  const sub = pipeline.executeReadOnlySubcall("read_file", { path: "last" });
  await vi.advanceTimersByTimeAsync(1);
  ac.abort();
  stream.discard();
  expect(parent.signal.aborted).toBe(false);
  expect((await aborted).results[0].isError).toBe(true);
  expect((await stream.finalize([read], "test", 1)).results[0].isError).toBe(true);
  expect(started).toEqual(["run_shell"]);
  await vi.runAllTimersAsync();
  await live;
  expect((await sub).isError).toBe(false);
  expect(started).toEqual(["run_shell", "read_file"]);
});
