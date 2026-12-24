export interface UserQuestionOption {
  label: string;
  description?: string;
}

export interface UserQuestionItem {
  question: string;
  options: UserQuestionOption[];
  multiSelect?: boolean;
}

export interface UserQuestionRequest {
  question: string;
  options: UserQuestionOption[];
  multiSelect?: boolean;
  /** Optional batch of 1-3 structured questions displayed together in one interactive card. */
  questions?: UserQuestionItem[];
}

export interface UserQuestionAnswerEntry {
  question: string;
  selected: string[];
  customText?: string;
}

export interface UserQuestionAnswer {
  selected: string[];
  customText?: string;
  cancelled?: boolean;
  /** Per-question structured responses when a multi-question batch was presented. */
  answers?: UserQuestionAnswerEntry[];
}

export interface ContinueDecision {
  continueRunning: boolean;
  extraSteps?: number;
}

export interface PlanApprovalDecision {
  decision: "approve_auto_edit" | "approve_default" | "keep_planning";
  feedback?: string;
}

export type PlanStepStatus = "pending" | "in_progress" | "done" | "failed";

export interface PlanStep {
  id: string;
  title: string;
  description?: string;
  status: PlanStepStatus;
  blockedBy?: string[];
}

export interface PlanState {
  goal: string;
  steps: PlanStep[];
  planFilePath: string;
  updatedAt: number;
}
