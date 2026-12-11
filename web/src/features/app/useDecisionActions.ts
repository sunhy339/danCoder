import { chatStore } from "../../stores/chatStore";

export function useDecisionActions(refreshState: (forceHydrate?: boolean) => Promise<unknown>) {
  const handleResolveApproval = async (callId: string, decision: string, reason?: string) => {
    chatStore.setActiveTimeline((prev) =>
      prev.filter((it) => !(it.kind === "approval" && it.request.callId === callId)),
    );
    await fetch("/api/approval", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callId, decision, reason }),
    });
  };

  const handleResolveQuestion = async (
    id: string,
    selected: string[],
    customText?: string,
    cancelled?: boolean,
  ) => {
    chatStore.setActiveTimeline((prev) =>
      prev.map((it) =>
        it.kind === "question" && it.questionId === id
          ? { ...it, resolved: cancelled ? "已取消" : [...selected, customText].filter(Boolean).join(", ") }
          : it,
      ),
    );
    await fetch("/api/question", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, selected, customText, cancelled }),
    });
  };

  const handleResolvePlan = async (id: string, decision: string) => {
    chatStore.setActiveTimeline((prev) =>
      prev.map((it) => (it.kind === "plan_approval" && it.planId === id ? { ...it, resolved: decision } : it)),
    );
    await fetch("/api/plan-approval", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, decision }),
    });
    void refreshState();
  };

  const handleResolveContinue = async (id: string, continueRunning: boolean, extraSteps = 20) => {
    chatStore.setActiveTimeline((prev) =>
      prev.map((it) =>
        it.kind === "continue" && it.continueId === id
          ? { ...it, resolved: continueRunning ? `继续 +${extraSteps} 步` : "已停止" }
          : it,
      ),
    );
    await fetch("/api/continue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, continueRunning, extraSteps }),
    });
  };

  const handleMarkAllRead = async () => {
    chatStore.setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    try {
      await fetch("/api/notifications/read-all", { method: "POST" });
    } catch {
      // ignore
    }
  };

  return {
    handleResolveApproval,
    handleResolveQuestion,
    handleResolvePlan,
    handleResolveContinue,
    handleMarkAllRead,
  };
}
