export type FeishuCardTemplate = "blue" | "wathet" | "indigo" | "green" | "orange" | "red" | "grey";

export interface FeishuInteractiveCard {
  config: { wide_screen_mode: boolean; enable_forward: boolean };
  header: {
    template: FeishuCardTemplate;
    title: { tag: "plain_text"; content: string };
  };
  elements: Array<
    | { tag: "markdown"; content: string }
    | { tag: "hr" }
    | { tag: "note"; elements: Array<{ tag: "plain_text"; content: string }> }
  >;
}

/**
 * Builds a clean Feishu Interactive Card (Schema 1.0, compatible with both Feishu CN & Lark Global).
 */
export function buildFeishuCard(options: {
  title: string;
  markdown: string;
  template?: FeishuCardTemplate;
  footer?: string;
}): FeishuInteractiveCard {
  const elements: FeishuInteractiveCard["elements"] = [
    { tag: "markdown", content: options.markdown.trim() || "(无内容)" },
  ];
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

export function buildFeishuHelpCard(): FeishuInteractiveCard {
  const md = [
    "**常用指令**",
    "- `/status`　查看当前选定项目、模型与运行状态",
    "- `/ws`　查看可用项目列表（`/ws 序号或名称` 一键切换）",
    "- `/agent <任务>`　在当前项目中执行完整工具链与代码操作",
    "- `/new`　开启全新会话上下文",
    "- `/stop`　立即中断当前正在运行的任务",
    "",
    "**权限远程审批**",
    "- 当工具触发高危操作审批时，机器人会推送 5 位短码卡片，回复 `yes <短码>` 允许或 `no <短码>` 拒绝。",
  ].join("\n");
  return buildFeishuCard({
    title: "DanCoder 远程助手",
    markdown: md,
    template: "indigo",
    footer: "直接发送普通消息 = 通用轻量问答（不访问本机文件） · 需要操作项目请用 /agent",
  });
}

export function buildFeishuStatusCard(statusText: string): FeishuInteractiveCard {
  const lines = statusText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = /^([^:：]+)[:：]\s*(.+)$/.exec(l);
      if (m) return `**${m[1]}**：${m[2]}`;
      return l;
    });
  return buildFeishuCard({
    title: "DanCoder 运行状态",
    markdown: lines.join("\n"),
    template: "green",
    footer: "发送 /ws 切换项目 · 发送 /help 查看全部指令",
  });
}

export function buildFeishuWorkspacesCard(wsText: string): FeishuInteractiveCard {
  const lines = wsText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^可用项目列表/.test(l) && !/^发送\s+\/ws/.test(l))
    .map((l) => (l.includes("(当前)") ? `**${l}**` : l));
  return buildFeishuCard({
    title: "可用项目列表",
    markdown: lines.length > 0 ? lines.join("\n") : wsText,
    template: "blue",
    footer: "回复 /ws <序号或项目名> 切换当前项目（例如 /ws 1）",
  });
}

export function buildFeishuApprovalCard(req: {
  toolName: string;
  summary: string;
  riskLevel?: string;
  code: string;
}): FeishuInteractiveCard {
  const risk = req.riskLevel ? ` (${req.riskLevel})` : "";
  const md = [
    `**工具**：\`${req.toolName}\`${risk}`,
    `**操作详情**：${req.summary.slice(0, 260)}`,
    "",
    `回复 \`yes ${req.code}\` 允许执行，或回复 \`no ${req.code}\` 拒绝。`,
  ].join("\n");
  return buildFeishuCard({
    title: "DanCoder 权限审批请求",
    markdown: md,
    template: "orange",
    footer: `审批短码：${req.code} · 也可在桌面端同步确认`,
  });
}

/**
 * Picks the appropriate Feishu interactive card based on command context and reply text.
 */
export function buildFeishuReplyCardForCommand(
  commandText: string,
  replyText: string,
): FeishuInteractiveCard {
  const cmd = commandText.trim();
  if (cmd === "/help" || cmd === "/start") return buildFeishuHelpCard();
  if (cmd === "/status") return buildFeishuStatusCard(replyText);
  if (cmd === "/ws" || cmd === "/projects") return buildFeishuWorkspacesCard(replyText);
  if (cmd.startsWith("/ws ") || cmd.startsWith("/projects ")) {
    return buildFeishuCard({
      title: "项目切换",
      markdown: replyText,
      template: replyText.startsWith("已切换") ? "green" : "orange",
    });
  }
  if (cmd === "/agent" || cmd.startsWith("/agent ")) {
    return buildFeishuCard({
      title: "DanCoder 任务结果",
      markdown: replyText,
      template: "wathet",
    });
  }
  if (cmd === "/stop" || cmd === "/new") {
    return buildFeishuCard({
      title: "DanCoder 通知",
      markdown: replyText,
      template: "grey",
    });
  }
  return buildFeishuCard({
    title: "DanCoder",
    markdown: replyText,
    template: "wathet",
  });
}
