import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { expect, it, vi } from "vitest";
import { SseWriter } from "../sseWriter.js";

function client() {
  const res = Object.assign(new EventEmitter(), { write: vi.fn((_line: string) => true), destroy: vi.fn() });
  const remove = vi.fn();
  const writer = new SseWriter(res as unknown as ServerResponse, remove);
  return { res, remove, writer };
}

it("isolates repeated backpressure and delivers each accepted frame once", () => {
  const slow = client(), fast = client();
  slow.res.write.mockReturnValueOnce(false).mockReturnValueOnce(false);
  for (const line of ['replay', 'live', 'heartbeat']) {
    slow.writer.write(line);
    fast.writer.write(line);
  }
  expect(slow.res.write).toHaveBeenCalledTimes(1);
  expect(fast.res.write).toHaveBeenCalledTimes(3);
  slow.res.emit('drain');
  expect(slow.res.write).toHaveBeenCalledTimes(2);
  slow.res.emit('drain');
  expect(slow.res.write.mock.calls).toEqual(fast.res.write.mock.calls);
});

it('closes only on overflow and releases the drain listener', () => {
  const { writer, res, remove } = client();
  res.write.mockReturnValue(false);
  writer.write('first');
  writer.write('x'.repeat(2 * 1024 * 1024));
  expect(res.destroy).not.toHaveBeenCalled();
  writer.write('extra');
  expect(res.destroy).toHaveBeenCalledOnce();
  expect(res.listenerCount('drain')).toBe(0);
  expect(remove).toHaveBeenCalledOnce();
});

it('drops queued frames after a peer disconnect', () => {
  const { writer, res, remove } = client();
  res.write.mockReturnValue(false);
  writer.write('a');
  writer.write('b');
  res.emit('close');
  res.emit('drain');
  expect(res.write).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
});
