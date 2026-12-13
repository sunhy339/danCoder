// Run after npm run build. Fresh processes and profiles, not a cold OS disk cache.
const { _electron } = require('playwright-core');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const entry = path.resolve(__dirname, '../electron/main.cjs');
const executablePath = require('electron');

async function measure() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dan-start-'));
  const env = { ...process.env, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root };
  let app;
  try {
    const start = performance.now();
    app = await _electron.launch({ executablePath, args: [entry, `--user-data-dir=${root}`], cwd: root, env, timeout: 20000 });
    const errors = [];
    app.context().on('weberror', e => errors.push(e.error().name));
    const page = await app.firstWindow({ timeout: 15000 });
    const windowMs = Math.round(performance.now() - start);
    await page.waitForFunction(() => {
      const button = document.querySelector('button[title="新建对话标签"]');
      return button && !button.disabled && button.getClientRects().length > 0;
    }, null, { timeout: 15000 });
    const readyMs = Math.round(performance.now() - start);
    const metrics = await page.evaluate(async () => {
      const resources = performance.getEntriesByType('resource');
      const js = resources.filter(r => r.name.endsWith('.js'));
      const slow = resources.filter(r => r.duration > 50).map(r => [new URL(r.name).pathname, Math.round(r.startTime), Math.round(r.duration)]);
      const state = await fetch('/api/state');
      return { slow, domMs: Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd), state: state.status, scripts: js.length, bytes: js.reduce((n, r) => n + r.decodedBodySize, 0),
        largest: js.sort((a,b) => b.decodedBodySize - a.decodedBodySize).slice(0, 5).map(r => r.name.split('/').pop()) };
    });
    assert.equal(metrics.state, 200);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({windowMs, readyMs, ...metrics}));
    return readyMs;
  } finally {
    await app?.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
}

(async () => {
  const count = Number(process.argv[2] ?? 5);
  assert(Number.isSafeInteger(count) && count > 0);
  const times = [];
  for (let i = 0; i < count; i++) times.push(await measure());
  times.sort((a,b) => a-b);
  console.log({ count, p50: times[Math.ceil(count / 2)-1], p95: times[Math.ceil(count * .95)-1], max: times.at(-1) });
})().catch(error => { console.error(error); process.exitCode = 1; });
