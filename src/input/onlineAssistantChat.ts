import type {
  ChatMessage,
  DanCoderConfig,
  ImageAttachment,
  LLMProvider,
  LLMToolSchema,
  ReasoningEffort,
  SandboxBackend,
  ToolDefinition,
} from "../contracts/types.js";
import { collectAssistantStep } from "../core/llmProvider.js";
import { buildOnlineArtifactTools, type OnlineArtifactAttachment } from "./onlineArtifactTools.js";

const SAFE_ONLINE_BUILTIN_TOOLS = new Set(["web_search", "web_fetch"]);
const MAX_ONLINE_MCP_TOOLS = 16;
const MAX_ONLINE_TOOL_STEPS = 6;

/**
 * Strictly filters registered tools to zero-local-impact online capabilities:
 * `web_search`, `web_fetch`, and connected online MCP tools (`mcp__*`).
 * Never exposes local filesystem, shell, git, or desktop-control tools.
 */
export function selectSafeOnlineTools(allTools: readonly ToolDefinition<any>[]): ToolDefinition<any>[] {
  const builtins: ToolDefinition<any>[] = [];
  const mcps: ToolDefinition<any>[] = [];
  for (const t of allTools) {
    if (SAFE_ONLINE_BUILTIN_TOOLS.has(t.name)) {
      builtins.push(t);
    } else if (t.name.startsWith("mcp__") && (t.readOnly || t.name.startsWith("mcp__conn_"))) {
      mcps.push(t);
    }
  }
  return [...builtins, ...mcps.slice(0, MAX_ONLINE_MCP_TOOLS)];
}

export function formatOnlineToolStage(toolName: string): string {
  if (toolName === "web_search") return "正在联网搜索资料...";
  if (toolName === "web_fetch") return "正在读取网页内容...";
  if (toolName === "generate_image") return "正在调用 AI 生图模型绘制图片...";
  if (toolName === "render_visual_image") return "正在渲染高清 PNG 图片...";
  if (toolName === "create_file") return "正在生成文件并准备回传...";
  if (toolName.startsWith("mcp__")) {
    const clean = toolName.replace(/^mcp__(?:conn_)?/, "").replace(/__/g, " · ");
    return `正在调用在线服务：${clean}`;
  }
  return `正在调用工具：${toolName}`;
}

export async function runOnlineAssistantChat(params: {
  config: DanCoderConfig;
  provider: LLMProvider;
  sandbox: SandboxBackend;
  allTools: readonly ToolDefinition<any>[];
  messages: Array<{ role: "user" | "assistant"; content: string; images?: ImageAttachment[] }>;
  systemPrompt: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  onProgress?: (stage: string) => void;
  onTextDelta?: (accumulated: string) => void;
  onAttachment?: (attachment: OnlineArtifactAttachment) => void;
}): Promise<string> {
  const artifactTools = params.onAttachment
    ? buildOnlineArtifactTools({ allTools: params.allTools, onAttachment: params.onAttachment })
    : [];
  const allowedTools = [...selectSafeOnlineTools(params.allTools), ...artifactTools];
  const toolMap = new Map<string, ToolDefinition<any>>(allowedTools.map((t) => [t.name, t]));
  const schemas: LLMToolSchema[] = allowedTools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.jsonSchema,
  }));

  const loopMessages: ChatMessage[] = params.messages.map((m) => ({
    role: m.role,
    content: m.content,
    ...(m.images && m.images.length > 0 ? { images: m.images } : {}),
  }));

  let finalOut = "";
  for (let step = 0; step < MAX_ONLINE_TOOL_STEPS; step++) {
    let stepText = "";
    const stepResult = await collectAssistantStep(
      params.provider.stream({
        model: params.model || params.config.model,
        reasoningEffort: params.reasoningEffort || "low",
        stablePrefix: params.systemPrompt,
        messages: loopMessages,
        tools: schemas,
      }),
      {
        onText: (delta) => {
          stepText += delta;
          params.onTextDelta?.(stepText);
        },
      },
    );
    const toolCalls = stepResult.toolCalls;

    if (toolCalls.length === 0) {
      finalOut = stepResult.text.trim();
      break;
    }

    loopMessages.push({
      role: "assistant",
      content: stepResult.text,
      toolCalls,
    });

    for (const tc of toolCalls) {
      const def = toolMap.get(tc.name);
      params.onProgress?.(formatOnlineToolStage(tc.name));
      if (!def) {
        loopMessages.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name,
          isError: true,
          content: `Tool "${tc.name}" is not available in general online mode.`,
        });
        continue;
      }
      try {
        const parsed = def.schema?.safeParse ? def.schema.safeParse(tc.arguments) : { success: true as const, data: tc.arguments };
        if (!parsed.success) {
          loopMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            isError: true,
            content: `Invalid arguments: ${parsed.error.message}`,
          });
          continue;
        }
        const res = await def.execute(parsed.data, {
          workspaceRoot: "",
          sessionId: "im-general",
          sandbox: params.sandbox,
        });
        loopMessages.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name,
          isError: Boolean(res.isError),
          content: String(res.output ?? "").slice(0, 12_000),
        });
      } catch (err) {
        loopMessages.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name,
          isError: true,
          content: `Error: ${(err as Error).message}`,
        });
      }
    }
    finalOut = stepResult.text.trim();
  }

  return finalOut || "已完成查询，但未生成文本回复，请重试。";
}
