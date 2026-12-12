import { afterEach, expect, it, vi } from 'vitest';
import { stateRefresh } from './stateRefresh';

afterEach(() => { vi.useRealTimers(); });

it('coalesces ten tool completions without extending the first deadline', () => {
  vi.useFakeTimers();
  const refresh = vi.fn();
  const queue = stateRefresh(refresh);
  for (let i = 0; i < 10; i++) {
    queue.afterTool();
    vi.advanceTimersByTime(5);
  }
  expect(refresh).toHaveBeenCalledTimes(1);
  queue.afterTool();
  vi.advanceTimersByTime(50);
  expect(refresh.mock.calls).toEqual([['state'], ['state']]);
  queue.now();
  expect(refresh).toHaveBeenLastCalledWith('all');
});

it('immediate sync supersedes pending work and cleanup cancels later requests', () => {
  vi.useFakeTimers();
  const refresh = vi.fn();
  const queue = stateRefresh(refresh);
  queue.afterTool();
  queue.now();
  expect(refresh).toHaveBeenCalledTimes(1);
  vi.runAllTimers();
  queue.afterTool();
  queue.cancel();
  vi.runAllTimers();
  expect(refresh).toHaveBeenCalledTimes(1);
});
