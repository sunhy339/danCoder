// npm run build && node scripts/bench-desktop.cjs (keep the window visible)
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const electron = require('electron');

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dc-bench-'));
  try {
    const child = require('node:child_process').spawnSync(electron,
      [`--user-data-dir=${profile}`, '--disable-background-networking', '--no-proxy-server', __filename, ...process.argv.slice(2)],
      { stdio: 'inherit', env: { ...process.env, BENCH_PROFILE: profile, ELECTRON_RUN_AS_NODE: undefined } });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8 });
  }
} else {
  const { app, BrowserWindow } = electron;
  const workspaceRoot = process.env.BENCH_PROFILE;
  app.setPath('userData', workspaceRoot);
  app.setPath('sessionData', workspaceRoot);
  const root = path.resolve(__dirname, '../dist/desktop-ui');
  const mixed = process.argv.includes('--mixed');
  const ids = mixed ? ['A', 'B', 'C', 'D'] : ['A', 'B'];
  const sessions = ids.map(sessionId => ({ sessionId, preview: `Bench-${sessionId}`,
    messageCount: 500, createdAt: Date.now() }));
  const states = Object.fromEntries(sessions.map(({ sessionId }) => [sessionId, {
    workspaceRoot, sessionId, sessions, model: 'mock', baseUrl: '', busy: false,
    permissionMode: 'default', reasoningEffort: 'medium', sandboxMode: 'local',
    maxContextTokens: 100000, contextTokens: 0, compactThresholdRatio: .8,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, cacheHitRate: 0, estimatedCostUsd: 0,
    plan: null, checkpoints: [], recentMessages: [], plugins: [], skills: [], mcpServers: [],
    pluginsSummary: '', lspSummary: '', mcpSummary: '', tasksSummary: '', subagentsSummary: '',
    timeline: Array.from({ length: 500 }, (_, i) => ({ id: `hist_${i + 1}`, kind: i % 2 ? 'assistant' : 'user',
      text: (i % 2 ? '**结果** 这里是本地合成的长历史内容，检查滚动和布局。`value`。'.repeat(12) : '请分析这些合成数据。'.repeat(5)) + ` MARK${sessionId}${i + 1}X` }))
  }]));
  let active = 'A', resumes = 0;
  const clients = new Set(), sent = [];
  const weak = process.argv.includes('--weak');
  let routes, resumeAfter;
  function push(event) {
    if (routes) return routes.broadcast(event, active);
    const data = `data: ${JSON.stringify({ sessionId: active, ...event })}\n\n`;
    for (const res of clients) res.write(data);
  }
  const server = http.createServer(async (req, res) => {
    const route = new URL(req.url, 'http://localhost').pathname;
    if (route === '/api/events') {
      if (routes) {
        const params = new URL(req.url, 'http://localhost').searchParams;
        if (sent.length >= 60) resumeAfter = Number(params.get('after'));
        routes.connect(req, res, params, () => states[active]);
        clients.add(res);
        res.on('close', () => clients.delete(res));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': ready\n\n');
      clients.add(res);
      res.on('close', () => clients.delete(res));
      return;
    }
    if (route.startsWith('/api/')) {
      let body = {};
      if (route === '/api/state') body = states[active];
      if (route === '/api/models') body = { models: ['mock'] };
      if (route === '/api/workspaces') body = { workspaces: [{ path: workspaceRoot, name: 'Bench', sessions, lastOpenedAt: Date.now() }] };
      if (route === '/api/sessions/resume') {
        let raw = '';
        for await (const part of req) raw += part;
        active = JSON.parse(raw).sessionId;
        resumes++;
        body = { ok: true, state: states[active] };
      }
      if (route === '/api/bench-stream' && !sent.length) {
        const foreground = active;
        const streams = mixed ? ids : [foreground];
        for (const sessionId of streams) push({ sessionId, type: 'status_update', state: 'thinking', step: 1, usage: states[sessionId].usage, maxContextTokens: 100000 });
        const timer = setInterval(() => {
          sent.push(Date.now());
          for (const sessionId of streams) {
            const tag = sessionId === foreground ? 'TKN' : `BG${sessionId}`;
            // Keep a replay burst within the viewport so every token can be timed.
            push({ sessionId, type: 'text_delta', delta: `${weak ? ' ' : ' 本地流式输出 '}${tag}${sent.length}X ` });
          }
          if (weak && sent.length === 60) for (const client of clients) client.destroy();
          if (sent.length === 200) clearInterval(timer);
        }, mixed ? 10 : 25);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    }
    const file = path.resolve(root, route === '/' ? 'index.html' : route.slice(1));
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }[path.extname(file)];
    if (!mime || !file.startsWith(root + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': mime });
    fs.createReadStream(file).pipe(res);
  });

  async function probe() {
    const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
    const box = () => document.querySelector('.overflow-y-auto.px-8.pt-6');
    // Check the actual text range, not just presence in the virtual overscan area.
    function visible(re) {
      const el = box(), hits = [];
      if (!el) return hits;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n; (n = walker.nextNode());) {
        for (const m of n.data.matchAll(re)) {
          const range = new Range();
          range.setStart(n, m.index);
          range.setEnd(n, m.index + m[0].length);
          const r = range.getBoundingClientRect();
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          if (r.width && top && n.parentElement.contains(top)) hits.push(m[0]);
        }
      }
      return hits;
    }
    async function wait(re, start) {
      while (!visible(re).length) {
        if (performance.now() - start > 8000) throw Error(`${re} timeout: ${document.body.innerText.slice(0, 350)} ${box()?.scrollTop}/${box()?.scrollHeight}`);
        await frame();
      }
      const dom = performance.now() - start;
      await frame();
      return [dom, (await frame()) - start];
    }
    const load = await wait(/MARKA500X/g, 0);
    const scroll = [], switches = [];
    for (let i = 0; i < 10; i++) {
      const el = box(), target = i % 2 ? el.scrollHeight : 0;
      const start = performance.now();
      el.scrollTop = target;
      scroll.push(await wait(i % 2 ? /MARKA500X/g : /MARKA1X/g, start));
    }
    for (let i = 0; i < 10; i++) {
      const id = i % 2 ? 'A' : 'B';
      const link = [...document.querySelectorAll('span')].find(n => n.textContent === `Bench-${id}` && n.getClientRects().length);
      if (!link) throw Error('Missing session: ' + document.body.innerText.slice(0, 200));
      const start = performance.now();
      link.click();
      switches.push(await wait(new RegExp(`MARK${id}500X`, 'g'), start));
    }
    const seen = {}, gaps = [];
    let last = performance.now();
    const deadline = last + 15000;
    await fetch('/api/bench-stream');
    while (!seen.TKN200X && last < deadline) {
      const now = await frame();
      gaps.push(now - last);
      last = now;
      for (const key of visible(/TKN\d+X/g)) seen[key] ??= Date.now();
    }
    if (/BG[A-D]\d+X/.test(box().textContent)) throw Error('Background output leaked into active session');
    const all = box().textContent.match(/TKN\d+X/g) || [];
    return { load, scroll, switches, gaps, seen, complete: all.length === 200 && all.every((x,i) => x === `TKN${i+1}X`), viewport: [innerWidth, innerHeight, devicePixelRatio] };
  }

  function stats(values) {
    const sorted = values.slice().sort((a,b) => a-b);
    return [sorted.length, ...[.5,.95,1].map(p => +sorted[Math.ceil(p * sorted.length)-1]?.toFixed(1))];
  }
  async function run() {
    await app.whenReady();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const win = new BrowserWindow({ width: 1400, height: 900, show: true,
      webPreferences: { partition: 'bench', sandbox: true, nodeIntegration: false, contextIsolation: true } });
    const wc = win.webContents;
    wc.session.webRequest.onBeforeRequest((info, cb) => cb({ cancel: !info.url.startsWith(origin + '/') }));
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('console-message', msg => { console.error(msg.message.slice(0, 500)); });
    if (weak) routes = new (await import('../dist/desktop/routes/sseRoutes.js')).SseRoutes();
    await win.loadURL(origin);
    if (weak) wc.session.enableNetworkEmulation({ latency: 120, downloadThroughput: 128 * 1024, uploadThroughput: 64 * 1024 });
    const r = await wc.executeJavaScript(`(${probe})()`);
    const delays = Object.entries(r.seen).map(([key,t]) => t - sent[Number(key.slice(3,-1))-1]);
    const pair = rows => [0,1].map(i => stats(rows.map(row => row[i])));
    console.log(JSON.stringify({ electron: process.versions.electron, viewport: r.viewport, units: 'n,p50,p95,max ms; pairs: DOM,+2rAF',
      navigation: pair([r.load]), jumps: pair(r.scroll), switches: pair(r.switches), resumes,
      streams: mixed ? ids.length : 1, sent: sent.length, span: sent.at(-1)-sent[0], complete: r.complete, first: r.seen.TKN1X-sent[0],
      streamDOM: stats(delays), frameGaps: stats(r.gaps) }));
    if (weak) {
      console.log({ resumeAfter });
      if (!(resumeAfter > 0 && resumeAfter <= 61 * (mixed ? ids.length : 1))) throw Error('Missing replay cursor');
    }
    if (!r.complete || resumes !== 10 || delays.length !== 200) throw Error('Incomplete samples');
  }
  setTimeout(() => app.exit(2), 60000);
  run().then(() => app.exit(0), err => { console.error(err); app.exit(1); });
}
