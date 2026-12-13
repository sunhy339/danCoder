import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { it, expect, vi } from 'vitest';
import { SessionStore } from '../sessionStore.js';
import { listForDisplay, closeListing } from '../sessionListing.js';

it('keeps a frequently accessed workspace watched when the cache fills', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-lru-'));
  const dirs = Array.from({ length: 17 }, (_, i) => path.join(base, String(i)));
  try {
    const scan = vi.spyOn(SessionStore, 'listSessions').mockReturnValue([]);
    for (const dir of dirs) {
      fs.mkdirSync(dir);
      await listForDisplay(dir);
      await listForDisplay(dirs[0]);
    }
    expect(scan).toHaveBeenCalledTimes(17);
    await listForDisplay(dirs[1]);
    expect(scan).toHaveBeenCalledTimes(18);
  } finally {
    dirs.forEach(closeListing);
    vi.restoreAllMocks();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

it('coalesces writes before dispatch but refreshes after dispatch', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-burst-'));
  try {
    const store = new SessionStore(root, root, 'test');
    const scan = vi.spyOn(SessionStore, 'listSessions');
    const burst = () => Array.from({ length: 20 }, () => {
      store.appendMessage({ role: 'user', content: 'test' });
      return listForDisplay(root);
    });
    const first = burst();
    await Promise.resolve();
    const second = burst();
    const results = await Promise.all([...first, ...second]);
    expect(scan).toHaveBeenCalledTimes(2);
    expect(results.slice(20).every(rows => rows[0].messageCount === 40)).toBe(true);
  } finally {
    closeListing(root);
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('ignores tool output events but refreshes on history and unknown changes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-output-'));
  try {
    const watch = vi.spyOn(fs, 'watch');
    const scan = vi.spyOn(SessionStore, 'listSessions');
    await listForDisplay(root);
    const watcher = watch.mock.results[0].value as fs.FSWatcher;
    for (const name of ['abc/outputs', 'abc/outputs/task.log', 'abc\\outputs\\nested\\file']) {
      watcher.emit('change', 'change', name);
      await listForDisplay(root);
    }
    expect(scan).toHaveBeenCalledTimes(1);
    for (const name of ['abc/session.jsonl', 'abc/title.txt', 'abc/auto-title.txt', 'abc', null]) {
      watcher.emit('change', 'rename', name);
      await listForDisplay(root);
    }
    expect(scan).toHaveBeenCalledTimes(6);
  } finally {
    closeListing(root);
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('shares UI scans, isolates results and invalidates on writes and external edits', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-watch-'));
  try {
    const store = new SessionStore(root, root, 'test');
    store.appendMessage({ role: 'user', content: 'first' });
    const scan = vi.spyOn(SessionStore, 'listSessions');
    const [a, b] = await Promise.all([listForDisplay(root), listForDisplay(root)]);
    expect(scan).toHaveBeenCalledTimes(1);
    a[0].preview = 'modified';
    expect(b[0].preview).toBe('first');
    store.appendMessage({ role: 'assistant', content: 'second' });
    expect((await listForDisplay(root))[0].messageCount).toBe(2);
    SessionStore.renameSession(root, store.sessionId, 'manual');
    expect((await listForDisplay(root))[0].preview).toBe('manual');
    fs.unlinkSync(path.join(store.sessionDir, 'title.txt'));
    await vi.waitFor(async () => expect((await listForDisplay(root))[0].preview).toBe('first'));
    SessionStore.deleteSession(root, store.sessionId);
    expect(await listForDisplay(root)).toEqual([]);
  } finally {
    closeListing(root);
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
