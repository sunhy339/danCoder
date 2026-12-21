import type {
  ApprovalDecision,
  ApprovalRequest,
  ImageAttachment,
  McpServerConfig,
  PermissionMode,
  RiskLevel,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { classifyMediaKind, extractBase64Data } from "../core/mediaHelper.js";

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

export interface AcpPermissionRequest {
  sessionId: string;
  toolCallId: string;
  toolName: string;
  title: string;
  kind: string;
  args: Record<string, unknown>;
  options: AcpPermissionOption[];
}

export type AcpPermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export type AcpPermissionHandler = (req: AcpPermissionRequest) => Promise<AcpPermissionOutcome>;

export function parseAcpPermissionParams(params: Record<string, unknown>): AcpPermissionRequest {
  const sessionId = String(params.sessionId ?? "");
  const tc = (params.toolCall && typeof params.toolCall === "object" ? params.toolCall : {}) as Record<string, unknown>;
  const toolCallId = String(tc.toolCallId ?? params.toolCallId ?? `acp_perm_${Date.now()}`);
  const title = String(tc.title ?? params.title ?? tc.kind ?? "tool").trim() || "tool";
  const kind = String(tc.kind ?? params.kind ?? "other").trim().toLowerCase() || "other";
  const rawInput = tc.rawInput && typeof tc.rawInput === "object" && !Array.isArray(tc.rawInput)
    ? (tc.rawInput as Record<string, unknown>)
    : {};
  const args: Record<string, unknown> = { ...rawInput };
  if (!args.title && title) args.title = title;
  if (!args.kind && kind) args.kind = kind;
  const rawOpts = Array.isArray(params.options) ? (params.options as Array<Record<string, unknown>>) : [];
  const options: AcpPermissionOption[] = rawOpts
    .filter((o) => o && typeof o === "object" && typeof o.optionId === "string" && o.optionId.trim().length > 0)
    .map((o) => ({
      optionId: String(o.optionId),
      name: typeof o.name === "string" ? o.name : undefined,
      kind: typeof o.kind === "string" ? o.kind : undefined,
    }));
  return { sessionId, toolCallId, toolName: title, title, kind, args, options };
}

export function selectAcpPermissionOption(
  options: readonly AcpPermissionOption[],
  intent: "allow_once" | "allow_always" | "reject",
): AcpPermissionOutcome {
  if (intent === "reject") {
    const rej = options.find((o) => String(o.kind ?? "").toLowerCase().includes("reject_once"))
      ?? options.find((o) => String(o.kind ?? "").toLowerCase().includes("reject"));
    return rej ? { outcome: "selected", optionId: rej.optionId } : { outcome: "cancelled" };
  }
  if (intent === "allow_always") {
    const always = options.find((o) => String(o.kind ?? "").toLowerCase().includes("allow_always"))
      ?? options.find((o) => String(o.kind ?? "").toLowerCase().includes("allow"))
      ?? options[0];
    return always ? { outcome: "selected", optionId: always.optionId } : { outcome: "selected", optionId: "allow_always" };
  }
  const once = options.find((o) => String(o.kind ?? "").toLowerCase().includes("allow_once"))
    ?? options.find((o) => String(o.kind ?? "").toLowerCase().includes("allow"))
    ?? options[0];
  return once ? { outcome: "selected", optionId: once.optionId } : { outcome: "selected", optionId: "allow_once" };
}

export function buildAcpPromptBlocks(
  text: string,
  images?: ImageAttachment[],
  supportsImage = true,
): Array<Record<string, unknown>> {
  const cleanText = text.trim();
  const blocks: Array<Record<string, unknown>> = [];
  const omittedNotes: string[] = [];
  if (images && images.length > 0) {
    for (const item of images) {
      const { base64, mimeType } = extractBase64Data(item.dataUrl, item.mimeType || "image/png");
      if (!base64) continue;
      const kind = classifyMediaKind(mimeType);
      if (kind === "image") {
        if (supportsImage) {
          blocks.push({ type: "image", data: base64, mimeType });
        } else {
          omittedNotes.push(`image "${item.path}" (ACP runtime does not advertise image prompt support)`);
        }
      } else if (kind === "audio") {
        blocks.push({ type: "audio", data: base64, mimeType });
      } else {
        blocks.push({
          type: "resource",
          resource: { uri: `file:///${(item.path || "attachment").replace(/^\/+/, "")}`, mimeType, blob: base64 },
        });
      }
    }
    const baseText = cleanText || "Describe or analyze the attached media.";
    const noteSuffix = omittedNotes.length > 0 ? `\n\n[Note: omitted ${omittedNotes.join("; ")}.]` : "";
    blocks.push({ type: "text", text: `${baseText}${noteSuffix}` });
    return blocks;
  }
  blocks.push({ type: "text", text: cleanText });
  return blocks;
}

export function buildBridgedAcpMcpServers(
  servers: readonly McpServerConfig[] | undefined,
  bridgeEnabled: boolean,
): Array<Record<string, unknown>> {
  if (!bridgeEnabled || !servers || servers.length === 0) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const s of servers) {
    if (!s || s.disabled || !s.name?.trim()) continue;
    if (s.command?.trim()) {
      out.push({
        name: s.name.trim(),
        command: s.command.trim(),
        args: Array.isArray(s.args) ? s.args : [],
        env: Object.entries(s.env ?? {}).map(([name, value]) => ({ name, value: String(value) })),
      });
    } else if (s.url?.trim()) {
      out.push({
        type: "http",
        name: s.name.trim(),
        url: s.url.trim(),
        headers: Object.entries(s.headers ?? {}).map(([name, value]) => ({ name, value: String(value) })),
      });
    }
  }
  return out;
}

function classifyAcpToolKind(kind: string, title: string): { isReadOnly: boolean; isEdit: boolean; riskLevel: RiskLevel } {
  const k = kind.toLowerCase();
  const t = title.toLowerCase();
  const isReadOnly = k === "read" || k === "search" || k === "fetch" || k === "think"
    || /\b(read|search|grep|glob|list|view|inspect)\b/.test(t);
  const isEdit = !isReadOnly && (k === "edit" || k === "write" || /\b(edit|write|patch|create_file)\b/.test(t));
  const riskLevel: RiskLevel = isReadOnly ? "safe" : k === "delete" || k === "execute" || /\b(shell|bash|command|delete|rm)\b/.test(t) ? "high" : "moderate";
  return { isReadOnly, isEdit, riskLevel };
}

export async function evaluateAcpPermissionViaEventBus(
  req: AcpPermissionRequest,
  opts: {
    agentId: string;
    permissionMode: PermissionMode;
    eventBus: AgentEventBus;
    sessionAllowList: Set<string>;
    abortSignal?: AbortSignal;
    onWaitingChange?: (waiting: boolean) => void;
  },
): Promise<AcpPermissionOutcome> {
  const { isReadOnly, isEdit, riskLevel } = classifyAcpToolKind(req.kind, req.title);
  if (opts.permissionMode === "bypass") return selectAcpPermissionOption(req.options, "allow_always");
  if (isReadOnly) return selectAcpPermissionOption(req.options, "allow_once");
  if (opts.permissionMode === "plan" || opts.permissionMode === "dontAsk") {
    return selectAcpPermissionOption(req.options, "reject");
  }
  if (opts.permissionMode === "auto-edit" && isEdit) {
    return selectAcpPermissionOption(req.options, "allow_once");
  }

  const scopeKey = `${opts.agentId}:${req.kind}:${req.toolName}`;
  if (opts.sessionAllowList.has(scopeKey)) {
    return selectAcpPermissionOption(req.options, "allow_once");
  }

  const approvalReq: ApprovalRequest = {
    callId: req.toolCallId,
    toolName: `${opts.agentId}:${req.toolName}`,
    args: req.args,
    riskLevel,
    summary: `[${opts.agentId}] 请求执行 ${req.title}`,
    scopeRule: scopeKey,
  };
  opts.onWaitingChange?.(true);
  let decision: ApprovalDecision;
  try {
    decision = await opts.eventBus.requestApproval(approvalReq, opts.abortSignal);
  } finally {
    opts.onWaitingChange?.(false);
  }
  if (decision.decision === "allow_always") {
    opts.sessionAllowList.add(scopeKey);
    return selectAcpPermissionOption(req.options, "allow_always");
  }
  if (decision.decision === "allow_session") {
    opts.sessionAllowList.add(scopeKey);
    return selectAcpPermissionOption(req.options, "allow_once");
  }
  if (decision.decision === "allow") {
    return selectAcpPermissionOption(req.options, "allow_once");
  }
  return selectAcpPermissionOption(req.options, "reject");
}
