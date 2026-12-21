import fs from 'node:fs';
import path from 'node:path';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { SessionStore, type SessionSummaryInfo } from './sessionStore.js';

if (workerData?.danSessionList === true && parentPort) {
  parentPort.on('message', (root: string) => {
    try { parentPort!.postMessage(SessionStore.listSessions(root)); }
    catch { parentPort!.postMessage(null); }
  });
}

type List = SessionSummaryInfo[];
let worker: Worker | undefined;
let tail = Promise.resolve();
function scan(root: string, entry?: Entry): Promise<List> {
  const result = tail.then(() => new Promise<List>((resolve, reject) => {
    if (entry) entry.expires = performance.now() + 30_000;
    if (!import.meta.url.endsWith('.js')) return resolve(SessionStore.listSessions(root));
    const w = worker ??= new Worker(new URL(import.meta.url), { workerData: { danSessionList: true } });
    w.ref();
    function cleanup() {
      w.off('message', done).off('error', fail).off('exit', fail);
      w.unref();
    }
    function done(rows: List | null) {
      cleanup();
      if (rows) resolve(rows); else reject(new Error('Session scan failed'));
    }
    function fail() {
      worker = undefined;
      done(null);
    }
    w.once('message', done).once('error', fail).once('exit', fail);
    w.postMessage(root);
  })).catch(() => SessionStore.listSessions(root));
  tail = result.then(() => {}, () => {});
  return result;
}

interface Entry { watcher: fs.FSWatcher; rows?: Promise<List>; expires: number }
const roots = new Map<string, Entry>();
SessionStore.onListChange = invalidateListing;
export function invalidateListing(root: string) {
  const entry = roots.get(path.resolve(root));
  // A queued scan hasn't read anything yet, so it already covers this change.
  if (entry && entry.expires !== Infinity) entry.rows = undefined;
}
export function closeListing(root: string) {
  const key = path.resolve(root);
  roots.get(key)?.watcher.close();
  roots.delete(key);
}

function readEngineTag(root: string, sessionId: string): string | undefined {
  try {
    const raw = fs.readFileSync(path.join(root, sessionId, 'engine.txt'), 'utf8').trim();
    return raw || undefined;
  } catch {
    return undefined;
  }
}

// Only for UI snapshots. Strict synchronous callers still revalidate every file.
export async function listForDisplay(directory: string, limit?: number): Promise<List> {
  const root = path.resolve(directory);
  let entry = roots.get(root);
  if (entry) {
    // Keep the least recently displayed workspace first for eviction.
    roots.delete(root);
    roots.set(root, entry);
  } else {
    try {
      const watcher = fs.watch(root, { recursive: true, persistent: false }, (_, name) => {
        // Tool logs are not part of the summary. Keep unknown events conservative.
        if (name && (/^[^\\/]+[\\/]outputs(?:[\\/]|$)/i.test(name) || /^\.summaries-v1\.json(?:\.[^.]+\.tmp)?$/.test(name))) return;
        invalidateListing(root);
      });
      watcher.on('error', () => closeListing(root));
      if (roots.size >= 16) closeListing(roots.keys().next().value!);
      roots.set(root, entry = { watcher, expires: 0 });
    } catch { return (await scan(root)).slice(0, limit); }
  }
  if (!entry.rows || entry.expires <= performance.now()) {
    entry.expires = Infinity; // Start the TTL at dispatch, not while queued.
    entry.rows = scan(root, entry);
  }
  const pending = entry.rows;
  try {
    const rows = await pending;
    return rows.slice(0, limit).map(row => {
      const engine = readEngineTag(root, row.sessionId);
      return engine ? { ...row, engine } : { ...row };
    });
  } catch (error) {
    if (entry.rows === pending) entry.rows = undefined;
    throw error;
  }
}
