import fs from "node:fs";
import path from "node:path";
import type { DanCoderConfig, LLMProvider, PermissionMode, ProviderProtocol } from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { collectAssistantStep } from "../core/llmProvider.js";
import { SessionStore } from "../core/sessionStore.js";
import { listAllAgentRoles } from "../extensions/agentRoleStore.js";
import type { CheckpointManager } from "../extensions/checkpointManager.js";
import type { GoalRunner } from "../extensions/goalRunner.js";
import { computeUsageInsights, formatInsightsMarkdown } from "../extensions/insightsAnalyzer.js";
import type { MemoryStore } from "../extensions/memoryStore.js";
import type { PlanTracker } from "../extensions/planTracker.js";
import type { PluginLoader } from "../extensions/pluginLoader.js";
import { parseLoopCommandArgs, type SessionLoopManager } from "../extensions/sessionLoopManager.js";
import type { FileStateTracker } from "../tools/fileStateTracker.js";
import { saveUserProviderProfile } from "./configLoader.js";

export interface ControllerSlashHost {
  config: DanCoderConfig;
  eventBus: AgentEventBus;
  planTracker: PlanTracker;
  checkpointManager: CheckpointManager;
  sessionLoopManager: SessionLoopManager;
  goalRunner: GoalRunner;
  memoryStore: MemoryStore;
  pluginLoader: PluginLoader;
  fileStateTracker: FileStateTracker;
  getSession: () => SessionStore;
  setSession: (next: SessionStore) => void;
  getProvider: () => LLMProvider;
  isRunning: () => boolean;
  resetLoopUsage: () => void;
  applySessionPermissionMode: (mode: PermissionMode) => void;
  submitInput: (raw: string) => Promise<void>;
  maskKey: (key: string) => string;
  updateProviderRuntime: (opts: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    protocol?: ProviderProtocol;
  }) => void;
}

/**
 * Self-contained slash command handlers extracted from AgentController.submitInput
 * to keep AgentController focused on core turn orchestration.
 */
export function buildControllerSlashHandlers(host: ControllerSlashHost) {
  return {
    handleBranchCommand: (arg: string) => {
      if (host.isRunning()) {
        return "当前仍有任务在运行中，请先停止或等待本轮完成后再执行 /branch。";
      }
      const cur = host.getSession();
      const parentId = cur.sessionId;
      const forked = cur.fork(arg.trim() || undefined);
      host.setSession(forked);
      host.planTracker.switchSessionDir(forked.sessionDir);
      host.checkpointManager.switchSessionDir(forked.sessionDir);
      return [
        `### 🌿 已创建平行会话分支`,
        `- **新分支 ID**：\`${forked.sessionId}\`${arg.trim() ? `（${arg.trim()}）` : ""}`,
        `- **来源会话**：\`${parentId}\`（原会话完整保留）`,
        "",
        `现在可放心尝试新方案；随时可用 \`/resume ${parentId}\` 切回原分支。`,
      ].join("\n");
    },

    handleUndoCommand: () => {
      if (host.isRunning()) {
        return "当前仍有任务在运行中，请先停止或等待本轮完成后再执行 /undo。";
      }
      const list = host.checkpointManager.listCheckpoints();
      if (list.length === 0) {
        return "当前会话还没有可撤回的变更快照（Checkpoint）。";
      }
      const latest = list[0];
      const res = host.checkpointManager.rewindTo(latest.id);
      if (!res) return "撤回失败：未能定位最近快照。";
      host.getSession().truncateToRecordCount(res.targetRecordCount);
      return [
        `已一键撤回上一轮变更（\`${res.checkpointId}\` · "${res.promptPreview}"）。`,
        res.restoredFiles.length > 0 ? `- 恢复文件：${res.restoredFiles.join(", ")}` : "",
        res.deletedFiles.length > 0 ? `- 删除新建文件：${res.deletedFiles.join(", ")}` : "",
        res.restoredFiles.length === 0 && res.deletedFiles.length === 0
          ? "- 本轮未修改磁盘文件，仅回滚对话历史。"
          : "",
      ]
        .filter(Boolean)
        .join("\n");
    },

    handleLoopCommand: (arg: string) => {
      const parsed = parseLoopCommandArgs(arg);
      if (parsed.action === "list" || parsed.action === "help") {
        return host.sessionLoopManager.formatStatusMarkdown();
      }
      if (parsed.action === "stop") {
        const stopped = host.sessionLoopManager.stop(parsed.targetId);
        return stopped > 0
          ? `已停止 ${stopped} 个会话定时轮询任务。`
          : `未找到匹配的定时轮询任务（${parsed.targetId ?? "all"}）。`;
      }
      const job = host.sessionLoopManager.start(
        parsed.intervalMs!,
        parsed.intervalLabel!,
        parsed.command!,
        async (j) => {
          if (host.isRunning() || host.goalRunner.isRunning()) return false;
          host.eventBus.emit({
            type: "system_notice",
            level: "info",
            message: `🔁 定时轮询 [${j.id}] 触发：${j.command}`,
          });
          await host.submitInput(j.command);
          return true;
        },
      );
      return [
        `### 🔁 已启动会话定时轮询 · \`${job.id}\``,
        `- **间隔**：每 \`${job.intervalLabel}\``,
        `- **执行指令**：\`${job.command}\``,
        "",
        "提示：Agent 忙碌时会自动跳过本轮防冲突；随时可用 `/loop list` 查看或 `/loop stop all` 停止。",
      ].join("\n");
    },

    handleGrillCommand: (arg: string) => {
      host.applySessionPermissionMode("plan");
      const topic = arg.trim() || "当前正在讨论的需求与技术方案";
      return {
        output: "已进入 `/grill` 深度追问模式（只读），正在先调研代码库再逐条拷问关键决策...",
        expandedPrompt: [
          `你现在进入 **Grill（决策树深度追问）模式**，目标主题：「${topic}」。`,
          "严格遵循以下规则：",
          "1. **先查代码再发问**：凡是能通过读代码库自己确认的现状与约束，先自行查明，不要问用户本就可以查到的事实。",
          "2. **一次只问一个核心分叉**：沿着设计决策树，逐个追问边界条件、失败兜底、数据一致性、权限/兼容性与取舍；每个问题尽量给出你的推荐方案（标注推荐理由）。",
          "3. **严禁直接写代码**：在所有关键分叉都与用户对齐之前，只做调研与提问，不修改代码文件。",
          "4. 若当前支持 `ask_user_question` 工具，优先用清晰选项呈现关键决策；全部对齐后再输出精炼的《最终决策摘要》。",
        ].join("\n"),
      };
    },

    handleHandoffCommand: async (arg: string) => {
      if (host.isRunning()) {
        return "当前仍有任务在运行中，请先停止或等待本轮完成后再执行 /handoff。";
      }
      const cur = host.getSession();
      const msgs = cur.getActiveViewMessages();
      if (msgs.length === 0) return "当前会话为空，无需生成交接文档。";
      const recentTranscript = msgs
        .slice(-24)
        .map((m) => `[${m.role}] ${(typeof m.content === "string" ? m.content : "").slice(0, 600)}`)
        .join("\n\n");
      const recentFiles = host.fileStateTracker.getRecentFilePaths(12);
      const step = await collectAssistantStep(
        host.getProvider().stream({
          model: host.config.fastModel || host.config.model,
          reasoningEffort: "medium",
          stablePrefix:
            "你是资深工程交接助手。请把超长开发会话压缩为一份高密度、可直接让下一位 Agent 无缝接手的 Markdown《会话交接单》。",
          messages: [
            {
              role: "user",
              content: [
                `工作区：${host.config.workspaceRoot}`,
                recentFiles.length > 0 ? `最近触碰文件：${recentFiles.join(", ")}` : "",
                arg.trim() ? `用户指定交接重点：${arg.trim()}` : "",
                "请输出结构化交接单，必须包含：1) 核心目标；2) 已完成与关键改动文件；3) 当前未完成/阻塞项；4) 已验证的约束与踩坑教训；5) 建议接手后的第一步。",
                `会话记录节选：\n${recentTranscript}`,
              ]
                .filter(Boolean)
                .join("\n\n"),
            },
          ],
          tools: [],
        }),
        {},
      );
      const doc = (step.text || "").trim();
      if (!doc) return "生成交接文档失败：模型返回为空。";

      const handoffsDir = path.join(host.config.workspaceRoot, ".dancoder", "handoffs");
      fs.mkdirSync(handoffsDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const filePath = path.join(handoffsDir, `handoff_${stamp}.md`);
      fs.writeFileSync(filePath, doc, "utf8");

      const oldSessionId = cur.sessionId;
      const fresh = new SessionStore(host.config.sessionsDir, host.config.workspaceRoot, host.config.model);
      await fresh.appendMessageAsync({
        role: "user",
        content: `[Handoff Context from session ${oldSessionId}]\n\n${doc}`,
      });
      host.setSession(fresh);
      host.planTracker.switchSessionDir(fresh.sessionDir);
      host.checkpointManager.switchSessionDir(fresh.sessionDir);
      host.resetLoopUsage();
      host.fileStateTracker.clear();

      return [
        `### 🤝 已完成会话交接并开启干净新会话`,
        `- **新会话 ID**：\`${fresh.sessionId}\`（已注入交接上下文）`,
        `- **原会话 ID**：\`${oldSessionId}\`（完整保留）`,
        `- **交接存档**：\`${path.relative(host.config.workspaceRoot, filePath).replace(/\\/g, "/")}\``,
        "",
        doc,
      ].join("\n");
    },

    handleLearnCommand: async (arg: string) => {
      let lesson = arg.trim();
      let topic = "user-feedback";
      if (!lesson) {
        const recent = host
          .getSession()
          .getActiveViewMessages()
          .slice(-8)
          .map((m) => `[${m.role}] ${(typeof m.content === "string" ? m.content : "").slice(0, 500)}`)
          .join("\n");
        if (!recent) {
          return "用法：`/learn <要记住的规范或教训>`（或在纠正过 Agent 后直接输入 `/learn` 自动提炼）";
        }
        const step = await collectAssistantStep(
          host.getProvider().stream({
            model: host.config.fastModel || host.config.model,
            reasoningEffort: "low",
            stablePrefix:
              '从最近对话中提炼一条用户最明确纠正或强调的长期工程规范/偏好，输出 JSON：{"topic":"简短英文主题slug","note":"简洁具体的中文规则"}，不要输出多余内容。',
            messages: [{ role: "user", content: recent }],
            tools: [],
          }),
          {},
        );
        const rawText = (step.text || "").trim();
        const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
        if (jsonMatch) {
          try {
            const parsed = JSON.parse(jsonMatch[0]) as { topic?: string; note?: string };
            if (parsed.topic) topic = String(parsed.topic).trim().slice(0, 40) || topic;
            if (parsed.note) lesson = String(parsed.note).trim();
          } catch {
            lesson = rawText;
          }
        } else {
          lesson = rawText;
        }
      }
      if (!lesson) return "未能提炼出有效规则，请显式传入内容：`/learn <规则内容>`";
      host.memoryStore.writeTopic(topic, lesson.slice(0, 120), lesson, true);
      return [
        "### 🧠 已沉淀为持久记忆规则（/learn）",
        `- **主题**：\`${topic}\``,
        `- **内容**：${lesson}`,
        "",
        "后续新会话将自动加载此规则；可用 `/memory` 查看或管理全部记忆。",
      ].join("\n");
    },

    handleInsightsCommand: (arg: string) => {
      const days = Number(arg.trim()) || 7;
      return formatInsightsMarkdown(computeUsageInsights(host.config.sessionsDir, days));
    },

    handlePluginsCommand: async (arg: string) => {
      const parts = arg.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] ?? "").toLowerCase();
      if (!sub || sub === "list") return host.pluginLoader.getStatusSummary();
      if (sub === "reload") return host.pluginLoader.reloadPlugin(parts[1]);
      if (sub === "disable") return host.pluginLoader.disablePlugin(parts[1] ?? "");
      if (sub === "enable") return host.pluginLoader.enablePlugin(parts[1] ?? "");
      if (sub === "scaffold") {
        if (!parts[1]) return "Usage: /plugins scaffold <name> [description]";
        return host.pluginLoader.scaffoldPlugin(parts[1], parts.slice(2).join(" ") || undefined);
      }
      return "Usage: /plugins [list | reload [name] | enable <name> | disable <name> | scaffold <name> [desc]]";
    },

    handleAgentsCommand: () => {
      const roles = listAllAgentRoles(host.config.workspaceRoot);
      const lines = roles.map((r) => {
        const status = r.enabled === false ? "disabled" : "active";
        const modelTag = r.model === "inherit" ? "inherit" : r.model;
        const guard = r.readOnly
          ? "read-only"
          : r.disallowedTools && r.disallowedTools.length > 0
            ? `no ${r.disallowedTools.join("/")}`
            : "read-write";
        return `- ${r.name} [${r.source}, ${status}] model=${modelTag} effort=${r.reasoningEffort} (${guard})\n  ${r.description}`;
      });
      return `Configured Agent Roles (${roles.length}):\n${lines.join("\n")}`;
    },

    handleRewindCommand: (arg: string) => {
      const id = arg.trim();
      const list = host.checkpointManager.listCheckpoints();
      if (!id || id === "list") {
        if (list.length === 0) return "No checkpoints recorded in this session yet.";
        const lines = list.map((cp) => {
          const fileCount = Object.keys(cp.files).length;
          return `  ${cp.id}  [Turn ${cp.turnIndex}, ${fileCount} file(s)]  ${cp.promptPreview}`;
        });
        return `Available Checkpoints (use /rewind <id>):\n${lines.join("\n")}`;
      }
      if (host.isRunning()) {
        return "当前仍有任务在运行中，请先停止或等待本轮完成后再执行 /rewind。";
      }
      const res = host.checkpointManager.rewindTo(id);
      if (!res) return `Checkpoint "${id}" not found. Run /rewind to list available checkpoints.`;
      host.getSession().truncateToRecordCount(res.targetRecordCount);
      return [
        `Rewound to before Turn "${res.promptPreview}" (${res.checkpointId}).`,
        res.restoredFiles.length > 0 ? `  Restored files: ${res.restoredFiles.join(", ")}` : "",
        res.deletedFiles.length > 0 ? `  Deleted newly created files: ${res.deletedFiles.join(", ")}` : "",
        res.restoredFiles.length === 0 && res.deletedFiles.length === 0
          ? "  (Conversation history rewound; no files were modified in those turns.)"
          : "",
      ]
        .filter(Boolean)
        .join("\n");
    },

    handleProviderCommand: (arg: string) => {
      const parts = arg.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] ?? "").toLowerCase();
      if (!sub || sub === "list") {
        const profiles = host.config.providers
          .map((p) => `  ${p.name.padEnd(12)} ${p.baseUrl}${p.defaultModel ? ` (${p.defaultModel})` : ""}`)
          .join("\n");
        return [
          `Active Provider:`,
          `  baseUrl : ${host.config.baseUrl}`,
          `  apiKey  : ${host.maskKey(host.config.apiKey)}`,
          `  model   : ${host.config.model}`,
          ``,
          `Available Profiles (/provider use <name>):`,
          profiles,
          ``,
          `Usage:`,
          `  /provider use <name>`,
          `  /provider set <baseUrl> [apiKey] [model]`,
          `  /provider save <name>`,
        ].join("\n");
      }
      if (sub === "use" && parts[1]) {
        const name = parts[1].toLowerCase();
        const found = host.config.providers.find((p) => p.name.toLowerCase() === name);
        if (!found) {
          return `Provider profile "${parts[1]}" not found. Run /provider to see available profiles.`;
        }
        host.updateProviderRuntime({
          baseUrl: found.baseUrl,
          apiKey: found.apiKey ?? host.config.apiKey,
          model: found.defaultModel ?? host.config.model,
          protocol: found.protocol ?? "openai",
        });
        return `Switched provider to "${found.name}" (${host.config.baseUrl}, model=${host.config.model}). Run /model to pick models from this provider.`;
      }
      if (sub === "set" && parts[1]) {
        const [, baseUrl, apiKey, model] = parts;
        host.updateProviderRuntime({
          baseUrl,
          apiKey: apiKey ?? host.config.apiKey,
          model: model ?? host.config.model,
        });
        return `Updated active provider:\n  baseUrl : ${host.config.baseUrl}\n  apiKey  : ${host.maskKey(host.config.apiKey)}\n  model   : ${host.config.model}`;
      }
      if (sub === "save" && parts[1]) {
        const name = parts[1];
        const profile = {
          name,
          baseUrl: host.config.baseUrl,
          apiKey: host.config.apiKey || undefined,
          defaultModel: host.config.model,
        };
        const savedTo = saveUserProviderProfile(profile);
        const idx = host.config.providers.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
        if (idx >= 0) host.config.providers[idx] = profile;
        else host.config.providers.push(profile);
        return `Saved provider profile "${name}" to ${savedTo}.`;
      }
      return `Invalid /provider syntax. Use:\n  /provider\n  /provider use <name>\n  /provider set <baseUrl> [apiKey] [model]\n  /provider save <name>`;
    },
  };
}
