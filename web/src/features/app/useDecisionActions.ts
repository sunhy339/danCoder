import { toast } from "sonner";
import { chatStore } from "../../stores/chatStore";

export function useDecisionActions(refreshState: (forceHydrate?: boolean) => Promise<unknown>) {
  const handleResolveApproval = async (callId: string, decision: string, reason?: string) => {
    chatStore.setActiveTimeline((prev) =>
      prev.filter((it) => !(it.kind === "approval" && it.request.callId === callId)),
    );
    try {
      const res = await fetch("/api/approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId, decision, reason }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || `HTTP ${res.status}`);
      }
    } catch (err) {
      toast.error(`提交审批失败：${(err as Error).message}`);
      void refreshState(true);
    }
  };

  const handleResolveQuestion = async (
    id: string,
    selected: string[],
    customText?: string,
    cancelled?: boolean,
    answers?: Array<{ question: string; selected: string[]; customText?: string }>,
  ) => {
    const resolvedSummary = cancelled
      ? "已取消"
      : answers && answers.length > 0
        ? answers
            .map((a, idx) => `Q${idx + 1}: ${[...a.selected, a.customText].filter(Boolean).join("/")}`)
            .join(" · ")
        : [...selected, customText].filter(Boolean).join(", ");
    chatStore.setActiveTimeline((prev) =>
      prev.map((it) =>
        it.kind === "question" && it.questionId === id
          ? { ...it, resolved: resolvedSummary }
          : it,
      ),
    );
    try {
      const res = await fetch("/api/question", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, selected, customText, cancelled, answers }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || `HTTP ${res.status}`);
      }
    } catch (err) {
      toast.error(`提交回复失败：${(err as Error).message}`);
      void refreshState(true);
    }
  };

  const handleResolvePlan = async (id: string, decision: string) => {
    chatStore.setActiveTimeline((prev) =>
      prev.map((it) => (it.kind === "plan_approval" && it.planId === id ? { ...it, resolved: decision } : it)),
    );
    try {
      const res = await fetch("/api/plan-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, decision }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || `HTTP ${res.status}`);
      }
      void refreshState();
    } catch (err) {
      toast.error(`提交计划审批失败：${(err as Error).message}`);
      void refreshState(true);
    }
  };

  const handleResolveContinue = async (id: string, continueRunning: boolean, extraSteps = 20) => {
    chatStore.setActiveTimeline((prev) =>
      prev.map((it) =>
        it.kind === "continue" && it.continueId === id
          ? { ...it, resolved: continueRunning ? `继续 +${extraSteps} 步` : "已停止" }
          : it,
      ),
    );
    try {
      const res = await fetch("/api/continue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, continueRunning, extraSteps }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || `HTTP ${res.status}`);
      }
    } catch (err) {
      toast.error(`提交继续确认失败：${(err as Error).message}`);
      void refreshState(true);
    }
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
