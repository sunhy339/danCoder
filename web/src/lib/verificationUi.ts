import type { TimelineItem, VerificationEvidence, VerificationState } from "../types";

export interface VerificationBadgeMeta {
  label: string;
  tone: "emerald" | "sky" | "amber" | "rose" | "zinc";
  description: string;
}

export function getVerificationBadgeMeta(state?: VerificationState): VerificationBadgeMeta | null {
  switch (state) {
    case "empirical_passed":
      return {
        label: "实测通过",
        tone: "emerald",
        description: "已执行真实构建/测试/浏览器验收且退出码为 0",
      };
    case "review_passed":
      return {
        label: "仅静态审查",
        tone: "sky",
        description: "仅通过只读模型审查，尚未观测到实测命令通过",
      };
    case "reminder_exhausted":
      return {
        label: "未实测验证",
        tone: "amber",
        description: "已修改代码且触发验证提醒，但未执行实测验证",
      };
    case "unavailable":
      return {
        label: "验收不可用",
        tone: "amber",
        description: "独立验收服务不可用或报错，未通过独立验收",
      };
    case "blocked":
    case "malformed":
      return {
        label: "验收未通过",
        tone: "rose",
        description: state === "malformed" ? "独立验收返回格式异常（fail-closed）" : "独立验收发现阻断问题",
      };
    case "aborted":
      return {
        label: "验收已中止",
        tone: "zinc",
        description: "回合或验收在中途被中止",
      };
    default:
      return null;
  }
}

const activeTurnIdBySession = new Map<string, string>();

export function trackTurnStreamEvent(sid: string, ev: Record<string, unknown>): void {
  if (!sid) return;
  if (ev.type === "turn_start" && typeof ev.turnId === "string" && ev.turnId) {
    activeTurnIdBySession.set(sid, ev.turnId);
  } else if (ev.type === "turn_end") {
    activeTurnIdBySession.delete(sid);
  }
}

export function getActiveTurnId(sid: string): string | undefined {
  return sid ? activeTurnIdBySession.get(sid) : undefined;
}

export function attachTurnVerification(
  items: TimelineItem[],
  ev: Record<string, unknown>,
): TimelineItem[] {
  const rawState = ev.verificationState;
  if (typeof rawState !== "string" || !rawState || rawState === "not_run") return items;
  const state = rawState as VerificationState;
  const evidence = Array.isArray(ev.verificationEvidence)
    ? (ev.verificationEvidence as VerificationEvidence[])
    : undefined;
  const editEpoch = typeof ev.verificationEditEpoch === "number" ? ev.verificationEditEpoch : undefined;
  const turnId = typeof ev.turnId === "string" && ev.turnId ? ev.turnId : undefined;
  const patch = {
    verificationState: state,
    verificationEvidence: evidence,
    ...(typeof editEpoch === "number" ? { verificationEditEpoch: editEpoch } : {}),
  };

  if (turnId) {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === "assistant" && it.turnId === turnId) {
        const copy = items.slice();
        copy[i] = { ...it, ...patch };
        return copy;
      }
    }
  }

  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "user") break;
    if (it.kind === "assistant") {
      if (turnId && it.turnId && it.turnId !== turnId) continue;
      const copy = items.slice();
      copy[i] = { ...it, ...patch };
      return copy;
    }
  }
  return items;
}

function evidenceSignature(list?: VerificationEvidence[]): string {
  if (!list || list.length === 0) return "";
  return list
    .map((e) => `${e.kind}|${e.command ?? ""}|${e.exitCode ?? ""}|${e.timedOut ? 1 : 0}|${e.editEpoch ?? ""}|${e.complete ? 1 : 0}|${e.summary}`)
    .join(";");
}

export function hasVerificationMetadataUpdate(
  existing: TimelineItem[],
  incoming?: TimelineItem[],
): boolean {
  if (!incoming || incoming.length === 0 || existing.length === 0) return false;
  const lastIncoming = [...incoming].reverse().find((it) => it.kind === "assistant");
  if (!lastIncoming || lastIncoming.kind !== "assistant" || !lastIncoming.verificationState) return false;
  const lastExisting = [...existing].reverse().find((it) => it.kind === "assistant");
  if (!lastExisting || lastExisting.kind !== "assistant") return false;
  return (
    lastExisting.verificationState !== lastIncoming.verificationState ||
    lastExisting.verificationEditEpoch !== lastIncoming.verificationEditEpoch ||
    evidenceSignature(lastExisting.verificationEvidence) !== evidenceSignature(lastIncoming.verificationEvidence)
  );
}
