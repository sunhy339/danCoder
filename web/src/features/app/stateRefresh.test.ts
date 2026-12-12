import { afterEach, expect, it, vi } from 'vitest';
import { stateRefresh } from './stateRefresh';

afterEach(() => { vi.useRealTimers(); });

it('coalesces ten tool completions without extending the first deadline', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async (_scope: string) => {});
  const queue = stateRefresh(refresh);
  for (let i = 0; i < 10; i++) {
    queue.afterTool();
    await vi.advanceTimersByTimeAsync(5);
  }
  expect(refresh).toHaveBeenCalledTimes(1);
  queue.afterTool();
  await vi.advanceTimersByTimeAsync(50);
  queue.now();
  expect(refresh.mock.calls.map(([scope]) => scope)).toEqual(['state', 'state', 'all']);
});

it('immediate sync supersedes pending work and cleanup cancels later requests', () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  const queue = stateRefresh(refresh);
  queue.afterTool();
  queue.now();
  expect(refresh).toHaveBeenCalledTimes(1);
  queue.afterTool();
  queue.cancel();
  vi.runAllTimers();
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('keeps just one trailing refresh across ten slow windows', async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const refresh = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const queue = stateRefresh(refresh);
  for (let i = 0; i < 10; i++) {
    queue.afterTool();
    vi.advanceTimersByTime(50);
  }
  expect(refresh).toHaveBeenCalledTimes(1);
  finish();
  await Promise.resolve();
  expect(refresh).toHaveBeenCalledTimes(2);
  finish();
  await Promise.resolve();
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('aborts stale requests and drops trailing work on cleanup', async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const queue = stateRefresh(async (_, signal) => {
    signals.push(signal!);
    await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve()));
  });
  queue.afterTool();
  vi.advanceTimersByTime(50);
  queue.now();
  expect(signals[0]?.aborted).toBe(true);
  queue.afterTool();
  await vi.advanceTimersByTimeAsync(50);
  queue.cancel();
  await vi.runAllTimersAsync();
  expect(signals).toHaveLength(2);
  expect(signals[1]?.aborted).toBe(true);
});
