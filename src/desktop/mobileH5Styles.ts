export function renderMobileH5Styles(): string {
  return `    :root {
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
    .picker-desc { font-size: 11.5px; color: var(--muted); font-weight: 400; }`;
}
