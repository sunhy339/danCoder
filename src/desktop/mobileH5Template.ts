import { renderMobileRuntimeScript } from "./mobileRuntimeScript.js";
export function renderMobileH5Html(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover" />
  <title>DanCoder Mobile</title>
  <style>
    :root {
      --bg: #fafafa;
      --surface: #f4f4f5;
      --card: #ffffff;
      --border: #e4e4e7;
      --text: #18181b;
      --muted: #71717a;
      --blue: #2563eb;
      --emerald: #10b981;
      --amber: #d97706;
      --rose: #e11d48;
      --bubble: #f4f4f5;
      --primary-bg: #18181b;
      --primary-fg: #ffffff;
      --code-bg: #f4f4f5;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #09090b;
        --surface: #141416;
        --card: #18181b;
        --border: #27272a;
        --text: #f4f4f5;
        --muted: #a1a1aa;
        --bubble: #27272a;
        --primary-bg: #f4f4f5;
        --primary-fg: #09090b;
        --code-bg: #18181b;
      }
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body { margin: 0; padding: 0; height: 100%; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif; -webkit-font-smoothing: antialiased; }
    body { height: 100dvh; overflow: hidden; }
    .screen { display: none; flex-direction: column; height: 100dvh; width: 100%; background: var(--bg); }
    .screen.active { display: flex; }
    .scroll { flex: 1; overflow-y: auto; -webkit-overflow-scrolling: touch; }

    /* Home Screen */
    .home-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: calc(12px + env(safe-area-inset-top)) 16px 10px;
    }
    .brand { display: flex; align-items: center; gap: 8px; font-size: 19px; font-weight: 700; letter-spacing: -0.02em; }
    .brand-mark { width: 28px; height: 28px; border-radius: 9px; background: var(--primary-bg); color: var(--primary-fg); display: inline-flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 800; }
    .circle-btn {
      width: 38px; height: 38px; border-radius: 999px; border: 1px solid var(--border);
      background: var(--card); color: var(--text); display: inline-flex; align-items: center; justify-content: center;
      font-size: 16px; cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.04);
    }
    .home-body { padding: 4px 16px 20px; }
    .device-card {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 14px 16px; border-radius: 18px; border: 1px solid var(--border); background: var(--card);
      box-shadow: 0 1px 6px rgba(0,0,0,.03); margin-bottom: 14px; cursor: pointer;
    }
    .device-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .device-ico { width: 38px; height: 38px; border-radius: 12px; background: var(--surface); display: flex; align-items: center; justify-content: center; font-size: 18px; flex-shrink: 0; }
    .device-name { font-size: 15px; font-weight: 600; }
    .device-sub { display: flex; align-items: center; gap: 6px; margin-top: 2px; font-size: 12.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dot { width: 7px; height: 7px; border-radius: 999px; background: var(--emerald); flex-shrink: 0; }
    .dot.busy { background: var(--blue); animation: pulse 1.1s infinite; }
    .dot.warn { background: var(--amber); }
    @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: .3; } }

    .filter-row { display: flex; gap: 8px; margin-bottom: 16px; }
    .filter-pill {
      padding: 6px 14px; border-radius: 10px; border: none; background: transparent;
      color: var(--muted); font-size: 13.5px; font-weight: 500; cursor: pointer;
    }
    .filter-pill.active { background: var(--surface); color: var(--text); font-weight: 600; }
    .filter-pill .cnt { margin-left: 4px; color: var(--amber); font-weight: 700; }

    .sec-title { font-size: 12.5px; color: var(--muted); font-weight: 500; margin: 14px 2px 8px; }
    .list-row {
      display: flex; align-items: flex-start; justify-content: space-between; gap: 10px;
      padding: 11px 4px; border-radius: 12px; cursor: pointer;
    }
    .list-row:active { background: var(--surface); }
    .row-left { display: flex; align-items: flex-start; gap: 10px; min-width: 0; flex: 1; }
    .row-ico { margin-top: 3px; width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; font-size: 14px; }
    .row-title { font-size: 15px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row-sub { margin-top: 2px; font-size: 12.5px; color: var(--muted); }
    .row-sub.warn { color: var(--amber); font-weight: 500; }
    .row-time { font-size: 12px; color: var(--muted); flex-shrink: 0; padding-top: 2px; }

    .proj-row {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 11px 4px; border-radius: 12px; cursor: pointer;
    }
    .proj-row:active { background: var(--surface); }
    .proj-left { display: flex; align-items: center; gap: 10px; min-width: 0; font-size: 15px; font-weight: 500; }
    .proj-right { display: flex; align-items: center; gap: 10px; color: var(--muted); font-size: 12.5px; flex-shrink: 0; }
    .proj-new { width: 30px; height: 30px; border-radius: 8px; border: none; background: transparent; color: var(--text); font-size: 15px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }

    .search-box {
      display: none; margin: 0 16px 10px; padding: 8px 12px; border-radius: 12px;
      border: 1px solid var(--border); background: var(--surface);
    }
    .search-box.show { display: block; }
    .search-box input { width: 100%; border: none; background: transparent; color: var(--text); font-size: 14px; outline: none; }

    /* Chat Screen */
    .chat-head {
      flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: calc(10px + env(safe-area-inset-top)) 14px 10px;
      background: var(--bg); border-bottom: 1px solid var(--border);
    }
    .chat-title-wrap { min-width: 0; flex: 1; text-align: center; }
    .chat-title { font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chat-sub { font-size: 11.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 1px; }

    #stream { flex: 1; overflow-y: auto; overflow-anchor: none; padding: 14px 16px 20px; display: flex; flex-direction: column; gap: 12px; }
    .msg { max-width: 94%; font-size: 15px; line-height: 1.65; word-break: break-word; }
    .msg.user { align-self: flex-end; background: var(--bubble); color: var(--text); padding: 10px 14px; border-radius: 18px 18px 6px 18px; white-space: pre-wrap; }
    .msg.assistant { align-self: flex-start; width: 100%; color: var(--text); }
    .msg.assistant p { margin: 0 0 8px; }
    .msg.assistant p:last-child { margin-bottom: 0; }
    .msg.assistant pre { margin: 8px 0; padding: 10px 12px; border-radius: 10px; background: var(--code-bg); border: 1px solid var(--border); overflow-x: auto; font-family: ui-monospace, monospace; font-size: 12px; line-height: 1.5; }
    .msg.assistant code { font-family: ui-monospace, monospace; font-size: 13px; background: var(--code-bg); padding: 1px 5px; border-radius: 5px; }
    .msg.assistant pre code { background: none; padding: 0; }
    .msg.notice { align-self: center; background: transparent; color: var(--muted); font-size: 12px; padding: 2px 6px; border: none; }
    .msg.error { align-self: flex-start; max-width: 100%; background: transparent; color: var(--rose); border: none; padding: 2px 0; font-size: 13px; line-height: 1.55; }
    .err-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .err-btn { background: transparent; border: none; padding: 2px 6px; border-radius: 6px; font-size: 12px; color: var(--muted); cursor: pointer; }
    .err-btn:active { background: var(--surface-2); color: var(--text); }
    .err-raw { margin-top: 6px; padding: 8px 10px; border-radius: 8px; background: var(--surface); border: 1px solid var(--border); color: var(--muted); font-family: ui-monospace, monospace; font-size: 11px; white-space: pre-wrap; word-break: break-all; display: none; }
    .err-raw.show { display: block; }
    .mention-chip { display: inline-flex; align-items: center; padding: 1px 6px; margin: 0 2px; border-radius: 5px; background: #eaf3ff; color: #1456a8; font-size: 13px; font-weight: 500; }
    .msg-time { font-size: 11px; color: var(--muted); margin-top: 3px; opacity: .8; font-variant-numeric: tabular-nums; }
    .msg-time.user { align-self: flex-end; padding-right: 4px; }
    .msg-time.assistant { align-self: flex-start; }

    .fold-item { align-self: stretch; font-size: 13px; color: var(--muted); }
    .fold-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; cursor: pointer; }
    .fold-title { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .fold-body { display: none; margin: 4px 0 4px 8px; padding: 8px 10px; border-left: 2px solid var(--border); font-family: ui-monospace, monospace; font-size: 12px; color: var(--muted); white-space: pre-wrap; max-height: 180px; overflow: auto; }
    .fold-item.open .fold-body { display: block; }
    .tag { font-size: 11px; padding: 2px 7px; border-radius: 999px; flex-shrink: 0; }
    .tag.running { background: rgba(37,99,235,.12); color: var(--blue); }
    .tag.ok { background: rgba(16,185,129,.12); color: var(--emerald); }
    .tag.error { background: rgba(225,29,72,.12); color: var(--rose); }

    /* Pending Decision Banner */
    .pending-bar {
      display: none; margin: 0 14px 8px; padding: 12px 14px; border-radius: 14px;
      border: 1px solid var(--border); background: var(--card); box-shadow: 0 2px 12px rgba(0,0,0,.06);
      align-items: center; justify-content: space-between; gap: 10px; cursor: pointer;
    }
    .pending-bar.show { display: flex; }
    .pending-left { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 500; min-width: 0; }

    /* Bottom Composer */
    .foot { position: relative; flex-shrink: 0; padding: 8px 14px calc(12px + env(safe-area-inset-bottom)); background: var(--bg); }
    .suggest-pop {
      display: none;
      position: absolute;
      left: 14px;
      right: 14px;
      bottom: calc(100% + 4px);
      max-height: 240px;
      overflow-y: auto;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.14);
      padding: 6px;
      z-index: 40;
    }
    .suggest-pop.show { display: block; }
    .suggest-sec {
      padding: 4px 8px 2px;
      font-size: 11px;
      font-weight: 600;
      color: var(--muted);
    }
    .suggest-item {
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 2px;
      border: none;
      background: transparent;
      text-align: left;
      padding: 7px 9px;
      border-radius: 10px;
      color: var(--text);
      cursor: pointer;
    }
    .suggest-item:active, .suggest-item:hover { background: rgba(128, 128, 128, 0.08); }
    .suggest-top { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .suggest-tag { font-size: 10px; font-weight: 600; padding: 1px 5px; border-radius: 5px; background: rgba(128, 128, 128, 0.1); color: var(--muted); font-family: inherit; }
    .suggest-tag.skill { color: #7c3aed; background: rgba(124, 58, 237, 0.12); }
    .suggest-tag.mcp { color: #059669; background: rgba(5, 150, 105, 0.12); }
    .suggest-desc { font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .composer {
      display: flex; align-items: flex-end; gap: 8px;
      background: var(--card); border: 1px solid var(--border); border-radius: 22px;
      padding: 7px 8px 7px 16px; box-shadow: 0 2px 14px rgba(0,0,0,.05);
    }
    .composer:focus-within { border-color: var(--blue); }
    .composer textarea {
      flex: 1; resize: none; min-height: 28px; max-height: 120px; border: none; background: transparent;
      color: var(--text); padding: 5px 0; font-size: 15px; line-height: 1.4; font-family: inherit; outline: none;
    }
    .act-btn {
      width: 36px; height: 36px; border-radius: 12px; border: none; font-size: 16px; font-weight: 700;
      display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0;
    }
    .send-btn { background: var(--primary-bg); color: var(--primary-fg); }
    .stop-btn { background: var(--rose); color: #fff; display: none; }
    .stop-btn.show { display: inline-flex; }

    /* Decision / Question Full-Screen Sheet */
    .sheet-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: calc(12px + env(safe-area-inset-top)) 16px 12px;
    }
    .sheet-bar { height: 3px; background: var(--blue); margin: 0 16px 16px; border-radius: 999px; }
    .sheet-body { flex: 1; overflow-y: auto; padding: 0 18px 20px; }
    .sheet-meta { font-size: 12.5px; color: var(--muted); margin-bottom: 8px; }
    .sheet-q { font-size: 20px; font-weight: 600; line-height: 1.4; margin: 0 0 6px; }
    .sheet-hint { font-size: 13px; color: var(--muted); margin-bottom: 18px; }
    .opt-card {
      display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px;
      border-radius: 16px; border: 1px solid var(--border); background: var(--card);
      margin-bottom: 10px; cursor: pointer; font-size: 15px; line-height: 1.5;
    }
    .opt-card.selected { border-color: var(--blue); background: rgba(37,99,235,.06); }
    .opt-box {
      width: 20px; height: 20px; border-radius: 6px; border: 1.5px solid var(--muted);
      margin-top: 2px; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center;
      font-size: 12px; color: #fff;
    }
    .opt-card.selected .opt-box { background: var(--blue); border-color: var(--blue); }
    .sheet-foot { padding: 10px 18px calc(14px + env(safe-area-inset-bottom)); }
    .submit-btn {
      width: 100%; height: 48px; border-radius: 14px; border: none;
      background: var(--primary-bg); color: var(--primary-fg); font-size: 15.5px; font-weight: 600; cursor: pointer;
    }
    .submit-btn:disabled { background: var(--surface); color: var(--muted); }
    .cancel-link { display: block; width: 100%; margin-top: 10px; padding: 8px; border: none; background: transparent; color: var(--muted); font-size: 14px; cursor: pointer; }

    /* New Task Screen */
    .new-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: calc(12px + env(safe-area-inset-top)) 16px 12px;
    }
    .new-body { flex: 1; padding: 8px 16px; }
    .ws-picker {
      display: flex; align-items: center; justify-content: space-between;
      padding: 13px 16px; border-radius: 14px; background: var(--surface);
      font-size: 14.5px; font-weight: 500; cursor: pointer;
    }
    .ws-list { margin-top: 10px; display: none; flex-direction: column; gap: 6px; }
    .ws-list.show { display: flex; }
    .ws-opt { padding: 11px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--card); font-size: 14px; cursor: pointer; }
    .ws-opt.active { border-color: var(--blue); color: var(--blue); font-weight: 600; }

    /* Live Plan Progress Card */
    .plan-card {
      display: none; flex-shrink: 0; margin: 8px 14px 0; padding: 10px 12px;
      border-radius: 14px; border: 1px solid var(--border); background: var(--surface); font-size: 12.5px;
    }
    .plan-card.show { display: block; }
    .plan-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; font-weight: 600; color: var(--text); }
    .plan-steps { display: none; margin-top: 8px; padding-top: 6px; border-top: 1px solid var(--border); flex-direction: column; gap: 5px; max-height: 150px; overflow-y: auto; }
    .plan-card.open .plan-steps { display: flex; }
    .plan-step { display: flex; align-items: flex-start; gap: 6px; line-height: 1.4; color: var(--text); }
    .plan-step.done { color: var(--muted); text-decoration: line-through; }
    .plan-step.in_progress { color: var(--blue); font-weight: 500; }
    .plan-step.failed { color: var(--rose); }

    /* Chat Quick Control Bar */
    .ctrl-bar {
      display: flex; align-items: center; gap: 6px; overflow-x: auto; padding: 0 2px 8px;
      scrollbar-width: none; -webkit-overflow-scrolling: touch;
    }
    .ctrl-bar::-webkit-scrollbar { display: none; }
    .ctrl-pill {
      flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px;
      padding: 5px 10px; border-radius: 999px; border: 1px solid var(--border);
      background: var(--surface); color: var(--muted); font-size: 12px; font-weight: 500; cursor: pointer;
    }
    .ctrl-pill.active {
      border-color: var(--blue); background: rgba(37,99,235,.1); color: var(--blue); font-weight: 600;
    }
    .ctrl-pill.mode-plan { border-color: #9333ea; color: #9333ea; background: rgba(147,51,234,.08); }
    .ctrl-pill.mode-auto { border-color: var(--emerald); color: var(--emerald); background: rgba(16,185,129,.08); }

    /* Tool diff & duration meta */
    .fold-meta { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }
    .diff-add { color: var(--emerald); font-size: 11px; font-family: ui-monospace, monospace; }
    .diff-del { color: var(--rose); font-size: 11px; font-family: ui-monospace, monospace; }
    .dur-txt { color: var(--muted); font-size: 11px; }

    /* Bottom Picker Sheet */
    .picker-backdrop {
      display: none; position: fixed; inset: 0; z-index: 50;
      background: rgba(0,0,0,.42); align-items: flex-end; justify-content: center;
    }
    .picker-backdrop.show { display: flex; }
    .picker-sheet {
      width: 100%; max-width: 520px; max-height: 70dvh; display: flex; flex-direction: column;
      background: var(--card); border-radius: 20px 20px 0 0; border-top: 1px solid var(--border);
      padding: 14px 16px calc(16px + env(safe-area-inset-bottom));
    }
    .picker-title { font-size: 15px; font-weight: 600; margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between; }
    .picker-list { overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
    .picker-item {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface);
      color: var(--text); font-size: 14px; cursor: pointer; text-align: left;
    }
    .picker-item.active { border-color: var(--blue); background: rgba(37,99,235,.08); color: var(--blue); font-weight: 600; }
    .picker-desc { font-size: 11.5px; color: var(--muted); font-weight: 400; }
  </style>
</head>
<body>
  <!-- Screen 1: Home Hub -->
  <section id="homeScreen" class="screen active">
    <div class="home-head">
      <div class="brand"><span class="brand-mark">DC</span><span>DanCoder</span></div>
      <div style="display:flex;gap:8px;">
        <button id="toggleSearchBtn" class="circle-btn" title="搜索">⌕</button>
        <button id="openNewBtn" class="circle-btn" title="新任务">✎</button>
      </div>
    </div>
    <div id="searchBox" class="search-box">
      <input id="searchInput" placeholder="搜索会话或项目..." />
    </div>
    <div class="scroll home-body">
      <div id="deviceCard" class="device-card">
        <div class="device-left">
          <div class="device-ico">💻</div>
          <div style="min-width:0;">
            <div class="device-name">这台电脑</div>
            <div class="device-sub"><span id="homeDot" class="dot"></span><span id="homeDeviceSub">连接中...</span></div>
          </div>
        </div>
        <span style="color:var(--muted);">›</span>
      </div>

      <div class="filter-row">
        <button id="filterAll" class="filter-pill active">全部</button>
        <button id="filterPending" class="filter-pill">等你决定<span id="pendingCnt" class="cnt"></span></button>
      </div>

      <div class="sec-title">最近</div>
      <div id="recentList"></div>

      <div class="sec-title">项目</div>
      <div id="projectList"></div>
    </div>
    <div class="foot">
      <div class="composer">
        <textarea id="homePrompt" rows="1" placeholder="想让电脑做什么..."></textarea>
        <button id="homeSendBtn" class="act-btn send-btn" title="发送">↑</button>
      </div>
    </div>
  </section>

  <!-- Screen 2: Chat View -->
  <section id="chatScreen" class="screen">
    <div class="chat-head">
      <button id="backHomeBtn" class="circle-btn" title="返回">‹</button>
      <div class="chat-title-wrap">
        <div id="chatTitle" class="chat-title">当前对话</div>
        <div id="chatSub" class="chat-sub">DanCoder</div>
      </div>
      <button id="chatNewBtn" class="circle-btn" title="新建对话">+</button>
    </div>
    <div id="planCard" class="plan-card">
      <div id="planHead" class="plan-head">
        <span id="planTitle">任务计划</span>
        <span id="planCount" style="color:var(--muted);font-weight:500;">0/0 ⌄</span>
      </div>
      <div id="planSteps" class="plan-steps"></div>
    </div>
    <main id="stream"></main>
    <div id="pendingBar" class="pending-bar">
      <div class="pending-left"><span class="dot warn"></span><span id="pendingBarText">有 1 个待处理项</span></div>
      <span style="color:var(--muted);">›</span>
    </div>
    <div class="foot">
      <div id="suggestPop" class="suggest-pop"></div>
      <div id="ctrlBar" class="ctrl-bar">
        <button id="modelPill" class="ctrl-pill" title="切换模型">🤖 <span id="modelPillTxt">模型</span></button>
        <button id="effortPill" class="ctrl-pill" title="切换推理强度">⚡ <span id="effortPillTxt">medium</span></button>
        <button id="modePill" class="ctrl-pill" title="切换权限模式">🛡 <span id="modePillTxt">default</span></button>
        <button id="teamPill" class="ctrl-pill" title="Agent Team 协同模式">👥 Team</button>
      </div>
      <div class="composer">
        <textarea id="prompt" rows="1" placeholder="继续对话或发送指令..."></textarea>
        <button id="stopBtn" class="act-btn stop-btn" title="停止">■</button>
        <button id="sendBtn" class="act-btn send-btn" title="发送">↑</button>
      </div>
    </div>
  </section>

  <!-- Screen 3: Decision / Question Sheet -->
  <section id="decisionScreen" class="screen">
    <div class="sheet-head">
      <button id="closeDecisionBtn" class="circle-btn" style="border:none;box-shadow:none;">⌄</button>
      <div id="decisionHeader" style="font-size:15.5px;font-weight:600;">回答提问</div>
      <span style="width:38px;"></span>
    </div>
    <div class="sheet-bar"></div>
    <div class="sheet-body">
      <div id="decisionMeta" class="sheet-meta">待确认</div>
      <h2 id="decisionTitle" class="sheet-q"></h2>
      <div id="decisionHint" class="sheet-hint"></div>
      <div id="decisionOptions"></div>
    </div>
    <div class="sheet-foot">
      <button id="decisionSubmitBtn" class="submit-btn">提交</button>
      <button id="decisionCancelBtn" class="cancel-link">稍后处理</button>
    </div>
  </section>

  <!-- Screen 4: New Task Screen -->
  <section id="newScreen" class="screen">
    <div class="new-head">
      <button id="cancelNewBtn" style="border:none;background:transparent;color:var(--text);font-size:15px;cursor:pointer;">取消</button>
      <div style="font-size:16px;font-weight:600;">新任务</div>
      <span style="width:36px;"></span>
    </div>
    <div class="new-body">
      <div id="wsPicker" class="ws-picker">
        <span id="wsPickerLabel">📁 加载中...</span>
        <span style="color:var(--muted);">›</span>
      </div>
      <div id="wsPickerList" class="ws-list"></div>
    </div>
    <div class="foot">
      <div class="composer">
        <textarea id="newPrompt" rows="1" placeholder="说说你想做什么..."></textarea>
        <button id="newSendBtn" class="act-btn send-btn" title="发送">↑</button>
      </div>
    </div>
  </section>

  <!-- Bottom Picker Sheet (Model / Effort / Mode) -->
  <div id="pickerBackdrop" class="picker-backdrop">
    <div class="picker-sheet" onclick="event.stopPropagation()">
      <div class="picker-title">
        <span id="pickerTitle">选择</span>
        <button id="pickerCloseBtn" style="border:none;background:transparent;color:var(--muted);font-size:18px;cursor:pointer;">✕</button>
      </div>
      <div id="pickerList" class="picker-list"></div>
    </div>
  </div>

  <script>
    const params = new URLSearchParams(location.search); const token = params.get("token") || "";
    if (params.has("token") && typeof history !== "undefined" && history.replaceState) { params.delete("token"); history.replaceState(null, "", location.pathname + (params.toString() ? "?" + params.toString() : "") + location.hash); }
    const withToken = (url) => token ? url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token) : url;

    const screens = {
      home: document.getElementById("homeScreen"),
      chat: document.getElementById("chatScreen"),
      decision: document.getElementById("decisionScreen"),
      newTask: document.getElementById("newScreen"),
    };
    const showScreen = (name) => {
      Object.entries(screens).forEach(([k, el]) => el.classList.toggle("active", k === name));
    };

    const streamEl = document.getElementById("stream");
    const homeDotEl = document.getElementById("homeDot");
    const homeDeviceSubEl = document.getElementById("homeDeviceSub");
    const recentListEl = document.getElementById("recentList");
    const projectListEl = document.getElementById("projectList");
    const pendingCntEl = document.getElementById("pendingCnt");
    const chatTitleEl = document.getElementById("chatTitle");
    const chatSubEl = document.getElementById("chatSub");
    const pendingBarEl = document.getElementById("pendingBar");
    const pendingBarTextEl = document.getElementById("pendingBarText");
    const promptEl = document.getElementById("prompt");
    const sendBtn = document.getElementById("sendBtn");
    const stopBtn = document.getElementById("stopBtn");
    const homePromptEl = document.getElementById("homePrompt");
    const newPromptEl = document.getElementById("newPrompt");
    const wsPickerLabelEl = document.getElementById("wsPickerLabel");
    const wsPickerListEl = document.getElementById("wsPickerList");
    const planCardEl = document.getElementById("planCard");
    const planTitleEl = document.getElementById("planTitle");
    const planCountEl = document.getElementById("planCount");
    const planStepsEl = document.getElementById("planSteps");
    const modelPillTxtEl = document.getElementById("modelPillTxt");
    const effortPillTxtEl = document.getElementById("effortPillTxt");
    const modePillEl = document.getElementById("modePill");
    const modePillTxtEl = document.getElementById("modePillTxt");
    const teamPillEl = document.getElementById("teamPill");
    const pickerBackdropEl = document.getElementById("pickerBackdrop");
    const pickerTitleEl = document.getElementById("pickerTitle");
    const pickerListEl = document.getElementById("pickerList");

    let appState = null;
    let workspaces = [];
    let filterMode = "all";
    let searchQuery = "";
    let pendingDecision = null;
    let selectedOptions = new Set();
    let activeAssistantEl = null;
    let activeAssistantRaw = "";
    let activeThinkingEl = null;
    let agentTeamEnabled = false;
    try { agentTeamEnabled = localStorage.getItem("dancoder_mobile_team") === "1"; } catch {}
    const toolEls = new Map();

    function syncTeamPill() {
      teamPillEl.classList.toggle("active", agentTeamEnabled);
    }
    syncTeamPill();

    function syncControlPills(st) {
      if (!st) return;
      const m = st.model || "模型";
      modelPillTxtEl.textContent = m.length > 20 ? m.slice(0, 19) + "…" : m;
      effortPillTxtEl.textContent = st.reasoningEffort || "medium";
      const mode = st.permissionMode || "default";
      modePillTxtEl.textContent = mode;
      modePillEl.className = "ctrl-pill" + (mode === "plan" ? " mode-plan" : mode === "auto-edit" ? " mode-auto" : "");
      syncTeamPill();
      if (typeof window.__dcSyncMobileSessionEngine === "function") window.__dcSyncMobileSessionEngine(st);
    }

    function openPicker(title, items, currentValue, onSelect) {
      pickerTitleEl.textContent = title;
      pickerListEl.innerHTML = "";
      items.forEach((it) => {
        const btn = document.createElement("button");
        btn.className = "picker-item" + (it.value === currentValue ? " active" : "");
        btn.innerHTML = '<span>' + esc(it.label) + (it.value === currentValue ? ' ✓' : '') + '</span>'
          + (it.desc ? '<span class="picker-desc">' + esc(it.desc) + '</span>' : '');
        btn.onclick = async () => {
          pickerBackdropEl.classList.remove("show");
          await onSelect(it.value);
        };
        pickerListEl.appendChild(btn);
      });
      pickerBackdropEl.classList.add("show");
    }

    function renderPlanCard(plan) {
      if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) {
        planCardEl.classList.remove("show");
        return;
      }
      const done = plan.steps.filter((s) => s.status === "done").length;
      planTitleEl.textContent = "📋 " + (plan.goal ? plan.goal.slice(0, 32) : "任务计划");
      planCountEl.textContent = done + "/" + plan.steps.length + " ⌄";
      planStepsEl.innerHTML = "";
      plan.steps.forEach((s, i) => {
        const row = document.createElement("div");
        row.className = "plan-step " + (s.status || "pending");
        const ico = s.status === "done" ? "✓" : s.status === "in_progress" ? "▶" : s.status === "failed" ? "!" : "○";
        row.innerHTML = '<span>' + ico + '</span><span>' + (i + 1) + '. ' + esc(s.title || "") + '</span>';
        planStepsEl.appendChild(row);
      });
      planCardEl.classList.add("show");
    }

    function fmtDur(ms) {
      if (!ms || ms <= 0) return "";
      if (ms < 1000) return Math.round(ms) + "ms";
      const s = ms / 1000;
      return s < 60 ? (s >= 10 ? Math.round(s) : s.toFixed(1)) + "s" : Math.floor(s / 60) + "m" + Math.round(s % 60) + "s";
    }

    function countDiff(diff) {
      if (!diff) return null;
      let a = 0, r = 0;
      String(diff).split(/\\r?\\n/).forEach((ln) => {
        if (ln.startsWith("+") && !ln.startsWith("+++")) a++;
        else if (ln.startsWith("-") && !ln.startsWith("---")) r++;
      });
      return (a || r) ? { a, r } : null;
    }

    function describeTool(toolName, args) {
      const n = String(toolName || "").toLowerCase();
      const a = (args && typeof args === "object") ? args : {};
      const rawPath = a.path || a.file_path || a.filePath || a.target_file || "";
      const file = rawPath ? String(rawPath).replace(/\\\\/g, "/").split("/").filter(Boolean).pop() : "";
      if (n === "memory_write") return a.topic ? "保存记忆 · " + String(a.topic).slice(0, 28) + ".md" : "保存长期记忆";
      if (n === "memory_read") return a.topic ? "读取记忆 · " + String(a.topic).slice(0, 28) + ".md" : "读取记忆索引";
      if (n === "codebase_search") return a.query ? "语义检索 · " + String(a.query).slice(0, 30) : "语义检索代码库";
      if (n === "symbol_graph") return (a.file || a.symbol) ? "符号依赖图 · " + String(a.file || a.symbol).slice(0, 26) : "分析符号依赖图";
      if (n === "find_symbol") return a.name ? "定位符号 · " + String(a.name).slice(0, 28) : "定位符号定义";
      if (n === "search_tools" || n === "tool_search") return a.query ? "发现工具 · " + String(a.query).slice(0, 28) : "列出可用扩展工具"; if (n === "call_deferred_tool" || n === "invoke_deferred_tool") return a.name ? "调用扩展工具 · " + String(a.name).slice(0, 24) : "调用扩展工具";
      if (n === "delegate_acp_agent") return a.agent ? "ACP 委派 · " + String(a.agent).slice(0, 24) : "ACP 委派外部 Harness";
      if (n === "run_acp_pipeline") return "ACP 跨 Harness 节点流水线";
      if (n === "adversarial_review") return a.mode === "ultrareview" ? "多模型对抗审查" : "多视角代码审查"; if (n === "verify_work") return a.model ? "独立验收 (" + String(a.model).slice(0, 20) + ")" : "独立只读验收"; if (n === "web_smoke_check") return a.url ? "浏览器冒烟 · " + String(a.url).slice(0, 26) : "无头浏览器冒烟验证"; if (n === "mcp_list_resources") return "列出 MCP 资源"; if (n === "mcp_read_resource") return a.uri ? "读取 MCP 资源 · " + String(a.uri).slice(0, 24) : "读取 MCP 资源"; if (n === "start_background_task") return a.label ? "启动后台 · " + String(a.label).slice(0, 24) : "启动后台任务"; if (n === "read_task_output") return "查看后台日志"; if (n === "stop_background_task") return "停止后台任务";
      if (n === "run_code_tools") return "批量执行只读工具脚本";
      if (n === "lsp_definition") return file ? "LSP 跳转定义 · " + file : "LSP 跳转定义";
      if (n === "lsp_references") return file ? "LSP 查找引用 · " + file : "LSP 查找语义引用";
      if (n === "lsp_hover") return file ? "LSP 类型签名 · " + file : "LSP 查看类型签名";
      if (n === "lsp_diagnostics") return "LSP 实时编译器诊断";
      if (n === "lsp_symbols") return file ? "LSP 符号树 · " + file : "LSP 符号导航";
      if (n === "lsp_rename") return a.new_name ? "LSP 重命名 → " + String(a.new_name).slice(0, 24) : "LSP 语义重命名";
      if (n === "list_sessions") return "列出历史会话";
      if (n === "read_session") return "读取历史会话";
      if (n === "list_windows") return a.filter ? "查看桌面窗口 · " + String(a.filter).slice(0, 24) : "查看桌面窗口列表";
      if (n === "capture_window") {
        const t = a.title || a.process_name || (a.pid ? "PID " + a.pid : "");
        return t ? "截取窗口画面 · " + String(t).slice(0, 28) : "截取窗口画面";
      }
      if (n === "spawn_subagent" || n === "delegate_subagent") return "派发子代理 [" + (a.role || "general") + "]";
      if (n === "check_subagent") return "查看子代理状态";
      if (n.startsWith("browser_")) {
        const map = { browser_navigate: "浏览器打开网页", browser_snapshot: "浏览器页面快照", browser_click: "浏览器点击", browser_type: "浏览器输入", browser_console: "浏览器控制台", browser_network: "浏览器网络请求", browser_eval: "执行页面脚本" };
        return map[n] || ("浏览器 · " + n.slice(8));
      }
      if (n.startsWith("desktop_")) {
        const map = { desktop_screenshot: "桌面截屏", desktop_windows: "枚举桌面窗口", desktop_click: "桌面点击", desktop_type: "桌面输入" };
        return map[n] || ("桌面 · " + n.slice(8));
      }
      if (n.includes("write")) return file ? "写入 " + file : "写入文件";
      if (n.includes("edit") || n.includes("patch")) return file ? "编辑 " + file : "编辑文件";
      if (n.includes("read")) return file ? "读取 " + file : "读取文件";
      if (n.includes("list_dir")) return "浏览目录 " + (a.dir || rawPath || ".");
      if (n.includes("shell") || n.includes("bash") || n.includes("exec")) {
        const c = String(a.command || a.cmd || toolName).trim().replace(/\\s+/g, " ");
        return "命令 · " + (c.length > 36 ? c.slice(0, 36) + "…" : c);
      }
      if (n.includes("grep") || n.includes("glob") || n.includes("search")) {
        const q = String(a.pattern || a.query || a.glob || "");
        return q ? "搜索 " + q.slice(0, 30) : "检索代码";
      }
      if (n.includes("plan")) return "更新任务计划";
      if (n.includes("web") || n.includes("fetch")) return "网页检索";
      return "工具 · " + toolName;
    }

    function esc(s) {
      return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    function fmtRelTime(ts) {
      if (!ts) return "";
      const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
      if (sec < 60) return "刚刚";
      const m = Math.floor(sec / 60);
      if (m < 60) return m + " 分钟";
      const h = Math.floor(m / 60);
      if (h < 24) return h + " 小时";
      const d = Math.floor(h / 24);
      if (d === 1) return "昨天";
      const dt = new Date(ts);
      return (dt.getMonth() + 1) + "/" + dt.getDate();
    }

    function renderMiniMd(md) {
      const blocks = [];
      let safe = esc(md || "");
      safe = safe.replace(/\`\`\`[a-zA-Z0-9_-]*\\n([\\s\\S]*?)\`\`\`/g, (_, code) => {
        const idx = blocks.push("<pre><code>" + code + "</code></pre>") - 1;
        return "@@CB_" + idx + "@@";
      });
      safe = safe.replace(/\`([^\`\\n]+)\`/g, "<code>$1</code>");
      safe = safe.replace(/\\*\\*([^\\*\\n]+)\\*\\*/g, "<strong>$1</strong>");
      const html = safe.split(/\\n\\n+/).map((p) => "<p>" + p.replace(/\\n/g, "<br>") + "</p>").join("");
      return html.replace(/@@CB_(\\d+)@@/g, (_, i) => blocks[Number(i)] || "");
    }

    let stickToBottom = true;
    streamEl.addEventListener("scroll", () => {
      stickToBottom = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 90;
    }, { passive: true });
    function scrollBottom(force) {
      if (force || stickToBottom) {
        streamEl.scrollTop = streamEl.scrollHeight;
      }
    }

    function setBusy(busy) {
      homeDotEl.className = busy ? "dot busy" : "dot";
      stopBtn.className = busy ? "act-btn stop-btn show" : "act-btn stop-btn";
      sendBtn.style.display = busy ? "none" : "inline-flex";
    }

    function updatePendingUI() {
      if (pendingDecision) {
        pendingCntEl.textContent = " 1";
        const labelMap = {
          approval: "有 1 个权限等你批准",
          question: "有 1 个问题等你回答",
          plan: "有 1 份执行计划等你确认",
          continue: "任务步数到达上限，等你确认是否继续",
        };
        pendingBarTextEl.textContent = labelMap[pendingDecision.kind] || "有 1 个待处理项";
        pendingBarEl.classList.add("show");
      } else {
        pendingCntEl.textContent = "";
        pendingBarEl.classList.remove("show");
      }
      renderHomeLists();
    }

    function openDecisionSheet() {
      if (!pendingDecision) return;
      const d = pendingDecision;
      selectedOptions = new Set();
      const hdrMap = { approval: "权限确认", question: "回答提问", plan: "计划审批", continue: "继续执行" };
      const metaMap = {
        approval: "工具审批 · " + (d.toolName || "tool"),
        question: d.multiSelect ? "多选" : "单选",
        plan: "Plan 模式确认",
        continue: "ReAct 步数确认",
      };
      document.getElementById("decisionHeader").textContent = hdrMap[d.kind] || "待确认";
      document.getElementById("decisionMeta").textContent = metaMap[d.kind] || "待确认";
      document.getElementById("decisionTitle").textContent = d.title;
      document.getElementById("decisionHint").textContent = d.subtitle || "";
      const box = document.getElementById("decisionOptions");
      box.innerHTML = "";
      d.options.forEach((opt) => {
        const card = document.createElement("div");
        card.className = "opt-card";
        card.innerHTML = '<span class="opt-box"></span><span>' + esc(opt.label) + '</span>';
        card.onclick = () => {
          if (!d.multiSelect) {
            selectedOptions.clear();
            box.querySelectorAll(".opt-card").forEach((c) => { c.classList.remove("selected"); c.querySelector(".opt-box").textContent = ""; });
          }
          if (selectedOptions.has(opt.value)) {
            selectedOptions.delete(opt.value);
            card.classList.remove("selected");
            card.querySelector(".opt-box").textContent = "";
          } else {
            selectedOptions.add(opt.value);
            card.classList.add("selected");
            card.querySelector(".opt-box").textContent = "✓";
          }
          document.getElementById("decisionSubmitBtn").disabled = selectedOptions.size === 0;
        };
        box.appendChild(card);
      });
      document.getElementById("decisionSubmitBtn").disabled = true;
      showScreen("decision");
    }

    const pendingDecisionQueue = [];
    function enqueuePendingDecision(item) {
      const key = item.kind + ":" + (item.callId || item.id || "");
      if (pendingDecision && (pendingDecision.kind + ":" + (pendingDecision.callId || pendingDecision.id || "")) === key) {
        return;
      }
      if (pendingDecisionQueue.some((q) => (q.kind + ":" + (q.callId || q.id || "")) === key)) {
        return;
      }
      if (!pendingDecision) {
        pendingDecision = item;
      } else {
        pendingDecisionQueue.push(item);
      }
      updatePendingUI();
    }

    document.getElementById("decisionSubmitBtn").onclick = async () => {
      if (!pendingDecision || selectedOptions.size === 0) return;
      const d = pendingDecision;
      const vals = Array.from(selectedOptions);
      let url = "/api/question";
      let payload = { id: d.id, selected: vals };
      if (d.kind === "approval") {
        url = "/api/approval";
        payload = { callId: d.callId, decision: vals[0] };
      } else if (d.kind === "plan") {
        url = "/api/plan-approval";
        payload = { id: d.id, decision: vals[0] };
      } else if (d.kind === "continue") {
        url = "/api/continue";
        payload = { id: d.id, continueRunning: vals[0] === "continue", extraSteps: 10 };
      }
      try {
        const res = await fetch(withToken(url), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
      } catch (err) {
        alert("提交失败，请重试: " + (err && err.message ? err.message : "网络异常"));
        return;
      }
      pendingDecision = pendingDecisionQueue.shift() || null;
      updatePendingUI();
      showScreen("chat");
    };

    function fmtMsgTime(ts) {
      if (!ts) return "";
      const d = new Date(ts);
      const p = (n) => String(n).padStart(2, "0");
      return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + p(d.getHours()) + ":" + p(d.getMinutes());
    }

    let lastUserPromptText = "";
    function parseFriendlyError(raw) {
      const text = String(raw || "Error").trim();
      const m = /^HTTP\\s+(\\d{3})\\s*:\\s*(\\{[\\s\\S]*\\})$/i.exec(text);
      if (m) {
        try {
          const parsed = JSON.parse(m[2]);
          const msg = parsed && parsed.error && typeof parsed.error.message === "string"
            ? parsed.error.message.replace(/\\s*\\(request id:[^)]+\\)/i, "").trim()
            : "";
          if (msg) return { summary: "HTTP " + m[1] + " · " + msg, raw: text };
        } catch {}
      }
      return { summary: text, raw: null };
    }
    function formatUserBubbleHtml(raw) {
      const safe = esc(String(raw || ""));
      return safe
        .replace(/(^|\\s)@(?:skill|mcp):([a-zA-Z0-9._-]+)/g, '$1<span class="mention-chip">@$2</span>')
        .replace(/^(\\/(?:mcp:)?[a-zA-Z0-9._-]+)(?=$|\\s)/, '<span class="mention-chip">$1</span>');
    }
    function appendMsg(cls, text, ts) {
      const div = document.createElement("div");
      div.className = "msg " + cls;
      if (cls === "assistant") {
        div.innerHTML = renderMiniMd(text);
      } else if (cls === "user") {
        lastUserPromptText = String(text || "").trim() || lastUserPromptText;
        div.innerHTML = formatUserBubbleHtml(text);
      } else if (cls === "error") {
        const parsed = parseFriendlyError(text);
        const row = document.createElement("div");
        row.className = "err-row";
        const span = document.createElement("span");
        span.textContent = parsed.summary;
        row.appendChild(span);
        if (parsed.raw) {
          const rawBox = document.createElement("pre");
          rawBox.className = "err-raw";
          rawBox.textContent = parsed.raw;
          const toggle = document.createElement("button");
          toggle.type = "button";
          toggle.className = "err-btn";
          toggle.textContent = "详情";
          toggle.onclick = () => rawBox.classList.toggle("show");
          row.appendChild(toggle);
          div.appendChild(row);
          div.appendChild(rawBox);
        } else {
          div.appendChild(row);
        }
        if (lastUserPromptText) {
          const retry = document.createElement("button");
          retry.type = "button";
          retry.className = "err-btn";
          retry.textContent = "↻ 重试";
          retry.onclick = () => {
            if (!lastUserPromptText) return;
            promptEl.value = lastUserPromptText;
            sendBtn.click();
          };
          row.appendChild(retry);
        }
      } else {
        div.textContent = text;
      }
      streamEl.appendChild(div);
      if (ts && (cls === "user" || cls === "assistant")) {
        const t = document.createElement("div");
        t.className = "msg-time " + cls;
        t.textContent = fmtMsgTime(ts);
        streamEl.appendChild(t);
      }
      scrollBottom();
      return div;
    }

    function appendFold(label, bodyText, tagText, tagCls) {
      const wrap = document.createElement("div");
      wrap.className = "fold-item";
      wrap.innerHTML = '<div class="fold-head"><span class="fold-title"><span>' + esc(label) + '</span><span>⌄</span></span>'
        + (tagText ? '<span class="tag ' + (tagCls || "") + '">' + esc(tagText) + '</span>' : '')
        + '</div><div class="fold-body"></div>';
      wrap.querySelector(".fold-body").textContent = bodyText || "";
      wrap.querySelector(".fold-head").onclick = () => wrap.classList.toggle("open");
      streamEl.appendChild(wrap);
      scrollBottom();
      return wrap;
    }

    function upsertTool(callId, toolName, status, output, meta) {
      let el = toolEls.get(callId);
      const statusLabel = status === "running" ? "运行中" : status === "ok" ? "完成" : "失败";
      const label = describeTool(toolName, meta && meta.args);
      if (!el) {
        el = appendFold(label, output || "", statusLabel, status);
        toolEls.set(callId, el);
      } else {
        const tag = el.querySelector(".tag");
        if (tag) { tag.className = "tag " + status; tag.textContent = statusLabel; }
        if (output !== undefined) el.querySelector(".fold-body").textContent = output;
      }
      if (meta && (meta.durationMs || meta.diff)) {
        const head = el.querySelector(".fold-head");
        let metaSpan = head && head.querySelector(".fold-meta");
        if (head && !metaSpan) {
          metaSpan = document.createElement("span");
          metaSpan.className = "fold-meta";
          const tag = head.querySelector(".tag");
          if (tag) head.insertBefore(metaSpan, tag);
          else head.appendChild(metaSpan);
        }
        if (metaSpan) {
          const d = countDiff(meta.diff);
          const dur = fmtDur(meta.durationMs);
          metaSpan.innerHTML = (d ? '<span class="diff-add">+' + d.a + '</span><span class="diff-del">-' + d.r + '</span>' : '')
            + (dur ? '<span class="dur-txt">' + esc(dur) + '</span>' : '');
        }
      }
      scrollBottom();
    }

    function renderHomeLists() {
      const wsName = ((appState && appState.workspaceRoot) || "").split(/[\\\\/]/).filter(Boolean).pop() || "DanCoder";
      const sessions = (appState && Array.isArray(appState.sessions)) ? appState.sessions : [];
      const q = searchQuery.trim().toLowerCase();

      recentListEl.innerHTML = "";
      const filteredSessions = sessions.filter((s) => {
        if (filterMode === "pending") return pendingDecision && s.sessionId === appState.sessionId;
        return !q || (s.preview || "").toLowerCase().includes(q);
      });

      if (filteredSessions.length === 0) {
        const empty = document.createElement("div");
        empty.style.cssText = "padding:14px 4px;font-size:13px;color:var(--muted);";
        empty.textContent = filterMode === "pending" ? "暂无待你决定的任务" : "暂无历史会话，在下方直接发送新任务吧";
        recentListEl.appendChild(empty);
      } else {
        filteredSessions.slice(0, 12).forEach((s) => {
          const isCurPending = pendingDecision && s.sessionId === appState.sessionId;
          const row = document.createElement("div");
          row.className = "list-row";
          row.innerHTML = '<div class="row-left"><span class="row-ico">'
            + (isCurPending ? '<span class="dot warn"></span>' : '<span style="color:var(--emerald);">✓</span>')
            + '</span><div style="min-width:0;flex:1;"><div class="row-title">' + esc(s.preview || "对话") + '</div>'
            + '<div class="row-sub ' + (isCurPending ? 'warn' : '') + '">' + esc(wsName) + ' · ' + (isCurPending ? '等你决定' : '已完成') + '</div></div></div>'
            + '<span class="row-time">' + esc(fmtRelTime(s.createdAt)) + '</span>';
          row.onclick = async () => {
            if (row.dataset.loading === "1") return;
            row.dataset.loading = "1";
            row.style.opacity = "0.6";
            try {
              if (!appState || appState.sessionId !== s.sessionId) {
                const r = await fetch(withToken("/api/sessions/resume"), {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ sessionId: s.sessionId })
                });
                if (!r.ok) {
                  alert("切换会话失败（HTTP " + r.status + "），请刷新重试");
                  return;
                }
                await hydrate();
              }
              showScreen("chat");
            } catch (err) {
              alert("无法连接到 DanCoder 服务，请确认桌面端正在运行");
            } finally {
              row.dataset.loading = "0";
              row.style.opacity = "";
            }
          };
          recentListEl.appendChild(row);
        });
      }

      projectListEl.innerHTML = "";
      const wsList = workspaces.length > 0 ? workspaces : [{ path: (appState && appState.workspaceRoot) || "", name: wsName }];
      wsList.filter((w) => !q || (w.name || "").toLowerCase().includes(q)).forEach((w) => {
        const row = document.createElement("div");
        row.className = "proj-row";
        row.innerHTML = '<div class="proj-left"><span>📁</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(w.name) + '</span></div>'
          + '<div class="proj-right"><button class="proj-new" title="在此项目新建任务">✎</button></div>';
        row.onclick = async () => {
          await switchWorkspace(w.path);
          showScreen("chat");
        };
        row.querySelector(".proj-new").onclick = async (e) => {
          e.stopPropagation();
          await switchWorkspace(w.path);
          openNewTaskScreen();
        };
        projectListEl.appendChild(row);
      });
    }

    async function switchWorkspace(dirPath) {
      if (!dirPath || (appState && appState.workspaceRoot === dirPath)) return;
      await fetch(withToken("/api/workspaces/switch"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: dirPath })
      });
      await hydrate();
    }

    function openNewTaskScreen() {
      const wsName = ((appState && appState.workspaceRoot) || "").split(/[\\\\/]/).filter(Boolean).pop() || "DanCoder";
      const br = (appState && appState.gitBranch) ? "  ⎇ " + appState.gitBranch : "";
      wsPickerLabelEl.textContent = "📁 " + wsName + br;
      wsPickerListEl.classList.remove("show");
      wsPickerListEl.innerHTML = "";
      workspaces.forEach((w) => {
        const opt = document.createElement("div");
        opt.className = "ws-opt" + (appState && appState.workspaceRoot === w.path ? " active" : "");
        opt.textContent = "📁 " + w.name;
        opt.onclick = async () => {
          await switchWorkspace(w.path);
          openNewTaskScreen();
        };
        wsPickerListEl.appendChild(opt);
      });
      showScreen("newTask");
      setTimeout(() => newPromptEl.focus(), 80);
    }

    async function hydrate() {
      try {
        const [stRes, wsRes] = await Promise.all([
          fetch(withToken("/api/state")),
          fetch(withToken("/api/workspaces")),
        ]);
        if (wsRes.ok) {
          const wj = await wsRes.json();
          workspaces = Array.isArray(wj.workspaces) ? wj.workspaces : [];
        }
        if (!stRes.ok) return;
        const st = await stRes.json();
        appState = st;
        const wsName = (st.workspaceRoot || "").split(/[\\\\/]/).filter(Boolean).pop() || "DanCoder";
        const netLabel = location.hostname.endsWith("trycloudflare.com") ? "公网隧道" : "局域网";
        homeDeviceSubEl.textContent = "在线 · " + netLabel + " · " + (st.model || "DanCoder");

        const curSess = (st.sessions || []).find((s) => s.sessionId === st.sessionId);
        chatTitleEl.textContent = (curSess && curSess.preview) ? curSess.preview : "当前对话";
        chatSubEl.textContent = wsName + (st.gitBranch ? " · " + st.gitBranch : "") + " · " + (st.model || "");
        syncControlPills(st);
        renderPlanCard(st.plan || null);

        streamEl.innerHTML = "";
        toolEls.clear();
        const list = Array.isArray(st.timeline) && st.timeline.length ? st.timeline : (st.recentMessages || []).map((m) => ({ kind: m.role, text: m.content }));
        for (const item of list.slice(-50)) {
          if (item.kind === "user") appendMsg("user", item.text || "", item.timestamp);
          else if (item.kind === "assistant") appendMsg("assistant", item.text || "", item.timestamp);
          else if (item.kind === "thinking") appendFold("思考过程", item.text || "", "", "");
          else if (item.kind === "tool") upsertTool(item.callId || Math.random().toString(), item.toolName || "tool", item.status || "ok", item.output || "", { args: item.args, durationMs: item.durationMs, diff: item.diff });
        }
        if (Array.isArray(st.pendingApprovals)) {
          for (const pa of st.pendingApprovals) {
            const req = pa && pa.request ? pa.request : {};
            if (req.callId) {
              enqueuePendingDecision({
                kind: "approval",
                callId: req.callId,
                toolName: req.toolName,
                title: "需要权限确认：" + (req.toolName || "tool"),
                subtitle: req.summary || req.preview || JSON.stringify(req.args || {}),
                multiSelect: false,
                options: [
                  { label: "允许一次", value: "allow" },
                  { label: "本会话自动放行", value: "allow_session" },
                  { label: "拒绝执行", value: "deny" },
                ],
              });
            }
          }
        }
        renderHomeLists();
      } catch {}
    }

    let sseLastSeq = 0;
    let sseLastEpoch = "";
    let sseRetryMs = 1000;
    let sseSource = null;

    function connectSse() {
      if (sseSource) {
        try { sseSource.close(); } catch {}
      }
      const qp = [];
      if (sseLastSeq > 0) qp.push("after=" + sseLastSeq);
      if (sseLastEpoch) qp.push("epoch=" + encodeURIComponent(sseLastEpoch));
      const base = withToken("/api/events");
      const url = qp.length ? base + (base.includes("?") ? "&" : "?") + qp.join("&") : base;
      const es = new EventSource(url);
      sseSource = es;
      es.onopen = () => {
        sseRetryMs = 1000;
      };
      es.onerror = () => {
        try { es.close(); } catch {}
        const delay = sseRetryMs;
        sseRetryMs = Math.min(8000, sseRetryMs * 2);
        setTimeout(() => {
          hydrate();
          connectSse();
        }, delay);
      };
      es.onmessage = (e) => {
        const ev = JSON.parse(e.data);
        if (typeof ev._epoch === "string" && ev._epoch) sseLastEpoch = ev._epoch;
        if (typeof ev._seq === "number" && ev._seq > sseLastSeq && ev.type !== "stream_resumed") {
          sseLastSeq = ev._seq;
        }
        if (ev.type === "thinking_delta") {
          if (!activeThinkingEl) activeThinkingEl = appendFold("思考中...", ev.delta, "", "");
          else { activeThinkingEl.querySelector(".fold-body").textContent += ev.delta; }
        } else if (ev.type === "text_delta") {
          activeThinkingEl = null;
          if (!activeAssistantEl) {
            activeAssistantRaw = ev.delta;
            activeAssistantEl = appendMsg("assistant", activeAssistantRaw, Date.now());
          } else {
            activeAssistantRaw += ev.delta;
            activeAssistantEl.innerHTML = renderMiniMd(activeAssistantRaw);
            scrollBottom();
          }
        } else if (ev.type === "stream_reset") {
          if (activeAssistantEl) { activeAssistantEl.remove(); activeAssistantEl = null; activeAssistantRaw = ""; }
          if (activeThinkingEl) { activeThinkingEl.remove(); activeThinkingEl = null; }
        } else if (ev.type === "tool_start") {
          activeAssistantEl = null; activeAssistantRaw = ""; activeThinkingEl = null;
          upsertTool(ev.callId, ev.toolName, "running", "", { args: ev.args });
        } else if (ev.type === "tool_end") {
          upsertTool(ev.callId, ev.toolName, ev.isError ? "error" : "ok", ev.summary || ev.output || "", { durationMs: ev.durationMs, diff: ev.diff });
        } else if (ev.type === "plan_update") {
          renderPlanCard(ev.plan || null);
        } else if (ev.type === "ask_approval") {
          const req = ev.request || {};
          enqueuePendingDecision({
            kind: "approval",
            callId: req.callId,
            toolName: req.toolName,
            title: "需要权限确认：" + (req.toolName || "tool"),
            subtitle: req.summary || req.preview || JSON.stringify(req.args || {}),
            multiSelect: false,
            options: [
              { label: "允许一次", value: "allow" },
              { label: "本会话自动放行", value: "allow_session" },
              { label: "拒绝执行", value: "deny" },
            ],
          });
        } else if (ev.type === "ask_user_question" || ev.type === "ask_question") {
          const req = ev.request || {};
          pendingDecision = {
            kind: "question",
            id: ev.id || ev.questionId || "",
            title: req.question || "请选择",
            subtitle: req.multiSelect ? "可以多选" : "请选择一项",
            multiSelect: Boolean(req.multiSelect),
            options: (req.options || []).map((o) => ({ label: o.label || String(o), value: o.label || String(o) })),
          };
          updatePendingUI();
        } else if (ev.type === "ask_plan_approval") {
          const p = ev.plan || {};
          const stepPreview = Array.isArray(p.steps)
            ? p.steps.map((s, i) => (i + 1) + ". " + (s.title || "")).join(" · ")
            : "";
          pendingDecision = {
            kind: "plan",
            id: ev.id || "",
            title: "计划审批：" + (p.goal || "执行计划"),
            subtitle: stepPreview,
            multiSelect: false,
            options: [
              { label: "批准并自动编辑（auto-edit）", value: "approve_auto_edit" },
              { label: "批准（逐项确认）", value: "approve_default" },
              { label: "继续完善计划", value: "keep_planning" },
            ],
          };
          renderPlanCard(p);
          updatePendingUI();
        } else if (ev.type === "ask_continue") {
          pendingDecision = {
            kind: "continue",
            id: ev.id || "",
            title: "任务已执行 " + (ev.step || 0) + " 步，是否继续？",
            subtitle: ev.reason || "达到单轮步数限制",
            multiSelect: false,
            options: [
              { label: "继续执行 (+10 步)", value: "continue" },
              { label: "停止当前任务", value: "stop" },
            ],
          };
          updatePendingUI();
        } else if (ev.type === "agent_status" || ev.type === "status_update") {
          setBusy(Boolean(ev.state && ev.state !== "idle"));
        } else if (ev.type === "goal_progress") {
          const stMap = {
            running: "推进中",
            verifying: "验收中",
            paused: "已暂停",
            completed: "已完成",
            failed: "失败",
            stopped: "已停止",
          };
          const label = stMap[ev.status] || ev.status;
          appendMsg(
            "notice",
            "🎯 Goal [" + label + " · 第 " + (ev.iteration || 0) + "/" + (ev.maxIterations || 10) + " 轮] " + (ev.lastSummary || ev.goal || ""),
          );
        } else if (ev.type === "system_notice" && ev.message) {
          const m = String(ev.message).trim();
          if (/^(Interrupt signal sent|Turn interrupted)/i.test(m)) {
            appendMsg("notice", "已停止");
          } else if (
            !/^(Switched (permission mode|model|reasoning effort|sandbox)|Auto-saved durable memory|AutoDream|\\[subagent:|Persisted allow rule|Loaded plugins|Connected MCP|Auto-verification|Verification gate|Doom loop)/i.test(m)
          ) {
            appendMsg("notice", m);
          }
        } else if (ev.type === "error") {
          appendMsg("error", ev.message || "Error");
          setBusy(false);
        } else if (ev.type === "turn_end") {
          activeAssistantEl = null; activeAssistantRaw = ""; activeThinkingEl = null;
          setBusy(false);
          hydrate();
        }
      };
    }

    async function sendText(raw, isNewSession) {
      const text = raw.trim();
      if (!text) return;
      if (isNewSession) {
        await fetch(withToken("/api/action"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ command: "/clear" })
        });
        await hydrate();
      }
      showScreen("chat");
      appendMsg("user", text, Date.now());
      setBusy(true);
      const mobileAcpEngine = typeof window.__dcGetMobileAcpEngine === "function" ? window.__dcGetMobileAcpEngine() : null;
      await fetch(withToken("/api/chat"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, agentTeam: agentTeamEnabled, ...(mobileAcpEngine && !text.startsWith("/") ? { acpEngine: mobileAcpEngine } : {}) }) });
    }

    const bindAutoGrow = (ta) => ta.addEventListener("input", () => {
      ta.style.height = "auto";
      ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
    });
    [promptEl, homePromptEl, newPromptEl].forEach(bindAutoGrow);

    document.getElementById("deviceCard").onclick = () => showScreen("chat");
    document.getElementById("backHomeBtn").onclick = () => { showScreen("home"); hydrate(); };
    document.getElementById("openNewBtn").onclick = openNewTaskScreen;
    document.getElementById("chatNewBtn").onclick = openNewTaskScreen;
    document.getElementById("cancelNewBtn").onclick = () => showScreen("home");
    document.getElementById("wsPicker").onclick = () => wsPickerListEl.classList.toggle("show");
    document.getElementById("pendingBar").onclick = openDecisionSheet;
    document.getElementById("closeDecisionBtn").onclick = () => showScreen("chat");
    document.getElementById("decisionCancelBtn").onclick = () => showScreen("chat");
    document.getElementById("planHead").onclick = () => planCardEl.classList.toggle("open");
    pickerBackdropEl.onclick = () => pickerBackdropEl.classList.remove("show");
    document.getElementById("pickerCloseBtn").onclick = () => pickerBackdropEl.classList.remove("show");

    async function runSlashAction(cmd) {
      await fetch(withToken("/api/action"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: cmd })
      });
      await hydrate();
    }

    teamPillEl.onclick = () => {
      agentTeamEnabled = !agentTeamEnabled;
      try { localStorage.setItem("dancoder_mobile_team", agentTeamEnabled ? "1" : "0"); } catch {}
      syncTeamPill();
    };

    document.getElementById("effortPill").onclick = () => {
      const opts = [
        { value: "none", label: "none", desc: "关闭推理强度参数" },
        { value: "low", label: "low", desc: "快速响应" },
        { value: "medium", label: "medium", desc: "均衡模式（推荐）" },
        { value: "high", label: "high", desc: "深度推理" },
        { value: "xhigh", label: "xhigh", desc: "超高推理（复杂攻坚）" },
        { value: "max", label: "max", desc: "极限思考预算" },
      ];
      openPicker("切换推理强度", opts, (appState && appState.reasoningEffort) || "medium", (v) => runSlashAction("/effort " + v));
    };

    document.getElementById("modePill").onclick = () => {
      const opts = [
        { value: "default", label: "default", desc: "写入与命令需确认" },
        { value: "auto-edit", label: "auto-edit", desc: "自动改代码，命令需确认" },
        { value: "plan", label: "plan", desc: "只读规划模式" },
        { value: "dontAsk", label: "dontAsk", desc: "非交互静默拒绝未放行操作" },
        { value: "bypass", label: "bypass", desc: "自动放行非高危工具" },
      ];
      openPicker("切换权限模式", opts, (appState && appState.permissionMode) || "default", (v) => runSlashAction("/mode " + v));
    };

    document.getElementById("modelPill").onclick = async () => {
      try {
        const res = await fetch(withToken("/api/models"));
        const data = res.ok ? await res.json() : { models: [] };
        const models = Array.isArray(data.models) && data.models.length ? data.models : [(appState && appState.model) || "default"];
        const opts = models.map((m) => ({ value: m, label: m, desc: "" }));
        openPicker("切换模型", opts, (appState && appState.model) || "", (v) => runSlashAction("/model " + v));
      } catch {}
    };

    document.getElementById("toggleSearchBtn").onclick = () => {
      const box = document.getElementById("searchBox");
      box.classList.toggle("show");
      if (box.classList.contains("show")) document.getElementById("searchInput").focus();
    };
    document.getElementById("searchInput").addEventListener("input", (e) => {
      searchQuery = e.target.value;
      renderHomeLists();
    });
    document.getElementById("filterAll").onclick = () => {
      filterMode = "all";
      document.getElementById("filterAll").classList.add("active");
      document.getElementById("filterPending").classList.remove("active");
      renderHomeLists();
    };
    document.getElementById("filterPending").onclick = () => {
      filterMode = "pending";
      document.getElementById("filterPending").classList.add("active");
      document.getElementById("filterAll").classList.remove("active");
      renderHomeLists();
    };

    document.getElementById("homeSendBtn").onclick = () => {
      const t = homePromptEl.value; homePromptEl.value = ""; homePromptEl.style.height = "auto";
      sendText(t, false);
    };
    document.getElementById("newSendBtn").onclick = () => {
      const t = newPromptEl.value; newPromptEl.value = ""; newPromptEl.style.height = "auto";
      sendText(t, true);
    };
    sendBtn.onclick = () => {
      const t = promptEl.value; promptEl.value = ""; promptEl.style.height = "auto";
      sendText(t, false);
    };
    stopBtn.onclick = () => fetch(withToken("/api/interrupt"), { method: "POST" });

    function bindEnterSend(el, trigger) {
      el.addEventListener("keydown", (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          trigger();
        }
      });
    }
    bindEnterSend(promptEl, () => sendBtn.click());
    bindEnterSend(homePromptEl, () => document.getElementById("homeSendBtn").click());
    bindEnterSend(newPromptEl, () => document.getElementById("newSendBtn").click());

    // Mobile H5 slash (commands + skills + MCP) and @ (skills + MCP + files) autocomplete
    const suggestPopEl = document.getElementById("suggestPop");
    const MOBILE_BUILTIN_CMDS = [
      { cmd: "/goal", desc: "长任务自主闭环：持续推进直到验收通过" },
      { cmd: "/btw", desc: "顺便问一句（不写入主会话历史）" },
      { cmd: "/wf", desc: "查看或运行多节点工作流模板" },
      { cmd: "/review", desc: "3 视角并行对抗审查当前代码改动" },
      { cmd: "/loop", desc: "会话定时轮询（如 /loop 5m 检查测试）" },
      { cmd: "/grill", desc: "动手前深度追问，拍实方案细节" },
      { cmd: "/handoff", desc: "生成交接单并开启干净新会话" },
      { cmd: "/learn", desc: "立即将纠偏或规则沉淀为持久记忆" },
      { cmd: "/insights", desc: "查看最近 7 天 Token/费用/工具洞察" },
      { cmd: "/init", desc: "扫描项目并生成 DANCODER.md 说明书" },
      { cmd: "/branch", desc: "分叉当前对话为平行会话分支" },
      { cmd: "/undo", desc: "一键撤回上一轮文件修改与对话" },
      { cmd: "/agents", desc: "查看内置与自定义 Agent 角色" },
      { cmd: "/compact", desc: "压缩历史对话并释放上下文" },
      { cmd: "/plan", desc: "进入只读规划模式" },
      { cmd: "/execute", desc: "批准计划并执行" },
      { cmd: "/rewind", desc: "回滚到历史检查点" },
      { cmd: "/diff", desc: "查看工作区 Git Diff" },
      { cmd: "/commit", desc: "生成提交信息并提交" },
      { cmd: "/clear", desc: "清空并开启新会话" },
      { cmd: "/help", desc: "查看全部命令" },
    ];
    let mobileFileTimer = null;
    let mobileAtFiles = [];

    function hideMobileSuggest() {
      if (suggestPopEl) {
        suggestPopEl.classList.remove("show");
        suggestPopEl.innerHTML = "";
      }
    }

    function renderMobileSuggest() {
      if (!suggestPopEl) return;
      const val = promptEl.value || "";
      const skills = (appState && Array.isArray(appState.skills)) ? appState.skills : [];
      const mcps = (appState && Array.isArray(appState.mcpServers)) ? appState.mcpServers : [];

      const atMatch = /(?:^|\\s)@([^\\s]*)$/.exec(val);
      if (atMatch) {
        const q = atMatch[1].toLowerCase();
        const sections = [];
        const sHits = skills.filter((s) => !q || s.name.toLowerCase().includes(q) || (s.description || "").toLowerCase().includes(q)).slice(0, 8);
        if (sHits.length) {
          sections.push({
            title: "技能",
            items: sHits.map((s) => ({
              label: s.name,
              tag: "Skill",
              tagCls: "skill",
              desc: s.description || "技能",
              apply: () => {
                promptEl.value = val.replace(/@[^\\s]*$/, "@skill:" + s.name + " ");
              },
            })),
          });
        }
        const mHits = mcps.filter((m) => !q || m.name.toLowerCase().includes(q)).slice(0, 6);
        if (mHits.length) {
          sections.push({
            title: "MCP 服务",
            items: mHits.map((m) => ({
              label: m.name,
              tag: "MCP",
              tagCls: "mcp",
              desc: m.toolCount > 0 ? "MCP 服务 · " + m.toolCount + " 个工具" : "MCP 服务",
              apply: () => {
                promptEl.value = val.replace(/@[^\\s]*$/, "@mcp:" + m.name + " ");
              },
            })),
          });
        }
        if (mobileAtFiles.length) {
          sections.push({
            title: "项目文件",
            items: mobileAtFiles.slice(0, 10).map((f) => ({
              label: f.path,
              tag: f.isDir ? "folder" : "file",
              tagCls: "",
              desc: "",
              apply: () => {
                promptEl.value = val.replace(/@[^\\s]*$/, "@" + f.path + " ");
              },
            })),
          });
        }
        if (!sections.length) { hideMobileSuggest(); return; }
        suggestPopEl.innerHTML = "";
        for (const sec of sections) {
          const h = document.createElement("div");
          h.className = "suggest-sec";
          h.textContent = sec.title;
          suggestPopEl.appendChild(h);
          for (const it of sec.items) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "suggest-item";
            btn.innerHTML = '<div class="suggest-top"><span>' + esc(it.label) + '</span>' + (it.tag ? '<span class="suggest-tag ' + it.tagCls + '">' + esc(it.tag) + '</span>' : '') + '</div>' + (it.desc ? '<div class="suggest-desc">' + esc(it.desc) + '</div>' : '');
            btn.onclick = () => { it.apply(); hideMobileSuggest(); promptEl.focus(); };
            suggestPopEl.appendChild(btn);
          }
        }
        suggestPopEl.classList.add("show");
        return;
      }

      if (val.startsWith("/") && !val.includes(" ")) {
        const q = val.slice(1).toLowerCase();
        const list = [];
        for (const c of MOBILE_BUILTIN_CMDS) {
          if (!q || c.cmd.slice(1).toLowerCase().includes(q) || c.desc.toLowerCase().includes(q)) {
            list.push({ label: c.cmd, tag: "", tagCls: "", desc: c.desc });
          }
        }
        for (const s of skills) {
          if (!q || s.name.toLowerCase().includes(q) || (s.description || "").toLowerCase().includes(q)) {
            list.push({ label: "/" + s.name, tag: "Skill", tagCls: "skill", desc: s.description || "技能" });
          }
        }
        for (const m of mcps) {
          if (!q || m.name.toLowerCase().includes(q) || ("mcp:" + m.name).toLowerCase().includes(q)) {
            list.push({ label: "/mcp:" + m.name, tag: "MCP", tagCls: "mcp", desc: m.toolCount > 0 ? "MCP 服务 · " + m.toolCount + " 个工具" : "MCP 服务" });
          }
        }
        if (!list.length) { hideMobileSuggest(); return; }
        suggestPopEl.innerHTML = "";
        for (const it of list.slice(0, 20)) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "suggest-item";
          btn.innerHTML = '<div class="suggest-top"><span>' + esc(it.label) + '</span>' + (it.tag ? '<span class="suggest-tag ' + it.tagCls + '">' + esc(it.tag) + '</span>' : '') + '</div>' + (it.desc ? '<div class="suggest-desc">' + esc(it.desc) + '</div>' : '');
          btn.onclick = () => { promptEl.value = it.label + " "; hideMobileSuggest(); promptEl.focus(); };
          suggestPopEl.appendChild(btn);
        }
        suggestPopEl.classList.add("show");
        return;
      }

      hideMobileSuggest();
    }

    promptEl.addEventListener("input", () => {
      const val = promptEl.value || "";
      const atMatch = /(?:^|\\s)@([^\\s]*)$/.exec(val);
      if (atMatch) {
        const q = atMatch[1];
        clearTimeout(mobileFileTimer);
        mobileFileTimer = setTimeout(() => {
          fetch(withToken("/api/search-files?q=" + encodeURIComponent(q)))
            .then((r) => (r.ok ? r.json() : { items: [] }))
            .then((d) => {
              mobileAtFiles = Array.isArray(d.items) ? d.items : [];
              renderMobileSuggest();
            })
            .catch(() => {});
        }, 120);
      } else {
        mobileAtFiles = [];
      }
      renderMobileSuggest();
    });
    promptEl.addEventListener("blur", () => setTimeout(hideMobileSuggest, 180));

    ${renderMobileRuntimeScript()}
    hydrate().then(connectSse);
  </script>
</body>
</html>`;
}
