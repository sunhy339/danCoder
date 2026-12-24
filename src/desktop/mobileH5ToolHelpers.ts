export function renderMobileH5ToolHelpers(): string {
  return `    function formatSubRole(role) {
      const r = String(role || "").trim().toLowerCase();
      if (!r || r === "general-purpose" || r === "general") return "通用实现";
      if (r === "explore") return "代码探索";
      if (r === "plan") return "架构规划";
      if (r === "verification" || r === "verify") return "独立验收";
      if (r === "code-reviewer" || r === "reviewer") return "红队审查";
      return String(role || "子代理");
    }

    function formatToolBody(toolName, raw) {
      const text = String(raw || "").trim();
      if (!text) return "";
      const m = /^\\[Subagent Report\\s*[·•-]\\s*([^|\\]]+?)\\s*\\(#([^)\\]]+)\\)\\s*\\|([^\\]]+)\\]\\s*(?:\\n+([\\s\\S]*))?$/i.exec(text);
      if (!m) return text;
      const roleLabel = formatSubRole(m[1]);
      const id = m[2].trim();
      const meta = m[3];
      const modelM = /model:\\s*([^|\\]]+)/i.exec(meta);
      const tokM = /tokens:\\s*(\\d+)/i.exec(meta);
      const stM = /status:\\s*([^|\\]]+)/i.exec(meta);
      const tok = tokM ? (Number(tokM[1]) >= 1000 ? (Number(tokM[1]) / 1000).toFixed(1) + "k tokens" : tokM[1] + " tokens") : "";
      const st = stM && /aborted|stopped/i.test(stM[1]) ? "已中止" : "";
      const head = [roleLabel + " #" + id, modelM ? modelM[1].trim() : "", tok, st].filter(Boolean).join(" · ");
      const rawBody = (m[4] || "").trim().replace(/^\\[Subagent aborted\\]\\s*/i, "");
      const body = (!rawBody || /^\\(empty output\\)$/i.test(rawBody)) ? "子代理未返回正文输出（可能已被中途打断）。" : rawBody;
      return head + "\\n\\n" + body;
    }

    function describeTool(toolName, args) {
      let n = String(toolName || "").toLowerCase();
      let a = (args && typeof args === "object") ? args : {};
      if ((n === "call_deferred_tool" || n === "invoke_deferred_tool") && typeof a.name === "string" && a.name.trim()) {
        n = a.name.trim().toLowerCase();
        a = (a.arguments && typeof a.arguments === "object") ? a.arguments : {};
      }
      const rawPath = a.path || a.file_path || a.filePath || a.target_file || "";
      const file = rawPath ? String(rawPath).replace(/\\\\/g, "/").split("/").filter(Boolean).pop() : "";
      if (n === "load_skill") return a.name ? "加载技能 · " + String(a.name).slice(0, 28) : "加载技能";
      if (n === "memory_write") return a.topic ? "保存记忆 · " + String(a.topic).slice(0, 28) + ".md" : "保存长期记忆";
      if (n === "memory_read") return a.topic ? "读取记忆 · " + String(a.topic).slice(0, 28) + ".md" : "读取记忆索引";
      if (n === "codebase_search") return a.query ? "语义检索 · " + String(a.query).slice(0, 30) : "语义检索代码库";
      if (n === "symbol_graph") return (a.file || a.symbol) ? "符号依赖图 · " + String(a.file || a.symbol).slice(0, 26) : "分析符号依赖图";
      if (n === "find_symbol") return a.name ? "定位符号 · " + String(a.name).slice(0, 28) : "定位符号定义";
      if (n === "search_tools" || n === "tool_search") return a.query ? "发现工具 · " + String(a.query).slice(0, 28) : "列出可用扩展工具";
      if (n === "delegate_acp_agent") return a.agent ? "ACP 委派 · " + String(a.agent).slice(0, 24) : "ACP 委派外部 Harness";
      if (n === "run_acp_pipeline") return "ACP 跨 Harness 节点流水线";
      if (n === "adversarial_review") return a.mode === "ultrareview" ? "多模型对抗审查" : "多视角代码审查";
      if (n === "verify_work") return a.model ? "独立验收 (" + String(a.model).slice(0, 20) + ")" : "独立只读验收";
      if (n === "web_smoke_check") return a.url ? "页面检查 · " + String(a.url).replace(/^https?:\\/\\//, "").slice(0, 26) : "页面检查";
      if (n === "mcp_list_resources") return "列出 MCP 资源";
      if (n === "mcp_read_resource") return a.uri ? "读取 MCP 资源 · " + String(a.uri).slice(0, 24) : "读取 MCP 资源";
      if (n === "start_background_task") return a.label ? "启动后台 · " + String(a.label).slice(0, 24) : "启动后台任务";
      if (n === "read_task_output") return "查看后台日志";
      if (n === "stop_background_task") return "停止后台任务";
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
      if (n === "spawn_subagent" || n === "delegate_subagent") {
        const rl = formatSubRole(a.role);
        return a.name ? "委派 " + rl + " · " + String(a.name).slice(0, 20) : "委派 " + rl;
      }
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
    }`;
}
