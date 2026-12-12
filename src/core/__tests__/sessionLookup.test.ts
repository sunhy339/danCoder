import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { SessionStore } from '../sessionStore.js';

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
