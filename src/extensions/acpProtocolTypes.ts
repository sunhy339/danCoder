export const ACP_PROTOCOL_VERSION = 1;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export type AcpUpdateKind =
  | "agent_message_chunk"
  | "agent_thought_chunk"
  | "tool_call"
  | "tool_call_update"
  | "plan"
  | "other";

export interface AcpSessionUpdateEvent {
  sessionId: string;
  kind: AcpUpdateKind;
  text?: string;
  toolName?: string;
  status?: string;
  raw: Record<string, unknown>;
}

export class AcpTimeoutError extends Error {
  readonly partialText: string;
  readonly toolEvents: Array<{ toolName: string; status: string }>;
  readonly timeoutMs: number;
  constructor(
    message: string,
    opts: { partialText: string; toolEvents: Array<{ toolName: string; status: string }>; timeoutMs: number },
  ) {
    super(message);
    this.name = "AcpTimeoutError";
    this.partialText = opts.partialText;
    this.toolEvents = opts.toolEvents;
    this.timeoutMs = opts.timeoutMs;
  }
}

export interface AcpPromptResult {
  sessionId: string;
  stopReason: string;
  text: string;
  thoughts: string;
  toolEvents: Array<{ toolName: string; status: string }>;
  durationMs: number;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cachedTokens?: number;
  };
  steps?: number;
  toolCalls?: number;
  toolErrors?: number;
  model?: string;
  provider?: string;
  ttftMs?: number;
}
