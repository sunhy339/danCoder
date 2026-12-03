import type {
  ApprovalDecision,
  PermissionMode,
  ToolCall,
  ToolDefinition,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { isCatastrophicCommand } from "./sandbox.js";

/**
 * Node: tool_pipeline_in (Permission Gate)
 * Enforces permissionMode (default | auto-edit | plan | bypass) and session allowlist.
 */
export class PermissionGate {
  private sessionAllowedTools = new Set<string>();

  constructor(
    private mode: PermissionMode,
    private readonly eventBus: AgentEventBus,
  ) {}

  getMode(): PermissionMode {
    return this.mode;
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  getSessionAllowed(): string[] {
    return [...this.sessionAllowedTools];
  }

  async authorize(
    call: ToolCall,
    tool: ToolDefinition,
    validatedArgs: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<ApprovalDecision> {
    // Hard block catastrophic commands regardless of mode
    if (tool.name === "run_shell" && typeof validatedArgs.command === "string") {
      if (isCatastrophicCommand(validatedArgs.command)) {
        return {
          callId: call.id,
          decision: "deny",
          reason: "Blocked catastrophic command by security policy.",
        };
      }
    }

    // Read-only tools are always safe to auto-allow
    if (tool.readOnly) {
      return { callId: call.id, decision: "allow" };
    }

    // Plan mode forbids all side-effect tools
    if (this.mode === "plan") {
      return {
        callId: call.id,
        decision: "deny",
        reason: "Currently in read-only 'plan' mode. Side-effect tools are disabled.",
      };
    }

    if (this.mode === "bypass") {
      return { callId: call.id, decision: "allow" };
    }

    if (this.mode === "auto-edit" && tool.riskLevel === "moderate") {
      return { callId: call.id, decision: "allow" };
    }

    if (this.sessionAllowedTools.has(tool.name)) {
      return { callId: call.id, decision: "allow" };
    }

    const summary = this.formatSummary(tool.name, validatedArgs);
    const decision = await this.eventBus.requestApproval(
      {
        callId: call.id,
        toolName: tool.name,
        args: validatedArgs,
        riskLevel: tool.riskLevel,
        summary,
      },
      abortSignal,
    );

    if (decision.decision === "allow_session") {
      this.sessionAllowedTools.add(tool.name);
    }
    return decision;
  }

  private formatSummary(toolName: string, args: Record<string, unknown>): string {
    if (toolName === "run_shell") return `Run command: ${String(args.command ?? "")}`;
    if (toolName === "edit_file") return `Edit file: ${String(args.path ?? "")}`;
    if (toolName === "write_file") return `Write file: ${String(args.path ?? "")}`;
    return `${toolName}(${JSON.stringify(args).slice(0, 120)})`;
  }
}
