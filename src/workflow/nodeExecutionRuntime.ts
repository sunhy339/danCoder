import { extractNodeContractResult } from "./resultContract.js";
import type { AcpNodeRunResult, AcpWorkflowNode } from "./types.js";
import { createWorkflowWorktree } from "./worktreeIsolation.js";

export interface PreparedAgentCwd {
  effectiveCwd: string;
  worktreePath?: string;
  worktreeBranch?: string;
}

/**
 * Resolves the execution directory for an agent node, optionally provisioning
 * an isolated Git worktree branch when `node.isolateWorktree` is enabled.
 */
export function prepareAgentExecutionCwd(
  workspaceRoot: string,
  baseCwd: string,
  runId: string,
  node: AcpWorkflowNode,
  emitProgress?: (message: string) => void,
): PreparedAgentCwd {
  if (!node.isolateWorktree || node.permissionMode === "chat") {
    return { effectiveCwd: baseCwd };
  }
  try {
    const wt = createWorkflowWorktree(workspaceRoot, runId, node.id);
    if (wt) {
      emitProgress?.(`已创建独立 Git Worktree：${wt.branch}`);
      return {
        effectiveCwd: wt.worktreePath,
        worktreePath: wt.worktreePath,
        worktreeBranch: wt.branch,
      };
    }
  } catch (err) {
    emitProgress?.(`Worktree 隔离创建失败，回退至当前目录：${(err as Error).message}`);
  }
  return { effectiveCwd: baseCwd };
}

/**
 * Enriches a finished agent node result with worktree metadata and
 * Hydra-style structured contract outcome (`completed` | `stuck` | `error`).
 */
export function enrichAgentNodeResult(
  result: AcpNodeRunResult,
  prepared: PreparedAgentCwd,
): AcpNodeRunResult {
  const contract = extractNodeContractResult(result.output);
  if (prepared.worktreePath) {
    result.worktreePath = prepared.worktreePath;
    result.worktreeBranch = prepared.worktreeBranch;
    if (result.outputs) {
      result.outputs.worktree_path = prepared.worktreePath;
      result.outputs.worktree_branch = prepared.worktreeBranch ?? "";
    }
  }
  if (contract) {
    result.contractOutcome = contract.outcome;
    if (contract.stuckReason) result.stuckReason = contract.stuckReason;
    if (result.outputs) {
      result.outputs.contract_outcome = contract.outcome;
      if (contract.stuckReason) result.outputs.stuck_reason = contract.stuckReason;
    }
  }
  return result;
}
