import type {
  AgentEvent,
  ApprovalDecision,
  ApprovalRequest,
  ContinueDecision,
  EventListener,
  PlanApprovalDecision,
  PlanState,
  UserQuestionAnswer,
  UserQuestionRequest,
} from "../contracts/types.js";

/**
 * Typed event bus decoupling Agent Core from Ink TUI / Headless runners.
 */
export class AgentEventBus {
  private listeners = new Set<EventListener>();

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: AgentEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors so Core never crashes due to UI rendering bugs
      }
    }
  }

  requestApproval(request: ApprovalRequest, abortSignal?: AbortSignal): Promise<ApprovalDecision> {
    if (this.listeners.size === 0) {
      return Promise.resolve({
        callId: request.callId,
        decision: "deny",
        reason: "No interactive UI attached to approve tool call.",
      });
    }
    return new Promise<ApprovalDecision>((resolve) => {
      let settled = false;
      const done = (decision: ApprovalDecision) => {
        if (settled) return;
        settled = true;
        abortSignal?.removeEventListener("abort", onAbort);
        resolve(decision);
      };
      const onAbort = () => {
        done({
          callId: request.callId,
          decision: "deny",
          reason: "Interrupted by user while awaiting approval.",
        });
      };
      if (abortSignal?.aborted) {
        onAbort();
        return;
      }
      abortSignal?.addEventListener("abort", onAbort, { once: true });
      this.emit({ type: "ask_approval", request, resolve: done });
    });
  }

  requestContinue(reason: string, step: number, abortSignal?: AbortSignal): Promise<ContinueDecision> {
    if (this.listeners.size === 0) {
      return Promise.resolve({ continueRunning: false });
    }
    return new Promise<ContinueDecision>((resolve) => {
      let settled = false;
      const done = (decision: ContinueDecision) => {
        if (settled) return;
        settled = true;
        abortSignal?.removeEventListener("abort", onAbort);
        resolve(decision);
      };
      const onAbort = () => done({ continueRunning: false });
      if (abortSignal?.aborted) {
        onAbort();
        return;
      }
      abortSignal?.addEventListener("abort", onAbort, { once: true });
      this.emit({ type: "ask_continue", reason, step, resolve: done });
    });
  }

  requestPlanApproval(
    plan: PlanState,
    abortSignal?: AbortSignal,
  ): Promise<PlanApprovalDecision> {
    if (this.listeners.size === 0) {
      return Promise.resolve({ decision: "keep_planning" });
    }
    return new Promise<PlanApprovalDecision>((resolve) => {
      let settled = false;
      const done = (decision: PlanApprovalDecision) => {
        if (settled) return;
        settled = true;
        abortSignal?.removeEventListener("abort", onAbort);
        resolve(decision);
      };
      const onAbort = () => done({ decision: "keep_planning", feedback: "Interrupted by user." });
      if (abortSignal?.aborted) {
        onAbort();
        return;
      }
      abortSignal?.addEventListener("abort", onAbort, { once: true });
      this.emit({ type: "ask_plan_approval", plan, resolve: done });
    });
  }

  requestUserQuestion(
    request: UserQuestionRequest,
    abortSignal?: AbortSignal,
  ): Promise<UserQuestionAnswer> {
    if (this.listeners.size === 0) {
      return Promise.resolve({ selected: [], cancelled: true });
    }
    return new Promise<UserQuestionAnswer>((resolve) => {
      let settled = false;
      const done = (answer: UserQuestionAnswer) => {
        if (settled) return;
        settled = true;
        abortSignal?.removeEventListener("abort", onAbort);
        resolve(answer);
      };
      const onAbort = () => done({ selected: [], cancelled: true });
      if (abortSignal?.aborted) {
        onAbort();
        return;
      }
      abortSignal?.addEventListener("abort", onAbort, { once: true });
      this.emit({ type: "ask_user_question", request, resolve: done });
    });
  }
}
