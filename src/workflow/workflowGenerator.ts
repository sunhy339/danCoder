import type { LLMProvider } from "../contracts/types.js";
import { collectAssistantStep } from "../core/llmProvider.js";
import { sanitizeWorkflowId, validateWorkflowDag } from "./dagValidator.js";
import type { AcpAgentStatus, AcpWorkflowDefinition, AcpWorkflowNode } from "./types.js";

/**
 * Uses an LLM to synthesize a validated multi-harness DAG workflow directly from
 * a natural-language user description. Unknown agents automatically fall back to "dancoder".
 */
export async function generateWorkflowFromDescription(
  description: string,
  agents: readonly AcpAgentStatus[],
  provider: LLMProvider,
  model: string,
  abortSignal?: AbortSignal,
): Promise<{ ok: boolean; workflow?: AcpWorkflowDefinition; error?: string }> {
  const cleanDesc = description.trim();
  if (!cleanDesc) {
    return { ok: false, error: "请先输入你想要编排的工作流描述。" };
  }

  const knownAgentIds = new Set(agents.map((a) => a.id));
  const agentCatalog = agents
    .map((a) => `- "${a.id}": ${a.name} (${a.available ? "installed/available" : "configured"}) — ${a.description ?? ""}`)
    .join("\n");

  try {
    const step = await collectAssistantStep(
      provider.stream({
        model,
        reasoningEffort: "none",
        stablePrefix: [
          "You are a DAG Workflow Architect for DanCoder's multi-harness ACP orchestrator.",
          "Convert the user's natural-language request into a clean, acyclic DAG workflow JSON.",
          "Rules:",
          "1. Choose each node's `agent` strictly from the available harness IDs listed below (prefer matching harnesses the user mentions; default to 'dancoder' when unspecified).",
          "2. Use `dependsOn` to express execution order; independent tasks MUST share the same upstream dependency so they run in parallel.",
          "3. Every `promptTemplate` should be concise, actionable Chinese (or match user language) and use `{{goal}}`, `{{prev_output}}`, or `{{node.<id>.output}}` to pass context.",
          "4. Keep 2 to 8 nodes with short snake_case or kebab-case IDs.",
          '5. Respond STRICTLY with valid JSON: {"id":"short-slug","name":"中文标题","description":"一句话说明","nodes":[{"id":"design","name":"架构设计","agent":"gemini","dependsOn":[],"promptTemplate":"..."}]}',
        ].join("\n"),
        messages: [
          {
            role: "user",
            content: `Available Harnesses:\n${agentCatalog}\n\nUser Workflow Request:\n${cleanDesc}`,
          },
        ],
        tools: [],
        abortSignal,
      }),
      {},
      abortSignal,
    );

    const raw = step.text.trim();
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const cand = fenced ? fenced[1].trim() : raw;
    const b1 = cand.indexOf("{");
    const b2 = cand.lastIndexOf("}");
    if (b1 === -1 || b2 <= b1) {
      return { ok: false, error: "模型未返回合法的 JSON 编排结构，请重试或补充描述。" };
    }
    const parsed = JSON.parse(cand.slice(b1, b2 + 1)) as Record<string, unknown>;
    const rawNodes = Array.isArray(parsed.nodes) ? (parsed.nodes as Array<Record<string, unknown>>) : [];
    if (rawNodes.length === 0) {
      return { ok: false, error: "生成的编排图不包含任何节点。" };
    }

    const usedIds = new Set<string>();
    const nodes: AcpWorkflowNode[] = [];
    for (let i = 0; i < Math.min(rawNodes.length, 10); i++) {
      const rn = rawNodes[i];
      if (!rn || typeof rn !== "object") continue;
      let id = sanitizeWorkflowId(String(rn.id ?? `node_${i + 1}`)) || `node_${i + 1}`;
      while (usedIds.has(id)) id = `${id}_${i + 1}`;
      usedIds.add(id);

      const rawAgent = String(rn.agent ?? "dancoder").trim().toLowerCase();
      const agent = knownAgentIds.has(rawAgent) ? rawAgent : "dancoder";
      const name = String(rn.name ?? id).trim().slice(0, 60) || id;
      const promptTemplate = String(rn.promptTemplate ?? "请完成节点任务：\n\n{{goal}}").trim();
      const deps = Array.isArray(rn.dependsOn)
        ? rn.dependsOn.map((d) => sanitizeWorkflowId(String(d ?? ""))).filter(Boolean)
        : [];

      nodes.push({
        id,
        name,
        agent,
        dependsOn: deps,
        promptTemplate,
        continueOnError: Boolean(rn.continueOnError),
      });
    }

    for (const n of nodes) {
      n.dependsOn = (n.dependsOn ?? []).filter((d) => usedIds.has(d) && d !== n.id);
    }

    const dagCheck = validateWorkflowDag(nodes);
    if (!dagCheck.ok) {
      return { ok: false, error: `生成的 DAG 存在依赖环路：${dagCheck.error}` };
    }

    const wfId = sanitizeWorkflowId(String(parsed.id ?? parsed.name ?? `ai-wf-${Date.now()}`)) || `ai-wf-${Date.now()}`;
    const workflow: AcpWorkflowDefinition = {
      id: wfId,
      name: String(parsed.name ?? "AI 生成编排图").trim().slice(0, 60),
      description: String(parsed.description ?? cleanDesc.slice(0, 120)).trim(),
      nodes,
      builtin: false,
    };
    return { ok: true, workflow };
  } catch (err) {
    return { ok: false, error: `AI 生成编排图失败：${(err as Error).message}` };
  }
}
