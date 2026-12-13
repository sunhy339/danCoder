// Node 24: node scripts/bench-stream.mjs [seconds]. No build or network.
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { SseWriter } from '../dist/desktop/sseWriter.js';
import { listForDisplay, closeListing } from '../dist/core/sessionListing.js';
import { textBatch } from '../web/src/api/textBatch.ts';

const seconds = Number(process.argv[2] ?? 60);
if (!Number.isInteger(seconds) || seconds < 1) throw Error('Expected positive integer seconds');
const ticks = seconds * 100;
const now = () => performance.now();
const round = x => Number(x.toFixed(3));
function stats(samples) {
  samples.sort((a, b) => a - b);
  const at = p => samples.length ? round(samples[Math.ceil(samples.length * p) - 1]) : null;
  return { n: samples.length, p50: at(.5), p95: at(.95), max: at(1) };
}

// A false write accepts one frame. Subsequent frames belong to SseWriter, not this sink.
class Sink extends EventEmitter {
  paused = false;
  held = null;
  write(line) {
    if (!this.paused) {
      this.emit('frame', line);
      return true;
    }
    this.held = line;
    return false;
  }
  resume() {
    this.paused = false;
    if (this.held) this.emit('frame', this.held);
    this.held = null;
    this.emit('drain');
  }
  destroy() { this.held = null; this.emit('close'); }
  end() { this.emit('close'); }
}

function client(sessions) {
  const text = Array(sessions).fill('');
  const received = [], latency = [], foreground = [];
  let last = 0, active = 0, commits = 0, errors = 0, disconnects = 0, restored = 0;
  let sink, writer, connected;
  let peakFrames = 0, peakBytes = 0;
  const batch = textBatch(event => {
    const id = Number(event.sessionId);
    text[id] += event.delta;
    commits++;
    const end = now();
    // Wire sequence is global; independent UI queues commit per session.
    const items = received.filter(item => item.id === id && item.seq <= event._seq);
    if (items.at(-1)?.seq !== event._seq || items.map(item => item.delta).join('') !== event.delta) errors++;
    for (const item of items) {
      received.splice(received.indexOf(item), 1);
      latency.push(end - item.time);
      if (id === active) foreground.push(end - item.time);
    }
  });
  function connect() {
    connected = true;
    sink = new Sink();
    sink.on('frame', line => {
      const time = now();
      const event = JSON.parse(line.slice(line.indexOf('data: ') + 6));
      if (event._seq !== last + 1) errors++;
      last = event._seq;
      received.push({ seq: last, id: Number(event.sessionId), time, delta: event.delta });
      batch.push(event);
    });
    writer = new SseWriter(sink, () => { connected = false; });
  }
  function check(expected, seq) {
    batch.flush();
    if (received.length || last !== seq || text.some((v, i) => v !== expected[i])) errors++;
  }
  connect();
  return {
    send(line, size) {
      if (!connected) return;
      writer.write(line, size);
      if (!connected) {
        disconnects++;
        if (!sink.paused || writer.pending.length || sink.listenerCount('drain')) errors++;
        return;
      }
      // Read actual dist queue counters; excludes the frame already accepted by the sink.
      peakFrames = Math.max(peakFrames, writer.pending.length);
      peakBytes = Math.max(peakBytes, writer.bytes);
    },
    switchView() { batch.flush(); active = (active + 1) % Math.max(2, sessions); },
    pause() { sink.paused = true; },
    resume(expected, seq) {
      if (connected) sink.resume();
      else {
        // Overflow exceeds the bridge's 2000-frame ring. Model a full state reload,
        // not an HTTP reconnect. Check the delivered prefix before replacing it.
        batch.flush();
        if (text.some((v, i) => !expected[i].startsWith(v))) errors++;
        restored += seq - last;
        last = seq;
        text.splice(0, sessions, ...structuredClone(expected));
        connect();
      }
      check(expected, seq);
    },
    finish(expected, seq) {
      check(expected, seq);
      if (latency.length + restored !== seq) errors++;
      writer.end();
      return { commits, receiveToMockCommitMs: stats(latency), foregroundMs: stats(foreground),
        peakFrames, peakBytes, disconnects, snapshotDeltas: restored, errors };
    },
  };
}

async function run(root, sessions, count) {
  const clients = Array.from({ length: count }, () => client(sessions));
  const expected = Array(sessions).fill('');
  const lag = [], lateness = [], listMs = [], recoveryMs = [], rss = [];
  let seq = 0, errors = 0, switches = 0;
  const sample = () => rss.push(process.memoryUsage.rss() / 1048576);
  sample();
  const start = now();
  // Independent timer: excess over requested interval, not cumulative scheduler drift.
  let previous = start;
  const probe = setInterval(() => {
    const time = now();
    lag.push(Math.max(0, time - previous - 10));
    previous = time;
  }, 10);
  try {
    for (let tick = 0; tick < ticks; tick++) {
      const deadline = start + tick * 10;
      while (now() < deadline) await wait(Math.max(1, Math.floor(deadline - now())));
      lateness.push(now() - deadline);
      if (tick % 10 === 0) sample();
      if (tick === 1000 || tick === 2500) clients[0].pause();
      if (tick === 1300 || tick === 4700) {
        const t = now();
        clients[0].resume(expected, seq);
        recoveryMs.push(now() - t);
      }
      if (tick % 200 === 100) {
        for (const c of clients) c.switchView();
        switches++;
      }
      if (tick % 500 === 50) {
        const t = now();
        const list = await listForDisplay(root);
        listMs.push(now() - t);
        if (list.length !== 500) errors++;
      }
      for (let id = 0; id < sessions; id++) {
        const delta = `${id}:${tick}文;`;
        expected[id] += delta;
        const event = { type: 'text_delta', sessionId: String(id), messageId: `m${id}`, delta, _seq: ++seq };
        const line = `id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`;
        const size = Buffer.byteLength(line);
        for (const c of clients) c.send(line, size);
      }
    }
    await wait(Math.max(1, Math.ceil(start + seconds * 1000 - now())));
  } finally { clearInterval(probe); }
  const elapsedMs = round(now() - start);
  if ((ticks > 1000 && ticks <= 1300) || (ticks > 2500 && ticks <= 4700)) clients[0].resume(expected, seq);
  sample();
  const results = clients.map(c => c.finish(expected, seq));
  errors += results.reduce((n, c) => n + c.errors, 0);
  if (seconds >= 60 && (results[0].disconnects !== 1 || results[0].peakFrames !== 2000)) errors++;
  console.log(JSON.stringify({ sessions, count, elapsedMs, seq, switches, loopExcessMs: stats(lag),
    tickLateMs: stats(lateness), listMs: stats(listMs), recoveryMs: stats(recoveryMs), rssMiB: stats(rss),
    clients: results, errors }));
  if (errors) process.exitCode = 1;
}

if (process.argv[3] === '--case') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-stream-'));
  try {
    const history = (JSON.stringify({ type: 'message', message: { role: 'user', content: 'x'.repeat(1024) } }) + '\n').repeat(100);
    for (let i = 0; i < 500; i++) {
      const dir = path.join(root, String(i));
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'session.jsonl'), history);
    }
    await run(root, Number(process.argv[4]), Number(process.argv[5]));
  } finally { closeListing(root); fs.rmSync(root, { recursive: true, force: true }); }
} else {
  const read = p => fs.readFileSync(new URL('../' + p, import.meta.url));
  let head = 'unknown';
  try {
    const ref = read('.git/HEAD').toString().trim();
    head = ref.startsWith('ref: ') ? read('.git/' + ref.slice(5)).toString().trim() : ref;
  } catch { /* packed refs or worktree */ }
  const files = ['dist/desktop/sseWriter.js', 'dist/core/sessionStore.js', 'dist/core/sessionListing.js', 'web/src/api/textBatch.ts'];
  console.log(JSON.stringify({ head, node: process.version, platform: os.platform(), release: os.release(),
    cpu: os.cpus()[0].model, seconds, rate: 100, mode: 'dist + native TS; mock commits; client 0 paused 10-13/25-47s',
    sha256: Object.fromEntries(files.map(p => [p, createHash('sha256').update(read(p)).digest('hex')])) }));
  for (const sessions of [1, 4]) for (const count of [1, 5]) {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), String(seconds), '--case', String(sessions), String(count)], { stdio: 'inherit' });
    if (child.error) throw child.error;
    if (child.status !== 0) process.exitCode = 1;
  }
}
