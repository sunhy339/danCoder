/**
 * Client-side JS snippet injected into Mobile H5 to enable native dual-engine
 * (DanCoder / Antigravity / Codex / Gemini ACP) selection and runtime-native model/effort pickers.
 */
export function renderMobileRuntimeScript(): string {
  return `
    (function initMobileDualEngine() {
      const bar = document.querySelector(".ctrl-bar");
      const modelPillBtn = document.getElementById("modelPill");
      const effortPillBtn = document.getElementById("effortPill");
      const modelTxt = document.getElementById("modelPillTxt");
      const effortTxt = document.getElementById("effortPillTxt");
      if (!bar || !modelPillBtn || !effortPillBtn) return;

      let readyRuntimes = [];
      let activeRtId = "dancoder";
      let rtModelId = "";
      let rtEffort = "high";
      let sessionLocked = false;
      try { activeRtId = localStorage.getItem("dc_mobile_engine") || "dancoder"; } catch {}

      const enginePill = document.createElement("button");
      enginePill.id = "enginePill";
      enginePill.className = "ctrl-pill";
      enginePill.style.display = "none";
      enginePill.title = "切换对话引擎";
      bar.insertBefore(enginePill, bar.firstChild);

      const getActiveRt = () => readyRuntimes.find((r) => r.id === activeRtId) || null;
      const getGroups = (rt) => {
        if (!rt) return [];
        if (Array.isArray(rt.modelGroups) && rt.modelGroups.length) return rt.modelGroups;
        return (rt.models || []).map((id) => ({ id, name: id, efforts: [] }));
      };
      const getActiveGroup = () => {
        const gs = getGroups(getActiveRt());
        return gs.find((g) => g.id === rtModelId) || gs[0] || null;
      };

      function loadRtModelPrefs(rt) {
        if (!rt) return;
        try {
          rtModelId = localStorage.getItem("dc_rt_model_" + rt.id) || "";
          rtEffort = localStorage.getItem("dc_rt_effort_" + rt.id) || "high";
        } catch {}
        const g = getActiveGroup();
        if (g) rtModelId = g.id;
      }

      function syncEngineUi() {
        const rt = getActiveRt();
        if (!readyRuntimes.length && !rt) { enginePill.style.display = "none"; return; }
        enginePill.style.display = "";
        enginePill.classList.toggle("active", Boolean(rt));
        enginePill.style.opacity = sessionLocked ? "0.78" : "";
        enginePill.textContent = (rt ? ("✦ " + rt.name) : "⚙ DanCoder") + (sessionLocked ? " 🔒" : "");
        if (rt) {
          const g = getActiveGroup();
          if (g && modelTxt) modelTxt.textContent = g.name.length > 18 ? g.name.slice(0, 17) + "…" : g.name;
          if (effortTxt) {
            if (g && g.efforts && g.efforts.length) {
              effortPillBtn.style.display = "";
              if (!g.efforts.includes(rtEffort)) rtEffort = g.efforts.includes("high") ? "high" : g.efforts[0];
              effortTxt.textContent = rtEffort;
            } else {
              effortPillBtn.style.display = "none";
            }
          }
        } else {
          effortPillBtn.style.display = "";
          if (typeof appState !== "undefined" && appState) {
            const m = appState.model || "模型";
            if (modelTxt) modelTxt.textContent = m.length > 20 ? m.slice(0, 19) + "…" : m;
            if (effortTxt) effortTxt.textContent = appState.reasoningEffort || "medium";
          }
        }
      }

      function selectEngine(id, persistGlobal) {
        activeRtId = id || "dancoder";
        loadRtModelPrefs(getActiveRt());
        syncEngineUi();
        if (persistGlobal) {
          try { localStorage.setItem("dc_mobile_engine", activeRtId); } catch {}
          fetch(withToken("/api/runtimes/prefs"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ activeChatEngine: activeRtId })
          }).catch(() => {});
        }
      }

      window.__dcSyncMobileSessionEngine = (st) => {
        if (!st) return;
        const curSess = Array.isArray(st.sessions) ? st.sessions.find((s) => s.sessionId === st.sessionId) : null;
        const hasHistory = Boolean(
          (Array.isArray(st.timeline) && st.timeline.length > 0) ||
          (Array.isArray(st.recentMessages) && st.recentMessages.length > 0) ||
          (curSess && curSess.messageCount > 0)
        );
        sessionLocked = hasHistory;
        if (hasHistory) {
          const sessEng = curSess && curSess.engine && curSess.engine !== "dancoder" ? curSess.engine : "dancoder";
          selectEngine(sessEng, false);
        } else {
          let pref = "dancoder";
          try { pref = localStorage.getItem("dc_mobile_engine") || "dancoder"; } catch {}
          if (pref !== "dancoder" && !readyRuntimes.some((r) => r.id === pref)) pref = "dancoder";
          selectEngine(pref, false);
        }
      };

      enginePill.onclick = () => {
        if (sessionLocked) {
          if (typeof showToast === "function") showToast("当前会话已绑定引擎，新建对话可切换");
          return;
        }
        const opts = [
          { value: "dancoder", label: "DanCoder", desc: "内置 DanCoder Harness" },
          ...readyRuntimes.map((r) => ({ value: r.id, label: r.name, desc: "本地 ACP · " + (r.models || []).length + " 个原生模型" }))
        ];
        openPicker("切换对话引擎", opts, activeRtId, (v) => selectEngine(v, true));
      };

      const origModelClick = modelPillBtn.onclick;
      modelPillBtn.onclick = async (e) => {
        const rt = getActiveRt();
        if (!rt) return origModelClick && origModelClick.call(modelPillBtn, e);
        const gs = getGroups(rt);
        const opts = gs.map((g) => ({ value: g.id, label: g.name, desc: g.efforts && g.efforts.length ? g.efforts.join(" / ") : "" }));
        openPicker("切换 " + rt.name + " 模型", opts, (getActiveGroup() || {}).id || "", (v) => {
          rtModelId = v;
          try { localStorage.setItem("dc_rt_model_" + rt.id, v); } catch {}
          syncEngineUi();
        });
      };

      const origEffortClick = effortPillBtn.onclick;
      effortPillBtn.onclick = (e) => {
        const rt = getActiveRt();
        if (!rt) return origEffortClick && origEffortClick.call(effortPillBtn, e);
        const g = getActiveGroup();
        const effs = (g && g.efforts) || [];
        if (!effs.length) return;
        const labels = { low: "低 (low)", medium: "中 (medium)", high: "高 (high)", xhigh: "超高 (xhigh)" };
        openPicker("切换思考强度", effs.map((v) => ({ value: v, label: labels[v] || v, desc: "" })), rtEffort, (v) => {
          rtEffort = v;
          try { localStorage.setItem("dc_rt_effort_" + rt.id, v); } catch {}
          syncEngineUi();
        });
      };

      window.__dcGetMobileAcpEngine = () => {
        const rt = getActiveRt();
        if (!rt) return null;
        const g = getActiveGroup();
        const exactVariant = g && g.variantIds && rtEffort && g.variantIds[rtEffort];
        return { agentId: rt.id, model: exactVariant || (g && g.id) || undefined, effort: g && g.efforts && g.efforts.includes(rtEffort) ? rtEffort : undefined };
      };

      fetch(withToken("/api/runtimes")).then((r) => (r.ok ? r.json() : null)).then((d) => {
        if (!d || !d.ok || !Array.isArray(d.runtimes)) return;
        readyRuntimes = d.runtimes.filter((r) => r.installed && r.loggedIn);
        if (d.prefs && d.prefs.activeChatEngine && !localStorage.getItem("dc_mobile_engine")) {
          activeRtId = d.prefs.activeChatEngine;
        }
        if (typeof appState !== "undefined" && appState && typeof window.__dcSyncMobileSessionEngine === "function") {
          window.__dcSyncMobileSessionEngine(appState);
        } else {
          if (activeRtId !== "dancoder" && !readyRuntimes.some((r) => r.id === activeRtId)) activeRtId = "dancoder";
          selectEngine(activeRtId, false);
        }
      }).catch(() => {});
    })();
  `;
}
