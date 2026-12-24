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
    "**模型与推理控制**",
    "- `/model [模型名]`　查看或一键切换当前模型（支持卡片按钮）",
    "- `/effort [档位]`　切换思考深度（`none / low / medium / high / xhigh`）",
    "- `/mode [权限]`　切换执行权限（询问 / 自动编辑 / 计划 / 跳过）",
    "- `/team [on|off]`　开启或关闭智能体团队并行协作模式",
    "",
    "**上下文与项目管理**",
    "- `/status`　查看当前运行模式、模型与可用能力",
    "- `/cost`　查看当前会话 Token、缓存命中率与费用",
    "- `/compact`　压缩当前会话上下文为摘要锚点",
    "- `/ws [0|序号]`　切换「通用模式」或绑定本地项目",
    "- `/agent <任务>`　在已绑定项目中执行完整工具链（实时刷新进度）",
    "- `/new`（或 `/reset`）清空多轮记忆并新建会话　·　`/stop` 中断任务",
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
      { tag: "button", text: { tag: "plain_text", content: "切换模型" }, type: "primary", value: { kind: "cmd", cmd: "/model" } },
      { tag: "button", text: { tag: "plain_text", content: "模式 / 项目" }, type: "default", value: { kind: "cmd", cmd: "/ws" } },
      { tag: "button", text: { tag: "plain_text", content: "思考强度" }, type: "default", value: { kind: "cmd", cmd: "/effort" } },
      { tag: "button", text: { tag: "plain_text", content: "查看费用" }, type: "default", value: { kind: "cmd", cmd: "/cost" } },
    ],
    footer: "默认通用模式（联网/生图/造文件/在线 MCP） · 操作本机项目请先 /ws 绑定再用 /agent",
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
      { tag: "button", text: { tag: "plain_text", content: "切换模型" }, type: "primary", value: { kind: "cmd", cmd: "/model" } },
      { tag: "button", text: { tag: "plain_text", content: "模式 / 项目" }, type: "default", value: { kind: "cmd", cmd: "/ws" } },
      { tag: "button", text: { tag: "plain_text", content: "使用帮助" }, type: "default", value: { kind: "cmd", cmd: "/help" } },
    ],
    footer: "直接发消息即可对话、生图、生成文件与联网检索 · 需操作本机项目请先 /ws 绑定项目",
  });
}

export function buildFeishuModelCard(current: string, models: string[]): FeishuInteractiveCard {
  const unique = Array.from(new Set([current, ...models].map((m) => m.trim()).filter(Boolean)));
  const shown = unique.slice(0, 8);
  const md = [
    `**当前模型**：\`${current || "(未设置)"}\``,
    "",
    shown.length > 0
      ? shown.map((m, i) => `${i + 1}. ${m === current ? `**${m}（当前）**` : m}`).join("\n")
      : "暂无可用模型列表，请直接发送 `/model <模型名>` 切换。",
  ].join("\n");
  const actions: FeishuCardButton[] = shown.map((m) => ({
    tag: "button",
    text: { tag: "plain_text", content: `${m === current ? "✓ " : ""}${m.slice(0, 22)}` },
    type: m === current ? "primary" : "default",
    value: { kind: "switch_model", target: m },
  }));
  return buildFeishuCard({
    title: "模型切换",
    markdown: md,
    template: "blue",
    actions: actions.length > 0 ? actions : undefined,
    footer: "点击上方按钮一键切换，或发送 /model <模型名> 切换到任意模型",
  });
}

const EFFORT_ITEMS: Array<{ value: string; label: string }> = [
  { value: "none", label: "无推理" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "超高" },
];

export function buildFeishuEffortCard(current: string): FeishuInteractiveCard {
  const curLabel = EFFORT_ITEMS.find((e) => e.value === current)?.label ?? current;
  const actions: FeishuCardButton[] = EFFORT_ITEMS.map((e) => ({
    tag: "button",
    text: { tag: "plain_text", content: `${e.value === current ? "✓ " : ""}${e.label}` },
    type: e.value === current ? "primary" : "default",
    value: { kind: "switch_effort", target: e.value },
  }));
  return buildFeishuCard({
    title: "推理思考强度",
    markdown: `**当前档位**：\`${current}\`（${curLabel}）\n\n档位越高，深度规划与自主排查越彻底；日常问答选「低/中」响应更快。`,
    template: "indigo",
    actions,
    footer: "点击按钮即时生效，或发送 /effort low|medium|high|xhigh",
  });
}

const MODE_ITEMS: Array<{ value: string; label: string; desc: string }> = [
  { value: "default", label: "询问权限", desc: "写文件和高危命令前弹出审批" },
  { value: "auto-edit", label: "自动接受编辑", desc: "文件写入自动放行，Shell 仍审批" },
  { value: "plan", label: "计划模式", desc: "仅只读分析与规划，不改文件" },
  { value: "bypass", label: "跳过权限", desc: "全自动执行（高风险，仅受信任项目）" },
];

export function buildFeishuModeCard(current: string): FeishuInteractiveCard {
  const lines = MODE_ITEMS.map(
    (m) => `- ${m.value === current ? `**${m.label}（当前）**` : m.label}（\`${m.value}\`）：${m.desc}`,
  );
  const actions: FeishuCardButton[] = MODE_ITEMS.map((m) => ({
    tag: "button",
    text: { tag: "plain_text", content: `${m.value === current ? "✓ " : ""}${m.label}` },
    type: m.value === current ? "primary" : m.value === "bypass" ? "danger" : "default",
    value: { kind: "switch_mode", target: m.value },
  }));
  return buildFeishuCard({
    title: "执行权限模式",
    markdown: lines.join("\n"),
    template: current === "bypass" ? "orange" : "blue",
    actions,
    footer: "作用于 /agent 项目任务执行，桌面端同步生效",
  });
}

export function buildFeishuCostCard(costText: string): FeishuInteractiveCard {
  return buildFeishuCard({
    title: "上下文与费用统计",
    markdown: costText.trim() || "暂无用量统计。",
    template: "wathet",
    actions: [
      { tag: "button", text: { tag: "plain_text", content: "压缩上下文" }, type: "default", value: { kind: "cmd", cmd: "/compact" } },
      { tag: "button", text: { tag: "plain_text", content: "切换模型" }, type: "default", value: { kind: "cmd", cmd: "/model" } },
    ],
    footer: "上下文过高时可点击「压缩上下文」或发送 /compact 释放空间",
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
  extra?: {
    models?: { current: string; models: string[] };
    effort?: string;
    permissionMode?: string;
  },
): FeishuInteractiveCard {
  const cmd = commandText.trim().toLowerCase();
  if (cmd === "/help" || cmd === "/start") return buildFeishuHelpCard();
  if (cmd === "/status") return buildFeishuStatusCard(replyText);
  if (cmd === "/ws" || cmd === "/projects") return buildFeishuWorkspacesCard(replyText, workspaces);
  if (cmd.startsWith("/ws ") || cmd.startsWith("/projects ")) {
    return buildFeishuCard({
      title: "项目切换",
      markdown: replyText,
      template: replyText.startsWith("已切换") || replyText.startsWith("已绑定") || replyText.startsWith("已切回") ? "green" : "orange",
    });
  }
  if (cmd === "/model" && extra?.models) {
    return buildFeishuModelCard(extra.models.current, extra.models.models);
  }
  if (cmd.startsWith("/model ")) {
    return buildFeishuCard({
      title: "模型切换",
      markdown: replyText,
      template: replyText.includes("已切换") ? "green" : "orange",
    });
  }
  if (cmd === "/effort" && extra?.effort) {
    return buildFeishuEffortCard(extra.effort);
  }
  if (cmd.startsWith("/effort ")) {
    return buildFeishuCard({
      title: "推理思考强度",
      markdown: replyText,
      template: replyText.includes("已切换") ? "green" : "orange",
    });
  }
  if (cmd === "/mode" && extra?.permissionMode) {
    return buildFeishuModeCard(extra.permissionMode);
  }
  if (cmd.startsWith("/mode ")) {
    return buildFeishuCard({
      title: "执行权限模式",
      markdown: replyText,
      template: replyText.includes("已切换") ? "green" : "orange",
    });
  }
  if (cmd === "/cost") return buildFeishuCostCard(replyText);
  if (cmd === "/compact" || cmd.startsWith("/compact ")) {
    return buildFeishuCard({ title: "上下文压缩", markdown: replyText, template: "green" });
  }
  if (cmd === "/team" || cmd.startsWith("/team ")) {
    return buildFeishuCard({ title: "智能体团队模式", markdown: replyText, template: "indigo" });
  }
  if (cmd === "/agent" || cmd.startsWith("/agent ")) {
    return buildFeishuCard({ title: "DanCoder 任务结果", markdown: replyText, template: "wathet" });
  }
  if (cmd === "/stop" || cmd === "/new" || cmd === "/clear" || cmd === "/reset") {
    return buildFeishuCard({ title: "DanCoder 通知", markdown: replyText, template: "grey" });
  }
  return buildFeishuCard({ title: "DanCoder", markdown: replyText, template: "wathet" });
}
