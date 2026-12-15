import type { TimelineItem } from "../../types";
import type { TeamWorkbenchSnapshot } from "../team/types";
import { deriveTaskBlockerInfo } from "../team/teamStateUtils";

export type PendingItemCategory = "approval" | "question" | "blocker" | "workflow_approval";

export interface UnifiedPendingItem {
  id: string;
  category: PendingItemCategory;
  source: string;
  title: string;
  reason: string;
  impact: string;
  directory?: string;
  nextAction: string;
  createdAt?: number;
  expiresAt?: number;
  expired: boolean;
  /** Payload reference for action dispatch */
  callId?: string;
  agentId?: string;
  workflowRunId?: string;
  workflowNodeId?: string;
}

export interface WorkflowPendingApprovalLike {
  runId: string;
  nodeId: string;
  nodeName?: string;
  prompt?: string;
  expiresAt?: number;
}

/**
 * Aggregate pending approvals, questions, workflow approvals, and team blockers
 * into one deduplicated queue (P0 Task 08).
 */
export function aggregatePendingItems(input: {
  pendingApprovals: Array<Extract<TimelineItem, { kind: "approval" }>>;
  pendingQuestions: Array<Extract<TimelineItem, { kind: "question" }>>;
  teamSnapshot?: TeamWorkbenchSnapshot | null;
  workflowApproval?: WorkflowPendingApprovalLike | null;
  workspaceRoot?: string;
  now?: number;
}): UnifiedPendingItem[] {
  const now = input.now ?? Date.now();
  const seen = new Set<string>();
  const items: UnifiedPendingItem[] = [];

  const pushUnique = (item: UnifiedPendingItem) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  };

  for (const ap of input.pendingApprovals) {
    if (ap.resolved) continue;
    const req = ap.request as {
      callId: string;
      toolName: string;
      reason?: string;
      preview?: string;
      expiresAt?: number;
    };
    const expired = typeof req.expiresAt === "number" && req.expiresAt > 0 && now > req.expiresAt;
    pushUnique({
      id: `approval:${req.callId}`,
      category: "approval",
      source: `工具审批 · ${req.toolName}`,
      title: `允许执行 ${req.toolName}`,
      reason: req.reason || req.preview || "该操作需要你的明确授权",
      impact: req.preview ? `影响对象：${req.preview.slice(0, 120)}` : "可能读取或修改当前项目文件/命令",
      directory: input.workspaceRoot,
      nextAction: expired ? "该审批已过期，请重新触发操作" : "确认批准或拒绝执行",
      expiresAt: req.expiresAt,
      expired,
      callId: req.callId,
    });
  }

  if (input.workflowApproval) {
    const wa = input.workflowApproval;
    const expired = typeof wa.expiresAt === "number" && wa.expiresAt > 0 && now > wa.expiresAt;
    pushUnique({
      id: `wf_approval:${wa.runId}:${wa.nodeId}`,
      category: "workflow_approval",
      source: "工作流审批",
      title: `节点「${wa.nodeName || wa.nodeId}」等待放行`,
      reason: wa.prompt || "工作流暂停在人工审批节点",
      impact: "批准后将继续调度下游节点，拒绝后停止该分支",
      directory: input.workspaceRoot,
      nextAction: expired ? "审批已过期" : "放行或拒绝该节点",
      expiresAt: wa.expiresAt,
      expired,
      workflowRunId: wa.runId,
      workflowNodeId: wa.nodeId,
    });
  }

  for (const q of input.pendingQuestions) {
    if (q.resolved) continue;
    pushUnique({
      id: `question:${q.id}`,
      category: "question",
      source: "需要澄清",
      title: q.request.question || "助手需要你的确认",
      reason: "等待补充信息以继续执行",
      impact: "回复后立即恢复当前任务",
      nextAction: "在聊天区回复或选择选项",
      expired: false,
    });
  }

  const snap = input.teamSnapshot;
  if (snap) {
    for (const t of snap.tasks) {
      const blocker = deriveTaskBlockerInfo(t, snap.tasks, snap.team.members);
      if (!blocker || blocker.category === "upstream_unfinished") continue;
      pushUnique({
        id: `blocker:${snap.team.name}:${blocker.rootTaskId || t.id}`,
        category: "blocker",
        source: `团队阻塞 · #${t.id}`,
        title: t.subject,
        reason: blocker.reason,
        impact: t.blocks.length > 0 ? `影响下游任务：${t.blocks.map((b) => `#${b}`).join("、")}` : "当前任务无法继续推进",
        nextAction: blocker.nextAction,
        expired: false,
        agentId: blocker.rootOwner,
      });
    }
  }

  return items;
}
