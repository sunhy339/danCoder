import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { DanCoderConfig } from '../../contracts/types.js';
import { AgentEventBus } from '../../core/eventBus.js';
import { ReActLoop } from '../../core/reactLoop.js';
import { HookEngine } from '../../tools/hookEngine.js';
import { PermissionGate } from '../../tools/permissionGate.js';
import { createSandboxBackend } from '../../tools/sandbox.js';
import { SubagentRunner } from '../subagentRunner.js';
import { SubagentQueue } from '../subagentQueue.js';

it('starts ten background jobs in order without releasing slots on acknowledgement', async () => {
  let active = 0;
  const queue = new SubagentQueue(() => active < 4);
  const starts: number[] = [];
  const jobs = Array.from({ length: 10 }, (_, i) => queue.run(undefined, async () => {
    starts.push(i);
    active++;
    return { output: 'started' };
  }));
  await Promise.all(jobs.slice(0, 4));
  expect(starts).toEqual([0, 1, 2, 3]);
  for (let i = 0; i < 6; i++) {
    active--;
    queue.drain();
    expect(active).toBe(4);
  }
  await Promise.all(jobs);
  expect(starts).toEqual([0,1,2,3,4,5,6,7,8,9]);
});

it('rotates sources across six waiting jobs, preserving FIFO within each source', async () => {
  let active = 0;
  const queue = new SubagentQueue(() => active < 4);
  const starts: number[] = [];
  const jobs = [...'AAAAAABBCC'].map((source, i) => queue.run(undefined, async () => {
    starts.push(i);
    active++;
    return { output: 'started' };
  }, { source }));
  expect(starts).toEqual([0, 1, 2, 3]);
  const nested = await queue.run(undefined, async () => { throw Error('unexpected'); }, { nested: true });
  expect(nested.output).toMatch(/nested/i);
  for (let i = 0; i < 6; i++) {
    active--;
    queue.drain();
    expect(active).toBe(4);
  }
  await Promise.all(jobs);
  expect(starts).toEqual([0, 1, 2, 3, 6, 8, 4, 7, 9, 5]);
});

it('removes cancelled, expired and excess jobs without starting them', async () => {
  vi.useFakeTimers();
  try {
    let available = false;
    const queue = new SubagentQueue(() => available);
    const start = vi.fn(async () => ({ output: 'started' }));
    const ac = new AbortController();
    const job = queue.run(ac.signal, start);
    ac.abort();
    expect((await job).isError).toBe(true);
    const timed = queue.run(undefined, start);
    vi.advanceTimersByTime(60000);
    expect((await timed).output).toContain('timeout');
    const jobs = Array.from({ length: 32 }, () => queue.run(undefined, start));
    expect((await queue.run(undefined, start)).output).toContain('full');
    queue.cancelAll();
    await Promise.all(jobs);
    available = true;
    queue.drain();
    expect(start).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('rejects nested waits, bounds mailbox waits and releases the slot after a throwing turn', async () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-queue-'));
  const config = { workspaceRoot, model: 'test', maxConcurrentSubagents: 1, sandboxMode: 'local',
    permissions: { allow: [], deny: [] }, hooks: [] } as unknown as DanCoderConfig;
  const bus = new AgentEventBus();
  const sandbox = createSandboxBackend(config);
  const runner = new SubagentRunner({
    config, getProvider: () => ({ name: 'test', async *stream() {} }), getSandbox: () => sandbox,
    parentEventBus: bus, parentPermissionGate: new PermissionGate('plan', bus),
    getParentSessionDir: () => workspaceRoot, hookEngine: new HookEngine(workspaceRoot),
  });
  const [delegate, check] = runner.createTools();
  const ctx = { workspaceRoot, sandbox, sessionId: 'parent' };
  const args = { role: 'test', task: 'initial' };
  const success = { finalText: 'done', aborted: false, transitions: [],
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let nestedOutput = '';
  const turn = vi.spyOn(ReActLoop.prototype, 'runTurn').mockResolvedValue(success)
    .mockImplementationOnce(async () => {
      nestedOutput = (await delegate.execute(args, ctx)).output;
      await blocked;
      return success;
    })
    .mockImplementationOnce(() => { throw Error('turn failed'); });
  try {
    const spawned = await delegate.execute({ ...args, background: true }, ctx);
    const id = spawned.output.match(/#(sub_\w+)/)![1];
    const sessionId = runner.listSummaries()[0].sessionId!;
    const wait = { agent_id: id, wait: true };
    expect((await check.execute(wait, { ...ctx, sessionId })).output).toMatch(/nested/i);
    vi.useFakeTimers();
    const timed = runner.sendFollowUp(id, 'timeout');
    const snapshot = check.execute(wait, ctx);
    await vi.advanceTimersByTimeAsync(180_000);
    expect((await timed).output).toContain('timeout');
    expect((await snapshot).output).toContain('timeout');
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    const ac = new AbortController();
    const cancelled = runner.sendFollowUp(id, 'cancel', { abortSignal: ac.signal });
    ac.abort();
    expect((await cancelled).ok).toBe(false);
    const first = runner.sendFollowUp(id, 'first');
    expect((await runner.sendFollowUp(id, 'duplicate')).ok).toBe(false);
    const next = delegate.execute({ ...args, task: 'next' }, ctx);
    release();
    expect((await first).output).toContain('turn failed');
    expect((await next).output).toContain('done');
    expect(turn.mock.calls.map(call => String(call[1]).split('\n\n')[0])).toEqual(['initial', 'first', 'next']);
    expect(nestedOutput).toMatch(/nested/i);
    expect(runner.hasRunningSubagents()).toBe(false);
    expect((await runner.sendFollowUp(id, 'retry')).ok).toBe(true);
  } finally {
    release();
    runner.abortAll();
    turn.mockRestore();
    vi.useRealTimers();
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
