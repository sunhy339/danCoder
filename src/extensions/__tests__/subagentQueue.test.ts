import { expect, it, vi } from 'vitest';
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
