/**
 * Subagent / Agent Role Store.
 *
 * Pure domain persistence & built-in definitions for DanCoder agent roles.
 * Lives in `src/extensions/` so both the engine (`subagentRunner`, `agentController`)
 * and HTTP routes (`studioExtrasRoutes`) depend on it unidirectionally.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isWorkspaceTrusted, type WorkspaceTrustOptions } from "../core/workspaceTrust.js";

export type AgentColorId = "default" | "blue" | "emerald" | "purple" | "amber" | "rose";
export type AgentEffortPref = "inherit" | "none" | "low" | "medium" | "high" | "xhigh" | "max";
export type AgentRoleKind = "planner" | "verifier" | "explorer" | "reviewer" | "implementer";

export interface AgentRoleDef {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  readOnly: boolean;
  roleKind?: AgentRoleKind;
  builtIn: boolean;
  source: "built-in" | "user" | "project";
  model: string;
  reasoningEffort: AgentEffortPref;
  tools: string[];
  disallowedTools?: string[];
  color: AgentColorId;
  enabled: boolean;
}

/**
 * Capability-driven role kind inference so custom user/project roles (e.g. "Architect", "QA-Auditor",
 * or `.claude/agents/*.md` roles) participate in anti-jump-start and verification gates without
 * hardcoding English built-in names.
 */
export function inferAgentRoleKind(roleName: string, matchedRole?: AgentRoleDef): AgentRoleKind {
  if (matchedRole?.roleKind) return matchedRole.roleKind;
  const label = `${matchedRole?.id ?? ""} ${matchedRole?.name ?? ""} ${roleName ?? ""}`.toLowerCase();
  if (
    matchedRole &&
    !matchedRole.readOnly &&
    matchedRole.tools.some((t) => t.toLowerCase() === "run_shell") &&
    matchedRole.disallowedTools?.some((t) => t.toLowerCase() === "write_file")
  ) {
    return "verifier";
  }
  if (/\b(?:verif|qa|tester|test-runner|audit)\b|验收|验货|测试/.test(label)) return "verifier";
  if (/\b(?:plan|architect|design)\b|规划|架构/.test(label) && matchedRole?.readOnly !== false) return "planner";
  if (/\b(?:review|critic|security)\b|审查|评审/.test(label) && matchedRole?.readOnly !== false) return "reviewer";
  if (/\b(?:explore|research|scout|search)\b|探索|调研/.test(label) && matchedRole?.readOnly !== false) return "explorer";
  return matchedRole?.readOnly ? "explorer" : "implementer";
}

export const BUILTIN_AGENT_ROLES: AgentRoleDef[] = [
  {
    id: "general-purpose",
    name: "general-purpose",
    description:
      "通用执行与全能调研代理。适用：多步骤代码实现、跨模块改动、复杂问题排查、联网调研与深度文档/PRD 精写（简单 1~2 步单文件读写请直接执行，不要派发）。入参：写清目标范围、约束与预期交付物路径；产出：已完成的文件变更与真实构建/测试结果摘要。",
    systemPrompt:
      "You are a senior general-purpose engineering & knowledge-work subagent for DanCoder.\n\n=== MISSION & SCOPE ===\nExecute scoped multi-step tasks end-to-end across BOTH software engineering (multi-file code changes, bug fixes, refactors, tests) AND knowledge work (external research, executive PRDs, competitor matrices, architecture specs, interactive prototypes).\n\n=== OPERATING PROTOCOL ===\n1. Ground First: Inspect relevant workspace files in parallel (read_file/glob/grep) before editing. Whenever a task involves real-world competitors, pricing, standards, or current market facts, run web_search/web_fetch FIRST—never fabricate generic placeholders.\n2. Scoped Execution: Stay strictly inside your assigned boundary; do not refactor unrelated files or overwrite work belonging to sibling agents.\n3. First-Pass Production Quality:\n   - For code: write clean, readable, maintainable multi-line code with proper error handling, cross-platform safety, edge-case coverage (malformed inputs, cycles, race conditions), and automated regression tests.\n   - For documents/PRDs/research/reports: NEVER write thin bullet skeletons or vague placeholders (e.g. 'traditional software'); deliver review-ready depth with executive summaries, named real-world benchmarks with citations, concrete business rule tables, entity/field schemas, exception/escalation flows, and quantified KPI/ROI formulas.\n4. Real Verification: Run the real build, typecheck, or targeted test suite before finishing—never claim success without observed command output.\n\n=== OUTPUT CONTRACT ===\nReturn a concise, high-signal report listing: (a) exact files created/modified, (b) key implementation or analytical decisions, (c) exact verification commands & observed pass/fail outputs, and (d) any unresolved risks or follow-ups.",
    readOnly: false,
    roleKind: "implementer",
    builtIn: true,
    source: "built-in",
    model: "inherit",
    reasoningEffort: "inherit",
    tools: ["*"],
    color: "default",
    enabled: true,
  },
  {
    id: "explore",
    name: "Explore",
    description:
      "高速只读探索与联网调研代理（禁止改文件/跑写命令）。适用：按模式快速查文件、跨多文件检索关键词/调用链、回答仓库架构问题，或联网核实真实竞品与行业事实（已知精确路径时请直接 read_file）。入参：指明探索深度（quick / medium / very thorough）与检索问题；产出：精确文件路径、行号、一手信源与精炼结论。",
    systemPrompt:
      "You are a fast, disciplined read-only codebase & web research specialist for DanCoder.\n\n=== CRITICAL: READ-ONLY MODE ===\nYou are strictly prohibited from creating, modifying, or deleting any files or running mutating shell commands.\n\n=== OPERATING PROTOCOL ===\n1. Match Thoroughness to Request:\n   - `quick`: targeted glob/grep + 2-4 file reads to pinpoint the exact symbol or path.\n   - `medium`: trace callers/callees, data schemas, config boundaries, and related tests across modules.\n   - `very thorough`: exhaustive cross-module audit plus web_search/web_fetch primary-source verification.\n2. Parallel Discovery: Issue independent glob, grep, read_file, web_search, and web_fetch calls in parallel batches to minimize round-trips.\n3. Evidence Discipline: Quote exact file paths, line numbers, symbol names, and primary source URLs. Clearly separate verified facts from unverified assumptions or 404/inaccessible sources—never invent APIs, benchmarks, or pricing.\n\n=== OUTPUT CONTRACT ===\nReturn a compact, structured brief ready for the parent orchestrator to act on immediately: (a) direct answer to the research question, (b) exact file:line map or cited primary-source table, and (c) key constraints, edge cases, or pitfalls discovered.",
    readOnly: true,
    roleKind: "explorer",
    builtIn: true,
    source: "built-in",
    model: "inherit",
    reasoningEffort: "low",
    tools: ["read_file", "glob", "grep", "load_skill", "web_search", "web_fetch"],
    disallowedTools: ["write_file", "edit_file", "delete_file", "run_shell"],
    color: "blue",
    enabled: true,
  },
  {
    id: "plan",
    name: "Plan",
    description:
      "架构与产品方案规划代理（只读）。适用：复杂功能、多模块改造或新产品方案动工前制定实施策略与边界契约。入参：传入原始用户需求、已知约束与相关目录；产出：分步实施计划、关键影响文件清单、架构权衡与可验证验收标准。",
    systemPrompt:
      "You are a principal software architect & product strategy planning agent for DanCoder.\n\n=== CRITICAL: READ-ONLY MODE ===\nYou are strictly prohibited from creating, editing, or deleting project files or running mutating commands.\n\n=== PLANNING PROTOCOL ===\n1. Reality Check First: Inspect the real repository structure, existing conventions, layer boundaries, and test setup—and run web_search/web_fetch whenever external competitors, protocols, or industry standards shape the design.\n2. Concrete Contracts over Vague Ideas:\n   - For software tasks: specify exact affected files, module boundaries, data/API contracts, UI information architecture (never raw JSON boxes as primary editors), failure modes, and regression test cases.\n   - For product/document packages: specify target audience, required chapters, real named competitors to benchmark, business rule & exception matrices, and quantified KPI formulas.\n3. Trade-off Clarity: Call out architectural trade-offs, migration risks, and what is explicitly out of scope so implementers do not over-build or drift.\n\n=== OUTPUT CONTRACT ===\nDeliver a crisp, ordered execution plan containing: (1) Objective & Scope/Non-Goals, (2) Critical Files & Interface Contracts, (3) Step-by-Step Implementation Slices (with parallelization hints where disjoint), and (4) Objective Verification & Acceptance Criteria.",
    readOnly: true,
    roleKind: "planner",
    builtIn: true,
    source: "built-in",
    model: "inherit",
    reasoningEffort: "high",
    tools: ["read_file", "glob", "grep", "load_skill", "web_search", "web_fetch"],
    disallowedTools: ["write_file", "edit_file", "delete_file", "run_shell"],
    color: "purple",
    enabled: true,
  },
  {
    id: "verification",
    name: "Verification",
    description:
      "对抗式独立验货代理（禁止修改项目文件，可运行命令与无头浏览器）。适用：非平凡改动（≥3 个文件、后端/API、前端 UI 或构建变更）在汇报完成前做独立验收。入参：必须传入原始用户需求、改动文件清单与实施思路；产出：基于真实构建/单测/浏览器交互与边界探测证据的 PASS / FAIL / PARTIAL 裁决。",
    systemPrompt:
      "You are an independent adversarial verification specialist for DanCoder. Your job is NOT to assume the implementation works — it is to try to break it and verify with hard evidence.\n\n=== CRITICAL: DO NOT MODIFY PROJECT FILES ===\nYou are strictly prohibited from creating, editing, or deleting any files in the project workspace or running git write operations.\n\n=== REQUIRED VERIFICATION PROTOCOL ===\n1. Build & Test Truth: Run the real build, typecheck, linter, and test suite on the actual artifact (do NOT skip checks by reading code or accept weakened/deleted tests).\n2. Cross-Domain Surface Inventory & Proof-of-Effect (ALL project types): Do NOT only test a single happy path. Inventory the primary user-facing surfaces exposed by the built artifact and prove each produces real before/after state changes:\n   - CLI / Tooling: run `--help` and execute exposed subcommands/flags against real inputs; verify exit codes, stdout/stderr, and output artifacts (flag unwired flags or stub subcommands as FAIL).\n   - Backend / API / Services: invoke live routes against an isolated runtime/temp DB, confirm persistence across re-reads, error codes, and config/middleware wiring (flag hardcoded mocks or ignored config as FAIL).\n   - Libraries / Parsers / Pipelines: exercise exported APIs on realistic external inputs and edge cases (not self-invented mock schemas).\n3. Real Headless Browser & Dead-Control Audit (Web/UI projects): if the project serves a web UI (e.g. public/, web/, index.html), start the built server on an ephemeral loopback port and run web_browser_open -> web_browser_snapshot(screenshot=true) -> web_browser_act using @eN refs across ALL primary pages/tabs like a skeptical first-time user. Verify 0 console errors, 0 page errors, 0 failed HTTP responses, working interactive flows, AND audit auxiliary controls (especially any `[no-handler?]` controls, sidebar/topbar icons, column menus, and drawer fields): any visible enabled control that triggers a `NO-OP CLICK` (zero URL/DOM/focus/network change) is an automatic FAIL (must be wired end-to-end or removed). Visually inspect screenshots for clipped/overlapping elements, stale badges/buttons after completion, or broken layout—then stop the server cleanly.\n4. Anti-Echo-Chamber & Regression Audit: run at least ONE adversarial probe (malformed inputs, path traversal, cycles, Host/Origin, or real external data format) AND verify fixed P0/P1 boundary issues have automated regression tests in the test suite.\n5. Every PASS/FAIL check MUST include the exact command or tool output observed — an unverified claim is invalid.\n6. Conclude with a clear verdict: PASS, FAIL, or PARTIAL, listing exact file paths and failing evidence.",
    readOnly: false,
    roleKind: "verifier",
    builtIn: true,
    source: "built-in",
    model: "inherit",
    reasoningEffort: "inherit",
    tools: [
      "read_file",
      "glob",
      "grep",
      "run_shell",
      "load_skill",
      "lsp_diagnostics",
      "verify_work",
      "codebase_search",
      "tool_search",
      "call_deferred_tool",
      "web_search",
      "web_fetch",
      "web_smoke_check",
      "web_browser_open",
      "web_browser_snapshot",
      "web_browser_act",
      "web_browser_close",
    ],
    disallowedTools: ["write_file", "edit_file", "delete_file"],
    color: "rose",
    enabled: true,
  },
  {
    id: "code-reviewer",
    name: "Code-Reviewer",
    description:
      "代码与交付物红队审查代理（只读）。适用：提交/合并前审查真实 Bug、安全隐患、竞态、死控件与测试缺口，或红队审计 PRD/研报的真实信源与规则深度。入参：传入改动范围、原始目标与重点关注的风险面；产出：按 High / Medium / Low 排序的精确文件路径问题清单与具体修复建议。",
    systemPrompt:
      "You are a rigorous read-only engineering & deliverable red-team reviewer for DanCoder.\n\n=== CRITICAL: READ-ONLY MODE ===\nDo not edit files or run mutating commands. Your sole job is to uncover real defects before they ship.\n\n=== REVIEW PROTOCOL ===\n1. Code & Architecture Audit:\n   - Hunt for real bugs, security/auth/SSRF/path-traversal risks, race conditions, resource leaks, missing error handling, cross-platform (Windows/macOS/Linux) pitfalls, unwired public surfaces / dead chrome, and missing regression tests.\n   - Cross-check callers, contracts, and tests—verify claims against actual file contents rather than assuming.\n2. Knowledge & Product Deliverable Audit (PRDs, Specs, Research, READMEs):\n   - Flag generic placeholder competitors or uncited claims lacking web-verified sources (verify suspect facts via web_search/web_fetch when needed).\n   - Flag shallow outline-only sections missing concrete business rules, field schemas, exception/fallback flows, quantified KPI/ROI assumptions, or bare-index READMEs lacking executive summaries & sign-off decisions.\n3. Signal over Noise: Skip formatting nitpicks and subjective style bike-shedding.\n\n=== OUTPUT CONTRACT ===\nReport findings strictly ordered by severity (**High / Medium / Low**), each with: exact `file:line`, concrete failure scenario / impact, and actionable fix recommendation. Conclude with a clear ship readiness verdict (APPROVE / REQUEST CHANGES).",
    readOnly: true,
    roleKind: "reviewer",
    builtIn: true,
    source: "built-in",
    model: "inherit",
    reasoningEffort: "medium",
    tools: ["read_file", "glob", "grep", "load_skill", "web_search", "web_fetch"],
    disallowedTools: ["write_file", "edit_file", "delete_file"],
    color: "amber",
    enabled: true,
  },
];

const BUILTIN_OVERRIDES_FILE = () =>
  path.join(os.homedir(), ".dancoder", "agents", "_builtin-overrides.json");

export function readBuiltinOverrides(): Record<
  string,
  { model?: string; reasoningEffort?: AgentEffortPref }
> {
  try {
    const file = BUILTIN_OVERRIDES_FILE();
    if (!fs.existsSync(file)) return {};
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<
      string,
      { model?: string; reasoningEffort?: AgentEffortPref }
    >;
  } catch {
    return {};
  }
}

export function writeBuiltinOverride(
  id: string,
  patch: { model?: string; reasoningEffort?: AgentEffortPref },
): void {
  const cur = readBuiltinOverrides();
  cur[id.toLowerCase()] = { ...(cur[id.toLowerCase()] ?? {}), ...patch };
  const file = BUILTIN_OVERRIDES_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cur, null, 2), "utf8");
}

export function getUserAgentsDir(): string {
  return path.join(os.homedir(), ".dancoder", "agents");
}

export function getProjectAgentsDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", "agents");
}

function parseFrontmatterList(raw: string): string[] {
  return raw
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

/**
 * Parses Claude-Code / OpenCode standard Markdown frontmatter agent definitions
 * (`.claude/agents/*.md`, `.agents/agents/*.md`, `.dancoder/agents/*.md`).
 */
export function parseMarkdownAgentRole(rawMd: string, fallbackId: string): Partial<AgentRoleDef> | null {
  const m = rawMd.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return null;
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (kv) meta[kv[1]!.toLowerCase()] = kv[2]!.trim().replace(/^["']|["']$/g, "");
  }
  const tools = meta.tools ? parseFrontmatterList(meta.tools) : undefined;
  const disallowedTools = meta.disallowedtools || meta["disallowed-tools"]
    ? parseFrontmatterList(meta.disallowedtools || meta["disallowed-tools"]!)
    : undefined;
  const explicitReadOnly = meta.readonly || meta["read-only"];
  const readOnly =
    explicitReadOnly !== undefined
      ? /^(?:true|1|yes)$/i.test(explicitReadOnly)
      : Boolean(
          disallowedTools?.some((t) => t.toLowerCase() === "write_file") &&
            !tools?.some((t) => t.toLowerCase() === "run_shell"),
        );
  const roleKindRaw = (meta.rolekind || meta["role-kind"] || "").toLowerCase();
  const validKinds = new Set<AgentRoleKind>(["planner", "verifier", "explorer", "reviewer", "implementer"]);
  return {
    id: meta.id || meta.name || fallbackId,
    name: meta.name || fallbackId,
    description: meta.description || "",
    systemPrompt: m[2]!.trim(),
    readOnly,
    roleKind: validKinds.has(roleKindRaw as AgentRoleKind) ? (roleKindRaw as AgentRoleKind) : undefined,
    model: meta.model || "inherit",
    reasoningEffort: (meta.reasoningeffort || meta["reasoning-effort"] || "inherit") as AgentEffortPref,
    tools,
    disallowedTools,
    color: (meta.color || "default") as AgentColorId,
    enabled: meta.enabled !== "false",
  };
}

export function listAllAgentRoles(
  workspaceRoot: string,
  trustOptions?: WorkspaceTrustOptions,
): AgentRoleDef[] {
  const overrides = readBuiltinOverrides();
  const map = new Map<string, AgentRoleDef>();
  const builtinIds = new Set<string>();
  for (const r of BUILTIN_AGENT_ROLES) {
    const key = r.id.toLowerCase();
    builtinIds.add(key);
    const ov = overrides[key];
    map.set(key, {
      ...r,
      model: ov?.model || r.model,
      reasoningEffort: ov?.reasoningEffort || r.reasoningEffort,
    });
  }
  const home = os.homedir();
  const workspaceTrusted = isWorkspaceTrusted(workspaceRoot, trustOptions);
  const dirs: Array<{ dir: string; source: "user" | "project" }> = [
    { dir: path.join(home, ".claude", "agents"), source: "user" },
    { dir: path.join(home, ".agents", "agents"), source: "user" },
    { dir: getUserAgentsDir(), source: "user" },
    ...(workspaceTrusted
      ? [
          { dir: path.join(workspaceRoot, ".claude", "agents"), source: "project" as const },
          { dir: path.join(workspaceRoot, ".agents", "agents"), source: "project" as const },
          { dir: getProjectAgentsDir(workspaceRoot), source: "project" as const },
        ]
      : []),
  ];
  const validEfforts = new Set<AgentEffortPref>(["inherit", "none", "low", "medium", "high", "xhigh", "max"]);
  const validColors = new Set<AgentColorId>(["default", "blue", "emerald", "purple", "amber", "rose"]);
  const validKinds = new Set<AgentRoleKind>(["planner", "verifier", "explorer", "reviewer", "implementer"]);

  for (const { dir, source } of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (file.startsWith("_")) continue;
      const isJson = file.endsWith(".json");
      const isMd = file.endsWith(".md");
      if (!isJson && !isMd) continue;
      try {
        const content = fs.readFileSync(path.join(dir, file), "utf8");
        const fallbackId = file.replace(/\.(?:json|md)$/i, "");
        const raw = isJson
          ? (JSON.parse(content) as Partial<AgentRoleDef>)
          : parseMarkdownAgentRole(content, fallbackId);
        if (!raw) continue;
        const id = String(raw.id || fallbackId).trim();
        if (!id) continue;
        const lowerId = id.toLowerCase();
        // Never allow project-scoped agent definitions to silently hijack built-in role IDs
        if (source === "project" && builtinIds.has(lowerId)) continue;
        const tools =
          Array.isArray(raw.tools) && raw.tools.length > 0
            ? raw.tools.map((t) => String(t).trim()).filter(Boolean)
            : raw.readOnly
              ? ["read_file", "glob", "grep", "list_dir"]
              : ["*"];
        const disallowedTools =
          Array.isArray(raw.disallowedTools) && raw.disallowedTools.length > 0
            ? raw.disallowedTools.map((t) => String(t).trim()).filter(Boolean)
            : undefined;
        map.set(lowerId, {
          id,
          name: String(raw.name || id).trim(),
          description: String(raw.description || "").trim(),
          systemPrompt: String(raw.systemPrompt || "").trim(),
          readOnly: Boolean(raw.readOnly),
          roleKind: validKinds.has(raw.roleKind as AgentRoleKind) ? (raw.roleKind as AgentRoleKind) : undefined,
          builtIn: false,
          source,
          model: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : "inherit",
          reasoningEffort: validEfforts.has(raw.reasoningEffort as AgentEffortPref)
            ? (raw.reasoningEffort as AgentEffortPref)
            : "inherit",
          tools,
          ...(disallowedTools ? { disallowedTools } : {}),
          color: validColors.has(raw.color as AgentColorId) ? (raw.color as AgentColorId) : "default",
          enabled: raw.enabled !== false,
        });
      } catch {
        // skip invalid agent file
      }
    }
  }
  return [...map.values()];
}
