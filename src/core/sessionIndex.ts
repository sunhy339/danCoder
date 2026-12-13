import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

interface Row {
  size: number;
  mtime: number;
  ctime: number;
  ino: number;
  createdAt: number;
  count: number;
  preview: string;
  terminated: boolean;
}

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const limit = 8 * 1024 * 1024;

// Only cache derived history fields. Paths and titles always come from the live directory.
export function sessionIndex(root: string) {
  const file = path.join(root, '.summaries-v1.json');
  const rows = new Map<string, Row>();
  let dirty = false;
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.size <= limit) {
      const text = fs.readFileSync(file, 'utf8');
      const data = text.slice(65);
      if (text.slice(0, 64) === digest(data)) {
        for (const [id, r] of JSON.parse(data)) {
          if (typeof id === 'string' && typeof r?.preview === 'string' && r.preview.length <= 60 &&
              typeof r.terminated === 'boolean' && Number.isFinite(r.createdAt) &&
              Number.isSafeInteger(r.count) && r.count >= 0) rows.set(id, r);
        }
      }
    }
  } catch { rows.clear(); }
  const seen = new Set<string>();
  return {
    get(id: string, stat: fs.Stats) {
      seen.add(id);
      const r = rows.get(id);
      if (r && r.size === stat.size && r.mtime === stat.mtimeMs && r.ctime === stat.ctimeMs && r.ino === stat.ino) {
        return { info: { createdAt: r.createdAt, messageCount: r.count }, messagePreview: r.preview, terminated: r.terminated };
      }
    },
    put(id: string, stat: fs.Stats, createdAt: number, count: number, preview: string, terminated: boolean) {
      seen.add(id);
      rows.set(id, { size: stat.size, mtime: stat.mtimeMs, ctime: stat.ctimeMs, ino: stat.ino, createdAt, count, preview, terminated });
      dirty = true;
    },
    save() {
      for (const id of rows.keys()) if (!seen.has(id)) { rows.delete(id); dirty = true; }
      if (!dirty) return;
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        const data = JSON.stringify([...rows]);
        if (Buffer.byteLength(data) + 65 > limit) return;
        fs.writeFileSync(temp, digest(data) + '\n' + data, { mode: 0o600, flag: 'wx' });
        fs.renameSync(temp, file);
      } catch {
        try { fs.unlinkSync(temp); } catch { /* read-only root */ }
      }
    },
  };
}
