export function renderMobileH5CoreScript(): string {
  return `    const params = new URLSearchParams(location.search); const token = params.get("token") || "";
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
`;
}
