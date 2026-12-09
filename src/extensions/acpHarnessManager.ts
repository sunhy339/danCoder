import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { AcpAgentConfig, LLMProvider, ToolDefinition } from "../contracts/types.js";
import { collectAssistantStep } from "../core/llmProvider.js";
import { AcpClient, type AcpPromptResult, type AcpSessionUpdateEvent } from "./acpProtocol.js";

export interface AcpAgentStatus extends AcpAgentConfig {
  builtin: boolean;
  available: boolean;
  active: boolean;
}

export interface AcpWorkflowNode {
  id: string;
  name: string;
  /** Target harness id: "dancoder" | "claude-code" | "codex" | "gemini" | "antigravity" | custom ACP id */
  agent: string;
  promptTemplate: string;
  dependsOn?: string[];
  continueOnError?: boolean;
  timeoutMs?: number;
  /** Optional persisted canvas coordinates for the visual DAG editor. */
  position?: { x: number; y: number };
}

export interface AcpWorkflowDefinition {
  id: string;
  name: string;
  description?: string;
  nodes: AcpWorkflowNode[];
  builtin?: boolean;
}

export interface AcpNodeRunResult {
  nodeId: string;
  name: string;
  agent: string;
  status: "done" | "error" | "skipped";
  output: string;
  error?: string;
  durationMs: number;
  sessionId?: string;
}

export interface AcpPipelineRunReport {
  runId: string;
  workflowName: string;
  goal: string;
  createdAt: number;
  durationMs: number;
  ok: boolean;
  nodes: AcpNodeRunResult[];
}

export type AcpPipelineProgressEvent =
  | { type: "pipeline_start"; runId: string; workflowName: string; totalNodes: number }
  | { type: "node_start"; nodeId: string; name: string; agent: string }
  | { type: "node_done"; result: AcpNodeRunResult }
  | { type: "node_error"; result: AcpNodeRunResult }
  | { type: "node_skipped"; result: AcpNodeRunResult }
  | { type: "pipeline_done"; report: AcpPipelineRunReport };

export type LocalDanCoderRunner = (
  prompt: string,
  abortSignal?: AbortSignal,
) => Promise<{ text: string; sessionId?: string }>;

export const DEFAULT_ACP_AGENTS: AcpAgentConfig[] = [
  {
    id: "dancoder",
    name: "DanCoder（内置 Harness）",
    description: "本地内置 DanCoder Agent，零进程开销，完整复用本地工具、记忆与技能",
    permissionPolicy: "auto-allow",
  },
  {
    id: "claude-code",
    name: "Claude Code (ACP)",
    description: "Anthropic Claude Code 原生 Harness（通过 @zed-industries/claude-code-acp 桥接）",
    command: "npx",
    args: ["-y", "@zed-industries/claude-code-acp"],
    permissionPolicy: "auto-allow",
    timeoutMs: 180_000,
  },
  {
    id: "codex",
    name: "OpenAI Codex CLI (ACP)",
    description: "OpenAI Codex CLI 原生 Harness（通过 @zed-industries/codex-acp 桥接）",
    command: "npx",
    args: ["-y", "@zed-industries/codex-acp"],
    permissionPolicy: "auto-allow",
    timeoutMs: 180_000,
  },
  {
    id: "gemini",
    name: "Gemini CLI (原生 ACP)",
    description: "Google Gemini CLI 原生 ACP 模式（gemini --experimental-acp）",
    command: "gemini",
    args: ["--experimental-acp"],
    permissionPolicy: "auto-allow",
    timeoutMs: 180_000,
  },
  {
    id: "antigravity",
    name: "Antigravity (ACP)",
    description: "Google Antigravity CLI / 自定义本地 ACP 适配器（可在 config.acpAgents 中自定义命令）",
    command: "agy",
    args: ["acp"],
    permissionPolicy: "auto-allow",
    timeoutMs: 180_000,
  },
];

export const BUILTIN_ACP_WORKFLOWS: AcpWorkflowDefinition[] = [
  {
    id: "design-code-review",
    name: "设计 → 实现 → 对抗审查 → 验证",
    description: "经典跨 Harness 协作流水线：可自由将各节点支配给 Gemini / Claude Code / Codex / DanCoder",
    builtin: true,
    nodes: [
      {
        id: "design",
        name: "架构与方案设计",
        agent: "gemini",
        promptTemplate: "请针对以下目标调研当前代码库并输出简洁可执行的技术设计方案（含改动文件清单与边界条件）：\n\n{{goal}}",
      },
      {
        id: "implement",
        name: "编码实现",
        agent: "claude-code",
        dependsOn: ["design"],
        promptTemplate: "请严格基于以下设计方案完成代码实现与单元测试：\n\n[原始目标]\n{{goal}}\n\n[设计方案]\n{{node.design.output}}",
      },
      {
        id: "review",
        name: "对抗代码审查",
        agent: "codex",
        dependsOn: ["implement"],
        promptTemplate: "请对当前实现进行严格的安全、边界条件与回归审查，列出必须修复的缺陷：\n\n[原始目标]\n{{goal}}\n\n[实现说明]\n{{node.implement.output}}",
      },
      {
        id: "verify",
        name: "汇总验收",
        agent: "dancoder",
        dependsOn: ["review"],
        promptTemplate: "请结合审查意见验证当前改动并输出最终交付结论：\n\n[审查意见]\n{{node.review.output}}",
      },
    ],
  },
];

function sanitizeWorkflowId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function isCommandAvailable(command: string): boolean {
  if (!command) return false;
  if (path.isAbsolute(command)) {
    return fs.existsSync(command);
  }
  try {
    const checker = process.platform === "win32" ? "where" : "which";
    execFileSync(checker, [command], {
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 1500,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates DAG structure (unique IDs, valid dependency refs, acyclic via Kahn's algorithm).
 */
export function validateWorkflowDag(nodes: readonly AcpWorkflowNode[]): { ok: boolean; error?: string } {
  if (nodes.length === 0) {
    return { ok: false, error: "Workflow must contain at least one node." };
  }
  const byId = new Map<string, AcpWorkflowNode>();
  for (const n of nodes) {
    if (!n.id?.trim()) return { ok: false, error: "Every workflow node must have a non-empty id." };
    if (byId.has(n.id)) return { ok: false, error: `Duplicate workflow node id: "${n.id}".` };
    byId.set(n.id, n);
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    dependents.set(n.id, []);
  }
  for (const n of nodes) {
    for (const dep of n.dependsOn ?? []) {
      if (!byId.has(dep)) {
        return { ok: false, error: `Node "${n.id}" depends on unknown node "${dep}".` };
      }
      if (dep === n.id) {
        return { ok: false, error: `Node "${n.id}" cannot depend on itself.` };
      }
      inDegree.set(n.id, (inDegree.get(n.id) ?? 0) + 1);
      dependents.get(dep)!.push(n.id);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    for (const next of dependents.get(cur) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  if (visited !== nodes.length) {
    return { ok: false, error: "Workflow DAG contains a dependency cycle." };
  }
  return { ok: true };
}

/**
 * Parses shorthand chain syntax:
 *   "gemini -> claude-code -> codex :: 实现登录限流"
 */
export function parsePipeShorthand(raw: string): { agents: string[]; goal: string } | null {
  const sepIdx = raw.indexOf("::");
  if (sepIdx === -1) return null;
  const chainPart = raw.slice(0, sepIdx).trim();
  const goal = raw.slice(sepIdx + 2).trim();
  if (!chainPart || !goal) return null;
  const agents = chainPart
    .split(/\s*->\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (agents.length === 0) return null;
  return { agents, goal };
}

function renderNodePrompt(
  template: string,
  goal: string,
  outputsById: ReadonlyMap<string, string>,
  directDeps: readonly string[],
): string {
  const prevOutput =
    directDeps.length > 0
      ? directDeps
          .map((id) => {
            const val = outputsById.get(id) ?? "";
            return directDeps.length > 1 ? `### [${id}]\n${val}` : val;
          })
          .join("\n\n")
      : "";

  let rendered = template
    .replace(/\{\{\s*goal\s*\}\}/g, goal)
    .replace(/\{\{\s*prev_output\s*\}\}/g, prevOutput);

  rendered = rendered.replace(/\{\{\s*node\.([a-zA-Z0-9_-]+)\.output\s*\}\}/g, (_m, id: string) => {
    return outputsById.get(id) ?? "";
  });

  return rendered;
}

/**
 * Manages built-in + custom ACP harnesses and executes multi-harness DAG node workflows.
 */
export class AcpHarnessManager {
  private readonly configs = new Map<string, AcpAgentConfig>();
  private readonly clients = new Map<string, AcpClient>();
  private readonly sessions = new Map<string, string>(); // agentId -> latest sessionId

  constructor(
    private readonly workspaceRoot: string,
    customAgents: AcpAgentConfig[] = [],
    private readonly localRunner?: LocalDanCoderRunner,
  ) {
    for (const def of DEFAULT_ACP_AGENTS) {
      this.configs.set(def.id, { ...def });
    }
    for (const custom of customAgents) {
      if (!custom?.id?.trim()) continue;
      this.configs.set(custom.id.trim(), { ...custom, id: custom.id.trim() });
    }
  }

  listAgents(): AcpAgentStatus[] {
    const builtinIds = new Set(DEFAULT_ACP_AGENTS.map((a) => a.id));
    const out: AcpAgentStatus[] = [];
    for (const cfg of this.configs.values()) {
      if (cfg.disabled) continue;
      const isLocal = cfg.id === "dancoder" && !cfg.command;
      const client = this.clients.get(cfg.id);
      out.push({
        ...cfg,
        builtin: builtinIds.has(cfg.id),
        available: isLocal ? true : isCommandAvailable(cfg.command ?? ""),
        active: isLocal ? true : Boolean(client?.isAlive()),
      });
    }
    return out;
  }

  getAgentConfig(agentId: string): AcpAgentConfig | undefined {
    return this.configs.get(agentId.trim());
  }

  private async getOrCreateClient(agentId: string): Promise<AcpClient> {
    const cfg = this.configs.get(agentId);
    if (!cfg) {
      throw new Error(
        `Unknown ACP agent "${agentId}". Available: ${[...this.configs.keys()].join(", ")}`,
      );
    }
    if (cfg.disabled) {
      throw new Error(`ACP agent "${agentId}" is disabled.`);
    }
    let client = this.clients.get(agentId);
    if (!client) {
      client = new AcpClient(cfg, this.workspaceRoot);
      this.clients.set(agentId, client);
    }
    await client.connect();
    return client;
  }

  async runAgent(
    agentId: string,
    prompt: string,
    opts?: {
      sessionId?: string;
      reuseSession?: boolean;
      cwd?: string;
      timeoutMs?: number;
      abortSignal?: AbortSignal;
      onUpdate?: (ev: AcpSessionUpdateEvent) => void;
    },
  ): Promise<AcpPromptResult> {
    const cleanId = agentId.trim();
    const cfg = this.configs.get(cleanId);
    if (!cfg) {
      throw new Error(
        `Unknown ACP agent "${cleanId}". Available: ${[...this.configs.keys()].join(", ")}`,
      );
    }

    // Built-in local DanCoder runner (in-process, zero spawn overhead)
    if (cleanId === "dancoder" && !cfg.command) {
      if (!this.localRunner) {
        throw new Error("Local DanCoder runner is not attached to AcpHarnessManager.");
      }
      const startMs = Date.now();
      const res = await this.localRunner(prompt, opts?.abortSignal);
      return {
        sessionId: res.sessionId ?? "dancoder-local",
        stopReason: opts?.abortSignal?.aborted ? "cancelled" : "end_turn",
        text: res.text,
        thoughts: "",
        toolEvents: [],
        durationMs: Date.now() - startMs,
      };
    }

    const client = await this.getOrCreateClient(cleanId);
    let sid = opts?.sessionId;
    if (!sid && opts?.reuseSession) {
      sid = this.sessions.get(cleanId);
    }
    if (!sid) {
      sid = await client.createSession(opts?.cwd ?? this.workspaceRoot);
      this.sessions.set(cleanId, sid);
    }

    return client.prompt(sid, prompt, {
      timeoutMs: opts?.timeoutMs ?? cfg.timeoutMs,
      abortSignal: opts?.abortSignal,
      onUpdate: opts?.onUpdate,
    });
  }

  // ============================================================
  // Workflow Templates Persistence (.dancoder/workflows/*.json)
  // ============================================================

  private getWorkflowsDir(): string {
    return path.join(this.workspaceRoot, ".dancoder", "workflows");
  }

  private getRunsDir(): string {
    return path.join(this.workspaceRoot, ".dancoder", "acp-runs");
  }

  listWorkflows(): AcpWorkflowDefinition[] {
    const map = new Map<string, AcpWorkflowDefinition>();
    for (const wf of BUILTIN_ACP_WORKFLOWS) {
      map.set(wf.id, wf);
    }
    const dir = this.getWorkflowsDir();
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith(".json")) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as AcpWorkflowDefinition;
          if (parsed?.id && Array.isArray(parsed.nodes)) {
            map.set(parsed.id, { ...parsed, builtin: false });
          }
        } catch {
          // ignore corrupt workflow file
        }
      }
    }
    return [...map.values()];
  }

  saveWorkflow(def: AcpWorkflowDefinition): { ok: boolean; workflow?: AcpWorkflowDefinition; error?: string } {
    const id = sanitizeWorkflowId(def.id || def.name);
    if (!id) return { ok: false, error: "Workflow id/name must not be empty." };
    const check = validateWorkflowDag(def.nodes);
    if (!check.ok) return { ok: false, error: check.error };
    const saved: AcpWorkflowDefinition = {
      id,
      name: def.name?.trim() || id,
      description: def.description?.trim(),
      nodes: def.nodes,
      builtin: false,
    };
    const dir = this.getWorkflowsDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(saved, null, 2), "utf8");
    return { ok: true, workflow: saved };
  }

  deleteWorkflow(workflowId: string): { ok: boolean; error?: string } {
    const id = sanitizeWorkflowId(workflowId);
    if (!id) return { ok: false, error: "Invalid workflow id." };
    const file = path.join(this.getWorkflowsDir(), `${id}.json`);
    if (!fs.existsSync(file)) {
      return { ok: false, error: `Custom workflow "${id}" not found (built-in templates cannot be deleted).` };
    }
    try {
      fs.unlinkSync(file);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  /**
   * Uses an LLM to synthesize a validated multi-harness DAG workflow directly from
   * a natural-language user description. Unknown agents automatically fall back to "dancoder".
   */
  async generateWorkflowFromDescription(
    description: string,
    provider: LLMProvider,
    model: string,
    abortSignal?: AbortSignal,
  ): Promise<{ ok: boolean; workflow?: AcpWorkflowDefinition; error?: string }> {
    const cleanDesc = description.trim();
    if (!cleanDesc) {
      return { ok: false, error: "请先输入你想要编排的工作流描述。" };
    }

    const agents = this.listAgents();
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

      // Drop dangling dependency references before DAG cycle check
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

  private persistRunReport(report: AcpPipelineRunReport): void {
    try {
      const dir = this.getRunsDir();
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${report.runId}.json`), JSON.stringify(report, null, 2), "utf8");
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .sort();
      if (files.length > 30) {
        for (const old of files.slice(0, files.length - 30)) {
          try {
            fs.unlinkSync(path.join(dir, old));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  /**
   * Executes a DAG workflow of nodes where each node can be assigned to any ACP harness
   * (`dancoder`, `claude-code`, `codex`, `gemini`, `antigravity`, or custom).
   * Independent nodes in the same wave execute in parallel automatically.
   */
  async runPipeline(opts: {
    workflowName?: string;
    goal: string;
    nodes: AcpWorkflowNode[];
    abortSignal?: AbortSignal;
    onProgress?: (ev: AcpPipelineProgressEvent) => void;
  }): Promise<AcpPipelineRunReport> {
    const startMs = Date.now();
    const runId = `acp_run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const check = validateWorkflowDag(opts.nodes);
    if (!check.ok) {
      throw new Error(`Invalid ACP workflow DAG: ${check.error}`);
    }

    const emit = (ev: AcpPipelineProgressEvent) => {
      try {
        opts.onProgress?.(ev);
      } catch {
        // never let progress listener crash pipeline execution
      }
    };

    const wfName = opts.workflowName?.trim() || "custom-pipeline";
    emit({ type: "pipeline_start", runId, workflowName: wfName, totalNodes: opts.nodes.length });

    const remaining = new Map<string, AcpWorkflowNode>();
    for (const n of opts.nodes) remaining.set(n.id, n);

    const resultsById = new Map<string, AcpNodeRunResult>();
    const outputsById = new Map<string, string>();
    const orderedResults: AcpNodeRunResult[] = [];

    while (remaining.size > 0) {
      if (opts.abortSignal?.aborted) {
        for (const n of remaining.values()) {
          const skipped: AcpNodeRunResult = {
            nodeId: n.id,
            name: n.name,
            agent: n.agent,
            status: "skipped",
            output: "",
            error: "Pipeline aborted.",
            durationMs: 0,
          };
          resultsById.set(n.id, skipped);
          orderedResults.push(skipped);
          emit({ type: "node_skipped", result: skipped });
        }
        break;
      }

      const ready: AcpWorkflowNode[] = [];
      for (const n of remaining.values()) {
        const deps = n.dependsOn ?? [];
        const allDepsSettled = deps.every((d) => resultsById.has(d));
        if (allDepsSettled) ready.push(n);
      }
      if (ready.length === 0) break; // safety guard (already acyclic)

      for (const n of ready) remaining.delete(n.id);

      const waveResults = await Promise.all(
        ready.map(async (node): Promise<AcpNodeRunResult> => {
          const deps = node.dependsOn ?? [];
          const blockingFailedDep = deps.find((d) => {
            const depRes = resultsById.get(d);
            const depNode = opts.nodes.find((x) => x.id === d);
            return depRes && depRes.status !== "done" && !depNode?.continueOnError;
          });
          if (blockingFailedDep) {
            const skipped: AcpNodeRunResult = {
              nodeId: node.id,
              name: node.name,
              agent: node.agent,
              status: "skipped",
              output: "",
              error: `Skipped because upstream node "${blockingFailedDep}" did not succeed.`,
              durationMs: 0,
            };
            emit({ type: "node_skipped", result: skipped });
            return skipped;
          }

          const nodeStart = Date.now();
          emit({ type: "node_start", nodeId: node.id, name: node.name, agent: node.agent });
          const prompt = renderNodePrompt(node.promptTemplate, opts.goal, outputsById, deps);
          try {
            const res = await this.runAgent(node.agent, prompt, {
              timeoutMs: node.timeoutMs,
              abortSignal: opts.abortSignal,
            });
            const doneRes: AcpNodeRunResult = {
              nodeId: node.id,
              name: node.name,
              agent: node.agent,
              status: "done",
              output: res.text,
              durationMs: Date.now() - nodeStart,
              sessionId: res.sessionId,
            };
            emit({ type: "node_done", result: doneRes });
            return doneRes;
          } catch (err) {
            const errRes: AcpNodeRunResult = {
              nodeId: node.id,
              name: node.name,
              agent: node.agent,
              status: "error",
              output: "",
              error: (err as Error).message,
              durationMs: Date.now() - nodeStart,
            };
            emit({ type: "node_error", result: errRes });
            return errRes;
          }
        }),
      );

      for (const r of waveResults) {
        resultsById.set(r.nodeId, r);
        if (r.status === "done") {
          outputsById.set(r.nodeId, r.output);
        }
        orderedResults.push(r);
      }
    }

    const report: AcpPipelineRunReport = {
      runId,
      workflowName: wfName,
      goal: opts.goal,
      createdAt: Date.now(),
      durationMs: Date.now() - startMs,
      ok: orderedResults.every((r) => r.status === "done"),
      nodes: orderedResults,
    };

    this.persistRunReport(report);
    emit({ type: "pipeline_done", report });
    return report;
  }

  formatStatusSummary(): string {
    const agents = this.listAgents();
    const lines = [
      "### ACP 外部 Harness 与节点编排清单",
      ...agents.map((a) => {
        const badge = a.available ? "✅ 可用" : "⚪ 未检测到命令";
        const cmd = a.command ? `\`${a.command}${a.args?.length ? " " + a.args.join(" ") : ""}\`` : "内置进程";
        return `- **${a.id}**（${a.name}） · ${badge} · ${cmd}`;
      }),
      "",
      "快捷用法：",
      "- `/acp run <agent> <任务描述>` — 单步调用指定 Harness",
      "- `/acp pipe gemini -> claude-code -> codex :: <目标>` — 跨 Harness 串行接力",
      "- `/acp workflows` — 查看可用 DAG 节点工作流模板",
    ];
    return lines.join("\n");
  }

  formatPipelineReportMarkdown(report: AcpPipelineRunReport): string {
    const statusIcon = report.ok ? "✅ 全部节点完成" : "⚠️ 部分节点异常/跳过";
    const lines: string[] = [
      `### ACP 跨 Harness 流水线结果：${report.workflowName}`,
      `- **状态**：${statusIcon} · **总耗时**：${(report.durationMs / 1000).toFixed(1)}s · **运行 ID**：\`${report.runId}\``,
      "",
    ];
    for (const n of report.nodes) {
      const icon = n.status === "done" ? "✅" : n.status === "skipped" ? "⏭️" : "❌";
      lines.push(`#### ${icon} [${n.nodeId}] ${n.name}（支配：\`${n.agent}\`，${(n.durationMs / 1000).toFixed(1)}s）`);
      if (n.status === "done") {
        const preview = n.output.length > 1200 ? `${n.output.slice(0, 1200)}\n...(已截断)` : n.output;
        lines.push(preview || "(无文本输出)");
      } else {
        lines.push(`> ${n.error ?? "未执行"}`);
      }
      lines.push("");
    }
    return lines.join("\n").trim();
  }

  createTools(): ToolDefinition<any>[] {
    const delegateTool: ToolDefinition<{
      agent: string;
      prompt: string;
      reuse_session?: boolean;
      timeout_ms?: number;
    }> = {
      name: "delegate_acp_agent",
      description:
        "Delegate a task to an external ACP-compliant coding agent harness (e.g. 'claude-code', 'codex', 'gemini', 'antigravity', or custom ACP agent configured in config.acpAgents).",
      readOnly: false,
      riskLevel: "moderate",
      deferred: true,
      schema: z.object({
        agent: z.string().min(1),
        prompt: z.string().min(1),
        reuse_session: z.boolean().optional(),
        timeout_ms: z.number().int().min(5000).max(300_000).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          agent: { type: "string", description: "Target ACP harness id (e.g. 'claude-code', 'codex', 'gemini', 'antigravity')" },
          prompt: { type: "string", description: "Task prompt to send to the target ACP harness" },
          reuse_session: { type: "boolean", description: "Reuse existing ACP session for this agent (default false)" },
          timeout_ms: { type: "integer", description: "Optional timeout in ms (default 180000)" },
        },
        required: ["agent", "prompt"],
      },
      execute: async (args, ctx) => {
        const res = await this.runAgent(args.agent, args.prompt, {
          reuseSession: args.reuse_session,
          timeoutMs: args.timeout_ms,
          abortSignal: ctx.abortSignal,
        });
        const toolSummary =
          res.toolEvents.length > 0 ? `\n[ACP 工具调用事件: ${res.toolEvents.length} 次]` : "";
        return {
          output: `[ACP:${args.agent} · ${res.stopReason} · ${res.durationMs}ms]${toolSummary}\n\n${res.text || "(无文本输出)"}`,
        };
      },
    };

    const pipelineTool: ToolDefinition<{
      workflow_name?: string;
      goal: string;
      nodes: AcpWorkflowNode[];
    }> = {
      name: "run_acp_pipeline",
      description:
        "Execute a multi-harness DAG workflow where each node is assigned to a chosen harness ('dancoder', 'claude-code', 'codex', 'gemini', 'antigravity', or custom). Independent nodes run in parallel; prompts support {{goal}}, {{prev_output}}, and {{node.<id>.output}}.",
      readOnly: false,
      riskLevel: "moderate",
      deferred: true,
      schema: z.object({
        workflow_name: z.string().optional(),
        goal: z.string().min(1),
        nodes: z
          .array(
            z.object({
              id: z.string().min(1),
              name: z.string().min(1),
              agent: z.string().min(1),
              promptTemplate: z.string().min(1),
              dependsOn: z.array(z.string()).optional(),
              continueOnError: z.boolean().optional(),
              timeoutMs: z.number().int().min(5000).max(300_000).optional(),
            }),
          )
          .min(1)
          .max(12),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          workflow_name: { type: "string", description: "Optional workflow name" },
          goal: { type: "string", description: "Overall workflow goal (injected as {{goal}})" },
          nodes: {
            type: "array",
            description: "DAG workflow nodes specifying id, name, agent harness, promptTemplate, and optional dependsOn",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                name: { type: "string" },
                agent: { type: "string" },
                promptTemplate: { type: "string" },
                dependsOn: { type: "array", items: { type: "string" } },
                continueOnError: { type: "boolean" },
              },
              required: ["id", "name", "agent", "promptTemplate"],
            },
          },
        },
        required: ["goal", "nodes"],
      },
      execute: async (args, ctx) => {
        const report = await this.runPipeline({
          workflowName: args.workflow_name,
          goal: args.goal,
          nodes: args.nodes,
          abortSignal: ctx.abortSignal,
        });
        return {
          output: this.formatPipelineReportMarkdown(report),
          isError: !report.ok,
        };
      },
    };

    return [delegateTool, pipelineTool];
  }

  dispose(): void {
    for (const client of this.clients.values()) {
      client.dispose();
    }
    this.clients.clear();
    this.sessions.clear();
  }
}
