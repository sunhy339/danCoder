export type FeishuCardTemplate = "blue" | "wathet" | "indigo" | "green" | "orange" | "red" | "grey";

export interface FeishuCardButton {
  tag: "button";
  text: { tag: "plain_text"; content: string };
  type: "primary" | "danger" | "default";
  value: Record<string, string>;
}

export type FeishuCardElement =
  | { tag: "markdown"; content: string }
  | { tag: "hr" }
  | { tag: "action"; actions: FeishuCardButton[] }
  | { tag: "note"; elements: Array<{ tag: "plain_text"; content: string }> };

export interface FeishuInteractiveCard {
  config: { wide_screen_mode: boolean; enable_forward: boolean };
  header: {
    template: FeishuCardTemplate;
    title: { tag: "plain_text"; content: string };
  };
  elements: FeishuCardElement[];
}

export function buildFeishuCard(options: {
  title: string;
  markdown: string;
  template?: FeishuCardTemplate;
  actions?: FeishuCardButton[];
  footer?: string;
}): FeishuInteractiveCard {
  const elements: FeishuCardElement[] = [
    { tag: "markdown", content: options.markdown.trim() || "(无内容)" },
  ];
  if (options.actions && options.actions.length > 0) {
    elements.push({ tag: "action", actions: options.actions });
  }
  if (options.footer?.trim()) {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "note",
      elements: [{ tag: "plain_text", content: options.footer.trim() }],
    });
  }
  return {
    config: { wide_screen_mode: true, enable_forward: true },
    header: {
      template: options.template ?? "wathet",
      title: { tag: "plain_text", content: options.title },
    },
    elements,
  };
}

export function buildFeishuProgressCard(options: {
  stage: string;
  partial?: string;
  elapsedSec?: number;
  isAgent?: boolean;
}): FeishuInteractiveCard {
  const elapsedTag = options.elapsedSec && options.elapsedSec > 0 ? ` · 已耗时 ${options.elapsedSec}s` : "";
  const body = options.partial?.trim()
    ? `${options.partial.trim().slice(-2400)}\n\n*⏳ ${options.stage}${elapsedTag}*`
    : `⏳ **${options.stage}**${elapsedTag}`;
  return buildFeishuCard({
    title: options.isAgent ? "DanCoder 正在执行任务..." : "DanCoder 正在思考...",
    markdown: body,
    template: "wathet",
    footer: options.isAgent ? "进度将自动原地刷新 · 发送 /stop 可随时中断" : "回复生成中，完成后将自动更新此卡片",
  });
}

export function buildFeishuHelpCard(): FeishuInteractiveCard {
  const md = [
    "**常用指令**",
    "- `/status`　查看当前运行模式、可用能力与模型状态",
    "- `/ws`　切换「通用模式（不绑项目）」或绑定本地项目",
    "- `/agent <任务>`　在已绑定的项目中执行完整工具链（实时刷新进度）",
    "- `/new`　清空当前多轮对话记忆并开启新会话",
    "- `/stop`　立即中断当前正在运行的任务",
    "",
    "**默认通用模式能力**",
    "- 支持多轮对话、看图分析、**直接生成并发送图片**、**生成并发送文件**（Markdown / CSV / JSON / HTML / 代码等）",
    "- 支持联网搜索/抓取与在线 MCP 服务（不触碰本机项目文件）",
    "- 群聊中仅响应 `@机器人` 或斜杠指令，避免打扰群内对话",
  ].join("\n");
  return buildFeishuCard({
    title: "DanCoder 远程助手",
    markdown: md,
    template: "indigo",
    actions: [
      { tag: "button", text: { tag: "plain_text", content: "查看状态" }, type: "default", value: { kind: "cmd", cmd: "/status" } },
      { tag: "button", text: { tag: "plain_text", content: "模式 / 项目" }, type: "primary", value: { kind: "cmd", cmd: "/ws" } },
      { tag: "button", text: { tag: "plain_text", content: "清空记忆" }, type: "default", value: { kind: "cmd", cmd: "/new" } },
    ],
    footer: "默认通用模式（联网/在线 MCP，不访问本机文件） · 操作项目请先 /ws 绑定再用 /agent",
  });
}

export function buildFeishuStatusCard(statusText: string): FeishuInteractiveCard {
  const lines = statusText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = /^([^:：]+)[:：]\s*(.+)$/.exec(l);
      return m ? `**${m[1]}**：${m[2]}` : l;
    });
  return buildFeishuCard({
    title: "DanCoder 运行状态",
    markdown: lines.join("\n"),
    template: "green",
    actions: [
      { tag: "button", text: { tag: "plain_text", content: "模式 / 项目" }, type: "default", value: { kind: "cmd", cmd: "/ws" } },
      { tag: "button", text: { tag: "plain_text", content: "使用帮助" }, type: "default", value: { kind: "cmd", cmd: "/help" } },
    ],
    footer: "直接发消息即可对话与联网检索 · 需操作本机项目请先 /ws 绑定项目",
  });
}

export function buildFeishuWorkspacesCard(
  wsText: string,
  items?: Array<{ id?: string; name: string; active: boolean }>,
): FeishuInteractiveCard {
  const lines = items && items.length > 0
    ? items.map((w, i) => `${w.id ?? i + 1}. ${w.active ? `**${w.name}（当前）**` : w.name}`)
    : wsText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/^可用项目列表/.test(l) && !/^发送\s+\/ws/.test(l))
        .map((l) => (l.includes("(当前)") ? `**${l}**` : l));

  const actions: FeishuCardButton[] = (items ?? []).slice(0, 8).map((w, i) => ({
    tag: "button",
    text: { tag: "plain_text", content: `${w.active ? "✓ " : ""}${w.name.slice(0, 16)}` },
    type: w.active ? "primary" : "default",
    value: { kind: "switch_ws", target: w.id ?? String(i + 1) },
  }));

  return buildFeishuCard({
    title: "运行模式与项目切换",
    markdown: lines.length > 0 ? lines.join("\n") : wsText,
    template: "blue",
    actions: actions.length > 0 ? actions : undefined,
    footer: "点击上方按钮或回复 /ws 0 切回通用模式，/ws <序号> 绑定本地项目",
  });
}

export function buildFeishuApprovalCard(req: {
  toolName: string;
  summary: string;
  riskLevel?: string;
  code: string;
  resolved?: "allow" | "deny";
}): FeishuInteractiveCard {
  const risk = req.riskLevel ? ` (${req.riskLevel})` : "";
  const statusLine =
    req.resolved === "allow"
      ? "\n\n✅ **已允许执行**"
      : req.resolved === "deny"
        ? "\n\n❌ **已拒绝执行**"
        : `\n\n点击下方按钮立即响应，或回复 \`yes ${req.code}\` / \`no ${req.code}\`。`;
  const md = `**工具**：\`${req.toolName}\`${risk}\n**操作详情**：${req.summary.slice(0, 260)}${statusLine}`;
  return buildFeishuCard({
    title: req.resolved ? "DanCoder 权限审批（已处理）" : "DanCoder 权限审批请求",
    markdown: md,
    template: req.resolved === "allow" ? "green" : req.resolved === "deny" ? "grey" : "orange",
    actions: req.resolved
      ? undefined
      : [
          { tag: "button", text: { tag: "plain_text", content: "允许执行" }, type: "primary", value: { kind: "approval", behavior: "allow", code: req.code } },
          { tag: "button", text: { tag: "plain_text", content: "拒绝" }, type: "danger", value: { kind: "approval", behavior: "deny", code: req.code } },
        ],
    footer: `审批短码：${req.code} · 也可在桌面端同步确认`,
  });
}

export function buildFeishuReplyCardForCommand(
  commandText: string,
  replyText: string,
  workspaces?: Array<{ id?: string; name: string; active: boolean }>,
): FeishuInteractiveCard {
  const cmd = commandText.trim();
  if (cmd === "/help" || cmd === "/start") return buildFeishuHelpCard();
  if (cmd === "/status") return buildFeishuStatusCard(replyText);
  if (cmd === "/ws" || cmd === "/projects") return buildFeishuWorkspacesCard(replyText, workspaces);
  if (cmd.startsWith("/ws ") || cmd.startsWith("/projects ")) {
    return buildFeishuCard({
      title: "项目切换",
      markdown: replyText,
      template: replyText.startsWith("已切换") ? "green" : "orange",
    });
  }
  if (cmd === "/agent" || cmd.startsWith("/agent ")) {
    return buildFeishuCard({ title: "DanCoder 任务结果", markdown: replyText, template: "wathet" });
  }
  if (cmd === "/stop" || cmd === "/new") {
    return buildFeishuCard({ title: "DanCoder 通知", markdown: replyText, template: "grey" });
  }
  return buildFeishuCard({ title: "DanCoder", markdown: replyText, template: "wathet" });
}
