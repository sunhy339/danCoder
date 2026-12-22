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
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "user") break;
    if (it.kind === "assistant") {
      const copy = items.slice();
      copy[i] = { ...it, verificationState: state, verificationEvidence: evidence };
      return copy;
    }
  }
  return items;
}
