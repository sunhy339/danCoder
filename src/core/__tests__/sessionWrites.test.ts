import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionStore } from '../sessionStore.js';

let root: string;
let store: SessionStore;
const user = (content: string) => ({ role: 'user' as const, content });
const reload = () => new SessionStore(root, root, 'test', store.sessionId);

it('loads large sessions across UTF-8 boundaries and rejects stale reads', async () => {
  store.appendMessage(user('中'.repeat(400000)));
  store.appendMessage(user('last'));
  const ac = new AbortController();
  const read = () => SessionStore.prepareLarge(root, root, 'test', store.sessionId, ac.signal);
  const loaded = await read();
  expect(loaded?.getRecords()).toEqual(reload().getRecords());
  const changed = read();
  store.appendMessage(user('new'));
  expect(await changed).toBeUndefined();
  const cancelled = read();
  ac.abort();
  expect(await cancelled).toBeUndefined();
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-writes-'));
  store = new SessionStore(root, root, 'test');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await SessionStore.flushAll();
  fs.rmSync(root, { recursive: true, force: true });
});

it('orders concurrent writes, counters, anchors and tool batches without sync writes', async () => {
  const write = vi.spyOn(fs, 'writeFileSync');
  const append = vi.spyOn(fs, 'appendFileSync');
  const pending = [
    store.appendMessageAsync(user('start')),
    store.appendToolResultsAsync([{ role: 'tool', content: 'a' }, { role: 'tool', content: 'b' }]),
    store.appendSummaryAnchorAsync('summary'),
    store.appendNoticeAsync(' warn ', true),
    store.appendMessageAsync(user('end'), { promptTokens: 3, completionTokens: 1, totalTokens: 4 }),
  ];
  expect(store.getRecordCount()).toBe(1);
  expect(() => store.appendNotice('race')).toThrow(/flush/);
  await Promise.all(pending);
  expect(write).not.toHaveBeenCalled();
  expect(append).not.toHaveBeenCalled();
  expect(reload().getRecords()).toMatchObject([
    { type: 'meta' }, { step: 1 }, { step: 2 }, { step: 3 },
    { compactedUpToIndex: 3 }, { type: 'notice', text: 'warn', isError: true }, { step: 4 },
  ]);
  expect(store.getCumulativeUsage().totalTokens).toBe(4);
});

it('serializes two handles for the same file, not unrelated sessions', async () => {
  const second = reload();
  const other = new SessionStore(root, root, 'test');
  const original = fs.promises.writeFile;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data, options) => {
    if (String(file).startsWith(store.jsonlPath)) await gate;
    await original(file, data, options);
  });
  const first = store.appendMessageAsync(user('first'));
  const next = second.appendMessageAsync(user('second'));
  const shutdown = SessionStore.flushAll();
  try {
    await other.appendMessageAsync(user('independent'));
    expect(second.isPersisted()).toBe(false);
  } finally { release(); }
  await shutdown;
  expect(reload().getRecords()).toMatchObject([{ type: 'meta' }, { step: 1 }, { step: 2 }]);
  await Promise.all([first, next]);
});

it.each(['', '{"truncated":'])('separates an unterminated tail (%s) on resume and sync append', async tail => {
  store.appendMessage(user('old'));
  fs.writeFileSync(store.jsonlPath, fs.readFileSync(store.jsonlPath, 'utf8').trimEnd() + (tail ? '\n' + tail : ''));
  await reload().appendMessageAsync(user('new'));
  fs.truncateSync(store.jsonlPath, fs.statSync(store.jsonlPath).size - 1);
  reload().appendMessage(user('sync'));
  expect(reload().getAllMessages().map(m => m.content)).toEqual(['old', 'new', 'sync']);
});

it('reports first-write and partial append errors; retry does not duplicate steps or metadata', async () => {
  vi.spyOn(fs.promises, 'writeFile').mockRejectedValueOnce(new Error('full'));
  const attempt = store.appendMessageAsync(user('first'));
  await Promise.all([expect(attempt).rejects.toThrow('full'), expect(store.flush()).rejects.toThrow('full')]);
  expect(store.isPersisted()).toBe(false);
  await store.appendMessageAsync(user('first'));
  const original = fs.promises.appendFile;
  vi.spyOn(fs.promises, 'appendFile').mockImplementationOnce(async file => {
    await original(file, '{"type":"notice"}\n{');
    throw new Error('short write');
  });
  const failed = store.appendMessageAsync(user('retry'));
  const retry = store.appendMessageAsync(user('retry'));
  await expect(failed).rejects.toThrow('short write');
  await retry;
  expect(reload().getRecords()).toMatchObject([{ type: 'meta' }, { step: 1 }, { step: 2 }]);
});

it('places branch, rewind and deletion in order with pending appends', async () => {
  const first = store.appendMessageAsync(user('first'));
  const branch = store.forkAsync();
  const second = store.appendMessageAsync(user('second'));
  const rewind = store.truncateToRecordCountAsync(2);
  const third = store.appendMessageAsync(user('third'));
  expect(() => store.fork()).toThrow(/flush/);
  expect(() => store.truncateToRecordCount(1)).toThrow(/flush/);
  expect(() => SessionStore.deleteSession(root, store.sessionId)).toThrow(/flush/);
  await Promise.all([first, second, rewind, third]);
  expect((await branch).getAllMessages().map(m => m.content)).toEqual(['first']);
  expect(reload().getAllMessages().map(m => m.content)).toEqual(['first', 'third']);
  const last = store.appendNoticeAsync('last');
  expect(await SessionStore.deleteSessionAsync(root, store.sessionId)).toBe(true);
  await last;
  await expect(store.appendMessageAsync(user('late'))).rejects.toThrow();
  expect(fs.existsSync(store.sessionDir)).toBe(false);
});
