/**
 * Deterministic pre-LLM input intent classifier & context enricher.
 *
 * Classifies high-signal user inputs (e.g. bare continuation replies like "continue" / "继续",
 * or frustration / stuck-loop signals) in runtime code before hitting the LLM, so the agent
 * receives exact structured state instead of guessing from ambiguous short prompts.
 */

export type InputIntentKind = "continuation" | "frustration_recovery" | "normal";

export interface InputIntentResult {
  kind: InputIntentKind;
  /** Optional concise <system-reminder> guidance to attach when high-signal intent is detected. */
  systemNote?: string;
}

const BARE_CONTINUATION_RE =
  /^(?:continue|go on|keep going|proceed|next|c|resume|restart|retry|继续|继续吧|接着|接着做|往下|下一步|恢复|恢复任务|重新开始|重跑|再跑一遍)[.。!！]*$/i;

const FRUSTRATION_SIGNAL_RE =
  /(?:\b(?:wtf|wth|stop repeating|still broken|doesn't work|not working|same error|wrong again|try something else)\b|(?:又错了|还是不行|没修好|别重复了|换个思路|不对啊|还是报错|死循环))/i;

export function classifyUserInputIntent(
  rawInput: string,
  context?: {
    incompletePlanSummary?: string | null;
    runningSubagentCount?: number;
    interruptedSubagentSummary?: string | null;
  },
): InputIntentResult {
  const trimmed = (rawInput || "").trim();
  if (!trimmed) return { kind: "normal" };

  if (BARE_CONTINUATION_RE.test(trimmed)) {
    const hints: string[] = [];
    if (context?.incompletePlanSummary) {
      hints.push(`Remaining incomplete plan tasks:\n${context.incompletePlanSummary}`);
    }
    if (context?.runningSubagentCount && context.runningSubagentCount > 0) {
      hints.push(
        `${context.runningSubagentCount} background subagent(s) are currently running; use check_subagent(wait=true) if you need their results before proceeding.`,
      );
    }
    if (context?.interruptedSubagentSummary) {
      hints.push(context.interruptedSubagentSummary);
    }
    const detail = hints.length > 0 ? `\n${hints.join("\n")}` : "";
    return {
      kind: "continuation",
      systemNote: `<system-reminder>User sent a continuation/restart signal ("${trimmed}"). Immediately inspect any interrupted/failed subagents or unfinished plan items below—revive revivable teammates via send_subagent_message(agent_id, ..., background=true) or re-delegate failed work without redundant recaps.${detail}</system-reminder>`,
    };
  }

  if (FRUSTRATION_SIGNAL_RE.test(trimmed)) {
    return {
      kind: "frustration_recovery",
      systemNote:
        "<system-reminder>User indicates the previous attempt is still failing or stuck. Pause, inspect the exact error/file state carefully, avoid repeating the previous approach, and switch to a verified root-cause fix.</system-reminder>",
    };
  }

  return { kind: "normal" };
}
