import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionStore } from '../dist/core/sessionStore.js';

const rounds = 30;
function measure(root, count, check) {
  const start = performance.now();
  const list = SessionStore.listSessions(root);
  const ms = performance.now() - start;
  assert.equal(list.length, count);
  check?.(list);
  return ms;
}

function run(count, messages) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-list-'));
  try {
    const line = JSON.stringify({ type: 'message', message: { role: 'user', content: 'x'.repeat(1024) } }) + '\n';
    const history = line.repeat(messages);
    for (let i = 0; i < count; i++) {
      const dir = path.join(root, String(i));
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'session.jsonl'), history);
    }
    const cold = [], hot = [], appended = [], renamed = [];
    const build = Number(execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--cold', root, String(count)], { encoding: 'utf8' }));
    console.log(`${count}x${messages} first (no index) ${build.toFixed(2)} ms`);
    for (let i = 0; i < rounds; i++) {
      cold.push(Number(execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--cold', root, String(count)], { encoding: 'utf8' })));
    }
    measure(root, count);
    const store = new SessionStore(root, root, 'test', '0');
    for (let i = 0; i < rounds; i++) hot.push(measure(root, count));
    for (let i = 1; i <= rounds; i++) {
      store.appendMessage({ role: 'assistant', content: 'ok' });
      appended.push(measure(root, count, list => assert.equal(list.find(s => s.sessionId === '0').messageCount, messages + i)));
    }
    for (let i = 0; i < rounds; i++) {
      const title = `title-${i}`;
      SessionStore.renameSession(root, '0', title);
      renamed.push(measure(root, count, list => assert.equal(list.find(s => s.sessionId === '0').preview, title)));
    }
    for (const [scenario, samples] of Object.entries({ cold, hot, appended, renamed })) {
      samples.sort((a, b) => a - b);
      const ms = p => samples[Math.ceil(p * samples.length) - 1].toFixed(2);
      console.log(`${count}x${messages} ${scenario} P50=${ms(.5)} P95=${ms(.95)} max=${ms(1)} ms`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--cold') {
  console.log(measure(process.argv[3], Number(process.argv[4])));
} else {
  console.log(process.version, process.platform, `${rounds} rounds`);
  run(50, 100);
  run(500, 100);
  run(1, 10000);
}
