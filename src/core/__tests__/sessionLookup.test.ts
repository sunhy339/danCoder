import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { SessionStore } from '../sessionStore.js';

it('skips masked automatic titles until the manual title is cleared', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-manual-'));
  try {
    const store = new SessionStore(root, root, 'test');
    store.appendMessage({ role: 'user', content: 'original' });
    SessionStore.renameSession(root, store.sessionId, 'manual');
    const preview = () => SessionStore.listSessions(root)[0]?.preview;
    expect(preview()).toBe('manual');
    const auto = path.join(store.sessionDir, 'auto-title.txt');
    fs.writeFileSync(auto, 'new automatic title');
    const stats = vi.spyOn(fs, 'statSync');
    expect(preview()).toBe('manual');
    expect(stats.mock.calls.some(([file]) => file === auto)).toBe(false);
    stats.mockRestore();
    fs.writeFileSync(path.join(store.sessionDir, 'title.txt'), '  ');
    expect(preview()).toBe('new automatic title');
    fs.writeFileSync(auto, 'updated');
    expect(preview()).toBe('updated');
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('reuses an unchanged title across log updates and reloads an edited title', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-title-cache-'));
  try {
    const store = new SessionStore(root, root, 'test');
    store.appendMessage({ role: 'user', content: 'original' });
    SessionStore.renameSession(root, store.sessionId, 'first');
    SessionStore.listSessions(root);
    const title = path.join(store.sessionDir, 'title.txt');
    const reads = vi.spyOn(fs, 'readFileSync');
    store.appendMessage({ role: 'assistant', content: 'answer' });
    expect(SessionStore.listSessions(root)[0]).toMatchObject({ preview: 'first', messageCount: 2 });
    expect(reads.mock.calls.filter(([file]) => file === title)).toHaveLength(0);
    fs.writeFileSync(title, 'external');
    expect(SessionStore.listSessions(root)[0]?.preview).toBe('external');
    expect(reads.mock.calls.filter(([file]) => file === title)).toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it.each([100_000, 300_000])('updates warm summaries and detects external edits at %i bytes', (size) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-summary-'));
  try {
    const store = new SessionStore(root, root, 'test');
    store.appendMessage({ role: 'user', content: 'original' });
    store.appendMessage({ role: 'assistant', content: 'x'.repeat(size) });
    const first = SessionStore.listSessions(root)[0]!;
    const read = vi.spyOn(fs, 'readSync');
    const whole = vi.spyOn(fs, 'readFileSync');
    store.appendNotice('notice');
    store.appendToolResults([{ role: 'tool', content: '中文' }, { role: 'tool', content: 'ok' }]);
    expect(SessionStore.listSessions(root)[0]).toMatchObject({ preview: 'original', messageCount: 4 });
    expect(first.messageCount).toBe(2);
    expect(read).not.toHaveBeenCalled();
    expect(whole.mock.calls.some(([file]) => file === store.jsonlPath)).toBe(false);
    whole.mockRestore();
    read.mockRestore();
    fs.writeFileSync(store.jsonlPath, JSON.stringify({ type: 'message', message: { role: 'user', content: 'external' } }) + '\n');
    store.appendMessage({ role: 'assistant', content: 'reply' });
    expect(SessionStore.listSessions(root)[0]).toMatchObject({ preview: 'external', messageCount: 2 });
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('writes metadata and first message together and can retry a failed first write', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-first-'));
  try {
    const store = new SessionStore(root, root, 'test');
    const write = vi.spyOn(fs, 'writeFileSync');
    const append = vi.spyOn(fs, 'appendFileSync');
    write.mockImplementationOnce(() => { throw new Error('full'); });
    const send = () => store.appendMessage({ role: 'user', content: 'hello' });
    expect(send).toThrow('full');
    expect(store.isPersisted()).toBe(false);
    expect(store.getRecordCount()).toBe(1);
    write.mockClear();
    send();
    expect(write).toHaveBeenCalledTimes(1);
    expect(append).not.toHaveBeenCalled();
    expect(store.isPersisted()).toBe(true);
    const restored = new SessionStore(root, root, 'test', store.sessionId);
    expect(restored.getRecords()).toMatchObject([{ type: 'meta' }, { type: 'message', step: 1, message: { content: 'hello' } }]);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('forks a multi-block history without sharing messages or changing parent metadata', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-fork-'));
  try {
    const parent = new SessionStore(root, root, 'test');
    const content = '中文'.repeat(30000);
    parent.appendMessage({ role: 'user', content });
    parent.appendMessage({ role: 'assistant', content });
    const branch = parent.fork('alternative');
    expect(branch.sessionId).not.toBe(parent.sessionId);
    expect(branch.getRecords()[0]).toMatchObject({ sessionId: branch.sessionId });
    expect(parent.getRecords()[0]).toMatchObject({ sessionId: parent.sessionId });
    expect(branch.getAllMessages()).toEqual(parent.getAllMessages());
    expect(branch.getAllMessages()[0]).not.toBe(parent.getAllMessages()[0]);
    branch.appendMessage({ role: 'user', content: 'new' });
    const reload = (id: string) => new SessionStore(root, root, 'test', id);
    expect(reload(branch.sessionId).getRecords().at(-1)).toMatchObject({ step: 3 });
    expect(reload(parent.sessionId).getAllMessages()).toHaveLength(2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('preserves memory and disk on a failed rewind and retries across blocks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-rewind-'));
  try {
    const store = new SessionStore(root, root, 'test');
    const content = '中文'.repeat(30000);
    for (let i = 0; i < 3; i++) store.appendMessage({ role: 'user', content: content + i });
    const reload = () => new SessionStore(root, root, 'test', store.sessionId).getAllMessages();
    const before = reload();
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('busy'); });
    expect(() => store.truncateToRecordCount(3)).toThrow('busy');
    rename.mockRestore();
    expect(store.getAllMessages()).toEqual(before);
    expect(reload()).toEqual(before);
    expect(fs.readdirSync(store.sessionDir).filter(name => name.endsWith('.tmp'))).toEqual([]);
    store.truncateToRecordCount(3);
    expect(reload()).toEqual(before.slice(0, 2));
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('reads split UTF-8, CRLF, damaged lines and an unterminated final message in large logs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-lines-'));
  try {
    const dir = path.join(root, 'session');
    fs.mkdirSync(dir);
    const line = (content: string) => JSON.stringify({ type: 'message', message: { role: 'user', content } });
    const prefix = line('').indexOf('"content":"') + '"content":"'.length;
    const text = 'a'.repeat(256 * 1024 - prefix - 1) + '中文';
    fs.writeFileSync(path.join(dir, 'session.jsonl'), [line(text), '', '{broken', line('last')].join('\r\n'));
    const store = new SessionStore(root, root, 'test', 'session');
    expect(store.getAllMessages().map(m => m.content)).toEqual([text, 'last']);
    expect(SessionStore.listSessions(root)[0]?.messageCount).toBe(2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('keeps usage snapshots independent across append, reload and rewind', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-usage-'));
  try {
    const store = new SessionStore(root, root, 'test');
    const usage = { promptTokens: 3, completionTokens: 2, totalTokens: 5, cachedTokens: 1 };
    store.appendMessage({ role: 'assistant', content: 'a' }, usage);
    const checkpoint = store.getRecordCount();
    store.getCumulativeUsage().totalTokens = 999;
    store.appendNotice('ignored');
    store.appendMessage({ role: 'assistant', content: 'b' }, usage);
    const total = { promptTokens: 6, completionTokens: 4, totalTokens: 10, cachedTokens: 2 };
    expect(store.getCumulativeUsage()).toEqual(total);
    const restored = new SessionStore(root, root, 'test', store.sessionId);
    expect(restored.getCumulativeUsage()).toEqual(total);
    restored.truncateToRecordCount(checkpoint);
    expect(restored.getCumulativeUsage()).toEqual(usage);
    restored.appendToolResults([{ role: 'tool', content: 'result' }]);
    restored.appendSummaryAnchor('summary');
    expect(restored.getRecords().at(-1)).toMatchObject({ compactedUpToIndex: 2 });
    expect(restored.getCumulativeUsage()).toEqual(usage);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('uses only the newest summary and restores the previous one after rewind', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-anchor-'));
  try {
    const store = new SessionStore(root, root, 'test');
    store.appendMessage({ role: 'user', content: 'old' });
    store.appendSummaryAnchor('first');
    store.appendNotice('notice');
    store.appendMessage({ role: 'user', content: 'middle' });
    const checkpoint = store.getRecordCount();
    store.appendSummaryAnchor('second');
    expect(store.getRecords().at(-1)).toMatchObject({ compactedUpToIndex: 2 });
    store.appendMessage({ role: 'user', content: 'new' });
    const restored = new SessionStore(root, root, 'test', store.sessionId);
    expect(restored.getActiveViewMessages().map(m => m.content)).toEqual([expect.stringContaining('second'), 'new']);
    restored.truncateToRecordCount(checkpoint);
    expect(restored.getActiveViewMessages().map(m => m.content)).toEqual([expect.stringContaining('first'), 'middle']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('reuses all 500 cached summaries when a sequential scan exceeds capacity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-scan-'));
  try {
    for (let i = 0; i < 501; i++) {
      const dir = path.join(root, String(i));
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'session.jsonl'), JSON.stringify({ type: 'meta', createdAt: i }));
    }
    const first = SessionStore.listSessions(root, true);
    expect(first).toHaveLength(501);
    const read = vi.spyOn(fs, 'readFileSync');
    const second = SessionStore.listSessions(root, true);
    const reads = read.mock.calls.filter(([file]) => String(file).endsWith('session.jsonl')).length;
    expect(second).toEqual(first);
    expect(reads).toBe(0);
    fs.writeFileSync(path.join(root, '.summaries-v1.json'), 'broken');
    read.mockClear();
    expect(SessionStore.listSessions(root, true)).toEqual(first);
    expect(read.mock.calls.filter(([file]) => String(file).endsWith('session.jsonl'))).toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('appends a tool batch once, preserves order after reload and does not advance on failure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-batch-'));
  try {
    const session = new SessionStore(root, root, 'test');
    session.appendToolResults([]);
    expect(session.isPersisted()).toBe(false);
    session.appendMessage({ role: 'user', content: 'start' });
    const batch = ['a', 'b'].map(toolCallId => ({ role: 'tool' as const, toolCallId, content: 'x\ny' }));
    const append = vi.spyOn(fs, 'appendFileSync');
    session.appendToolResults(batch);
    expect(append).toHaveBeenCalledTimes(1);
    append.mockImplementationOnce(() => { throw new Error('write failed'); });
    expect(() => session.appendToolResults(batch)).toThrow('write failed');
    expect(session.getAllMessages()).toHaveLength(3);
    session.appendMessage({ role: 'user', content: 'next' });
    const restored = new SessionStore(root, root, 'test', session.sessionId);
    expect(restored.getAllMessages().slice(1, 3)).toMatchObject(batch);
    expect(restored.getRecords().flatMap(r => r.type === 'message' ? [r.step] : [])).toEqual([1, 2, 3, 4]);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('refreshes cached previews when optional titles appear or disappear externally', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-titles-'));
  try {
    const dir = path.join(root, 'session');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'session.jsonl'), JSON.stringify({
      type: 'message', message: { role: 'user', content: 'original' },
    }));
    const preview = () => SessionStore.listSessions(root)[0]?.preview;
    const manual = path.join(dir, 'title.txt');
    const auto = path.join(dir, 'auto-title.txt');
    expect(preview()).toBe('original');
    const reads = vi.spyOn(fs, 'readFileSync');
    try {
      SessionStore.setAutoTitle(root, 'session', 'generated');
      expect(preview()).toBe('generated');
      SessionStore.renameSession(root, 'session', 'renamed');
      expect(preview()).toBe('renamed');
      expect(reads.mock.calls.some(([file]) => file === path.join(dir, 'session.jsonl'))).toBe(false);
    } finally {
      reads.mockRestore();
    }
    fs.unlinkSync(manual);
    fs.writeFileSync(auto, 'automatic');
    expect(preview()).toBe('automatic');
    fs.writeFileSync(manual, 'custom');
    expect(preview()).toBe('custom');
    fs.unlinkSync(manual);
    expect(preview()).toBe('automatic');
    fs.unlinkSync(auto);
    expect(preview()).toBe('original');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('locates an exact persisted session without listing or reading history', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-lookup-'));
  try {
    const dir = path.join(root, 'target');
    fs.mkdirSync(dir);
    expect(SessionStore.hasSession(root, 'target')).toBe(false);
    const file = path.join(dir, 'session.jsonl');
    fs.writeFileSync(file, '');
    fs.symlinkSync(dir, path.join(root, 'alias'), 'junction');
    const scan = vi.spyOn(fs, 'readdirSync');
    const read = vi.spyOn(fs, 'readFileSync');
    expect(SessionStore.hasSession(root, 'target')).toBe(true);
    for (const id of ['', '.', '..', 'TARGET', 'alias', 'missing', './target', '..\\target', dir]) {
      expect(SessionStore.hasSession(root, id)).toBe(false);
    }
    expect(scan).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    fs.unlinkSync(file);
    expect(SessionStore.hasSession(root, 'target')).toBe(false);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
