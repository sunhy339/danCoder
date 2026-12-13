// node --expose-gc scripts/stress-session-store.mjs [rounds=12] [seconds=120] [acks=256]
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { SessionStore } from '../dist/core/sessionStore.js';

const start = performance.now();
const elapsed = () => +((performance.now() - start) / 1000).toFixed(2);
const burst = 32;
const open = (root, id) => new SessionStore(root, root, 'synthetic', id);
function message(i) {
  return { role: 'user', timestamp: 1700000000000 + i, content: `${i}:合成\n${'x'.repeat(1024)}` };
}
function verify(store, min, max = min) {
  const [meta, ...rows] = store.getRecords();
  assert.equal(meta?.type, 'meta');
  assert.equal(meta.sessionId, store.sessionId);
  assert(rows.length >= min && rows.length <= max, `expected ${min}..${max}, got ${rows.length}`);
  rows.forEach((r, i) => {
    assert.equal(r.type, 'message');
    assert.equal(r.step, i + 1);
    assert.deepEqual(r.message, message(i));
  });
  return rows.length;
}

async function writer() {
  assert(process.send && path.basename(process.cwd()).startsWith('session-stress-'));
  const store = open(process.cwd(), 'crash');
  const count = Number(process.argv[3]);
  for (let i = 0; i < count; i++) {
    await store.appendMessageAsync(message(i));
    process.send(i + 1);
  }
  // Race termination against a bounded, explicitly unacknowledged suffix.
  const pending = Array.from({ length: burst }, (_, j) => store.appendMessageAsync(message(count + j)));
  // Vary the crash point without depending on timer resolution.
  const progress = Number(process.argv[4]);
  if (progress) await pending[progress - 1];
  process.send('queued');
  await Promise.all(pending);
  process.on('message', () => {}); // remain alive until parent terminates us
}

function crash(root, count, progress) {
  return new Promise((resolve, reject) => {
    const child = fork(import.meta.filename, ['--writer', String(count), String(progress)], {
      cwd: root, execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    let ack = 0, killed = false, error;
    const timer = setTimeout(() => {
      error = new Error('writer timeout');
      child.kill('SIGKILL');
    }, 60000);
    child.on('error', e => { error = e; });
    child.on('message', value => {
      if (value === 'queued' && ack === count) killed = child.kill('SIGKILL');
      else if (value === ack + 1) ack++;
      else { error = new Error(`unexpected ACK ${value} after ${ack}`); child.kill('SIGKILL'); }
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (error) reject(error);
      else if (!killed || (signal !== 'SIGKILL' && !(process.platform === 'win32' && code === 1)))
        reject(new Error(`unexpected exit ${code}/${signal} after ${ack} ACKs`));
      else resolve(ack);
    });
  });
}

async function recovery(root, round, count) {
  const progress = [0, 1, 8, 24][(round - 1) % 4];
  const ack = await crash(root, count, progress);
  const restored = open(root, 'crash');
  const n = verify(restored, ack + progress, ack + burst);
  await restored.appendMessageAsync(message(n));
  await restored.flush();
  verify(open(root, 'crash'), n + 1);

  // Separate fixture so even a real torn write cannot mask a forced torn tail.
  const base = open(root, 'tail');
  for (let i = 0; i < 32; i++) base.appendMessage(message(i));
  const file = path.join(root, 'tail', 'session.jsonl');
  const torn = Buffer.from('{"type":"message","message":"断').subarray(0, -1);
  fs.appendFileSync(file, torn);
  const resumed = open(root, 'tail');
  verify(resumed, 32);
  if (round % 2) resumed.appendMessage(message(32));
  else await resumed.appendMessageAsync(message(32));
  await resumed.appendMessageAsync(message(33));
  await resumed.flush();
  verify(open(root, 'tail'), 34);
  console.log({ round, ack, extra: n - ack, tail: round % 2 ? 'sync' : 'async', seconds: elapsed() });
}

async function cycle(root, i) {
  const store = open(root, 'fixture');
  verify(store, 128);
  await store.flush();
  // Exercise async writer queues with unique paths but no growing history.
  const id = `short-${i}`;
  const short = open(root, id);
  await short.appendMessageAsync(message(0));
  await short.flush();
  verify(open(root, id), 1);
  fs.rmSync(path.join(root, id), { recursive: true, maxRetries: 3 });
  return [new WeakRef(store), new WeakRef(short)];
}

async function sample(refs, cycles) {
  await SessionStore.flushAll();
  await turn();
  global.gc();
  await turn();
  global.gc();
  const mem = process.memoryUsage();
  const mib = key => +(mem[key] / 1048576).toFixed(2);
  const active = process.getActiveResourcesInfo().sort();
  const retained = refs.filter(ref => ref.deref()).length;
  console.log(JSON.stringify({ seconds: elapsed(), cycles, heapMiB: mib('heapUsed'), rssMiB: mib('rss'),
    externalMiB: mib('external'), retained, sampled: refs.length, active }));
  return { heap: mem.heapUsed, retained, active };
}

async function soak(root, seconds) {
  const base = open(root, 'fixture');
  for (let i = 0; i < 128; i++) base.appendMessage(message(i));
  let cycles = 0;
  while (cycles < 100) await cycle(root, ++cycles);
  const first = await sample([], cycles);
  const begin = performance.now();
  const end = begin + seconds * 1000;
  let last, retained = 0;
  do {
    const until = Math.min(end, performance.now() + 10000);
    const refs = [];
    do {
      const pair = await cycle(root, ++cycles);
      if (refs.length < 64) refs.push(...pair);
    } while (performance.now() < until);
    last = await sample(refs, cycles);
    retained += last.retained;
  } while (performance.now() < end);
  const delta = (last.heap - first.heap) / 1048576;
  console.log({ soakSeconds: (performance.now() - begin) / 1000, cycles, heapDeltaMiB: +delta.toFixed(2), retained });
  assert.equal(retained, 0, 'sampled stores still reachable after GC');
  assert(delta < 16, 'post-GC heap grew by >=16 MiB; inspect trend');
  assert.deepEqual(last.active, first.active, 'active resource types/counts changed');
}

async function main() {
  assert(global.gc, 'run node --expose-gc');
  const [rounds = 12, seconds = 120, count = 256] = process.argv.slice(2).map(Number);
  for (const n of [rounds, seconds, count]) assert(Number.isSafeInteger(n) && n > 0);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-stress-'));
  try {
    for (let i = 1; i <= rounds; i++) {
      const dir = fs.mkdtempSync(path.join(root, 'session-stress-'));
      try { await recovery(dir, i, count); }
      catch (e) { throw new Error(`recovery round ${i}`, { cause: e }); }
      finally { fs.rmSync(dir, { recursive: true, maxRetries: 3 }); }
    }
    await soak(root, seconds);
  } finally {
    fs.rmSync(root, { recursive: true, maxRetries: 3 });
  }
  console.log({ pass: true, rounds, confirmed: rounds * count, totalSeconds: elapsed() });
}

if (process.argv[2] === '--writer') await writer();
else await main();
