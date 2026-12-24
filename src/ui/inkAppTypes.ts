import type {
  ApprovalDecision,
  ApprovalRequest,
  ContinueDecision,
  PlanApprovalDecision,
  PlanState,
  TokenUsage,
  UserQuestionAnswer,
  UserQuestionRequest,
} from "../contracts/types.js";
import type { AgentController } from "../input/agentController.js";
import {
  EFFORT_OPTIONS,
  MODE_OPTIONS,
  SANDBOX_OPTIONS,
  type SuggestionItem,
} from "../input/autocomplete.js";

export interface HistoryItem {
  id: string;
  kind: "banner" | "user" | "assistant" | "tool" | "notice" | "error";
  title?: string;
  body: string;
  meta?: string;
  isError?: boolean;
  compact?: boolean;
  diffStats?: { added: number; removed: number } | null;
}

export interface PendingApproval {
  request: ApprovalRequest;
  resolve: (d: ApprovalDecision) => void;
  denyReasonMode?: boolean;
  denyReasonBuffer?: string;
}

export interface PendingQuestion {
  request: UserQuestionRequest;
  resolve: (a: UserQuestionAnswer) => void;
  cursorIdx: number;
  selected: number[];
  customMode: boolean;
  customBuffer: string;
}

export interface PendingContinue {
  reason: string;
  step: number;
  resolve: (d: ContinueDecision) => void;
}

export interface PendingPlanApproval {
  plan: PlanState;
  resolve: (d: PlanApprovalDecision) => void;
}

export interface ActivePicker {
  title: string;
  commandPrefix: "/model" | "/provider use" | "/mode" | "/sandbox" | "/effort" | "/rewind" | "/resume";
  currentValue: string;
  items: SuggestionItem[];
  filter: string;
  selectedIdx: number;
}

export interface CustomProviderWizard {
  step: "name" | "baseUrl" | "apiKey" | "model";
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  buffer: string;
}

export interface InkAutocompleteState {
  mode: "slash" | "slash_arg" | "file" | "shell" | "none";
  items: SuggestionItem[];
  replaceStart: number;
}

export interface InkStatusState {
  state: string;
  step: number;
  queueLength: number;
  usage: TokenUsage;
  contextTokens: number;
}

export const SPINNER_FRAMES = ["|", "/", "-", "\\"];

export function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function moveCursorVertical(text: string, pos: number, dir: -1 | 1): number | null {
  if (!text.includes("\n")) return null;
  const lines = text.split("\n");
  let offset = 0;
  let curLine = 0;
  let curCol = 0;
  for (let i = 0; i < lines.length; i++) {
    const end = offset + lines[i].length;
    if (pos <= end) {
      curLine = i;
      curCol = pos - offset;
      break;
    }
    offset = end + 1;
  }
  const targetLine = curLine + dir;
  if (targetLine < 0 || targetLine >= lines.length) return null;
  let targetStart = 0;
  for (let i = 0; i < targetLine; i++) {
    targetStart += lines[i].length + 1;
  }
  return targetStart + Math.min(curCol, lines[targetLine].length);
}

export type PickerCommand =
  | "/model"
  | "/provider"
  | "/mode"
  | "/sandbox"
  | "/effort"
  | "/rewind"
  | "/resume";

export async function buildPickerForCommand(
  cmd: PickerCommand,
  controller: AgentController,
  onModelsLoaded?: (models: string[]) => void,
): Promise<{ picker?: ActivePicker; notice?: string }> {
  if (cmd === "/resume") {
    const sessions = controller.listSavedSessions();
    if (sessions.length === 0) {
      return { notice: "No saved sessions with messages in this workspace yet." };
    }
    const items: SuggestionItem[] = sessions.map((s) => {
      const dt = s.createdAt ? new Date(s.createdAt).toLocaleString() : "";
      return {
        value: s.sessionId,
        label: `${s.preview.slice(0, 46)}`,
        description: `${s.messageCount} msgs · ${dt}`,
      };
    });
    return {
      picker: {
        title: "Resume Previous Session (Enter to load & replay)",
        commandPrefix: "/resume",
        currentValue: controller.getSessionId(),
        items,
        filter: "",
        selectedIdx: 0,
      },
    };
  }

  if (cmd === "/rewind") {
    const cps = controller.checkpointManager.listCheckpoints();
    if (cps.length === 0) {
      return { notice: "No checkpoints recorded in this session yet." };
    }
    const items: SuggestionItem[] = cps.map((cp) => {
      const fc = Object.keys(cp.files).length;
      return {
        value: cp.id,
        label: `Turn ${cp.turnIndex}: ${cp.promptPreview}`,
        description: `${fc} file${fc === 1 ? "" : "s"} changed`,
      };
    });
    return {
      picker: {
        title: "Rewind Workspace Files & Conversation Before Turn",
        commandPrefix: "/rewind",
        currentValue: "",
        items,
        filter: "",
        selectedIdx: 0,
      },
    };
  }

  if (cmd === "/provider") {
    const items: SuggestionItem[] = [
      ...controller.config.providers.map((p) => ({
        value: p.name,
        label: p.name,
        description: `${p.baseUrl}${p.defaultModel ? ` (${p.defaultModel})` : ""}`,
      })),
      {
        value: "__custom__",
        label: "+ custom",
        description: "Add & save a custom provider (baseUrl / apiKey / model)",
      },
    ];
    const curMatch = controller.config.providers.find((p) => p.baseUrl === controller.config.baseUrl);
    const cur = curMatch?.name ?? "";
    const idx = Math.max(0, items.findIndex((i) => i.value === cur));
    return {
      picker: {
        title: `Select LLM Provider (current: ${controller.config.baseUrl})`,
        commandPrefix: "/provider use",
        currentValue: cur,
        items,
        filter: "",
        selectedIdx: idx,
      },
    };
  }

  if (cmd === "/mode") {
    const cur = controller.permissionGate.getMode();
    const idx = Math.max(0, MODE_OPTIONS.findIndex((i) => i.value === cur));
    return {
      picker: {
        title: "Select Permission Mode",
        commandPrefix: "/mode",
        currentValue: cur,
        items: MODE_OPTIONS,
        filter: "",
        selectedIdx: idx,
      },
    };
  }

  if (cmd === "/sandbox") {
    const cur = controller.config.sandboxMode;
    const idx = Math.max(0, SANDBOX_OPTIONS.findIndex((i) => i.value === cur));
    return {
      picker: {
        title: "Select Sandbox Backend",
        commandPrefix: "/sandbox",
        currentValue: cur,
        items: SANDBOX_OPTIONS,
        filter: "",
        selectedIdx: idx,
      },
    };
  }

  if (cmd === "/effort") {
    const cur = controller.config.reasoningEffort;
    const idx = Math.max(0, EFFORT_OPTIONS.findIndex((i) => i.value === cur));
    return {
      picker: {
        title: "Select Reasoning Effort",
        commandPrefix: "/effort",
        currentValue: cur,
        items: EFFORT_OPTIONS,
        filter: "",
        selectedIdx: idx,
      },
    };
  }

  const models = await controller.listAvailableModels(true);
  onModelsLoaded?.(models);
  const cur = controller.config.model;
  const items: SuggestionItem[] = models.map((m) => ({
    value: m,
    label: m,
    description: m === cur ? "(current)" : "provider model",
  }));
  const idx = Math.max(0, items.findIndex((i) => i.value === cur));
  return {
    picker: {
      title: `Select Model (${models.length} available — type to filter)`,
      commandPrefix: "/model",
      currentValue: cur,
      items,
      filter: "",
      selectedIdx: idx,
    },
  };
}
