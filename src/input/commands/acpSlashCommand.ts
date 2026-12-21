/**
 * ACP Slash Command Handler (`/acp ...`, `/wf ...`).
 *
 * Extracted from AgentController to keep slash command dispatch modular and
 * testable. Supports:
 * - `/acp` / `/acp list`
 * - `/acp workflows`
 * - `/acp workflow <id> <goal>` (with `[会话变量: k=v; ...]` extraction)
 * - `/acp pipe a -> b :: <goal>`
 * - `/acp run <agentId> [--model M] [--provider P] <prompt>` (with auto-BYOK fallback)
 */

import type { DanCoderConfig } from "../../contracts/types.js";
import {
  AcpHarnessManager,
  parsePipeShorthand,
  type AcpWorkflowNode,
} from "../../extensions/acpHarnessManager.js";

export interface AcpSlashCommandHost {
  acpHarness: AcpHarnessManager;
  config: DanCoderConfig;
  getRecentSessionMessages: (limit: number) => Array<{ role: string; content: string }>;
  getActiveAbortSignal: () => AbortSignal | undefined;
}

export async function executeAcpSlashCommand(
  host: AcpSlashCommandHost,
  arg: string,
): Promise<string> {
  const trimmed = arg.trim();
  if (!trimmed || trimmed === "list") {
    return host.acpHarness.formatStatusSummary();
  }

  if (trimmed === "workflows") {
    const list = host.acpHarness.listWorkflows();
    return [
      "### 可用 ACP 多节点工作流（DAG）",
      ...list.map(
        (w) =>
          `- **${w.id}**（${w.name}） · ${w.nodes.map((n) => `${n.name}[${n.agent}]`).join(" → ")}${w.description ? `\n  - ${w.description}` : ""}`,
      ),
      "",
      "运行模板：`/wf <id> <任务目标>`（或 `/acp workflow <id> <任务目标>`）",
    ].join("\n");
  }

  if (trimmed.startsWith("workflow ")) {
    const rest = trimmed.slice("workflow ".length).trim();
    const spaceIdx = rest.indexOf(" ");
    const wfId = spaceIdx > 0 ? rest.slice(0, spaceIdx).trim() : rest;
    let goal = spaceIdx > 0 ? rest.slice(spaceIdx + 1).trim() : "";
    const wf = host.acpHarness.listWorkflows().find((w) => w.id === wfId);
    if (!wf || !goal) {
      return "用法：`/wf <workflowId> <任务目标>`（可用 `/wf` 查看模板 ID）";
    }
    // Extract structured Chatflow session variables `[会话变量: k=v; ...]` (prefix or suffix) into inputs
    const parsedInputs: Record<string, string> = {};
    const varBlock = /\[会话变量:\s*([^\]]+)\]/.exec(goal);
    if (varBlock) {
      goal = `${goal.slice(0, varBlock.index)} ${goal.slice(varBlock.index + varBlock[0].length)}`.trim();
      const rawPairs =
        varBlock[1].includes(";") || varBlock[1].includes("；")
          ? varBlock[1].split(/[;；]/)
          : varBlock[1].split(/[,，](?=\s*[a-zA-Z0-9_-]+\s*=)/);
      for (const pair of rawPairs) {
        const eq = pair.indexOf("=");
        if (eq > 0) {
          const k = pair.slice(0, eq).trim();
          const v = pair.slice(eq + 1).trim();
          if (k) parsedInputs[k] = v;
        }
      }
    }
    const recentTurns = host
      .getRecentSessionMessages(6)
      .map((m) => {
        const label = m.role === "user" ? "用户" : "助手";
        const text = String(m.content || "")
          .replace(/<!--\s*DANCODER_WF_REPORT:[\s\S]*?-->/g, "")
          .trim();
        return text ? `${label}: ${text.length > 350 ? `${text.slice(0, 350)}...` : text}` : "";
      })
      .filter(Boolean)
      .join("\n");
    const report = await host.acpHarness.runPipeline({
      workflowId: wf.id,
      workflowName: wf.name,
      goal,
      inputs: Object.keys(parsedInputs).length > 0 ? parsedInputs : undefined,
      chatSummary: recentTurns || undefined,
      nodes: wf.nodes,
      abortSignal: host.getActiveAbortSignal(),
    });
    return host.acpHarness.formatPipelineReportMarkdown(report);
  }

  if (trimmed.startsWith("pipe ")) {
    const parsed = parsePipeShorthand(trimmed.slice("pipe ".length));
    if (!parsed) {
      return "用法：`/acp pipe gemini -> claude-code -> codex :: <任务目标>`";
    }
    const nodes: AcpWorkflowNode[] = parsed.agents.map((ag, idx) => ({
      id: `step_${idx + 1}`,
      name: `阶段 ${idx + 1}`,
      agent: ag,
      dependsOn: idx > 0 ? [`step_${idx}`] : [],
      promptTemplate:
        idx === 0
          ? `请完成以下目标的第 1 阶段工作：\n\n{{goal}}`
          : `请基于上游阶段的产出继续推进目标：\n\n[原始目标]\n{{goal}}\n\n[上游产出]\n{{prev_output}}`,
    }));
    const report = await host.acpHarness.runPipeline({
      workflowName: parsed.agents.join(" → "),
      goal: parsed.goal,
      nodes,
      abortSignal: host.getActiveAbortSignal(),
    });
    return host.acpHarness.formatPipelineReportMarkdown(report);
  }

  if (trimmed.startsWith("run ")) {
    const rest = trimmed.slice("run ".length).trim();
    const spaceIdx = rest.indexOf(" ");
    if (spaceIdx <= 0) {
      return "用法：`/acp run <agentId> [--model <模型>] [--provider <供应商>] <任务提示>`";
    }
    const agentId = rest.slice(0, spaceIdx).trim();
    let prompt = rest.slice(spaceIdx + 1).trim();
    let explicitModel: string | undefined;
    let explicitEffort: string | undefined;
    let explicitMode: string | undefined;
    let explicitProvider: string | undefined;
    while (prompt.startsWith("--")) {
      const mModel = /^--model\s+(\S+)\s+([\s\S]+)$/.exec(prompt);
      if (mModel) {
        explicitModel = mModel[1].trim();
        prompt = mModel[2].trim();
        continue;
      }
      const mEffort = /^--effort\s+(\S+)\s+([\s\S]+)$/.exec(prompt);
      if (mEffort) {
        explicitEffort = mEffort[1].trim();
        prompt = mEffort[2].trim();
        continue;
      }
      const mMode = /^--mode\s+(\S+)\s+([\s\S]+)$/.exec(prompt);
      if (mMode) {
        explicitMode = mMode[1].trim();
        prompt = mMode[2].trim();
        continue;
      }
      const mProv = /^--provider\s+(\S+)\s+([\s\S]+)$/.exec(prompt);
      if (mProv) {
        explicitProvider = mProv[1].trim();
        prompt = mProv[2].trim();
        continue;
      }
      break;
    }
    if (!prompt) {
      return "用法：`/acp run <agentId> [--model <模型>] [--effort <强度>] [--mode <权限>] [--provider <供应商>] <任务提示>`";
    }
    const abortSignal = host.getActiveAbortSignal();
    const runOpts = {
      provider: explicitProvider,
      model: explicitModel,
      effort: explicitEffort ?? (agentId === "antigravity" ? host.config.reasoningEffort : undefined),
      permissionMode: explicitMode ?? host.config.permissionMode,
      reuseSession: true,
      abortSignal,
    };
    let res;
    let usedModel = explicitModel || "";
    let isByok = Boolean(explicitProvider || (explicitModel && agentId !== "antigravity"));
    try {
      res = await host.acpHarness.runAgent(agentId, prompt, runOpts);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const canAutoByok =
        !explicitModel &&
        !explicitProvider &&
        agentId !== "dancoder" &&
        agentId !== "antigravity" &&
        Boolean(host.config.apiKey && host.config.baseUrl && host.config.model) &&
        /authentication required|not logged in|please run \/login|unauthorized|\b401\b|exited \(code=1\)/i.test(
          errMsg,
        );
      if (!canAutoByok) throw err;
      usedModel = host.config.model;
      isByok = true;
      res = await host.acpHarness.runAgent(agentId, prompt, {
        model: host.config.model,
        abortSignal,
      });
    }
    const modelTag = usedModel ? (isByok ? ` · BYOK:${usedModel}` : ` · ${usedModel}`) : "";
    return `[ACP:${agentId}${modelTag} · ${res.stopReason} · ${(res.durationMs / 1000).toFixed(1)}s]\n\n${res.text || "(无文本输出)"}`;
  }

  return host.acpHarness.formatStatusSummary();
}
