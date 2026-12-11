import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { AcpAgentConfig, ImageAttachment, LLMProvider, ToolDefinition } from "../contracts/types.js";
import { collectAssistantStep } from "../core/llmProvider.js";
import { AcpClient, type AcpPromptResult, type AcpSessionUpdateEvent } from "./acpProtocol.js";

export interface AcpAgentStatus extends AcpAgentConfig {
  builtin: boolean;
  available: boolean;
  active: boolean;
}

export type AcpWorkflowNodeKind =
  | "start"
  | "agent"
  | "shell"
  | "approval"
  | "condition"
  | "loop"
  | "merge"
  | "end"
  | "tool"
  | "review"
  | "iteration"
  | "image_gen"
  | "http"
  | "subworkflow";

export type AcpNodePermissionMode = "chat" | "readonly" | "workspace-write" | "auto";

export interface AcpStartInputField {
  key: string;
  label: string;
  type: "text" | "textarea" | "select" | "boolean" | "file";
  defaultValue?: string;
  options?: string[];
  placeholder?: string;
}

export interface AcpWorkflowNode {
  id: string;
  name: string;
  /** Node execution type (default: "agent"). */
  kind?: AcpWorkflowNodeKind;
  /** Target harness id: "dancoder" | "claude-code" | "codex" | "gemini" | "antigravity" | custom ACP id */
  agent: string;
  /** Optional fallback harness id automatically used when primary agent fails (e.g. unauthenticated or unavailable). */
  fallbackAgent?: string;
  promptTemplate: string;
  dependsOn?: string[];
  /** Optional branch port mapping from upstream condition nodes: { [upstreamId]: "true" | "false" }. */
  dependsOnBranches?: Record<string, "true" | "false">;
  continueOnError?: boolean;
  timeoutMs?: number;
  /** Automatic retries on failure (0..3). */
  retries?: number;
  /** Optional relative/absolute working directory override. */
  cwd?: string;
  /** Execution permission hint for agent nodes. */
  permissionMode?: AcpNodePermissionMode;
  /** Structured input schema when kind === "start". */
  inputSchema?: AcpStartInputField[];
  /** Shell command when kind === "shell". Supports {{goal}}, {{input.<key>}}, {{node.<id>.output}}. */
  shellCommand?: string;
  /** Human approval prompt when kind === "approval". */
  approvalPrompt?: string;
  /** Optional explicit context variable reference (e.g. "{{node.design.text}}" or "{{node.code.git_diff}}"). */
  contextVariable?: string;
  /** Optional explicit variable reference for condition evaluation (default: "{{prev_output}}"). */
  conditionVariable?: string;
  /** Condition pattern when kind === "condition". */
  conditionPattern?: string;
  /** Condition match mode when kind === "condition" (default: "contains"). */
  conditionMode?:
    | "contains"
    | "not_contains"
    | "regex"
    | "non_empty"
    | "equals"
    | "not_equals"
    | "gt"
    | "lt"
    | "is_true"
    | "is_false";
  /** Loop self-healing settings when kind === "loop". */
  loopMaxIterations?: number;
  loopVerifyCommand?: string;
  loopStopPattern?: string;
  /** Parallel merge strategy when kind === "merge". */
  mergeStrategy?: "concat" | "first_success" | "json";
  /** End node output action when kind === "end". */
  outputFilePath?: string;
  /** Deterministic tool / MCP call settings when kind === "tool". */
  toolName?: string;
  toolArgsJson?: string;
  /** Adversarial code review settings when kind === "review". */
  reviewRef?: string;
  reviewStaged?: boolean;
  /** Batch Map/Iteration settings when kind === "iteration". */
  iterationSplit?: "lines" | "json_array" | "comma";
  iterationConcurrency?: number;
  iterationMaxItems?: number;
  /** Image generation settings when kind === "image_gen". */
  imageSize?: string;
  imageOutputPath?: string;
  /** Vision image attachment settings for kind === "agent" (default: enabled). */
  visionEnabled?: boolean;
  visionVariable?: string;
  /** Bounded cross-node loopback settings when kind === "condition". */
  loopbackTargetNodeId?: string;
  loopbackBranch?: "true" | "false";
  loopbackMaxRounds?: number;
  /** Lightweight HTTP / Webhook request settings when kind === "http". */
  httpMethod?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  httpUrl?: string;
  httpHeadersJson?: string;
  httpBodyTemplate?: string;
  httpAllowLocal?: boolean;
  /** Sub-workflow template id when kind === "subworkflow". */
  subWorkflowId?: string;
  /** Optional provider name override when agent === "dancoder". */
  provider?: string;
  /** Optional model name override when agent === "dancoder". */
  model?: string;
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
  /** Rendered input / prompt / command actually received by this node (truncated to 8KB for UI inspection). */
  renderedInput?: string;
  /** Real-time step-by-step progress log lines emitted while this node ran. */
  progressLogs?: string[];
  /** Typed structured output fields produced by this node (e.g. text, changed_files, git_diff, exit_code, passed). */
  outputs?: Record<string, unknown>;
  /** Optional workspace-relative file path written by an End node. */
  outputFilePath?: string;
  error?: string;
  durationMs: number;
  sessionId?: string;
  /** Evaluated branch for kind === "condition" ("true" | "false"). */
  branchResult?: "true" | "false";
  /** Actual iterations executed for kind === "loop" or "iteration". */
  iterations?: number;
  /** True when output was reused from a pinned/cached value (Resume / Pin Data). */
  pinned?: boolean;
}

export interface AcpPipelineRunReport {
  runId: string;
  workflowId?: string;
  workflowName: string;
  goal: string;
  /** Snapshot of structured Start-node inputs used for this run (enables one-click reproduction). */
  inputs?: Record<string, string>;
  /** Final deliverable output (from the End node or the last completed node). */
  finalOutput?: string;
  createdAt: number;
  durationMs: number;
  ok: boolean;
  /** True while intermediate waves are still executing (incremental checkpoint persisted to disk). */
  inProgress?: boolean;
  nodes: AcpNodeRunResult[];
}

export type AcpPipelineProgressEvent =
  | { type: "pipeline_start"; runId: string; workflowId?: string; workflowName: string; totalNodes: number }
  | { type: "node_start"; nodeId: string; name: string; agent: string }
  | { type: "node_progress"; nodeId: string; message: string; iteration?: number; maxIterations?: number }
  | { type: "node_waiting_approval"; runId: string; nodeId: string; name: string; prompt: string; upstreamPreview: string }
  | { type: "node_done"; result: AcpNodeRunResult }
  | { type: "node_error"; result: AcpNodeRunResult }
  | { type: "node_skipped"; result: AcpNodeRunResult }
  | { type: "pipeline_done"; report: AcpPipelineRunReport };

export type LocalDanCoderRunner = (
  prompt: string,
  abortSignal?: AbortSignal,
  opts?: {
    provider?: string;
    model?: string;
    cwd?: string;
    permissionMode?: AcpNodePermissionMode;
    images?: ImageAttachment[];
    onProgress?: (message: string) => void;
  },
) => Promise<{ text: string; sessionId?: string }>;

export type LocalToolRunner = (
  toolName: string,
  args: Record<string, unknown>,
  abortSignal?: AbortSignal,
) => Promise<{ ok: boolean; output: string }>;

export type LocalReviewRunner = (opts: {
  ref?: string;
  staged?: boolean;
  abortSignal?: AbortSignal;
}) => Promise<{ ok: boolean; markdown: string }>;

export interface AcpProviderCredentials {
  name: string;
  apiKey: string;
  baseUrl: string;
  defaultModel?: string;
  protocol?: string;
}

export interface AcpHarnessHooks {
  runTool?: LocalToolRunner;
  runReview?: LocalReviewRunner;
  resolveProviderCredentials?: (providerName?: string) => AcpProviderCredentials | null;
  onProgressBroadcast?: (ev: AcpPipelineProgressEvent) => void;
}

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
    id: "quick-start",
    name: "极简入门（输入 → AI 处理 → 输出）",
    description: "最简洁的 3 步流程：输入需求，由 AI 处理并直接输出结果，适合作为任意自定义流程的起点",
    builtin: true,
    nodes: [
      {
        id: "start",
        name: "开始输入",
        kind: "start",
        agent: "dancoder",
        promptTemplate: "",
      },
      {
        id: "ai_step",
        name: "AI 处理",
        kind: "agent",
        agent: "dancoder",
        permissionMode: "workspace-write",
        dependsOn: ["start"],
        promptTemplate: "请完成以下任务并给出清晰简洁的结果：\n\n{{goal}}",
      },
      {
        id: "end",
        name: "结束输出",
        kind: "end",
        agent: "dancoder",
        dependsOn: ["ai_step"],
        promptTemplate: "{{node.ai_step.output}}",
      },
    ],
  },
  {
    id: "self-healing-dev",
    name: "自愈研发闭环（设计 → 写测修循环 → 条件分流 → 交付）",
    description: "包含 Start 表单、Loop 自动写代码+跑测试+失败打回修复、IF/ELSE 双出口分流与 End 输出报告",
    builtin: true,
    nodes: [
      {
        id: "start",
        name: "需求输入",
        kind: "start",
        agent: "dancoder",
        promptTemplate: "",
        inputSchema: [
          { key: "scope", label: "改动范围/模块", type: "text", defaultValue: "src/", placeholder: "例如：src/auth" },
          { key: "style", label: "代码风格要求", type: "select", defaultValue: "最小侵入式改动", options: ["最小侵入式改动", "彻底重构优化", "仅补全测试"] },
        ],
      },
      {
        id: "design",
        name: "架构师出方案",
        kind: "agent",
        agent: "dancoder",
        permissionMode: "readonly",
        dependsOn: ["start"],
        promptTemplate: "请针对目标在 `{{input.scope}}` 范围内按「{{input.style}}」策略输出简洁技术方案：\n\n{{goal}}",
      },
      {
        id: "dev_loop",
        name: "自愈编码与测试循环",
        kind: "loop",
        agent: "dancoder",
        permissionMode: "workspace-write",
        dependsOn: ["design"],
        continueOnError: true,
        loopMaxIterations: 3,
        loopVerifyCommand: "npm test",
        promptTemplate: "请基于方案完成编码实现。若为重试轮次（第 {{loop.iteration}} 轮），请优先修复以下测试报错：\n\n[上次验证报错]\n{{loop.last_error}}\n\n[原始目标]\n{{goal}}\n\n[技术方案]\n{{node.design.output}}",
      },
      {
        id: "gate",
        name: "结果分流 (IF / ELSE)",
        kind: "condition",
        agent: "dancoder",
        dependsOn: ["dev_loop"],
        promptTemplate: "",
        conditionVariable: "{{node.dev_loop.passed}}",
        conditionMode: "is_true",
        conditionPattern: "",
      },
      {
        id: "review_ok",
        name: "通过 → 交付审查",
        kind: "agent",
        agent: "dancoder",
        permissionMode: "readonly",
        dependsOn: ["gate"],
        dependsOnBranches: { gate: "true" },
        contextVariable: "{{node.dev_loop.git_diff}}",
        promptTemplate: "测试已通过，请结合上方代码 Diff 与循环总结做发布前复核并整理交付要点：\n\n{{node.dev_loop.text}}",
      },
      {
        id: "fallback_diag",
        name: "未通过 → 根因诊断",
        kind: "agent",
        agent: "dancoder",
        permissionMode: "readonly",
        dependsOn: ["gate"],
        dependsOnBranches: { gate: "false" },
        promptTemplate: "自愈循环未完全通过，请分析残余失败原因并给出人工介入建议：\n\n{{node.dev_loop.output}}",
      },
      {
        id: "end",
        name: "汇总交付",
        kind: "end",
        agent: "dancoder",
        dependsOn: ["review_ok", "fallback_diag"],
        promptTemplate: "# 研发流水线交付报告\n\n目标：{{goal}}\n\n{{prev_output}}",
      },
    ],
  },
  {
    id: "parallel-review",
    name: "并行双视角代码审查（Shell → 并行 → Merge → End）",
    description: "采集 Git 变更后并行执行安全审查与架构审查，由 Merge 聚合后输出最终报告",
    builtin: true,
    nodes: [
      {
        id: "start",
        name: "审查入口",
        kind: "start",
        agent: "dancoder",
        promptTemplate: "",
      },
      {
        id: "git_diff",
        name: "采集 Git 变更",
        kind: "shell",
        agent: "dancoder",
        dependsOn: ["start"],
        promptTemplate: "",
        shellCommand: "git status --short",
        timeoutMs: 30_000,
      },
      {
        id: "sec_review",
        name: "安全与边界审查",
        kind: "agent",
        agent: "dancoder",
        permissionMode: "readonly",
        dependsOn: ["git_diff"],
        promptTemplate: "请聚焦安全漏洞、权限越界与异常处理审查当前变更：\n\n[审查目标]\n{{goal}}\n\n[变更概览]\n{{node.git_diff.output}}",
      },
      {
        id: "arch_review",
        name: "逻辑与架构审查",
        kind: "agent",
        agent: "dancoder",
        permissionMode: "readonly",
        dependsOn: ["git_diff"],
        promptTemplate: "请聚焦业务逻辑漏洞、状态一致性与性能审查当前变更：\n\n[审查目标]\n{{goal}}\n\n[变更概览]\n{{node.git_diff.output}}",
      },
      {
        id: "merge_reviews",
        name: "合并两路审查",
        kind: "merge",
        agent: "dancoder",
        dependsOn: ["sec_review", "arch_review"],
        mergeStrategy: "concat",
        promptTemplate: "",
      },
      {
        id: "end",
        name: "生成审查结论",
        kind: "end",
        agent: "dancoder",
        dependsOn: ["merge_reviews"],
        promptTemplate: "# 并行双视角代码审查报告\n\n{{node.merge_reviews.output}}",
      },
    ],
  },
  {
    id: "design-code-review",
    name: "多 Harness 协同（Gemini → 人工确认 → Claude → 测试 → Codex）",
    description: "跨 CLI Harness 经典流水线，含人工方案审批门控与 Shell 自动测试",
    builtin: true,
    nodes: [
      {
        id: "design",
        name: "架构与方案设计",
        kind: "agent",
        agent: "gemini",
        permissionMode: "readonly",
        promptTemplate: "请针对以下目标调研当前代码库并输出简洁可执行的技术设计方案：\n\n{{goal}}",
      },
      {
        id: "approve_plan",
        name: "人工确认方案",
        kind: "approval",
        agent: "dancoder",
        dependsOn: ["design"],
        promptTemplate: "",
        approvalPrompt: "请审阅上游技术设计方案，确认无误后点击「通过并继续」进入编码阶段。",
      },
      {
        id: "implement",
        name: "编码实现",
        kind: "agent",
        agent: "claude-code",
        permissionMode: "workspace-write",
        retries: 1,
        dependsOn: ["approve_plan"],
        promptTemplate: "请严格基于以下设计方案完成代码实现与单元测试：\n\n[原始目标]\n{{goal}}\n\n[设计方案]\n{{node.design.output}}",
      },
      {
        id: "run_tests",
        name: "自动测试门禁",
        kind: "shell",
        agent: "dancoder",
        dependsOn: ["implement"],
        promptTemplate: "",
        shellCommand: "npm test",
        timeoutMs: 120_000,
      },
      {
        id: "review",
        name: "对抗代码审查",
        kind: "agent",
        agent: "codex",
        permissionMode: "readonly",
        dependsOn: ["run_tests"],
        promptTemplate: "请对当前实现进行严格的安全、边界条件与回归审查：\n\n[原始目标]\n{{goal}}\n\n[测试输出]\n{{node.run_tests.output}}",
      },
    ],
  },
  {
    id: "ai-image-asset",
    name: "AI 生图素材流水线（提示词润色 → 图片生成 → 下游交付）",
    description: "纯推理扩写高质量画面提示词，调用生图节点产出图片文件，并将 image_path 与 markdown 传给下游使用",
    builtin: true,
    nodes: [
      {
        id: "start",
        name: "素材需求",
        kind: "start",
        agent: "dancoder",
        promptTemplate: "",
        inputSchema: [
          {
            key: "style",
            label: "美术风格",
            type: "select",
            defaultValue: "精致现代扁平插画",
            options: ["精致现代扁平插画", "暗黑赛博朋克", "奇幻卡牌厚涂", "极简苹果产品摄影"],
          },
          { key: "save_path", label: "保存路径（可选）", type: "text", defaultValue: "", placeholder: "留空自动生成到 assets/" },
        ],
      },
      {
        id: "prompt_polish",
        name: "提示词扩写",
        kind: "agent",
        agent: "dancoder",
        permissionMode: "chat",
        dependsOn: ["start"],
        promptTemplate:
          "请将以下视觉需求扩写成一段高质量、细节丰富的英文绘画提示词（仅输出最终英文提示词本身，不要解释）：\n\n主题：{{goal}}\n风格：{{input.style}}",
      },
      {
        id: "gen_img",
        name: "图片生成",
        kind: "image_gen",
        agent: "dancoder",
        dependsOn: ["prompt_polish"],
        imageSize: "1024x1024",
        imageOutputPath: "{{input.save_path}}",
        promptTemplate: "{{node.prompt_polish.text}}",
      },
      {
        id: "end",
        name: "图文交付",
        kind: "end",
        agent: "dancoder",
        dependsOn: ["gen_img"],
        promptTemplate:
          "### 🎨 已生成图片素材\n\n{{node.gen_img.markdown}}\n\n- **工作区路径**：`{{node.gen_img.image_path}}`\n- **使用提示词**：`{{node.gen_img.prompt}}`",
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
  // Validate bounded loopback edges on condition nodes: target must exist and be an upstream ancestor of the condition node
  const isAncestor = (candidateAncestor: string, nodeId: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(byId.get(nodeId)?.dependsOn ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === candidateAncestor) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const p of byId.get(cur)?.dependsOn ?? []) stack.push(p);
    }
    return false;
  };
  for (const n of nodes) {
    const target = n.loopbackTargetNodeId?.trim();
    if (!target) continue;
    if ((n.kind ?? "agent") !== "condition") {
      return { ok: false, error: `Only condition nodes may declare loopbackTargetNodeId (node "${n.id}").` };
    }
    if (!byId.has(target)) {
      return { ok: false, error: `Condition node "${n.id}" loopbackTargetNodeId "${target}" does not exist.` };
    }
    if (!isAncestor(target, n.id)) {
      return {
        ok: false,
        error: `Condition node "${n.id}" loopbackTargetNodeId "${target}" must be an upstream ancestor of "${n.id}".`,
      };
    }
  }
  return { ok: true };
}

const IMAGE_EXT_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export function extractWorkspaceImages(
  sources: readonly string[],
  workspaceRoot: string,
  maxImages = 4,
  maxBytesPerImage = 6 * 1024 * 1024,
): { images: ImageAttachment[]; skipped: string[] } {
  const candidates: string[] = [];
  const mdRe = /!\[[^\]]*\]\(([^)\r\n]+?\.(?:png|jpe?g|webp|gif))\)/gi;
  // Support Unicode/CJK filenames and paths (not ASCII-only)
  const plainRe = /(?:^|[\s`"'(\[=：:,，;；])([^\s`"'()\[\]=：:,，;；]+?\.(?:png|jpe?g|webp|gif))(?=$|[\s`"')\]|,，;；])/gim;
  for (const src of sources) {
    if (!src) continue;
    const trimmed = src.trim();
    // Direct whole-line / single-entry path (preserves filenames with spaces & Unicode, e.g. from sys.files)
    for (const line of trimmed.split(/\r?\n/)) {
      const cleanLine = line.trim().replace(/^["'`]|["'`]$/g, "");
      if (/\.(?:png|jpe?g|webp|gif)$/i.test(cleanLine) && !/^https?:\/\//i.test(cleanLine)) {
        candidates.push(cleanLine);
      }
    }
    for (const m of src.matchAll(mdRe)) {
      if (m[1]) candidates.push(m[1].trim());
    }
    for (const m of src.matchAll(plainRe)) {
      if (m[1]) candidates.push(m[1].trim());
    }
  }

  const rootResolved = path.resolve(workspaceRoot);
  const seen = new Set<string>();
  const images: ImageAttachment[] = [];
  const skipped: string[] = [];

  for (const raw of candidates) {
    if (/^https?:\/\//i.test(raw) || raw.startsWith("data:")) continue;
    const cleaned = raw.replace(/^file:\/\/\/?/i, "").trim();
    const abs = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(rootResolved, cleaned);
    const rel = path.relative(rootResolved, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const normKey = abs.toLowerCase();
    if (seen.has(normKey)) continue;
    seen.add(normKey);
    if (!fs.existsSync(abs)) continue;
    const ext = path.extname(abs).toLowerCase();
    const mimeType = IMAGE_EXT_MIME[ext];
    if (!mimeType) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile()) continue;
      if (stat.size > maxBytesPerImage) {
        skipped.push(`${rel.replace(/\\/g, "/")} (超过 6MB)`);
        continue;
      }
      if (images.length >= maxImages) {
        skipped.push(`${rel.replace(/\\/g, "/")} (超出 ${maxImages} 张上限)`);
        continue;
      }
      const b64 = fs.readFileSync(abs).toString("base64");
      images.push({
        path: rel.replace(/\\/g, "/"),
        mimeType,
        dataUrl: `data:${mimeType};base64,${b64}`,
      });
    } catch {
      // ignore unreadable file
    }
  }
  return { images, skipped };
}

export function buildExternalAcpByokEnv(
  agentId: string,
  creds: { apiKey: string; baseUrl: string; model?: string; protocol?: string },
): Record<string, string> {
  const cleanUrl = (creds.baseUrl || "").trim().replace(/\/+$/, "");
  const anthropicBase = cleanUrl.replace(/\/v1$/i, "");
  const model = (creds.model || "").trim();
  const key = (creds.apiKey || "").trim();
  const env: Record<string, string> = {};
  if (!key) return env;

  if (agentId === "claude-code") {
    env.ANTHROPIC_API_KEY = key;
    if (anthropicBase) env.ANTHROPIC_BASE_URL = anthropicBase;
    if (model) {
      env.ANTHROPIC_MODEL = model;
      env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
      env.ANTHROPIC_DEFAULT_SONNET_MODEL = model;
      env.ANTHROPIC_DEFAULT_HAIKU_MODEL = model;
      env.ANTHROPIC_SMALL_FAST_MODEL = model;
    }
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
    return env;
  }
  if (agentId === "codex") {
    env.OPENAI_API_KEY = key;
    if (cleanUrl) env.OPENAI_BASE_URL = cleanUrl;
    if (model) env.CODEX_MODEL = model;
    return env;
  }
  if (agentId === "gemini") {
    env.GEMINI_API_KEY = key;
    const geminiBase = cleanUrl.replace(/\/(?:v1beta|v1)$/i, "");
    if (geminiBase && !/generativelanguage\.googleapis\.com/i.test(geminiBase)) {
      env.GOOGLE_GEMINI_BASE_URL = geminiBase;
    }
    if (model) env.GEMINI_MODEL = model;
    return env;
  }
  // Custom external ACP agent: expose standard keys cleanly
  env.OPENAI_API_KEY = key;
  if (cleanUrl) env.OPENAI_BASE_URL = cleanUrl;
  env.ANTHROPIC_API_KEY = key;
  if (anthropicBase) env.ANTHROPIC_BASE_URL = anthropicBase;
  env.GEMINI_API_KEY = key;
  if (model) env.DANCODER_ACP_MODEL = model;
  return env;
}

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !h ||
    h === "localhost" ||
    h === "::1" ||
    h === "::" ||
    h === "0.0.0.0" ||
    h === "metadata.google.internal" ||
    h === "metadata" ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return true;
  }
  // IPv6 private/link-local/ULA/IPv4-mapped ranges (e.g. ::ffff:127.0.0.1 / ::ffff:7f00:1 / fe80:: / fc00:: / fd00::)
  if (h.includes(":")) {
    if (h.startsWith("::ffff:") || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd") || h === "::1" || h === "::") {
      return true;
    }
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) return true;
  const m172 = /^172\.(\d+)\./.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  // CGNAT 100.64.0.0/10
  const m100 = /^100\.(\d+)\./.exec(h);
  if (m100) {
    const second = Number(m100[1]);
    if (second >= 64 && second <= 127) return true;
  }
  return false;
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

function formatStructuredValue(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    return val.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join("\n");
  }
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

export interface WorkflowErrorClassification {
  retryable: boolean;
  category: "auth" | "config" | "timeout" | "rate_limit" | "network" | "unknown";
  hint: string;
}

export function classifyWorkflowError(errMsg: string): WorkflowErrorClassification {
  const m = String(errMsg || "");
  if (
    /authentication required|not logged in|please run \/login|api key is missing|not configured|unauthorized|invalid[_\s-]?api[_\s-]?key|\b401\b|\b403\b|未登录|鉴权失败|登录/i.test(
      m,
    )
  ) {
    return {
      retryable: false,
      category: "auth",
      hint: "外部底座未登录或缺少凭证（非瞬时故障，已跳过无效重试；可在节点设置中配置备选底座 fallbackAgent）",
    };
  }
  if (
    /unknown acp agent|not found|enoent|未指定|越出工作区|未配置支持生图|invalid acp workflow|找不到子工作流|工具未注册|does not exist/i.test(
      m,
    )
  ) {
    return {
      retryable: false,
      category: "config",
      hint: "节点配置或环境缺失（非瞬时故障，请修正节点配置或前置环境）",
    };
  }
  if (/\b429\b|rate[_\s-]?limit|too many requests|quota exceeded/i.test(m)) {
    return { retryable: true, category: "rate_limit", hint: "触发上游限流，将退避后重试" };
  }
  if (/timed?\s*out|etimedout|超时/i.test(m)) {
    return { retryable: true, category: "timeout", hint: "执行超时，将退避后重试" };
  }
  if (/\b50[234]\b|econnreset|econnrefused|fetch failed|socket hang up|empty response|network/i.test(m)) {
    return { retryable: true, category: "network", hint: "网络或上游服务瞬时抖动，将退避后重试" };
  }
  return { retryable: true, category: "unknown", hint: "遇到临时错误，将退避后重试" };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Pipeline aborted."));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Pipeline aborted."));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function budgetTextValue(val: string, maxChars: number): string {
  if (!maxChars || val.length <= maxChars) return val;
  const headLen = Math.floor(maxChars * 0.65);
  const tailLen = Math.floor(maxChars * 0.25);
  const omitted = val.length - headLen - tailLen;
  return `${val.slice(0, headLen)}\n\n...[上下文预算保护：内容过长已智能折叠中间 ${omitted} 字符，保留首尾要点；如需完整源码细节请按路径调用 read_file]...\n\n${val.slice(val.length - tailLen)}`;
}

interface WorkspaceGitSnapshot {
  branch: string;
  changedFiles: string[];
  diff: string;
  fileSignatures: Map<string, string>;
}

function getWorkspaceGitSnapshot(cwd: string): WorkspaceGitSnapshot {
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      encoding: "utf8",
      timeout: 2500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const statusRaw = execFileSync("git", ["status", "--porcelain"], {
      cwd,
      encoding: "utf8",
      timeout: 2500,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const fileSignatures = new Map<string, string>();
    const changedFiles: string[] = [];
    for (const rawLine of statusRaw.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line.trim()) continue;
      const statusCode = line.slice(0, 2);
      const fileRel = line.replace(/^\s*[MADRCU?!]{1,2}\s+/, "").trim().replace(/^"|"$/g, "");
      if (!fileRel) continue;
      if (changedFiles.length < 60) changedFiles.push(fileRel);
      let statSig = "";
      try {
        const st = fs.statSync(path.resolve(cwd, fileRel));
        statSig = `${st.size}:${Math.trunc(st.mtimeMs)}`;
      } catch {
        statSig = "deleted";
      }
      fileSignatures.set(fileRel, `${statusCode}|${statSig}`);
    }
    let diff = "";
    if (changedFiles.length > 0) {
      const rawDiff = execFileSync("git", ["diff", "--no-color"], {
        cwd,
        encoding: "utf8",
        timeout: 3000,
        maxBuffer: 256 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
      diff = rawDiff.length > 12_000 ? budgetTextValue(rawDiff, 12_000) : rawDiff;
    }
    return { branch, changedFiles, diff, fileSignatures };
  } catch {
    return { branch: "", changedFiles: [], diff: "", fileSignatures: new Map() };
  }
}

function getWorkspaceGitDelta(cwd: string, preSnap?: WorkspaceGitSnapshot): { branch: string; changedFiles: string[]; diff: string } {
  const postSnap = getWorkspaceGitSnapshot(cwd);
  if (!preSnap) {
    return { branch: postSnap.branch, changedFiles: postSnap.changedFiles, diff: postSnap.diff };
  }
  const deltaFiles: string[] = [];
  for (const [file, sig] of postSnap.fileSignatures.entries()) {
    if (preSnap.fileSignatures.get(file) !== sig) {
      deltaFiles.push(file);
    }
  }
  if (deltaFiles.length === 0) {
    return { branch: postSnap.branch, changedFiles: [], diff: "" };
  }
  let diff = "";
  try {
    const rawDiff = execFileSync("git", ["diff", "--no-color", "--", ...deltaFiles.slice(0, 40)], {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      maxBuffer: 256 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    diff = rawDiff.length > 12_000 ? budgetTextValue(rawDiff, 12_000) : rawDiff;
  } catch {
    diff = postSnap.diff;
  }
  return { branch: postSnap.branch, changedFiles: deltaFiles.slice(0, 60), diff };
}

function renderNodePrompt(
  template: string,
  goal: string,
  outputsById: ReadonlyMap<string, string>,
  directDeps: readonly string[],
  extra?: {
    inputs?: Readonly<Record<string, string>>;
    structuredOutputsById?: ReadonlyMap<string, Record<string, unknown>>;
    sysContext?: { workspace: string; branch: string; changedFiles: string[]; files?: string[]; chatSummary?: string };
    contextValue?: string;
    loopIteration?: number;
    loopLastError?: string;
    iterItem?: string;
    iterIndex?: number;
    maxVarChars?: number;
  },
): string {
  const budget = (s: string): string => (extra?.maxVarChars ? budgetTextValue(s, extra.maxVarChars) : s);
  const validDeps = directDeps.filter((id) => outputsById.has(id));
  const prevOutput =
    validDeps.length > 0
      ? validDeps
          .map((id) => {
            const val = budget(outputsById.get(id) ?? "");
            return validDeps.length > 1 ? `### [${id}]\n${val}` : val;
          })
          .join("\n\n")
      : "";

  let rendered = template
    .replace(/\{\{\s*(?:goal|sys\.goal)\s*\}\}/g, goal)
    .replace(/\{\{\s*sys\.workspace\s*\}\}/g, extra?.sysContext?.workspace ?? "")
    .replace(/\{\{\s*sys\.branch\s*\}\}/g, extra?.sysContext?.branch ?? "")
    .replace(/\{\{\s*sys\.changed_files\s*\}\}/g, (extra?.sysContext?.changedFiles ?? []).join("\n"))
    .replace(/\{\{\s*sys\.files\s*\}\}/g, (extra?.sysContext?.files ?? []).join("\n"))
    .replace(/\{\{\s*sys\.chat_summary\s*\}\}/g, budget(extra?.sysContext?.chatSummary ?? ""))
    .replace(/\{\{\s*context\s*\}\}/g, budget(extra?.contextValue ?? ""))
    .replace(/\{\{\s*prev_output\s*\}\}/g, prevOutput)
    .replace(/\{\{\s*loop\.iteration\s*\}\}/g, String(extra?.loopIteration ?? 1))
    .replace(/\{\{\s*loop\.last_error\s*\}\}/g, budget(extra?.loopLastError ?? ""))
    .replace(/\{\{\s*iter\.item\s*\}\}/g, extra?.iterItem ?? "")
    .replace(/\{\{\s*iter\.index\s*\}\}/g, String(extra?.iterIndex ?? 0));

  rendered = rendered.replace(/\{\{\s*node\.([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)\s*\}\}/g, (_m, id: string, field: string) => {
    if (field === "output") return budget(outputsById.get(id) ?? "");
    const bag = extra?.structuredOutputsById?.get(id);
    if (bag && Object.prototype.hasOwnProperty.call(bag, field)) {
      return budget(formatStructuredValue(bag[field]));
    }
    if (field === "text") return budget(outputsById.get(id) ?? "");
    return "";
  });

  rendered = rendered.replace(/\{\{\s*input\.([a-zA-Z0-9_-]+)\s*\}\}/g, (_m, key: string) => {
    return extra?.inputs?.[key] ?? "";
  });

  return rendered;
}

function runShellCommand(
  command: string,
  opts: { cwd: string; timeoutMs?: number; abortSignal?: AbortSignal },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === "win32";
    const shell = isWin ? "powershell.exe" : "/bin/sh";
    const args = isWin ? ["-NoProfile", "-Command", command] : ["-c", command];
    const child = spawn(shell, args, {
      cwd: opts.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const MAX_BUF = 64 * 1024;
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.abortSignal?.removeEventListener("abort", onAbort);
      fn();
    };

    const killTree = () => {
      try {
        if (isWin && child.pid) {
          execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", timeout: 2000 });
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
    };

    const onAbort = () => {
      killTree();
      finish(() => reject(new Error("Shell command aborted.")));
    };

    if (opts.abortSignal?.aborted) {
      onAbort();
      return;
    }
    opts.abortSignal?.addEventListener("abort", onAbort, { once: true });

    const timeoutMs = Math.max(1000, opts.timeoutMs ?? 120_000);
    const timer = setTimeout(() => {
      killTree();
      finish(() => reject(new Error(`Shell command timed out after ${Math.round(timeoutMs / 1000)}s.`)));
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_BUF) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_BUF) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => finish(() => reject(err)));
    child.on("close", (code) => {
      finish(() => resolve({ stdout: stdout.trim(), stderr: stderr.trim(), exitCode: code ?? 1 }));
    });
  });
}

function buildPermissionPrefix(mode?: AcpNodePermissionMode): string {
  if (mode === "chat") {
    return "[执行模式：纯推理（无工具），请直接基于输入与上下文给出结论，不要调用任何文件或终端工具。]\n\n";
  }
  if (mode === "readonly") {
    return "[权限约束：本节点为只读分析模式，禁止修改文件或执行破坏性命令，仅输出分析与建议。]\n\n";
  }
  if (mode === "workspace-write") {
    return "[权限约束：本节点允许在工作区内修改代码与运行测试，禁止越界操作工作区外文件。]\n\n";
  }
  return "";
}

/**
 * Manages built-in + custom ACP harnesses and executes multi-harness DAG node workflows.
 */
export class AcpHarnessManager {
  private readonly configs = new Map<string, AcpAgentConfig>();
  private readonly clients = new Map<string, AcpClient>();
  private readonly sessions = new Map<string, string>(); // agentId -> latest sessionId
  private readonly activeRunControllers = new Map<string, AbortController>();
  private readonly pendingApprovals = new Map<string, (decision: { approved: boolean; note?: string }) => void>();

  constructor(
    private readonly workspaceRoot: string,
    customAgents: AcpAgentConfig[] = [],
    private readonly localRunner?: LocalDanCoderRunner,
    private readonly hooks?: AcpHarnessHooks,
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

  private async getOrCreateClient(
    agentId: string,
    byok?: { provider?: string; model?: string },
  ): Promise<{ client: AcpClient; poolKey: string; usingByok: boolean }> {
    const cfg = this.configs.get(agentId);
    if (!cfg) {
      throw new Error(
        `Unknown ACP agent "${agentId}". Available: ${[...this.configs.keys()].join(", ")}`,
      );
    }
    if (cfg.disabled) {
      throw new Error(`ACP agent "${agentId}" is disabled.`);
    }

    let effectiveCfg: AcpAgentConfig = cfg;
    let poolKey = agentId;
    let usingByok = false;

    const wantsByok = Boolean((byok?.provider?.trim() || byok?.model?.trim()) && agentId !== "antigravity");
    if (wantsByok) {
      const creds = this.hooks?.resolveProviderCredentials?.(byok?.provider?.trim() || undefined);
      if (creds && creds.apiKey) {
        const effectiveModel = byok?.model?.trim() || creds.defaultModel || "";
        const byokEnv = buildExternalAcpByokEnv(agentId, {
          apiKey: creds.apiKey,
          baseUrl: creds.baseUrl,
          model: effectiveModel,
          protocol: creds.protocol,
        });
        const credHash = crypto
          .createHash("sha256")
          .update(`${creds.apiKey}|${creds.baseUrl}|${effectiveModel}`)
          .digest("hex")
          .slice(0, 10);
        // External harnesses read their own global config (~/.claude/settings.json, ~/.codex/config.toml)
        // which can override process.env model/baseUrl. Point BYOK sessions to an isolated config dir
        // under ~/.dancoder/acp-byok/ (avoiding OS temp dir, which Codex refuses for helper binaries).
        const byokRoot = path.join(os.homedir(), ".dancoder", "acp-byok");
        if (agentId === "claude-code") {
          try {
            const byokConfigDir = path.join(byokRoot, `claude-${credHash}`);
            fs.mkdirSync(byokConfigDir, { recursive: true, mode: 0o700 });
            fs.writeFileSync(
              path.join(byokConfigDir, "settings.json"),
              JSON.stringify(
                {
                  skipAutoPermissionPrompt: true,
                  ...(effectiveModel ? { model: effectiveModel } : {}),
                  env: byokEnv,
                },
                null,
                2,
              ),
              { encoding: "utf8", mode: 0o600 },
            );
            byokEnv.CLAUDE_CONFIG_DIR = byokConfigDir;
          } catch {
            // fallback to env-only injection if dir is not writable
          }
        } else if (agentId === "codex") {
          try {
            const codexHome = path.join(byokRoot, `codex-${credHash}`);
            fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
            fs.writeFileSync(
              path.join(codexHome, "auth.json"),
              JSON.stringify({ OPENAI_API_KEY: creds.apiKey.trim() }, null, 2),
              { encoding: "utf8", mode: 0o600 },
            );
            const cleanBase = creds.baseUrl.trim().replace(/\/+$/, "");
            const tomlLines = [
              `model_provider = "dancoder_byok"`,
              ...(effectiveModel ? [`model = ${JSON.stringify(effectiveModel)}`] : []),
              `sandbox_mode = "workspace-write"`,
              ``,
              `[model_providers.dancoder_byok]`,
              `name = "DanCoder BYOK"`,
              ...(cleanBase ? [`base_url = ${JSON.stringify(cleanBase)}`] : []),
              `env_key = "OPENAI_API_KEY"`,
              `wire_api = "responses"`,
            ];
            fs.writeFileSync(path.join(codexHome, "config.toml"), tomlLines.join("\n") + "\n", {
              encoding: "utf8",
              mode: 0o600,
            });
            byokEnv.CODEX_HOME = codexHome;
          } catch {
            // fallback to env-only injection if dir is not writable
          }
        }
        effectiveCfg = {
          ...cfg,
          env: { ...(cfg.env ?? {}), ...byokEnv },
        };
        poolKey = `${agentId}::${creds.name}::${effectiveModel}::${credHash}`;
        usingByok = true;
      }
    }

    let client = this.clients.get(poolKey);
    if (!client) {
      client = new AcpClient(effectiveCfg, this.workspaceRoot);
      this.clients.set(poolKey, client);
    }
    await client.connect();
    return { client, poolKey, usingByok };
  }

  async runAgent(
    agentId: string,
    prompt: string,
    opts?: {
      sessionId?: string;
      reuseSession?: boolean;
      cwd?: string;
      timeoutMs?: number;
      provider?: string;
      model?: string;
      permissionMode?: AcpNodePermissionMode;
      images?: ImageAttachment[];
      abortSignal?: AbortSignal;
      onUpdate?: (ev: AcpSessionUpdateEvent) => void;
      onProgress?: (message: string) => void;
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
      const res = await this.localRunner(prompt, opts?.abortSignal, {
        provider: opts?.provider,
        model: opts?.model,
        cwd: opts?.cwd,
        permissionMode: opts?.permissionMode,
        images: opts?.images,
        onProgress: opts?.onProgress,
      });
      return {
        sessionId: res.sessionId ?? "dancoder-local",
        stopReason: opts?.abortSignal?.aborted ? "cancelled" : "end_turn",
        text: res.text,
        thoughts: "",
        toolEvents: [],
        durationMs: Date.now() - startMs,
      };
    }

    const effectiveCwd = opts?.cwd ?? this.workspaceRoot;
    const { client, poolKey, usingByok } = await this.getOrCreateClient(cleanId, {
      provider: opts?.provider,
      model: opts?.model,
    });
    if (usingByok && opts?.model) {
      opts?.onProgress?.(`已注入所选模型 [${opts.provider || "默认"}/${opts.model}] 免登录驱动 ${cleanId}...`);
    }
    let sid = opts?.sessionId;
    if (!sid && opts?.reuseSession) {
      sid = this.sessions.get(poolKey);
    }
    if (!sid) {
      sid = await client.createSession(effectiveCwd);
      this.sessions.set(poolKey, sid);
    }

    const hasCustomCwd =
      Boolean(opts?.cwd) && path.resolve(effectiveCwd).toLowerCase() !== path.resolve(this.workspaceRoot).toLowerCase();
    const finalPrompt = hasCustomCwd
      ? `[当前任务工作目录: ${effectiveCwd} — 请严格在该目录下读取或修改文件]\n\n${prompt}`
      : prompt;
    return client.prompt(sid, finalPrompt, {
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

  listRunHistory(limit = 25): AcpPipelineRunReport[] {
    const dir = this.getRunsDir();
    if (!fs.existsSync(dir)) return [];
    const reports: AcpPipelineRunReport[] = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as AcpPipelineRunReport;
        if (parsed?.runId && Array.isArray(parsed.nodes)) {
          reports.push(parsed);
        }
      } catch {
        // ignore corrupt run file
      }
    }
    reports.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    return reports.slice(0, Math.max(1, limit));
  }

  resolveApproval(runId: string, nodeId: string, approved: boolean, note?: string): boolean {
    const key = `${runId}:${nodeId}`;
    const resolver = this.pendingApprovals.get(key);
    if (!resolver) return false;
    this.pendingApprovals.delete(key);
    resolver({ approved, note });
    return true;
  }

  private resolveNodeCwd(rawCwd?: string): string {
    const trimmed = rawCwd?.trim();
    if (!trimmed) return this.workspaceRoot;
    const candidate = path.isAbsolute(trimmed) ? trimmed : path.resolve(this.workspaceRoot, trimmed);
    return fs.existsSync(candidate) ? candidate : this.workspaceRoot;
  }

  private async executeSingleNode(
    node: AcpWorkflowNode,
    goal: string,
    outputsById: ReadonlyMap<string, string>,
    opts: {
      runId: string;
      inputs?: Readonly<Record<string, string>>;
      structuredOutputsById?: ReadonlyMap<string, Record<string, unknown>>;
      sysContext?: { workspace: string; branch: string; changedFiles: string[]; files?: string[]; chatSummary?: string };
      loopIteration?: number;
      loopLastError?: string;
      depth?: number;
      abortSignal?: AbortSignal;
      emit?: (ev: AcpPipelineProgressEvent) => void;
    },
  ): Promise<AcpNodeRunResult> {
    const kind: AcpWorkflowNodeKind = node.kind ?? "agent";
    const deps = node.dependsOn ?? [];
    const nodeStart = Date.now();
    const maxAttempts = Math.min(4, Math.max(1, (node.retries ?? 0) + 1));
    const baseSysContext = opts.sysContext ?? { workspace: this.workspaceRoot, branch: "", changedFiles: [], files: [] };
    const progressLogs: string[] = [];
    const emitProgress = (msg: string, extra?: { iteration?: number; maxIterations?: number }) => {
      const clean = msg.trim();
      if (!clean) return;
      const stamped = `[${((Date.now() - nodeStart) / 1000).toFixed(1)}s] ${clean}`;
      if (progressLogs.length < 40) progressLogs.push(stamped);
      opts.emit?.({
        type: "node_progress",
        nodeId: node.id,
        message: clean,
        iteration: extra?.iteration,
        maxIterations: extra?.maxIterations,
      });
    };
    const resolvedContextVal = node.contextVariable?.trim()
      ? renderNodePrompt(node.contextVariable.trim(), goal, outputsById, deps, {
          inputs: opts.inputs,
          structuredOutputsById: opts.structuredOutputsById,
          sysContext: baseSysContext,
        })
      : "";
    const renderExtra = {
      inputs: opts.inputs,
      structuredOutputsById: opts.structuredOutputsById,
      sysContext: baseSysContext,
      contextValue: resolvedContextVal,
      loopIteration: opts.loopIteration,
      loopLastError: opts.loopLastError,
    };

    opts.emit?.({ type: "node_start", nodeId: node.id, name: node.name, agent: kind === "agent" ? node.agent : kind });

    let lastError = "";
    let lastRenderedInput = "";
    const clipInput = (s: string): string => (s.length > 8000 ? `${s.slice(0, 8000)}\n...(输入已截断)` : s);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        if (kind === "start") {
          const entries = Object.entries(opts.inputs ?? {}).filter(([, v]) => String(v ?? "").trim() !== "");
          const filesList = baseSysContext.files ?? [];
          const summary = [
            `目标：${goal}`,
            ...entries.map(([k, v]) => `- ${k}: ${v}`),
            ...(filesList.length > 0 ? [`- 附带文件: ${filesList.join(", ")}`] : []),
          ].join("\n");
          lastRenderedInput = clipInput(summary);
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "start",
            status: "done",
            renderedInput: lastRenderedInput,
            output: summary,
            outputs: {
              goal,
              workspace: baseSysContext.workspace,
              branch: baseSysContext.branch,
              changed_files: baseSysContext.changedFiles,
              files: baseSysContext.files ?? [],
              ...(opts.inputs ?? {}),
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "merge") {
          const strategy = node.mergeStrategy ?? "concat";
          const available = deps
            .filter((d) => outputsById.has(d))
            .map((d) => ({ id: d, text: outputsById.get(d) ?? "" }));
          lastRenderedInput = clipInput(
            `合并策略：${strategy}\n收到 ${available.length} 路上游输出：${available.map((a) => a.id).join(", ") || "(无)"}`,
          );
          let merged = "";
          if (strategy === "first_success") {
            const firstOk = available.find(
              (item) =>
                opts.structuredOutputsById?.get(item.id)?.isSuccess !== false &&
                !item.text.startsWith("FAIL:"),
            );
            merged = (firstOk ?? available[0])?.text ?? "";
          } else if (strategy === "json") {
            const obj: Record<string, string> = {};
            for (const item of available) obj[item.id] = item.text;
            merged = JSON.stringify(obj, null, 2);
          } else {
            merged = available.map((item) => `### [${item.id}]\n${item.text}`).join("\n\n---\n\n");
          }
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "merge",
            status: "done",
            renderedInput: lastRenderedInput,
            output: merged,
            outputs: {
              text: merged,
              branch_count: available.length,
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "end") {
          const tpl = (node.promptTemplate ?? "").trim() || node.contextVariable?.trim() || "{{prev_output}}";
          const finalOutput = renderNodePrompt(tpl, goal, outputsById, deps, renderExtra);
          lastRenderedInput = clipInput(finalOutput);
          let fileNote = "";
          const outRel = (node.outputFilePath ?? "").trim();
          if (outRel) {
            const targetPath = path.resolve(this.workspaceRoot, outRel);
            const relCheck = path.relative(this.workspaceRoot, targetPath);
            if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
              throw new Error(`End 节点输出路径不允许越出工作区：${outRel}`);
            }
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, finalOutput, "utf8");
            fileNote = `\n\n[已写入文件: ${outRel}]`;
          }
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "end",
            status: "done",
            renderedInput: lastRenderedInput,
            outputFilePath: outRel || undefined,
            output: `${finalOutput}${fileNote}`,
            outputs: {
              text: finalOutput,
              output_file: outRel || "",
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "shell") {
          const cmdTemplate = (node.shellCommand ?? node.promptTemplate ?? "").trim();
          if (!cmdTemplate) throw new Error("Shell 节点未配置执行命令");
          const renderedCmd = renderNodePrompt(cmdTemplate, goal, outputsById, deps, renderExtra);
          const cwd = this.resolveNodeCwd(node.cwd);
          lastRenderedInput = clipInput(`$ ${renderedCmd}\n(工作目录: ${cwd})`);
          const res = await runShellCommand(renderedCmd, {
            cwd,
            timeoutMs: node.timeoutMs ?? 120_000,
            abortSignal: opts.abortSignal,
          });
          const combined = [
            `$ ${renderedCmd}  (cwd: ${cwd}, exit: ${res.exitCode})`,
            res.stdout ? `\n[stdout]\n${res.stdout}` : "",
            res.stderr ? `\n[stderr]\n${res.stderr}` : "",
          ]
            .filter(Boolean)
            .join("\n");
          if (res.exitCode !== 0 && !node.continueOnError) {
            throw new Error(`命令退出码 ${res.exitCode}\n${combined.slice(0, 1500)}`);
          }
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "shell",
            status: res.exitCode === 0 ? "done" : "error",
            renderedInput: lastRenderedInput,
            output: combined,
            error: res.exitCode === 0 ? undefined : `命令退出码 ${res.exitCode}`,
            outputs: {
              exit_code: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              passed: res.exitCode === 0,
              text: combined,
              isSuccess: res.exitCode === 0,
              errorBody: res.exitCode === 0 ? "" : res.stderr || combined.slice(0, 1000),
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: res.exitCode === 0 ? "node_done" : "node_error", result: doneRes });
          return doneRes;
        }

        if (kind === "condition") {
          const varExpr = (node.conditionVariable ?? "").trim() || "{{prev_output}}";
          const targetVal = renderNodePrompt(varExpr, goal, outputsById, deps, renderExtra) || (varExpr === "{{prev_output}}" ? goal : "");
          const pattern = (node.conditionPattern ?? "").trim();
          const mode = node.conditionMode ?? "contains";
          lastRenderedInput = clipInput(
            `判断变量：${varExpr}\n判断规则：${mode}${pattern ? ` ("${pattern}")` : ""}\n\n[变量实际值]\n${targetVal}`,
          );
          let matched = true;
          if (mode === "non_empty") {
            matched = targetVal.trim().length > 0;
          } else if (mode === "is_true") {
            const low = targetVal.trim().toLowerCase();
            matched = low === "true" || low === "1" || low === "yes" || low === "pass";
          } else if (mode === "is_false") {
            const low = targetVal.trim().toLowerCase();
            matched = low === "false" || low === "0" || low === "no" || low === "" || low === "fail";
          } else if (pattern) {
            if (mode === "contains") {
              matched = targetVal.toLowerCase().includes(pattern.toLowerCase());
            } else if (mode === "not_contains") {
              matched = !targetVal.toLowerCase().includes(pattern.toLowerCase());
            } else if (mode === "equals") {
              matched = targetVal.trim().toLowerCase() === pattern.toLowerCase();
            } else if (mode === "not_equals") {
              matched = targetVal.trim().toLowerCase() !== pattern.toLowerCase();
            } else if (mode === "gt") {
              matched = Number(targetVal.trim()) > Number(pattern);
            } else if (mode === "lt") {
              matched = Number(targetVal.trim()) < Number(pattern);
            } else if (mode === "regex") {
              matched = new RegExp(pattern, "i").test(targetVal);
            }
          }
          const branchResult: "true" | "false" = matched ? "true" : "false";
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "condition",
            status: "done",
            branchResult,
            renderedInput: lastRenderedInput,
            output: targetVal,
            outputs: {
              matched,
              branch: branchResult,
              text: targetVal,
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "loop") {
          const maxIter = Math.min(10, Math.max(1, node.loopMaxIterations ?? 3));
          const verifyCmd = (node.loopVerifyCommand ?? "").trim();
          const stopPattern = (node.loopStopPattern ?? "").trim();
          const cwd = this.resolveNodeCwd(node.cwd);
          let loopLastError = "";
          let lastAgentText = "";
          let lastVerifyOut = "";
          let passed = false;
          let actualIter = 0;

          for (let iter = 1; iter <= maxIter; iter++) {
            if (opts.abortSignal?.aborted) throw new Error("Loop aborted.");
            actualIter = iter;
            emitProgress(`第 ${iter}/${maxIter} 轮：执行 ${node.agent}`, { iteration: iter, maxIterations: maxIter });
            const rendered = renderNodePrompt(node.promptTemplate || "{{goal}}", goal, outputsById, deps, {
              ...renderExtra,
              loopIteration: iter,
              loopLastError,
            });
            lastRenderedInput = clipInput(rendered);
            const prompt = `${buildPermissionPrefix(node.permissionMode)}${rendered}`;
            const agentRes = await this.runAgent(node.agent, prompt, {
              cwd,
              timeoutMs: node.timeoutMs,
              provider: node.provider,
              model: node.model,
              permissionMode: node.permissionMode,
              abortSignal: opts.abortSignal,
              onUpdate: (ev) => {
                if (ev.kind === "tool_call" && ev.toolName) emitProgress(`第 ${iter} 轮 · 工具：${ev.toolName}`);
              },
              onProgress: (m) => emitProgress(`第 ${iter} 轮 · ${m}`),
            });
            lastAgentText = agentRes.text;

            if (verifyCmd) {
              const renderedVerifyCmd = renderNodePrompt(verifyCmd, goal, outputsById, deps, {
                ...renderExtra,
                loopIteration: iter,
                loopLastError,
              });
              emitProgress(`第 ${iter}/${maxIter} 轮：验证命令 ${renderedVerifyCmd}`, {
                iteration: iter,
                maxIterations: maxIter,
              });
              const sh = await runShellCommand(renderedVerifyCmd, {
                cwd,
                timeoutMs: Math.min(node.timeoutMs ?? 120_000, 120_000),
                abortSignal: opts.abortSignal,
              });
              lastVerifyOut = [
                `$ ${renderedVerifyCmd} (exit: ${sh.exitCode})`,
                sh.stdout ? sh.stdout : "",
                sh.stderr ? sh.stderr : "",
              ]
                .filter(Boolean)
                .join("\n");
              if (sh.exitCode === 0) {
                passed = true;
                break;
              }
              loopLastError = lastVerifyOut.slice(0, 2000);
            } else if (stopPattern) {
              if (lastAgentText.toLowerCase().includes(stopPattern.toLowerCase())) {
                passed = true;
                break;
              }
              loopLastError = `上一轮输出未包含退出关键字 "${stopPattern}"`;
            } else {
              passed = true;
              break;
            }
          }

          const summary = [
            `[Loop 完成：${passed ? "PASS" : "FAIL"}，共 ${actualIter}/${maxIter} 轮]`,
            lastAgentText,
            lastVerifyOut ? `\n[最终验证输出]\n${lastVerifyOut}` : "",
          ]
            .filter(Boolean)
            .join("\n\n");

          if (!passed && !node.continueOnError) {
            throw new Error(`自愈循环达到上限 (${maxIter} 轮) 仍未通过验证：\n${loopLastError.slice(0, 1200)}`);
          }

          const gitAfterLoop = getWorkspaceGitSnapshot(cwd);
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: `loop:${node.agent}`,
            status: "done",
            iterations: actualIter,
            renderedInput: lastRenderedInput || undefined,
            progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
            output: summary,
            outputs: {
              text: lastAgentText || summary,
              passed,
              iterations: actualIter,
              last_verify_output: lastVerifyOut,
              changed_files: gitAfterLoop.changedFiles,
              git_diff: gitAfterLoop.diff,
              isSuccess: passed,
              errorBody: passed ? "" : loopLastError,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "approval") {
          const upstreamPreview = renderNodePrompt("{{prev_output}}", goal, outputsById, deps, renderExtra);
          const promptText =
            (node.approvalPrompt ?? "").trim() || "请确认上游节点产出是否符合预期，通过后将继续执行下游节点。";
          const key = `${opts.runId}:${node.id}`;
          opts.emit?.({
            type: "node_waiting_approval",
            runId: opts.runId,
            nodeId: node.id,
            name: node.name,
            prompt: promptText,
            upstreamPreview: upstreamPreview.slice(0, 1600),
          });
          const decision = await new Promise<{ approved: boolean; note?: string }>((resolve, reject) => {
            const onAbort = () => {
              this.pendingApprovals.delete(key);
              reject(new Error("审批已中止"));
            };
            if (opts.abortSignal?.aborted) {
              onAbort();
              return;
            }
            opts.abortSignal?.addEventListener("abort", onAbort, { once: true });
            this.pendingApprovals.set(key, (d) => {
              opts.abortSignal?.removeEventListener("abort", onAbort);
              resolve(d);
            });
          });
          if (!decision.approved) {
            throw new Error(decision.note ? `人工驳回：${decision.note}` : "人工审批未通过，已中止下游执行");
          }
          const approvalText = decision.note
            ? `[人工已批准] ${decision.note}\n\n${upstreamPreview}`
            : upstreamPreview || "[人工已批准继续]";
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "approval",
            status: "done",
            renderedInput: clipInput(upstreamPreview),
            output: approvalText,
            outputs: {
              approved: true,
              note: decision.note ?? "",
              text: approvalText,
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "image_gen") {
          if (!this.hooks?.runTool) {
            throw new Error("当前运行环境未挂载工具执行器（localToolRunner），无法调用图片生成");
          }
          const renderedPrompt = renderNodePrompt(
            node.promptTemplate || node.contextVariable || "{{prev_output}}",
            goal,
            outputsById,
            deps,
            renderExtra,
          ).trim() || goal;
          const renderedOutPath = node.imageOutputPath?.trim()
            ? renderNodePrompt(node.imageOutputPath.trim(), goal, outputsById, deps, renderExtra).trim()
            : undefined;
          const size = node.imageSize?.trim()
            ? renderNodePrompt(node.imageSize.trim(), goal, outputsById, deps, renderExtra).trim() || "1024x1024"
            : "1024x1024";
          lastRenderedInput = clipInput(
            `提示词：${renderedPrompt}\n尺寸：${size}${renderedOutPath ? `\n保存路径：${renderedOutPath}` : ""}`,
          );
          emitProgress(`调用生图工具 (${size})...`);
          const toolArgs: Record<string, unknown> = { prompt: renderedPrompt, size };
          if (renderedOutPath) toolArgs.output_path = renderedOutPath;
          const res = await this.hooks.runTool("generate_image", toolArgs, opts.abortSignal);
          if (!res.ok) {
            throw new Error(res.output || "图片生成失败");
          }
          // Extract saved workspace-relative image path from generate_image output (e.g. ![...](assets/xxx.png))
          const mdImgMatch = /!\[[^\]]*\]\(([^)]+)\)/.exec(res.output);
          const pathMatch = /(?:saved to|已保存至|路径[:：])\s*`?([^\s`)\n]+\.(?:png|jpg|jpeg|webp))`?/i.exec(res.output);
          const imagePath = (mdImgMatch?.[1] || pathMatch?.[1] || renderedOutPath || "").trim();
          const markdown = mdImgMatch?.[0] || (imagePath ? `![${node.name}](${imagePath})` : res.output);
          emitProgress(imagePath ? `生图完成：${imagePath}` : "生图完成");
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "image_gen",
            status: "done",
            renderedInput: lastRenderedInput,
            progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
            output: res.output,
            outputs: {
              image_path: imagePath,
              markdown,
              text: res.output,
              prompt: renderedPrompt,
              changed_files: imagePath ? [imagePath] : [],
              isSuccess: true,
              errorBody: "",
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "tool") {
          const toolName = (node.toolName ?? "").trim();
          if (!toolName) throw new Error("Tool / MCP 节点未选择要调用的工具名称");
          if (!this.hooks?.runTool) {
            throw new Error("当前运行环境未挂载工具执行器（localToolRunner）");
          }
          const rawArgs = (node.toolArgsJson ?? "{}").trim() || "{}";
          let parsedArgs: Record<string, unknown>;
          try {
            const p = JSON.parse(rawArgs);
            if (!p || typeof p !== "object" || Array.isArray(p)) {
              throw new Error("工具参数必须是 JSON 对象");
            }
            const renderDeep = (val: unknown): unknown => {
              if (typeof val === "string") {
                return renderNodePrompt(val, goal, outputsById, deps, renderExtra);
              }
              if (Array.isArray(val)) return val.map(renderDeep);
              if (val && typeof val === "object") {
                const out: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
                  out[k] = renderDeep(v);
                }
                return out;
              }
              return val;
            };
            parsedArgs = renderDeep(p) as Record<string, unknown>;
          } catch (e) {
            throw new Error(`工具参数 JSON 解析失败：${(e as Error).message}`);
          }
          lastRenderedInput = clipInput(`${toolName}(${JSON.stringify(parsedArgs, null, 2)})`);
          const res = await this.hooks.runTool(toolName, parsedArgs, opts.abortSignal);
          if (!res.ok) {
            throw new Error(res.output || `工具 ${toolName} 执行失败`);
          }
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: `tool:${toolName}`,
            status: "done",
            renderedInput: lastRenderedInput,
            output: res.output,
            outputs: {
              output: res.output,
              text: res.output,
              ok: res.ok,
              isSuccess: res.ok,
              errorBody: res.ok ? "" : res.output,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "review") {
          if (!this.hooks?.runReview) {
            throw new Error("当前运行环境未挂载对抗代码审查执行器");
          }
          const res = await this.hooks.runReview({
            ref: node.reviewRef?.trim() || undefined,
            staged: Boolean(node.reviewStaged),
            abortSignal: opts.abortSignal,
          });
          if (!res.ok) {
            throw new Error(res.markdown || "对抗代码审查执行失败");
          }
          const issueMatches = res.markdown.match(/(?:^|\n)\s*(?:[-*]|\d+\.)\s*(?:\*\*\[?(?:P0|P1|P2|高危|中危|严重|问题|缺陷|Bug))/gi);
          const issueCount = issueMatches ? issueMatches.length : 0;
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "review",
            status: "done",
            renderedInput: clipInput(`reviewRef=${node.reviewRef || "(当前工作区)"} · staged=${Boolean(node.reviewStaged)}`),
            output: res.markdown,
            outputs: {
              report: res.markdown,
              text: res.markdown,
              passed: issueCount === 0,
              issue_count: issueCount,
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "iteration") {
          // Prefer explicit contextVariable, or raw shell stdout when single upstream is a shell node, before falling back to {{prev_output}}
          const singleShellStdout =
            deps.length === 1 && typeof opts.structuredOutputsById?.get(deps[0]!)?.stdout === "string"
              ? String(opts.structuredOutputsById.get(deps[0]!)!.stdout).trim()
              : "";
          const upstreamRaw =
            resolvedContextVal.trim() ||
            singleShellStdout ||
            renderNodePrompt("{{prev_output}}", goal, outputsById, deps, renderExtra) ||
            goal;
          const splitMode = node.iterationSplit ?? "lines";
          const maxItems = Math.min(20, Math.max(1, node.iterationMaxItems ?? 10));
          const concurrency = Math.min(5, Math.max(1, node.iterationConcurrency ?? 3));

          let items: string[] = [];
          if (splitMode === "json_array") {
            let jsonCandidate = upstreamRaw.trim();
            const fenceMatch = jsonCandidate.match(/```(?:json)?\s*([\s\S]*?)```/i);
            if (fenceMatch?.[1]) jsonCandidate = fenceMatch[1].trim();
            else {
              const firstBracket = jsonCandidate.indexOf("[");
              const lastBracket = jsonCandidate.lastIndexOf("]");
              if (firstBracket >= 0 && lastBracket > firstBracket) {
                jsonCandidate = jsonCandidate.slice(firstBracket, lastBracket + 1);
              }
            }
            const parsed = JSON.parse(jsonCandidate);
            if (!Array.isArray(parsed)) throw new Error("Iteration(json_array) 上游输出不是 JSON 数组");
            items = parsed.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).filter((s) => s.trim());
          } else if (splitMode === "comma") {
            items = upstreamRaw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
          } else {
            items = upstreamRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          }
          items = items.slice(0, maxItems);
          if (items.length === 0) {
            throw new Error("批量迭代节点未从上游提取到任何条目");
          }

          const cwd = this.resolveNodeCwd(node.cwd);
          const results: string[] = new Array(items.length);
          let completed = 0;
          let cursor = 0;

          const worker = async () => {
            while (cursor < items.length) {
              if (opts.abortSignal?.aborted) throw new Error("Iteration aborted.");
              const idx = cursor++;
              const item = items[idx]!;
              opts.emit?.({
                type: "node_progress",
                nodeId: node.id,
                message: `批量迭代 ${completed + 1}/${items.length}：${item.slice(0, 32)}`,
                iteration: completed + 1,
                maxIterations: items.length,
              });
              const rendered = renderNodePrompt(
                node.promptTemplate || "请处理以下条目：\n{{iter.item}}",
                goal,
                outputsById,
                deps,
                { ...renderExtra, iterItem: item, iterIndex: idx + 1 },
              );
              const prompt = `${buildPermissionPrefix(node.permissionMode)}${rendered}`;
              const r = await this.runAgent(node.agent, prompt, {
                cwd,
                timeoutMs: node.timeoutMs,
                provider: node.provider,
                model: node.model,
                permissionMode: node.permissionMode,
                abortSignal: opts.abortSignal,
              });
              completed += 1;
              results[idx] = `### [${idx + 1}] ${item}\n${r.text}`;
            }
          };

          await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));

          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: `iter:${node.agent}`,
            status: "done",
            iterations: items.length,
            output: results.join("\n\n---\n\n"),
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "subworkflow") {
          const subId = (node.subWorkflowId ?? "").trim();
          if (!subId) throw new Error("子工作流节点未指定目标模板 ID");
          const depth = opts.depth ?? 0;
          if (depth >= 3) throw new Error("子工作流嵌套深度超过上限 (3 层)，已熔断防止死循环");
          const subWf = this.listWorkflows().find((w) => w.id === subId || w.name === subId);
          if (!subWf) throw new Error(`找不到子工作流模板：${subId}`);
          const subGoal =
            renderNodePrompt(node.promptTemplate || "{{prev_output}}", goal, outputsById, deps, renderExtra).trim() ||
            goal;
          opts.emit?.({ type: "node_progress", nodeId: node.id, message: `执行子工作流：${subWf.name}` });
          const subReport = await this.runPipeline({
            workflowName: subWf.name,
            goal: subGoal,
            inputs: opts.inputs as Record<string, string> | undefined,
            nodes: subWf.nodes,
            depth: depth + 1,
            abortSignal: opts.abortSignal,
          });
          const lastDone = [...subReport.nodes].reverse().find((n) => n.status === "done");
          if (!subReport.ok) {
            const firstErr = subReport.nodes.find((n) => n.status === "error");
            throw new Error(`子工作流「${subWf.name}」执行失败：${firstErr?.error || "部分节点失败"}`);
          }
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: `sub:${subWf.id}`,
            status: "done",
            output: lastDone?.output || this.formatPipelineReportMarkdown(subReport),
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "http") {
          const method = (node.httpMethod ?? "POST").toUpperCase();
          const renderedUrl = renderNodePrompt(node.httpUrl || "", goal, outputsById, deps, renderExtra).trim();
          if (!renderedUrl) throw new Error("HTTP 节点未配置请求 URL");
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(renderedUrl);
          } catch {
            throw new Error(`HTTP 节点 URL 格式无效：${renderedUrl}`);
          }
          if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
            throw new Error(`HTTP 节点仅支持 http/https 协议，不支持：${parsedUrl.protocol}`);
          }
          if (!node.httpAllowLocal && isBlockedPrivateHost(parsedUrl.hostname)) {
            throw new Error(`HTTP 节点默认拦截内网/本机地址 (${parsedUrl.hostname})，如需调试请开启「允许本机/内网」`);
          }
          let headers: Record<string, string> = {};
          if (node.httpHeadersJson?.trim()) {
            const renderedHeaders = renderNodePrompt(node.httpHeadersJson, goal, outputsById, deps, renderExtra);
            const parsed = JSON.parse(renderedHeaders);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              for (const [k, v] of Object.entries(parsed)) headers[k] = String(v ?? "");
            }
          }
          const renderedBody =
            method !== "GET" && method !== "HEAD" && (node.httpBodyTemplate?.trim() || node.promptTemplate?.trim())
              ? renderNodePrompt(node.httpBodyTemplate || node.promptTemplate || "", goal, outputsById, deps, renderExtra)
              : undefined;
          if (renderedBody !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
            const trimmed = renderedBody.trim();
            headers["Content-Type"] =
              (trimmed.startsWith("{") || trimmed.startsWith("[")) ? "application/json; charset=utf-8" : "text/plain; charset=utf-8";
          }
          lastRenderedInput = clipInput(`${method} ${renderedUrl}${renderedBody ? `\n\n${renderedBody}` : ""}`);
          emitProgress(`发送 ${method} 请求至 ${parsedUrl.host}...`);
          const timeoutMs = Math.max(1000, Math.min(60_000, node.timeoutMs ?? 15_000));
          const reqAbort = new AbortController();
          const onOuterAbort = () => reqAbort.abort();
          opts.abortSignal?.addEventListener("abort", onOuterAbort, { once: true });
          const timer = setTimeout(() => reqAbort.abort(), timeoutMs);
          try {
            // Manual redirect handling so every redirect hop is validated against SSRF rules
            let currentUrl = renderedUrl;
            let resp: Response | null = null;
            for (let hop = 0; hop <= 5; hop += 1) {
              const hopUrl = new URL(currentUrl);
              if (hopUrl.protocol !== "http:" && hopUrl.protocol !== "https:") {
                throw new Error(`HTTP 重定向协议非法：${hopUrl.protocol}`);
              }
              if (!node.httpAllowLocal && isBlockedPrivateHost(hopUrl.hostname)) {
                throw new Error(`HTTP 节点拦截重定向至内网/本机地址 (${hopUrl.hostname})`);
              }
              resp = await fetch(currentUrl, {
                method: hop === 0 ? method : "GET",
                headers,
                body: hop === 0 ? renderedBody : undefined,
                redirect: "manual",
                signal: reqAbort.signal,
              });
              if (resp.status >= 300 && resp.status < 400) {
                const loc = resp.headers.get("location");
                if (!loc) break;
                if (hop === 5) throw new Error("HTTP 节点重定向次数超过上限 (5)");
                currentUrl = new URL(loc, currentUrl).toString();
                continue;
              }
              break;
            }
            if (!resp) throw new Error("HTTP 请求未收到响应");
            const rawText = await resp.text();
            const bodyClipped = rawText.length > 16_000 ? budgetTextValue(rawText, 16_000) : rawText;
            const ok = resp.status >= 200 && resp.status < 300;
            if (!ok) {
              throw new Error(`HTTP ${resp.status} ${resp.statusText}: ${bodyClipped.slice(0, 400)}`);
            }
            emitProgress(`HTTP ${resp.status} 成功 (${rawText.length} chars)`);
            const doneRes: AcpNodeRunResult = {
              nodeId: node.id,
              name: node.name,
              agent: "http",
              status: "done",
              renderedInput: lastRenderedInput,
              progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
              output: bodyClipped || `HTTP ${resp.status} OK`,
              outputs: {
                status_code: resp.status,
                body: bodyClipped,
                text: bodyClipped || `HTTP ${resp.status} OK`,
                isSuccess: true,
                errorBody: "",
              },
              durationMs: Date.now() - nodeStart,
            };
            opts.emit?.({ type: "node_done", result: doneRes });
            return doneRes;
          } finally {
            clearTimeout(timer);
            opts.abortSignal?.removeEventListener("abort", onOuterAbort);
          }
        }

        // Default: kind === "agent"
        const agentRenderExtra = { ...renderExtra, maxVarChars: 16_000 };
        const budgetedContextVal = resolvedContextVal ? budgetTextValue(resolvedContextVal, 16_000) : "";
        let rendered = renderNodePrompt(node.promptTemplate || "{{goal}}", goal, outputsById, deps, {
          ...agentRenderExtra,
          contextValue: budgetedContextVal,
        });
        if (budgetedContextVal && !(node.promptTemplate || "").includes("{{context}}")) {
          rendered = `<context>\n${budgetedContextVal}\n</context>\n\n${rendered}`;
        }
        rendered = budgetTextValue(rendered, 36_000);
        lastRenderedInput = clipInput(rendered);
        const prompt = `${buildPermissionPrefix(node.permissionMode)}${rendered}`;
        const cwd = this.resolveNodeCwd(node.cwd);
        const isPureChat = node.permissionMode === "chat";
        const visionEnabled = node.visionEnabled !== false;
        let attachedImages: ImageAttachment[] = [];
        if (visionEnabled) {
          const visionSources = node.visionVariable?.trim()
            ? [renderNodePrompt(node.visionVariable.trim(), goal, outputsById, deps, renderExtra)]
            : [rendered, budgetedContextVal, ...(baseSysContext.files ?? [])];
          const extracted = extractWorkspaceImages(visionSources, this.workspaceRoot);
          attachedImages = extracted.images;
          if (attachedImages.length > 0) {
            emitProgress(`已挂载 ${attachedImages.length} 张视觉图片：${attachedImages.map((i) => path.basename(i.path)).join("、")}`);
          }
          if (extracted.skipped.length > 0) {
            emitProgress(`已跳过超限图片：${extracted.skipped.join("、")}`);
          }
        }
        const preSnap = isPureChat ? undefined : getWorkspaceGitSnapshot(cwd);
        emitProgress(`启动 ${node.agent} 执行节点...`);
        const res = await this.runAgent(node.agent, prompt, {
          cwd,
          timeoutMs: node.timeoutMs,
          provider: node.provider,
          model: node.model,
          permissionMode: node.permissionMode,
          images: attachedImages.length > 0 ? attachedImages : undefined,
          abortSignal: opts.abortSignal,
          onUpdate: (ev) => {
            if (ev.kind === "tool_call" && ev.toolName) emitProgress(`调用工具：${ev.toolName}`);
          },
          onProgress: (m) => emitProgress(m),
        });
        const gitSnap = isPureChat ? { branch: "", changedFiles: [], diff: "" } : getWorkspaceGitDelta(cwd, preSnap);
        const durationMs = Date.now() - nodeStart;
        const doneRes: AcpNodeRunResult = {
          nodeId: node.id,
          name: node.name,
          agent: node.agent,
          status: "done",
          renderedInput: lastRenderedInput,
          progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
          output: res.text,
          outputs: isPureChat
            ? {
                text: res.text,
                duration_ms: durationMs,
                isSuccess: true,
                errorBody: "",
              }
            : {
                text: res.text,
                changed_files: gitSnap.changedFiles,
                git_diff: gitSnap.diff,
                duration_ms: durationMs,
                isSuccess: true,
                errorBody: "",
              },
          durationMs,
          sessionId: res.sessionId,
        };
        opts.emit?.({ type: "node_done", result: doneRes });
        return doneRes;
      } catch (err) {
        lastError = (err as Error).message;
        const errInfo = classifyWorkflowError(lastError);
        if (
          opts.abortSignal?.aborted ||
          kind === "approval" ||
          kind === "condition" ||
          kind === "loop" ||
          kind === "start" ||
          kind === "merge" ||
          !errInfo.retryable ||
          attempt >= maxAttempts
        ) {
          if (!errInfo.retryable && attempt < maxAttempts) {
            emitProgress(`${errInfo.hint}`);
          }
          break;
        }
        const backoffMs = Math.min(8000, 1500 * Math.pow(2, attempt - 1));
        emitProgress(`${errInfo.hint}（${(backoffMs / 1000).toFixed(1)}s 后第 ${attempt + 1}/${maxAttempts} 次尝试）...`);
        try {
          await sleepAbortable(backoffMs, opts.abortSignal);
        } catch {
          break;
        }
      }
    }

    // Automatic degradation to fallbackAgent for agent nodes when primary agent failed
    const fallbackAgent = kind === "agent" ? (node.fallbackAgent ?? "").trim() : "";
    if (fallbackAgent && fallbackAgent !== node.agent && !opts.abortSignal?.aborted) {
      const primaryErr = lastError;
      const errInfo = classifyWorkflowError(primaryErr);
      emitProgress(`主底座 ${node.agent} 失败（${errInfo.category}），自动降级至备选底座 ${fallbackAgent}...`);
      try {
        const agentRenderExtra = { ...renderExtra, maxVarChars: 16_000 };
        const budgetedContextVal = resolvedContextVal ? budgetTextValue(resolvedContextVal, 16_000) : "";
        let rendered = renderNodePrompt(node.promptTemplate || "{{goal}}", goal, outputsById, deps, {
          ...agentRenderExtra,
          contextValue: budgetedContextVal,
        });
        if (budgetedContextVal && !(node.promptTemplate || "").includes("{{context}}")) {
          rendered = `<context>\n${budgetedContextVal}\n</context>\n\n${rendered}`;
        }
        rendered = budgetTextValue(rendered, 36_000);
        lastRenderedInput = clipInput(rendered);
        const prompt = `${buildPermissionPrefix(node.permissionMode)}${rendered}`;
        const cwd = this.resolveNodeCwd(node.cwd);
        const isPureChat = node.permissionMode === "chat";
        const fbVisionEnabled = node.visionEnabled !== false;
        const fbImages = fbVisionEnabled
          ? extractWorkspaceImages(
              node.visionVariable?.trim()
                ? [renderNodePrompt(node.visionVariable.trim(), goal, outputsById, deps, renderExtra)]
                : [rendered, budgetedContextVal, ...(baseSysContext.files ?? [])],
              this.workspaceRoot,
            ).images
          : [];
        const preSnap = isPureChat ? undefined : getWorkspaceGitSnapshot(cwd);
        const res = await this.runAgent(fallbackAgent, prompt, {
          cwd,
          timeoutMs: node.timeoutMs,
          provider: fallbackAgent === "dancoder" ? node.provider : undefined,
          model: fallbackAgent === "dancoder" ? node.model : undefined,
          permissionMode: node.permissionMode,
          images: fbImages.length > 0 ? fbImages : undefined,
          abortSignal: opts.abortSignal,
          onUpdate: (ev) => {
            if (ev.kind === "tool_call" && ev.toolName) emitProgress(`[降级:${fallbackAgent}] 调用工具：${ev.toolName}`);
          },
          onProgress: (m) => emitProgress(`[降级:${fallbackAgent}] ${m}`),
        });
        const gitSnap = isPureChat ? { branch: "", changedFiles: [], diff: "" } : getWorkspaceGitDelta(cwd, preSnap);
        const durationMs = Date.now() - nodeStart;
        const doneRes: AcpNodeRunResult = {
          nodeId: node.id,
          name: node.name,
          agent: `${node.agent}→${fallbackAgent}`,
          status: "done",
          renderedInput: lastRenderedInput,
          progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
          output: res.text,
          outputs: isPureChat
            ? {
                text: res.text,
                duration_ms: durationMs,
                fallback_used: true,
                primary_error: primaryErr,
                isSuccess: true,
                errorBody: "",
              }
            : {
                text: res.text,
                changed_files: gitSnap.changedFiles,
                git_diff: gitSnap.diff,
                duration_ms: durationMs,
                fallback_used: true,
                primary_error: primaryErr,
                isSuccess: true,
                errorBody: "",
              },
          durationMs,
          sessionId: res.sessionId,
        };
        opts.emit?.({ type: "node_done", result: doneRes });
        return doneRes;
      } catch (fbErr) {
        lastError = `主底座(${node.agent})失败: ${primaryErr}；降级底座(${fallbackAgent})也失败: ${(fbErr as Error).message}`;
      }
    }

    const finalErrInfo = classifyWorkflowError(lastError);
    const errMsg =
      maxAttempts > 1 && finalErrInfo.retryable
        ? `[重试 ${maxAttempts - 1} 次后失败] ${lastError}`
        : lastError;
    const errRes: AcpNodeRunResult = {
      nodeId: node.id,
      name: node.name,
      agent: kind === "agent" ? node.agent : kind,
      status: "error",
      renderedInput: lastRenderedInput || undefined,
      progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
      output: "",
      outputs: {
        text: "",
        isSuccess: false,
        errorBody: errMsg,
      },
      error: errMsg,
      durationMs: Date.now() - nodeStart,
    };
    opts.emit?.({ type: "node_error", result: errRes });
    return errRes;
  }

  /**
   * Executes a single workflow node in isolation for quick testing/debugging (like n8n "Test Step").
   */
  async testNode(opts: {
    node: AcpWorkflowNode;
    goal: string;
    inputs?: Record<string, string>;
    mockUpstream?: string;
    abortSignal?: AbortSignal;
  }): Promise<AcpNodeRunResult> {
    const outputs = new Map<string, string>();
    if (opts.mockUpstream !== undefined) {
      for (const dep of opts.node.dependsOn ?? []) {
        outputs.set(dep, opts.mockUpstream);
      }
    }
    if ((opts.node.kind ?? "agent") === "approval") {
      return {
        nodeId: opts.node.id,
        name: opts.node.name,
        agent: "approval",
        status: "done",
        output: `[试跑预览] 审批提示：${opts.node.approvalPrompt || "人工确认通过"}\n\n[上游内容]\n${opts.mockUpstream ?? "(空)"}`,
        durationMs: 1,
      };
    }
    return this.executeSingleNode(opts.node, opts.goal, outputs, {
      runId: `test_${Date.now()}`,
      inputs: opts.inputs,
      abortSignal: opts.abortSignal,
    });
  }

  /**
   * Fast static pre-flight check before starting Wave 1 (zero LLM cost).
   * Catches missing agents (without fallback), nonexistent custom cwd, missing subworkflows, or unattached image tools early.
   */
  preflightCheckPipeline(
    nodes: AcpWorkflowNode[],
    pinnedOutputs?: Record<string, string>,
  ): { ok: boolean; errors: string[]; warnings: string[] } {
    const errors: string[] = [];
    const warnings: string[] = [];
    const agents = this.listAgents();
    const agentById = new Map(agents.map((a) => [a.id, a]));
    const workflows = this.listWorkflows();

    for (const node of nodes) {
      if (pinnedOutputs && Object.prototype.hasOwnProperty.call(pinnedOutputs, node.id)) continue;
      const kind: AcpWorkflowNodeKind = node.kind ?? "agent";
      if (node.cwd?.trim()) {
        const candidate = path.isAbsolute(node.cwd.trim())
          ? node.cwd.trim()
          : path.resolve(this.workspaceRoot, node.cwd.trim());
        if (!fs.existsSync(candidate)) {
          errors.push(`节点「${node.name}」的工作目录不存在：${node.cwd.trim()}`);
        }
      }
      if (kind === "agent") {
        const primary = agentById.get(node.agent);
        const fbId = (node.fallbackAgent ?? "").trim();
        const fb = fbId ? agentById.get(fbId) : undefined;
        if (!primary) {
          if (fb && fb.available) {
            warnings.push(`节点「${node.name}」的主底座 ${node.agent} 未注册，执行时将自动降级至 ${fbId}`);
          } else {
            errors.push(`节点「${node.name}」指定了未知底座：${node.agent}`);
          }
        } else if (!primary.available && node.agent !== "dancoder") {
          if (fb && (fb.available || fbId === "dancoder")) {
            warnings.push(`节点「${node.name}」的主底座 ${node.agent} 当前不可用，将自动降级至 ${fbId}`);
          } else {
            errors.push(
              `节点「${node.name}」的主底座 ${node.agent} 命令不可用（请安装对应 CLI 或配置备选底座 fallbackAgent）`,
            );
          }
        }
      } else if (kind === "image_gen") {
        if (!this.hooks?.runTool) {
          errors.push(`节点「${node.name}」需要生图工具，但当前运行环境未挂载工具执行器`);
        }
      } else if (kind === "subworkflow") {
        const subId = (node.subWorkflowId ?? "").trim();
        if (!subId || !workflows.some((w) => w.id === subId || w.name === subId)) {
          errors.push(`节点「${node.name}」引用的子工作流不存在：${subId || "(未指定)"}`);
        }
      }
    }
    return { ok: errors.length === 0, errors, warnings };
  }

  /**
   * Executes a DAG workflow of nodes supporting parallel waves, true IF/ELSE dual-branch routing,
   * self-healing Loop nodes, Merge convergence, Start structured inputs, and End output actions.
   */
  async runPipeline(opts: {
    workflowId?: string;
    workflowName?: string;
    goal: string;
    inputs?: Record<string, string>;
    pinnedOutputs?: Record<string, string>;
    pinnedStructuredOutputs?: Record<string, Record<string, unknown>>;
    files?: string[];
    chatSummary?: string;
    skipPreflight?: boolean;
    nodes: AcpWorkflowNode[];
    depth?: number;
    abortSignal?: AbortSignal;
    onProgress?: (ev: AcpPipelineProgressEvent) => void;
  }): Promise<AcpPipelineRunReport> {
    const startMs = Date.now();
    const runId = `acp_run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const check = validateWorkflowDag(opts.nodes);
    if (!check.ok) {
      throw new Error(`Invalid ACP workflow DAG: ${check.error}`);
    }
    if (!opts.skipPreflight) {
      const preflight = this.preflightCheckPipeline(opts.nodes, opts.pinnedOutputs);
      if (!preflight.ok) {
        throw new Error(`工作流运行前预检未通过：\n- ${preflight.errors.join("\n- ")}`);
      }
    }

    const runAbort = new AbortController();
    this.activeRunControllers.set(runId, runAbort);
    const onExternalAbort = () => runAbort.abort();
    if (opts.abortSignal?.aborted) runAbort.abort();
    else opts.abortSignal?.addEventListener("abort", onExternalAbort, { once: true });

    const emit = (ev: AcpPipelineProgressEvent) => {
      try {
        opts.onProgress?.(ev);
      } catch {
        // never let progress listener crash pipeline execution
      }
      try {
        this.hooks?.onProgressBroadcast?.(ev);
      } catch {
        // never let broadcast listener crash pipeline execution
      }
    };

    // Merge default values from any Start node's inputSchema with caller-supplied inputs
    const mergedInputs: Record<string, string> = {};
    for (const n of opts.nodes) {
      if (n.kind === "start" && Array.isArray(n.inputSchema)) {
        for (const f of n.inputSchema) {
          if (f.key && f.defaultValue !== undefined) mergedInputs[f.key] = String(f.defaultValue);
        }
      }
    }
    if (opts.inputs) {
      for (const [k, v] of Object.entries(opts.inputs)) {
        if (v !== undefined) mergedInputs[k] = String(v);
      }
    }

    const wfName = opts.workflowName?.trim() || "custom-pipeline";
    emit({ type: "pipeline_start", runId, workflowId: opts.workflowId, workflowName: wfName, totalNodes: opts.nodes.length });

    const remaining = new Map<string, AcpWorkflowNode>();
    for (const n of opts.nodes) remaining.set(n.id, n);

    const resultsById = new Map<string, AcpNodeRunResult>();
    const outputsById = new Map<string, string>();
    const structuredOutputsById = new Map<string, Record<string, unknown>>();
    const initialGit = getWorkspaceGitSnapshot(this.workspaceRoot);
    const mentionedFiles = Array.from(
      new Set([
        ...(Array.isArray(opts.files) ? opts.files.map((f) => String(f || "").trim()).filter(Boolean) : []),
        ...opts.nodes.flatMap((n) =>
          n.kind === "start" && Array.isArray(n.inputSchema)
            ? n.inputSchema
                .filter((f) => f.type === "file")
                .flatMap((f) =>
                  String(mergedInputs[f.key] ?? "")
                    .split(/[\r\n,，]+/)
                    .map((p) => p.trim())
                    .filter(Boolean),
                )
            : [],
        ),
        ...(Array.from(opts.goal.matchAll(/@([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]+)/g))
          .map((m) => m[1]?.trim())
          .filter(Boolean) as string[]),
      ]),
    );
    const sysContext = {
      workspace: this.workspaceRoot,
      branch: initialGit.branch,
      changedFiles: initialGit.changedFiles,
      files: mentionedFiles,
      chatSummary: opts.chatSummary?.trim() ? budgetTextValue(opts.chatSummary.trim(), 3000) : "",
    };
    const orderedResults: AcpNodeRunResult[] = [];
    const effectivePinnedOutputs: Record<string, string> | undefined = opts.pinnedOutputs
      ? { ...opts.pinnedOutputs }
      : undefined;
    const loopbackRounds = new Map<string, number>();
    let activeLoopIteration = 1;
    let activeLoopLastError = "";

    const isWriteCapableNode = (n: AcpWorkflowNode): boolean => {
      const k: AcpWorkflowNodeKind = n.kind ?? "agent";
      if (k === "loop" || k === "shell") return true;
      if (k === "agent") {
        const pm = n.permissionMode ?? "workspace-write";
        return pm === "workspace-write" || pm === "auto";
      }
      return false;
    };

    while (remaining.size > 0) {
      if (runAbort.signal.aborted) {
        for (const n of remaining.values()) {
          const skipped: AcpNodeRunResult = {
            nodeId: n.id,
            name: n.name,
            agent: n.kind && n.kind !== "agent" ? n.kind : n.agent,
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
      if (ready.length === 0) break;

      for (const n of ready) remaining.delete(n.id);

      // Same-directory write mutex: serialize write-capable nodes targeting the same cwd within the same wave
      // while still running non-conflicting nodes in parallel.
      const cwdChains = new Map<string, Promise<unknown>>();
      const cwdWriteCount = new Map<string, number>();
      for (const n of ready) {
        if (isWriteCapableNode(n) && !(effectivePinnedOutputs && Object.prototype.hasOwnProperty.call(effectivePinnedOutputs, n.id))) {
          const dirKey = path.resolve(this.resolveNodeCwd(n.cwd)).toLowerCase();
          cwdWriteCount.set(dirKey, (cwdWriteCount.get(dirKey) ?? 0) + 1);
        }
      }

      const executeWaveNode = async (node: AcpWorkflowNode): Promise<AcpNodeRunResult> => {
          const deps = node.dependsOn ?? [];
          const isConvergingNode = node.kind === "merge" || node.kind === "end";

          // Evaluate upstream readiness + IF/ELSE branch routing (allow error deps marked continueOnError)
          const activeDepCount = deps.filter((d) => {
            const depRes = resultsById.get(d);
            if (!depRes) return false;
            const depNode = opts.nodes.find((x) => x.id === d);
            const isConsumable = depRes.status === "done" || (depRes.status === "error" && Boolean(depNode?.continueOnError));
            if (!isConsumable) return false;
            if (depRes.branchResult) {
              const requiredBranch = node.dependsOnBranches?.[d] ?? "true";
              return depRes.branchResult === requiredBranch;
            }
            return true;
          }).length;

          const hasHardFailedDep = deps.some((d) => {
            const depRes = resultsById.get(d);
            const depNode = opts.nodes.find((x) => x.id === d);
            return depRes?.status === "error" && !depNode?.continueOnError;
          });
          const hasSkippedDep = deps.some((d) => resultsById.get(d)?.status === "skipped");

          const shouldSkip =
            deps.length > 0 &&
            (hasHardFailedDep ||
              (isConvergingNode ? activeDepCount === 0 : activeDepCount < deps.length));

          if (shouldSkip) {
            const skipped: AcpNodeRunResult = {
              nodeId: node.id,
              name: node.name,
              agent: node.kind && node.kind !== "agent" ? node.kind : node.agent,
              status: "skipped",
              output: "",
              error: hasHardFailedDep
                ? "上游节点执行失败，已跳过"
                : hasSkippedDep
                  ? "上游节点已跳过，本节点自动跳过"
                  : "未命中条件分支（IF/ELSE），已跳过",
              durationMs: 0,
            };
            emit({ type: "node_skipped", result: skipped });
            return skipped;
          }

          // Reuse pinned / cached output immediately (zero LLM cost, supports Pin Data & Resume from Node)
          if (effectivePinnedOutputs && Object.prototype.hasOwnProperty.call(effectivePinnedOutputs, node.id)) {
            const pinnedText = String(effectivePinnedOutputs[node.id] ?? "");
            const inferredBranch: "true" | "false" | undefined =
              node.kind === "condition"
                ? /\bFALSE\b|未命中|未通过/i.test(pinnedText)
                  ? "false"
                  : "true"
                : undefined;
            let pinnedOutputsMap: Record<string, unknown> | undefined =
              opts.pinnedStructuredOutputs &&
              Object.prototype.hasOwnProperty.call(opts.pinnedStructuredOutputs, node.id)
                ? { ...opts.pinnedStructuredOutputs[node.id] }
                : undefined;
            if (!pinnedOutputsMap && node.kind === "image_gen") {
              const mdMatch = pinnedText.match(/!\[[^\]]*\]\(([^)]+)\)/);
              const pathMatch = pinnedText.match(/保存路径[：:]\s*([^\r\n]+)/);
              const imgPath = (mdMatch?.[1] || pathMatch?.[1] || "").trim();
              const md = mdMatch?.[0] || (imgPath ? `![${node.name}](${imgPath})` : "");
              pinnedOutputsMap = {
                text: pinnedText,
                image_path: imgPath,
                markdown: md,
                changed_files: imgPath ? [imgPath] : [],
                isSuccess: true,
              };
            } else if (!pinnedOutputsMap && node.kind === "condition") {
              pinnedOutputsMap = {
                text: pinnedText,
                passed: inferredBranch === "true",
                branch: inferredBranch,
                isSuccess: true,
              };
            }
            const pinnedRes: AcpNodeRunResult = {
              nodeId: node.id,
              name: node.name,
              agent: node.kind && node.kind !== "agent" ? node.kind : node.agent,
              status: "done",
              output: pinnedText,
              outputs: pinnedOutputsMap,
              branchResult: inferredBranch,
              durationMs: 0,
              pinned: true,
            };
            emit({ type: "node_done", result: pinnedRes });
            return pinnedRes;
          }

          return this.executeSingleNode(node, opts.goal, outputsById, {
            runId,
            inputs: mergedInputs,
            structuredOutputsById,
            sysContext,
            loopIteration: activeLoopIteration,
            loopLastError: activeLoopLastError,
            depth: opts.depth ?? 0,
            abortSignal: runAbort.signal,
            emit,
          });
      };

      const waveResults = await Promise.all(
        ready.map(async (node): Promise<AcpNodeRunResult> => {
          const isPinned = Boolean(effectivePinnedOutputs && Object.prototype.hasOwnProperty.call(effectivePinnedOutputs, node.id));
          if (!isPinned && isWriteCapableNode(node)) {
            const dirKey = path.resolve(this.resolveNodeCwd(node.cwd)).toLowerCase();
            if ((cwdWriteCount.get(dirKey) ?? 0) > 1) {
              const prevChain = cwdChains.get(dirKey) ?? Promise.resolve();
              if (cwdChains.has(dirKey)) {
                emit({ type: "node_progress", nodeId: node.id, message: "检测到同目录并发写节点，自动排队防冲突..." });
              }
              const nextTask = prevChain.catch(() => undefined).then(() => executeWaveNode(node));
              cwdChains.set(dirKey, nextTask);
              return nextTask;
            }
          }
          return executeWaveNode(node);
        }),
      );

      for (const r of waveResults) {
        resultsById.set(r.nodeId, r);
        const srcNode = opts.nodes.find((x) => x.id === r.nodeId);
        if (r.outputs) {
          structuredOutputsById.set(r.nodeId, r.outputs);
        } else if (r.status === "done") {
          structuredOutputsById.set(r.nodeId, { text: r.output, isSuccess: true });
        }
        if (r.status === "done") {
          outputsById.set(r.nodeId, r.output);
        } else if (r.status === "error" && srcNode?.continueOnError) {
          outputsById.set(r.nodeId, `FAIL: ${r.error || r.output || "节点执行失败"}`);
          if (!structuredOutputsById.has(r.nodeId)) {
            structuredOutputsById.set(r.nodeId, {
              text: `FAIL: ${r.error || r.output || "节点执行失败"}`,
              isSuccess: false,
              errorBody: r.error || "节点执行失败",
            });
          }
        }
        const existingIdx = orderedResults.findIndex((x) => x.nodeId === r.nodeId);
        if (existingIdx >= 0) orderedResults[existingIdx] = r;
        else orderedResults.push(r);
      }

      // Bounded cross-node loopback: if a condition node hits its loopback branch within maxRounds,
      // reset the target node and its downstream closure so the loop re-executes cleanly with feedback.
      for (const r of waveResults) {
        if (r.status !== "done") continue;
        const condNode = opts.nodes.find((x) => x.id === r.nodeId);
        const targetId = condNode?.loopbackTargetNodeId?.trim();
        if (!condNode || (condNode.kind ?? "agent") !== "condition" || !targetId) continue;
        const triggerBranch = condNode.loopbackBranch ?? "false";
        if (r.branchResult !== triggerBranch) continue;
        const maxRounds = Math.min(3, Math.max(1, condNode.loopbackMaxRounds ?? 2));
        const usedRounds = loopbackRounds.get(condNode.id) ?? 0;
        if (usedRounds >= maxRounds) {
          emit({
            type: "node_progress",
            nodeId: condNode.id,
            message: `已达到最大打回轮次 (${maxRounds}/${maxRounds})，不再回跳，进入后续分支`,
          });
          continue;
        }
        loopbackRounds.set(condNode.id, usedRounds + 1);
        activeLoopIteration = usedRounds + 2;
        const upstreamFeedback = (condNode.dependsOn ?? [])
          .map((d) => outputsById.get(d) || "")
          .filter(Boolean)
          .join("\n\n");
        activeLoopLastError = upstreamFeedback || r.output;

        // Collect downstream closure of targetId (including targetId itself)
        const resetSet = new Set<string>([targetId]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const n of opts.nodes) {
            if (resetSet.has(n.id)) continue;
            if ((n.dependsOn ?? []).some((d) => resetSet.has(d))) {
              resetSet.add(n.id);
              grew = true;
            }
          }
        }
        const targetName = opts.nodes.find((n) => n.id === targetId)?.name ?? targetId;
        emit({
          type: "node_progress",
          nodeId: condNode.id,
          message: `触发第 ${usedRounds + 1}/${maxRounds} 轮跨节点打回 → 回到「${targetName}」重新执行`,
          iteration: usedRounds + 1,
          maxIterations: maxRounds,
        });
        for (const nid of resetSet) {
          resultsById.delete(nid);
          outputsById.delete(nid);
          structuredOutputsById.delete(nid);
          if (effectivePinnedOutputs) delete effectivePinnedOutputs[nid];
          const nodeDef = opts.nodes.find((n) => n.id === nid);
          if (nodeDef) remaining.set(nid, nodeDef);
        }
        break;
      }

      // Incremental checkpoint: persist completed wave progress immediately so crashes/refreshes never lose work
      if (remaining.size > 0) {
        this.persistRunReport({
          runId,
          workflowId: opts.workflowId,
          workflowName: wfName,
          goal: opts.goal,
          inputs: Object.keys(mergedInputs).length > 0 ? mergedInputs : undefined,
          createdAt: startMs,
          durationMs: Date.now() - startMs,
          ok: false,
          inProgress: true,
          nodes: [...orderedResults],
        });
      }
    }

    this.activeRunControllers.delete(runId);
    opts.abortSignal?.removeEventListener("abort", onExternalAbort);

    const endDone = [...orderedResults].reverse().find((r) => r.agent === "end" && r.status === "done");
    const lastDone = [...orderedResults].reverse().find((r) => r.status === "done");
    const report: AcpPipelineRunReport = {
      runId,
      workflowId: opts.workflowId,
      workflowName: wfName,
      goal: opts.goal,
      inputs: Object.keys(mergedInputs).length > 0 ? mergedInputs : undefined,
      finalOutput: (endDone ?? lastDone)?.output || undefined,
      createdAt: startMs,
      durationMs: Date.now() - startMs,
      ok: !orderedResults.some((r) => r.status === "error") && !runAbort.signal.aborted,
      inProgress: false,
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
    const changedSet = new Set<string>();
    for (const n of report.nodes) {
      const files = n.outputs?.changed_files;
      if (Array.isArray(files)) {
        for (const f of files) {
          if (typeof f === "string" && f.trim()) changedSet.add(f.trim());
        }
      }
    }
    const endDone = [...report.nodes].reverse().find((n) => n.agent === "end" && n.status === "done");
    const lastDone = [...report.nodes].reverse().find((n) => n.status === "done");
    const finalBody = report.finalOutput || (endDone ?? lastDone)?.output || "";
    const metaPayload = {
      runId: report.runId,
      workflowName: report.workflowName,
      goal: report.goal,
      ok: report.ok,
      durationMs: report.durationMs,
      changedFiles: Array.from(changedSet).slice(0, 40),
      nodes: report.nodes.map((n) => ({
        nodeId: n.nodeId,
        name: n.name,
        agent: n.agent,
        status: n.status,
        durationMs: n.durationMs,
        error: n.error,
        progressLogs: n.progressLogs?.slice(-12),
        preview: (n.output || "").slice(0, 600),
      })),
    };
    const safeJson = JSON.stringify(metaPayload).replace(/-->/g, "--\\>");
    const lines: string[] = [
      `<!-- DANCODER_WF_REPORT:${safeJson} -->`,
      `### ACP 工作流交付：${report.workflowName}`,
      `- **状态**：${statusIcon} · **总耗时**：${(report.durationMs / 1000).toFixed(1)}s · **节点**：${report.nodes.length} 步`,
      "",
      finalBody || "(无最终文本输出)",
    ];
    if (changedSet.size > 0) {
      lines.push("", `**本次涉及文件 (${changedSet.size})**：${Array.from(changedSet).map((f) => `\`${f}\``).join("、")}`);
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

    const savedListHint = this.listWorkflows()
      .map((w) => `"${w.id}" (${w.name})`)
      .join(", ");

    const pipelineTool: ToolDefinition<{
      workflow_id?: string;
      workflow_name?: string;
      goal: string;
      inputs?: Record<string, string>;
      nodes?: AcpWorkflowNode[];
    }> = {
      name: "run_acp_pipeline",
      description: `Execute a saved or ad-hoc multi-harness DAG workflow (Workflow-as-a-Tool). Prefer passing workflow_id to invoke a saved template directly (available: ${savedListHint || "none"}), or supply custom nodes.`,
      readOnly: false,
      riskLevel: "moderate",
      deferred: true,
      schema: z.object({
        workflow_id: z.string().optional(),
        workflow_name: z.string().optional(),
        goal: z.string().min(1),
        inputs: z.record(z.string(), z.string()).optional(),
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
          .max(12)
          .optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          workflow_id: {
            type: "string",
            description: `Saved workflow template ID or name to execute directly (e.g. ${savedListHint || "self-healing-dev"})`,
          },
          workflow_name: { type: "string", description: "Optional workflow name when using ad-hoc nodes" },
          goal: { type: "string", description: "Overall workflow goal (injected as {{goal}})" },
          inputs: { type: "object", description: "Optional key-value inputs for Start node form fields" },
          nodes: {
            type: "array",
            description: "Optional custom DAG nodes if workflow_id is omitted",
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
        required: ["goal"],
      },
      execute: async (args, ctx) => {
        let resolvedNodes = args.nodes;
        let resolvedName = args.workflow_name;
        let resolvedId = args.workflow_id;
        if (args.workflow_id?.trim()) {
          const matched = this.listWorkflows().find(
            (w) => w.id === args.workflow_id!.trim() || w.name === args.workflow_id!.trim(),
          );
          if (!matched) {
            return {
              output: `找不到编排模板 "${args.workflow_id}"。可用模板：${this.listWorkflows()
                .map((w) => w.id)
                .join(", ")}`,
              isError: true,
            };
          }
          resolvedNodes = matched.nodes;
          resolvedName = matched.name;
          resolvedId = matched.id;
        }
        if (!resolvedNodes || resolvedNodes.length === 0) {
          return { output: "请提供 workflow_id 或至少 1 个 nodes 节点。", isError: true };
        }
        const report = await this.runPipeline({
          workflowId: resolvedId,
          workflowName: resolvedName,
          goal: args.goal,
          inputs: args.inputs,
          nodes: resolvedNodes,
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

  cancelActiveRuns(runId?: string): number {
    if (runId) {
      const ac = this.activeRunControllers.get(runId);
      if (!ac) return 0;
      ac.abort();
      this.activeRunControllers.delete(runId);
      return 1;
    }
    const count = this.activeRunControllers.size;
    for (const ac of this.activeRunControllers.values()) {
      ac.abort();
    }
    this.activeRunControllers.clear();
    return count;
  }

  dispose(): void {
    this.cancelActiveRuns();
    for (const client of this.clients.values()) {
      client.dispose();
    }
    this.clients.clear();
    this.sessions.clear();
  }
}
