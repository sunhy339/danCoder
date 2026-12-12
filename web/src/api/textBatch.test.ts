import { afterEach, expect, it, vi } from 'vitest';
import { textBatch } from './textBatch';

afterEach(() => { vi.useRealTimers(); });

it('combines a burst without resetting the delivery deadline', () => {
  vi.useFakeTimers();
  const deliver = vi.fn();
  const batch = textBatch(deliver);
  for (let i = 0; i < 16; i++) {
    batch.push({ type: 'text_delta', sessionId: 'a', delta: String(i) });
    vi.advanceTimersByTime(1);
  }
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(deliver.mock.calls[0][0].delta).toBe('0123456789101112131415');
});

it('preserves session, message, cancellation and cleanup boundaries', () => {
  vi.useFakeTimers();
  const deliver = vi.fn();
  const batch = textBatch(deliver);
  const events = [
    { type: 'text_delta', sessionId: 'a', delta: 'a' },
    { type: 'text_delta', sessionId: 'b', delta: 'b' },
    { type: 'text_delta', sessionId: 'b', messageId: 'new', delta: 'c' },
    { type: 'cancelled', sessionId: 'b' },
    { type: 'text_delta', sessionId: 'a', delta: 'd' },
  ];
  events.forEach(batch.push);
  expect(deliver).toHaveBeenCalledTimes(4);
  batch.flush();
  vi.runAllTimers();
  expect(deliver.mock.calls.map(([event]) => event)).toEqual(events);
});
