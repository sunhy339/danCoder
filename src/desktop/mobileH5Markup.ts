export function renderMobileH5Markup(): string {
  return `  <!-- Screen 1: Home Hub -->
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
`;
}
