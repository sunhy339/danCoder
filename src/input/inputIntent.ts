/**
 * Deterministic pre-LLM input intent classifier & context enricher.
 *
 * Classifies high-signal user inputs (continuation/restart, frustration recovery,
 * pure conceptual Q&A, read-only codebase investigation, or open-ended greenfield
 * tool/app requests) before hitting the LLM. Injects concise per-turn `<system-reminder>`
 * hints at the user-turn boundary so KV-cache prefixes stay 100% frozen.
 */

export type InputIntentKind =
  | "continuation"
  | "frustration_recovery"
  | "pure_question"
  | "readonly_investigate"
  | "ambiguous_greenfield"
  | "normal";

export interface InputIntentResult {
  kind: InputIntentKind;
  /** Optional concise <system-reminder> guidance to attach when high-signal intent is detected. */
  systemNote?: string;
}

const STRIP_INJECTED_DIRECTIVES_RE =
  /\s*<(?:agent_team_directive|system-reminder)>[\s\S]*?<\/(?:agent_team_directive|system-reminder)>\s*/gi;

const BARE_CONTINUATION_RE =
  /^(?:continue|go on|keep going|proceed|next|c|resume|restart|retry|继续|继续吧|接着|接着做|往下|下一步|恢复|恢复任务|重新开始|重跑|再跑一遍)[.。!！]*$/i;

const FRUSTRATION_SIGNAL_RE =
  /(?:\b(?:wtf|wth|stop repeating|still broken|doesn't work|not working|same error|wrong again|try something else)\b|(?:又错了|还是不行|没修好|别重复了|换个思路|不对啊|还是报错|陷入死循环|死循环了|又死循环|别死循环))/i;

const HAS_FILE_OR_PATH_REF_RE =
  /@[\w./-]+|(?:^|\s|["'`])(?:[\w.-]+\/)+[\w.-]+|\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|cpp|c|h|json|yaml|yml|toml|md|css|html|sql|sh|ps1|csv)\b/i;

const WORKSPACE_REF_RE =
  /(?:当前项目|这个项目|这个仓库|这个代码|工作区|本地代码|代码库|这次会话|上次会话|我们(?:的|这边)|dancoder|\b(?:this repo|this project|current project|workspace|codebase|this session)\b)/i;

const MUTATION_VERB_RE =
  /(?:帮我(?:写|改|修|加|删|重构|实现|做|创建|生成|优化|补|升级|替换|迁移)|(?:请|直接)?(?:修改|修复|改动|重构|实现|新增|添加|删除|移除|创建|编写|生成|补上|补齐|改一下|修一下|修了|修好|改掉|改好|加一个|写一个|做一个|搞一个)|\b(?:fix|edit|modify|change|update|implement|add|create|write|build|make|refactor|delete|remove|migrate|upgrade|patch|scaffold|generate)\b)/i;

const INVESTIGATE_VERB_RE =
  /(?:查一下|查下|帮我查|看看|看下|排查|定位|分析一下|分析下|审查|复盘|追踪|为什么(?:会|没有|没看到|不行|报错|失败|卡住)?|怎么回事|什么原因|怎么实现的|在哪(?:里|儿)?|\b(?:explain|inspect|audit|investigate|trace|diagnose|analyze|analyse|why\s+(?:is|does|did|are)|where\s+is|how\s+does\s+this)\b)/i;

const CONCEPTUAL_QUESTION_RE =
  /(?:[?？]$|^(?:什么|怎么|如何|为啥|为什么|区别|对比|相比|介绍|聊聊|说说|讲讲|分析一下|what|how|why|which|compare|difference|explain|can you explain|tell me about)\b|(?:是什么|有什么区别|怎么设计|怎么做的|怎么搞|原理是什么|最佳实践|优缺点|对比一下))/i;

const GREENFIELD_CREATE_RE =
  /(?:(?:帮我|请)?(?:写|做|开发|搭建|创建|生成)(?:一个|个|一套)?[^\n]{0,40}(?:小工具|工具|应用|软件|系统|网站|网页|面板|看板|程序|小程序|脚本|cli|tool|app|application|website|dashboard|utility|bot|service)|\b(?:build|create|write|make|develop)\s+(?:me\s+)?(?:a|an)\s+[^\n]{0,44}\b(?:tool|app|application|website|dashboard|cli|utility|script|service|tracker|analyzer|manager)\b)/i;

const EXPLICIT_PROCEED_NOW_RE =
  /(?:直接(?:做|写|开始|干|实现|搞)|别问|不用问|不需要问|马上开始|\b(?:just build|just do it|don't ask|do not ask|proceed directly|go ahead without asking)\b)/i;

const DETAILED_SPEC_RE = /\n\s*(?:[-*•]|\d+[.)])\s+[\s\S]*\n\s*(?:[-*•]|\d+[.)])\s+/;

export function stripInjectedPromptDirectives(rawInput: string): string {
  return (rawInput || "").replace(STRIP_INJECTED_DIRECTIVES_RE, " ").trim();
}

/**
 * Single source of truth for the Agent Team Lead directive injected into
 * user turns when `/team on` is active (shared across CLI, Desktop Bridge, and IM).
 */
export function buildAgentTeamDirective(): string {
  return `<agent_team_directive>
Agent Team Mode is ENABLED (Team Lead workflow — fan out for reads/large subsystems, stay direct for compact tools):
1. For genuinely large multi-subsystem work or broad parallel research, define minimal shared interface contracts first (and commit them before \`use_worktree: true\` so isolated worktrees inherit them, or pass \`depends_on\`), then delegate non-overlapping slices via \`delegate_subagent\`. For compact single-package tools (<= 5 files) or quick glue edits, implement directly yourself to avoid coordination overhead unless the user explicitly asks to delegate.
2. After spawning \`background: true\` subagents, end your turn so they run asynchronously and auto-wake you via \`<task-notification>\` — do NOT immediately block on \`check_subagent(wait=true)\`.
3. As Team Lead, you retain direct access to \`edit_file\`, \`write_file\`, and \`run_shell\` — handle worktree merges, glue edits, tests, and real one-command entry-point verification directly yourself.
4. Dispatch a \`Verification\` or \`Code-Reviewer\` subagent only when substantial multi-module changes genuinely warrant an independent fresh-context audit.
</agent_team_directive>`;
}

export function classifyUserInputIntent(
  rawInput: string,
  context?: {
    incompletePlanSummary?: string | null;
    runningSubagentCount?: number;
    interruptedSubagentSummary?: string | null;
  },
): InputIntentResult {
  const trimmed = stripInjectedPromptDirectives(rawInput);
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

  const hasFileRef = HAS_FILE_OR_PATH_REF_RE.test(trimmed);
  const hasWorkspaceRef = WORKSPACE_REF_RE.test(trimmed);
  const hasMutationVerb = MUTATION_VERB_RE.test(trimmed);

  if (
    !hasMutationVerb &&
    !hasFileRef &&
    !hasWorkspaceRef &&
    trimmed.length <= 240 &&
    CONCEPTUAL_QUESTION_RE.test(trimmed)
  ) {
    return {
      kind: "pure_question",
      systemNote:
        "<system-reminder>Intent: Conceptual/general question unrelated to editing workspace files. Answer directly and concisely without scanning the repository, creating plans, or spawning subagents.</system-reminder>",
    };
  }

  if (
    !hasMutationVerb &&
    (hasFileRef || hasWorkspaceRef) &&
    INVESTIGATE_VERB_RE.test(trimmed)
  ) {
    return {
      kind: "readonly_investigate",
      systemNote:
        "<system-reminder>Intent: Read-only codebase/session investigation. Inspect only relevant files or logs and report concrete root causes with exact file paths and line numbers. Do NOT modify workspace files unless the user explicitly asks to apply a fix.</system-reminder>",
    };
  }

  if (
    !hasFileRef &&
    !EXPLICIT_PROCEED_NOW_RE.test(trimmed) &&
    !DETAILED_SPEC_RE.test(trimmed) &&
    trimmed.length < 260 &&
    GREENFIELD_CREATE_RE.test(trimmed)
  ) {
    return {
      kind: "ambiguous_greenfield",
      systemNote:
        "<system-reminder>Intent: Open-ended greenfield tool/app request. Before writing code, check if 1–3 high-leverage product choices are unspecified (e.g. CLI vs Web UI, supported input sources/workflows beyond a single file format, or persistence): if so, call ask_user_question ONCE with `questions: [...]` (1–3 concise multiple-choice questions together in one card, recommended option first). If requirements are already concrete enough to build directly, keep compact tools (<= 5 files) Direct-First without planning/skill ceremony and deliver an out-of-the-box runnable entry point (never restrict \"supports X\" to \"only X\").</system-reminder>",
    };
  }

  return { kind: "normal" };
}
