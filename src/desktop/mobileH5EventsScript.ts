export function renderMobileH5EventsScript(): string {
  return `    async function hydrate() {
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
            verifying: "命令验收中",
            reviewing: "独立终审中",
            pausing: "本轮后暂停",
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
`;
}
