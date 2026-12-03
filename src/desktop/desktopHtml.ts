/**
 * Node: desktop_app_bridge (Codex-style 3-Column Desktop UI)
 * Zero external CDN dependencies — works 100% offline inside Edge/Chrome --app window or Electron.
 */
export function renderDesktopHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>DanCoder Desktop</title>
<style>
  :root {
    --bg: #0b0e14;
    --panel: #111620;
    --panel-2: #161c28;
    --border: #232b3a;
    --border-hi: #334057;
    --text: #e6edf3;
    --muted: #8b949e;
    --accent: #38bdf8;
    --green: #3fb950;
    --yellow: #d29922;
    --red: #f85149;
    --purple: #bc8cff;
    --mono: ui-monospace, "Cascadia Code", "JetBrains Mono", Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; background: var(--bg); color: var(--text); font-family: var(--sans); font-size: 13.5px; overflow: hidden; }
  .app { display: grid; grid-template-columns: 248px 1fr 330px; grid-template-rows: 48px 1fr; height: 100vh; }

  /* Topbar */
  .topbar {
    grid-column: 1 / 4; display: flex; align-items: center; justify-content: space-between;
    padding: 0 14px; background: var(--panel); border-bottom: 1px solid var(--border); gap: 12px;
  }
  .brand { display: flex; align-items: center; gap: 9px; font-weight: 700; letter-spacing: .2px; }
  .brand-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--green); box-shadow: 0 0 8px var(--green); }
  .brand-dot.busy { background: var(--accent); box-shadow: 0 0 10px var(--accent); animation: pulse 1.2s infinite; }
  .brand-dot.wait { background: var(--yellow); box-shadow: 0 0 10px var(--yellow); }
  @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:.4} }
  .ws-pill {
    font-family: var(--mono); font-size: 11.5px; color: var(--muted);
    background: var(--panel-2); border: 1px solid var(--border); border-radius: 6px; padding: 3px 8px;
    max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .controls { display: flex; align-items: center; gap: 8px; flex-wrap: nowrap; }
  select, button {
    font-family: inherit; font-size: 12px; color: var(--text); background: var(--panel-2);
    border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; cursor: pointer; outline: none;
  }
  select:hover, button:hover { border-color: var(--border-hi); }
  button.primary { background: #1d4ed8; border-color: #2563eb; color: #fff; font-weight: 600; }
  button.primary:hover { background: #2563eb; }
  button.danger { background: rgba(248,81,73,.14); border-color: rgba(248,81,73,.45); color: #ff7b72; }
  button.success { background: rgba(63,185,80,.14); border-color: rgba(63,185,80,.45); color: #56d364; }
  button.warn { background: rgba(210,153,34,.14); border-color: rgba(210,153,34,.45); color: #e3b341; }
  button.sm { padding: 3px 7px; font-size: 11.5px; }

  /* Sidebars */
  .sidebar { background: var(--panel); border-right: 1px solid var(--border); display: flex; flex-direction: column; overflow: hidden; }
  .inspector { background: var(--panel); border-left: 1px solid var(--border); display: flex; flex-direction: column; overflow: hidden; }
  .pane-head {
    padding: 10px 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .7px;
    color: var(--muted); border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between;
  }
  .scroll { flex: 1; overflow-y: auto; padding: 10px; }
  .scroll::-webkit-scrollbar { width: 6px; }
  .scroll::-webkit-scrollbar-thumb { background: #283142; border-radius: 4px; }

  /* Session list */
  .sess-item {
    padding: 8px 9px; border-radius: 7px; border: 1px solid transparent; margin-bottom: 5px; cursor: pointer;
    transition: background .12s;
  }
  .sess-item:hover { background: var(--panel-2); border-color: var(--border); }
  .sess-item.active { background: rgba(56,189,248,.10); border-color: rgba(56,189,248,.35); }
  .sess-title { font-size: 12.5px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sess-meta { font-size: 11px; color: var(--muted); margin-top: 3px; font-family: var(--mono); }
  .quick-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 10px; border-top: 1px solid var(--border); }

  /* Center chat */
  .main { display: flex; flex-direction: column; overflow: hidden; background: var(--bg); }
  .stream { flex: 1; overflow-y: auto; padding: 16px 22px 24px; display: flex; flex-direction: column; gap: 12px; }
  .msg { max-width: 920px; width: 100%; margin: 0 auto; }
  .msg-user {
    background: #172133; border: 1px solid #263652; border-radius: 10px; padding: 10px 14px;
    white-space: pre-wrap; line-height: 1.55;
  }
  .msg-user-label { font-size: 11px; font-weight: 700; color: var(--accent); margin-bottom: 4px; text-transform: uppercase; letter-spacing: .5px; }
  .msg-assistant { line-height: 1.65; padding: 4px 2px; }
  .msg-assistant pre {
    background: #0f141e; border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px;
    overflow-x: auto; font-family: var(--mono); font-size: 12.5px; margin: 8px 0; line-height: 1.5;
  }
  .msg-assistant code { font-family: var(--mono); background: #1a2232; padding: 1px 5px; border-radius: 4px; font-size: 12.5px; }
  .msg-assistant pre code { background: none; padding: 0; }
  .msg-notice {
    font-family: var(--mono); font-size: 12px; color: #9ecbff; background: rgba(56,189,248,.07);
    border: 1px solid rgba(56,189,248,.22); border-radius: 8px; padding: 8px 12px; white-space: pre-wrap;
  }
  .msg-notice.err { color: #ff7b72; background: rgba(248,81,73,.09); border-color: rgba(248,81,73,.3); }

  /* Thinking & Tool cards */
  details.thinking {
    background: rgba(188,140,255,.06); border: 1px solid rgba(188,140,255,.22); border-radius: 8px; padding: 7px 11px;
  }
  details.thinking summary { cursor: pointer; font-size: 12px; color: var(--purple); font-weight: 600; }
  details.thinking pre { font-family: var(--mono); font-size: 12px; color: var(--muted); white-space: pre-wrap; margin-top: 6px; }

  .tool-card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 8px; overflow: hidden;
  }
  .tool-head {
    display: flex; align-items: center; justify-content: space-between; padding: 7px 11px;
    background: var(--panel-2); font-family: var(--mono); font-size: 12px; cursor: pointer;
  }
  .tool-badge { font-size: 11px; padding: 1px 6px; border-radius: 99px; font-weight: 600; }
  .tool-badge.ok { background: rgba(63,185,80,.15); color: var(--green); }
  .tool-badge.err { background: rgba(248,81,73,.15); color: var(--red); }
  .tool-badge.run { background: rgba(56,189,248,.15); color: var(--accent); }
  .tool-body { padding: 8px 11px; font-family: var(--mono); font-size: 12px; white-space: pre-wrap; max-height: 300px; overflow: auto; }
  .diff-add { color: #56d364; background: rgba(63,185,80,.10); display: block; padding: 0 4px; }
  .diff-del { color: #ff7b72; background: rgba(248,81,73,.10); display: block; padding: 0 4px; }
  .diff-hunk { color: #79c0ff; font-weight: 600; display: block; padding: 2px 4px; }

  /* Interactive Cards (Approval / Question / Plan) */
  .action-card {
    max-width: 920px; width: 100%; margin: 0 auto; background: #181c26;
    border: 1px solid var(--yellow); border-radius: 10px; padding: 12px 14px; display: flex; flex-direction: column; gap: 9px;
  }
  .action-card.cyan { border-color: var(--accent); }
  .action-card.purple { border-color: var(--purple); }
  .action-title { font-weight: 700; font-size: 13px; color: var(--yellow); }
  .action-card.cyan .action-title { color: var(--accent); }
  .action-card.purple .action-title { color: var(--purple); }
  .action-row { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; }
  .reason-input {
    flex: 1; min-width: 180px; background: var(--bg); color: var(--text); border: 1px solid var(--border-hi);
    border-radius: 6px; padding: 5px 9px; font-size: 12.5px; outline: none;
  }
  .opt-btn {
    text-align: left; padding: 7px 10px; border-radius: 7px; background: var(--panel-2);
    border: 1px solid var(--border); display: flex; flex-direction: column; gap: 2px;
  }
  .opt-btn.selected { border-color: var(--accent); background: rgba(56,189,248,.14); }

  /* Composer */
  .composer-wrap { padding: 12px 22px 14px; border-top: 1px solid var(--border); background: var(--panel); }
  .composer {
    max-width: 920px; margin: 0 auto; background: var(--bg); border: 1px solid var(--border-hi);
    border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 8px;
  }
  .composer textarea {
    width: 100%; min-height: 44px; max-height: 180px; resize: none; background: transparent; border: none;
    color: var(--text); font-family: inherit; font-size: 13.5px; line-height: 1.5; outline: none;
  }
  .composer-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .hint { font-size: 11.5px; color: var(--muted); }
  .img-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .img-chip {
    display: inline-flex; align-items: center; gap: 6px; background: var(--panel-2); border: 1px solid var(--border);
    border-radius: 6px; padding: 3px 7px; font-size: 11.5px; font-family: var(--mono);
  }

  /* Inspector cards */
  .card {
    background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px; padding: 10px 11px; margin-bottom: 10px;
  }
  .card-title { font-size: 11.5px; font-weight: 700; color: var(--muted); margin-bottom: 7px; display: flex; justify-content: space-between; align-items: center; }
  .bar-track { height: 8px; background: #0d1117; border-radius: 99px; position: relative; overflow: hidden; border: 1px solid var(--border); }
  .bar-fill { height: 100%; background: linear-gradient(90deg, var(--green), var(--accent)); transition: width .25s; }
  .bar-fill.warn { background: linear-gradient(90deg, var(--yellow), #f0883e); }
  .bar-fill.crit { background: var(--red); }
  .bar-mark { position: absolute; top: 0; bottom: 0; width: 1.5px; background: rgba(255,255,255,.35); }
  .kv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 8px; }
  .kv { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; }
  .kv-k { font-size: 10.5px; color: var(--muted); }
  .kv-v { font-family: var(--mono); font-size: 12.5px; font-weight: 700; margin-top: 2px; }
  .tabs { display: flex; gap: 4px; margin-bottom: 8px; }
  .tab { flex: 1; text-align: center; padding: 5px 4px; font-size: 11.5px; border-radius: 6px; background: var(--bg); border: 1px solid var(--border); cursor: pointer; color: var(--muted); }
  .tab.active { color: var(--text); border-color: var(--accent); background: rgba(56,189,248,.12); font-weight: 600; }
  .mini-list { display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
  .mini-row {
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px;
  }
  .mono-pre { font-family: var(--mono); font-size: 11.5px; color: var(--muted); white-space: pre-wrap; word-break: break-word; line-height: 1.45; }
  .step-done { color: var(--green); text-decoration: line-through; opacity: .75; }
  .step-prog { color: var(--yellow); font-weight: 600; }
</style>
</head>
<body>
<div class="app">
  <!-- Top Bar -->
  <header class="topbar">
    <div style="display:flex;align-items:center;gap:10px;min-width:0">
      <div class="brand">
        <span id="statusDot" class="brand-dot"></span>
        <span>DanCoder</span>
        <span id="statusText" style="font-size:11.5px;color:var(--muted);font-weight:500">idle</span>
      </div>
      <div id="wsPill" class="ws-pill" title="Workspace Root">loading...</div>
    </div>
    <div class="controls">
      <select id="modelSelect" title="LLM Model"></select>
      <select id="effortSelect" title="Reasoning Effort">
        <option value="none">effort: none</option>
        <option value="low">effort: low</option>
        <option value="medium">effort: medium</option>
        <option value="high">effort: high</option>
      </select>
      <select id="modeSelect" title="Permission Mode">
        <option value="default">mode: default</option>
        <option value="auto-edit">mode: auto-edit</option>
        <option value="plan">mode: plan</option>
        <option value="bypass">mode: bypass</option>
      </select>
      <select id="sandboxSelect" title="Sandbox Backend">
        <option value="local">sandbox: local</option>
        <option value="os-sandbox">sandbox: os-sandbox</option>
        <option value="docker">sandbox: docker</option>
      </select>
      <button id="stopBtn" class="danger" style="display:none">Stop</button>
    </div>
  </header>

  <!-- Left Sidebar: Sessions & Quick Actions -->
  <aside class="sidebar">
    <div class="pane-head">
      <span>Sessions</span>
      <button id="newSessBtn" class="sm primary">+ New</button>
    </div>
    <div id="sessionsList" class="scroll"></div>
    <div class="quick-grid">
      <button class="sm" onclick="runQuick('/diff')">Git Diff</button>
      <button class="sm" onclick="runQuick('/repomap')">RepoMap</button>
      <button class="sm" onclick="runQuick('/compact')">Compact</button>
      <button class="sm" onclick="runQuick('/permissions')">Perms</button>
    </div>
  </aside>

  <!-- Center: Chat Stream + Composer -->
  <main class="main">
    <div id="stream" class="stream"></div>
    <div class="composer-wrap">
      <div class="composer">
        <div id="imgChips" class="img-chips"></div>
        <textarea id="promptInput" placeholder="输入任务、/命令、!shell 或 Ctrl+V 粘贴截图… (Enter 发送, Shift+Enter 换行)"></textarea>
        <div class="composer-bar">
          <span class="hint">支持 @文件 / @文件夹 · Ctrl+V 贴图 · 运行中直接发送可 Steer 步间转向</span>
          <div style="display:flex;gap:6px">
            <button id="sendBtn" class="primary">Send</button>
          </div>
        </div>
      </div>
    </div>
  </main>

  <!-- Right Sidebar: Harness Engineering Inspector -->
  <aside class="inspector">
    <div class="pane-head">
      <span>Harness Inspector</span>
      <button class="sm" onclick="refreshState()">Refresh</button>
    </div>
    <div class="scroll">
      <!-- Context & Cost Card -->
      <div class="card">
        <div class="card-title">
          <span>Context &amp; Prompt Cache</span>
          <span id="ctxPctLabel" style="font-family:var(--mono);color:var(--text)">0%</span>
        </div>
        <div class="bar-track">
          <div id="ctxBar" class="bar-fill" style="width:0%"></div>
          <div class="bar-mark" style="left:65%" title="65% Micro-Compaction"></div>
          <div id="compactMark" class="bar-mark" style="left:80%;background:var(--yellow)" title="Auto-Compaction Threshold"></div>
        </div>
        <div class="kv-grid">
          <div class="kv"><div class="kv-k">Est. Context</div><div id="kvContext" class="kv-v">0 / 64k</div></div>
          <div class="kv"><div class="kv-k">Cache Hit</div><div id="kvCache" class="kv-v" style="color:var(--green)">0%</div></div>
          <div class="kv"><div class="kv-k">Total Tokens</div><div id="kvTokens" class="kv-v">0</div></div>
          <div class="kv"><div class="kv-k">Est. Cost</div><div id="kvCost" class="kv-v" style="color:var(--accent)">$0.0000</div></div>
        </div>
      </div>

      <!-- Plan & Rewind Card -->
      <div class="card">
        <div class="card-title">
          <span>Plan &amp; Time Machine</span>
          <span id="cpCount" style="font-family:var(--mono)">0 cps</span>
        </div>
        <div id="planBox" class="mini-list" style="margin-bottom:8px"></div>
        <div id="checkpointsBox" class="mini-list"></div>
      </div>

      <!-- Ecosystem Tabs -->
      <div class="card">
        <div class="tabs">
          <div class="tab active" data-tab="plugins" onclick="switchTab('plugins')">Plugins</div>
          <div class="tab" data-tab="lsp" onclick="switchTab('lsp')">LSP/MCP</div>
          <div class="tab" data-tab="tasks" onclick="switchTab('tasks')">Tasks</div>
        </div>
        <div id="tabBody"></div>
      </div>
    </div>
  </aside>
</div>

<script>
const $ = (id) => document.getElementById(id);
let appState = null;
let activeTab = "plugins";
let pendingImages = [];
let activeAssistantEl = null;
let activeAssistantRaw = "";
let activeThinkingEl = null;
let activeThinkingRaw = "";
const toolEls = new Map();

function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function fmtK(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n || 0);
}

function renderMarkdown(md) {
  const fence = String.fromCharCode(96, 96, 96);
  const parts = String(md || "").split(new RegExp("(" + fence + "[a-zA-Z0-9_-]*\\n[\\s\\S]*?" + fence + ")", "g"));
  return parts.map((p) => {
    const m = new RegExp("^" + fence + "([a-zA-Z0-9_-]*)\\n([\\s\\S]*?)" + fence + "$").exec(p);
    if (m) return "<pre><code>" + esc(m[2]) + "</code></pre>";
    let html = esc(p);
    html = html.replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>");
    html = html.replace(new RegExp(String.fromCharCode(96) + "([^" + String.fromCharCode(96) + "]+)" + String.fromCharCode(96), "g"), "<code>$1</code>");
    html = html.replace(/\\n/g, "<br/>");
    return html;
  }).join("");
}

function renderDiffHtml(text) {
  return String(text || "").split(/\\r?\\n/).slice(0, 120).map((ln) => {
    if (ln.startsWith("diff --git ") || ln.startsWith("@@ ")) return '<span class="diff-hunk">' + esc(ln) + '</span>';
    if (ln.startsWith("+") && !ln.startsWith("+++")) return '<span class="diff-add">' + esc(ln) + '</span>';
    if (ln.startsWith("-") && !ln.startsWith("---")) return '<span class="diff-del">' + esc(ln) + '</span>';
    return esc(ln) + "\\n";
  }).join("");
}

function scrollBottom() {
  const el = $("stream");
  el.scrollTop = el.scrollHeight;
}

function appendUserMsg(text) {
  const div = document.createElement("div");
  div.className = "msg msg-user";
  div.innerHTML = '<div class="msg-user-label">You</div>' + esc(text);
  $("stream").appendChild(div);
  scrollBottom();
}

function appendNotice(text, isErr = false) {
  const div = document.createElement("div");
  div.className = "msg msg-notice" + (isErr ? " err" : "");
  if (String(text).includes("diff --git ") || String(text).includes("\\n@@ ")) {
    div.innerHTML = renderDiffHtml(text);
  } else {
    div.textContent = text;
  }
  $("stream").appendChild(div);
  scrollBottom();
}

function ensureAssistantBlock() {
  if (!activeAssistantEl) {
    activeAssistantRaw = "";
    activeAssistantEl = document.createElement("div");
    activeAssistantEl.className = "msg msg-assistant";
    $("stream").appendChild(activeAssistantEl);
  }
  return activeAssistantEl;
}

function ensureThinkingBlock() {
  if (!activeThinkingEl) {
    activeThinkingRaw = "";
    activeThinkingEl = document.createElement("details");
    activeThinkingEl.className = "msg thinking";
    activeThinkingEl.innerHTML = "<summary>Thinking...</summary><pre></pre>";
    $("stream").appendChild(activeThinkingEl);
  }
  return activeThinkingEl;
}

function flushActiveBlocks() {
  activeAssistantEl = null;
  activeAssistantRaw = "";
  activeThinkingEl = null;
  activeThinkingRaw = "";
}

function renderApprovalCard(req) {
  const card = document.createElement("div");
  card.className = "action-card";
  card.innerHTML = \`
    <div class="action-title">Permission Required · \${esc(req.riskLevel)}</div>
    <div style="font-family:var(--mono);font-size:12.5px">\${esc(req.summary)}</div>
    <div class="action-row">
      <button class="success" data-act="allow">Allow Once</button>
      <button class="primary" data-act="allow_session">Session ("\${esc(req.scopeRule)}")</button>
      <button class="warn" data-act="allow_always">Always Save</button>
      <button class="danger" data-act="deny">Deny</button>
      <input class="reason-input" placeholder="Optional deny reason for agent..." />
    </div>
  \`;
  const sendDec = async (decision) => {
    const reason = card.querySelector(".reason-input").value.trim();
    card.querySelectorAll("button,input").forEach((b) => (b.disabled = true));
    await fetch("/api/approval", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callId: req.callId, decision, reason: reason || undefined }),
    });
    card.style.opacity = "0.55";
  };
  card.querySelectorAll("button").forEach((btn) => {
    btn.onclick = () => sendDec(btn.dataset.act);
  });
  $("stream").appendChild(card);
  scrollBottom();
}

function renderQuestionCard(id, req) {
  const card = document.createElement("div");
  card.className = "action-card cyan";
  const selected = new Set();
  const optsHtml = (req.options || []).map((o, i) => \`
    <button class="opt-btn" data-idx="\${i}">
      <strong>\${i + 1}. \${esc(o.label)}</strong>
      \${o.description ? '<span style="font-size:11.5px;color:var(--muted)">' + esc(o.description) + '</span>' : ''}
    </button>
  \`).join("");
  card.innerHTML = \`
    <div class="action-title">Question\${req.multiSelect ? " (Multi-select)" : ""}: \${esc(req.question)}</div>
    <div style="display:flex;flex-direction:column;gap:6px">\${optsHtml}</div>
    <div class="action-row">
      <input class="reason-input" placeholder="Or type custom answer..." />
      <button class="primary" data-submit="1">Submit</button>
      <button class="danger" data-cancel="1">Cancel</button>
    </div>
  \`;
  const submit = async (cancelled = false) => {
    const labels = [...selected].map((i) => req.options[i]?.label).filter(Boolean);
    const customText = card.querySelector(".reason-input").value.trim();
    card.querySelectorAll("button,input").forEach((b) => (b.disabled = true));
    await fetch("/api/question", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, selected: labels, customText: customText || undefined, cancelled }),
    });
    card.style.opacity = "0.55";
  };
  card.querySelectorAll(".opt-btn").forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.idx);
      if (req.multiSelect) {
        if (selected.has(idx)) { selected.delete(idx); btn.classList.remove("selected"); }
        else { selected.add(idx); btn.classList.add("selected"); }
      } else {
        selected.clear();
        selected.add(idx);
        submit(false);
      }
    };
  });
  card.querySelector('[data-submit="1"]').onclick = () => submit(false);
  card.querySelector('[data-cancel="1"]').onclick = () => submit(true);
  $("stream").appendChild(card);
  scrollBottom();
}

function renderPlanApprovalCard(id, plan) {
  const card = document.createElement("div");
  card.className = "action-card purple";
  card.innerHTML = \`
    <div class="action-title">Plan Ready for Approval: \${esc(plan.goal)}</div>
    <div class="action-row">
      <button class="success" data-d="approve_auto_edit">Approve &amp; Execute (auto-edit)</button>
      <button class="warn" data-d="approve_default">Approve (default)</button>
      <button data-d="keep_planning">Keep Planning</button>
    </div>
  \`;
  card.querySelectorAll("button").forEach((btn) => {
    btn.onclick = async () => {
      card.querySelectorAll("button").forEach((b) => (b.disabled = true));
      await fetch("/api/plan-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, decision: btn.dataset.d }),
      });
      card.style.opacity = "0.55";
      refreshState();
    };
  });
  $("stream").appendChild(card);
  scrollBottom();
}

function renderState(s) {
  appState = s;
  $("wsPill").textContent = s.workspaceRoot;
  $("wsPill").title = s.workspaceRoot;
  $("effortSelect").value = s.reasoningEffort;
  $("modeSelect").value = s.permissionMode;
  $("sandboxSelect").value = s.sandboxMode;

  const sel = $("modelSelect");
  if (![...sel.options].some((o) => o.value === s.model)) {
    const opt = document.createElement("option");
    opt.value = s.model;
    opt.textContent = s.model;
    sel.appendChild(opt);
  }
  sel.value = s.model;

  const pct = Math.min(100, Math.round((s.contextTokens / Math.max(1, s.maxContextTokens)) * 100));
  $("ctxPctLabel").textContent = pct + "%";
  const bar = $("ctxBar");
  bar.style.width = pct + "%";
  bar.className = "bar-fill" + (pct >= 80 ? " crit" : pct >= 65 ? " warn" : "");
  $("compactMark").style.left = Math.round((s.compactThresholdRatio || 0.8) * 100) + "%";

  $("kvContext").textContent = fmtK(s.contextTokens) + " / " + fmtK(s.maxContextTokens);
  $("kvCache").textContent = s.cacheHitRate + "%";
  $("kvTokens").textContent = fmtK(s.usage.totalTokens);
  $("kvCost").textContent = "$" + Number(s.estimatedCostUsd || 0).toFixed(4);

  // Sessions list
  const sList = $("sessionsList");
  sList.innerHTML = (s.sessions || []).length === 0
    ? '<div class="hint" style="padding:8px">No saved sessions yet.</div>'
    : s.sessions.map((item) => \`
        <div class="sess-item \${item.sessionId === s.sessionId ? "active" : ""}" onclick="resumeSession('\${esc(item.sessionId)}')">
          <div class="sess-title">\${esc(item.preview)}</div>
          <div class="sess-meta">\${item.messageCount} msgs · \${new Date(item.createdAt).toLocaleTimeString()}</div>
        </div>
      \`).join("");

  // Plan & Checkpoints
  const pBox = $("planBox");
  if (s.plan && s.plan.steps && s.plan.steps.length > 0) {
    pBox.innerHTML = '<div style="font-size:12px;font-weight:600;margin-bottom:4px">' + esc(s.plan.goal) + '</div>' +
      s.plan.steps.map((st, idx) => {
        const cls = st.status === "done" ? "step-done" : st.status === "in_progress" ? "step-prog" : "";
        const mark = st.status === "done" ? "[x]" : st.status === "in_progress" ? "[>]" : "[ ]";
        return '<div class="' + cls + '">' + mark + " " + (idx + 1) + ". " + esc(st.title) + "</div>";
      }).join("");
  } else {
    pBox.innerHTML = '<div class="hint">No active plan (use /plan)</div>';
  }

  $("cpCount").textContent = (s.checkpoints || []).length + " cps";
  $("checkpointsBox").innerHTML = (s.checkpoints || []).slice(-6).reverse().map((cp) => \`
    <div class="mini-row">
      <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="\${esc(cp.promptPreview)}">
        T\${cp.turnIndex}: \${esc(cp.promptPreview)}
      </div>
      <button class="sm warn" onclick="runQuick('/rewind \${esc(cp.id)}')">Rewind</button>
    </div>
  \`).join("");

  renderEcoTab();
}

function switchTab(t) {
  activeTab = t;
  document.querySelectorAll(".tab").forEach((el) => el.classList.toggle("active", el.dataset.tab === t));
  renderEcoTab();
}

function renderEcoTab() {
  if (!appState) return;
  const box = $("tabBody");
  if (activeTab === "plugins") {
    box.innerHTML = \`
      <div style="display:flex;gap:6px;margin-bottom:8px">
        <button class="sm primary" onclick="runQuick('/plugins reload')">Reload All</button>
        <button class="sm" onclick="scaffoldPluginPrompt()">+ Scaffold</button>
      </div>
      <div class="mono-pre">\${esc(appState.pluginsSummary)}</div>
    \`;
  } else if (activeTab === "lsp") {
    box.innerHTML = \`
      <div class="mono-pre" style="margin-bottom:8px">\${esc(appState.lspSummary)}</div>
      <div class="mono-pre">\${esc(appState.mcpSummary)}</div>
    \`;
  } else {
    box.innerHTML = \`
      <div class="mono-pre" style="margin-bottom:8px">\${esc(appState.tasksSummary)}</div>
      <div class="mono-pre">\${esc(appState.subagentsSummary)}</div>
    \`;
  }
}

async function refreshState() {
  const res = await fetch("/api/state");
  const data = await res.json();
  renderState(data);
}

async function loadModels() {
  try {
    const res = await fetch("/api/models");
    const data = await res.json();
    const sel = $("modelSelect");
    const cur = appState?.model || sel.value;
    sel.innerHTML = "";
    const models = data.models && data.models.length > 0 ? data.models : [cur];
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      sel.appendChild(opt);
    }
    if (cur) sel.value = cur;
  } catch {}
}

async function runQuick(command) {
  const res = await fetch("/api/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command }),
  });
  const data = await res.json();
  if (data.output) appendNotice(data.output);
  if (data.state) renderState(data.state);
}

async function resumeSession(id) {
  const res = await fetch("/api/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command: "/resume " + id }),
  });
  const data = await res.json();
  $("stream").innerHTML = "";
  flushActiveBlocks();
  appendNotice("Resumed session " + id);
  if (data.state) {
    for (const m of data.state.recentMessages || []) {
      if (m.role === "user") appendUserMsg(m.content);
      else {
        const div = document.createElement("div");
        div.className = "msg msg-assistant";
        div.innerHTML = renderMarkdown(m.content);
        $("stream").appendChild(div);
      }
    }
    renderState(data.state);
  }
}

function scaffoldPluginPrompt() {
  const name = window.prompt("New plugin name (e.g. sql-guard):");
  if (!name) return;
  runQuick("/plugins scaffold " + name.trim());
}

async function sendPrompt() {
  const input = $("promptInput");
  const text = input.value.trim();
  if (!text && pendingImages.length === 0) return;
  input.value = "";
  const imgs = [...pendingImages];
  pendingImages = [];
  renderImgChips();
  appendUserMsg(text + (imgs.length ? "\\n[" + imgs.length + " attached image(s)]" : ""));
  await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: text || "Describe the attached image(s).", images: imgs }),
  });
}

function renderImgChips() {
  $("imgChips").innerHTML = pendingImages.map((img, i) => \`
    <span class="img-chip">
      <span>\${esc(img.path)}</span>
      <span style="cursor:pointer;color:var(--red)" onclick="pendingImages.splice(\${i},1);renderImgChips()">x</span>
    </span>
  \`).join("");
}

// SSE subscription
const es = new EventSource("/api/events");
es.onmessage = (e) => {
  const ev = JSON.parse(e.data);
  switch (ev.type) {
    case "thinking_delta": {
      const box = ensureThinkingBlock();
      activeThinkingRaw += ev.delta;
      box.querySelector("pre").textContent = activeThinkingRaw;
      scrollBottom();
      break;
    }
    case "text_delta": {
      const box = ensureAssistantBlock();
      activeAssistantRaw += ev.delta;
      box.innerHTML = renderMarkdown(activeAssistantRaw);
      scrollBottom();
      break;
    }
    case "tool_start": {
      flushActiveBlocks();
      const card = document.createElement("div");
      card.className = "msg tool-card";
      card.innerHTML = \`
        <div class="tool-head">
          <span><strong>\${esc(ev.toolName)}</strong> <span style="color:var(--muted)">\${esc(JSON.stringify(ev.args).slice(0, 100))}</span></span>
          <span class="tool-badge run">running</span>
        </div>
        <div class="tool-body" style="display:none"></div>
      \`;
      card.querySelector(".tool-head").onclick = () => {
        const b = card.querySelector(".tool-body");
        b.style.display = b.style.display === "none" ? "block" : "none";
      };
      toolEls.set(ev.callId, card);
      $("stream").appendChild(card);
      scrollBottom();
      break;
    }
    case "tool_output_delta": {
      const card = toolEls.get(ev.callId);
      if (card) {
        const b = card.querySelector(".tool-body");
        b.style.display = "block";
        b.textContent += ev.chunk;
        scrollBottom();
      }
      break;
    }
    case "tool_end": {
      const card = toolEls.get(ev.callId);
      if (card) {
        const badge = card.querySelector(".tool-badge");
        badge.className = "tool-badge " + (ev.isError ? "err" : "ok");
        badge.textContent = (ev.isError ? "ERR " : "OK ") + ev.durationMs + "ms";
        const b = card.querySelector(".tool-body");
        if (ev.diff) {
          b.style.display = "block";
          b.innerHTML = renderDiffHtml(ev.summary + "\\n" + ev.diff);
        } else {
          b.textContent = ev.summary;
        }
      }
      refreshState();
      break;
    }
    case "ask_approval":
      renderApprovalCard(ev.request);
      break;
    case "ask_user_question":
      renderQuestionCard(ev.id, ev.request);
      break;
    case "ask_plan_approval":
      renderPlanApprovalCard(ev.id, ev.plan);
      break;
    case "status_update": {
      const dot = $("statusDot");
      const busy = ev.state !== "idle";
      dot.className = "brand-dot" + (ev.state === "waiting_approval" ? " wait" : busy ? " busy" : "");
      $("statusText").textContent = ev.state + (ev.step > 0 ? " · step " + ev.step : "");
      $("stopBtn").style.display = busy ? "inline-block" : "none";
      if (appState) {
        appState.contextTokens = ev.contextTokens;
        appState.maxContextTokens = ev.maxContextTokens;
        appState.usage = ev.usage;
        renderState(appState);
      }
      break;
    }
    case "system_notice":
      appendNotice(ev.message, ev.level === "error");
      break;
    case "error":
      appendNotice("Error: " + ev.message, true);
      break;
    case "turn_end":
      flushActiveBlocks();
      refreshState();
      break;
  }
};

// Event bindings
$("sendBtn").onclick = sendPrompt;
$("stopBtn").onclick = () => fetch("/api/interrupt", { method: "POST" });
$("newSessBtn").onclick = async () => {
  await runQuick("/clear");
  $("stream").innerHTML = "";
  flushActiveBlocks();
  appendNotice("Started a fresh session.");
};
$("modelSelect").onchange = (e) => runQuick("/model " + e.target.value);
$("effortSelect").onchange = (e) => runQuick("/effort " + e.target.value);
$("modeSelect").onchange = (e) => runQuick("/mode " + e.target.value);
$("sandboxSelect").onchange = (e) => runQuick("/sandbox " + e.target.value);

$("promptInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendPrompt();
  }
});
$("promptInput").addEventListener("paste", (e) => {
  const items = e.clipboardData?.items || [];
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (!file) continue;
      const reader = new FileReader();
      reader.onload = () => {
        pendingImages.push({ path: "clipboard-" + Date.now() + ".png", mimeType: file.type, dataUrl: String(reader.result) });
        renderImgChips();
      };
      reader.readAsDataURL(file);
    }
  }
});

// Boot
refreshState().then(() => {
  loadModels();
  if (appState && appState.recentMessages && appState.recentMessages.length > 0) {
    appendNotice("Loaded session " + appState.sessionId);
    for (const m of appState.recentMessages) {
      if (m.role === "user") appendUserMsg(m.content);
      else {
        const div = document.createElement("div");
        div.className = "msg msg-assistant";
        div.innerHTML = renderMarkdown(m.content);
        $("stream").appendChild(div);
      }
    }
  } else {
    appendNotice("DanCoder Desktop ready. Type a task below, switch modes in the top bar, or inspect live Context/Cache/Plugins on the right.");
  }
});
</script>
</body>
</html>`;
}
