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

it('flushes accumulated thinking before the answer and preserves the final sequence', () => {
  vi.useFakeTimers();
  const deliver = vi.fn();
  const batch = textBatch(deliver);
  const thinking = { type: 'thinking_delta', sessionId: 'a', messageId: 'm', delta: 'x' };
  for (let i = 1; i <= 16; i++) batch.push({ ...thinking, _seq: i });
  const answer = { ...thinking, type: 'text_delta', delta: 'answer', _seq: 17 };
  batch.push(answer);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(deliver).toHaveBeenCalledWith({ ...thinking, delta: 'x'.repeat(16), _seq: 16 });
  vi.advanceTimersByTime(16);
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver).toHaveBeenLastCalledWith(answer);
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
