import type { Edge } from "@xyflow/react";
import type { SpatialWindowState } from "./types";

export interface SpatialTemplatePreset {
  id: string;
  label: string;
  description: string;
  build: (availableAgents?: readonly string[]) => { windows: SpatialWindowState[]; edges: Edge[] };
}

const CONTEXT_EDGE_STYLE = { stroke: "#38bdf8", strokeWidth: 1.7, strokeDasharray: "5 4" };
const DEP_EDGE_STYLE = { stroke: "#18181b", strokeWidth: 2 };

function pickReadyAgent(preferred: readonly string[], available?: readonly string[]): string {
  const pool = (available ?? []).filter(Boolean);
  if (pool.length === 0) return preferred[0] ?? "dancoder";
  for (const p of preferred) {
    if (pool.includes(p)) return p;
  }
  return pool[0];
}

export const SPATIAL_TEMPLATES: SpatialTemplatePreset[] = [
  {
    id: "fullstack-parallel",
    label: "全栈并行协作",
    description: "需求便签 → 后端 + 前端并行 [独立 Worktree] → 自动汇合联调审查",
    build: (availableAgents) => {
      const primary = pickReadyAgent(["dancoder", "antigravity", "codex"], availableAgents);
      const secondary = pickReadyAgent(["antigravity", "dancoder", "gemini", "codex"], availableAgents);
      const reviewer = pickReadyAgent(["dancoder", "antigravity"], availableAgents);
      const note: SpatialWindowState = {
        id: "tpl_prd",
        kind: "note",
        title: "需求 PRD / 约束",
        agent: "note",
        isolateWorktree: false,
        status: "idle",
        activeTab: "chat",
        messages: [],
        noteContent: "在这里写下核心需求、接口约定或注意事项，然后点击下方「派发给下游」或顶部「运行全图」即可并行开跑。",
        position: { x: 40, y: 180 },
      };
      const be: SpatialWindowState = {
        id: "tpl_backend",
        kind: "agent",
        title: "后端实现",
        agent: primary,
        isolateWorktree: true,
        status: "idle",
        activeTab: "chat",
        messages: [],
        autoRunPrompt: "请基于上游需求 PRD，独立完成后端目录结构、API/数据模型实现与基础验证，并在结尾列出关键接口与修改文件。",
        position: { x: 450, y: 40 },
      };
      const fe: SpatialWindowState = {
        id: "tpl_frontend",
        kind: "agent",
        title: "前端实现",
        agent: secondary,
        isolateWorktree: true,
        status: "idle",
        activeTab: "chat",
        messages: [],
        autoRunPrompt: "请基于上游需求 PRD，独立完成前端页面布局、交互组件与样式实现，并在结尾列出关键页面与启动/验证方式。",
        position: { x: 450, y: 490 },
      };
      const rev: SpatialWindowState = {
        id: "tpl_review",
        kind: "agent",
        title: "联调审查与测试",
        agent: reviewer,
        isolateWorktree: false,
        joinPolicy: "ALL",
        status: "idle",
        activeTab: "chat",
        messages: [],
        autoRunPrompt: "上游后端与前端实现均已完成，请对照需求 PRD 核对前后端接口契合度、审查风险点并输出验收结论与后续合并建议。",
        position: { x: 1020, y: 260 },
      };
      return {
        windows: [note, be, fe, rev],
        edges: [
          { id: "e_prd_be", source: note.id, target: be.id, data: { edgeKind: "context" }, style: CONTEXT_EDGE_STYLE },
          { id: "e_prd_fe", source: note.id, target: fe.id, data: { edgeKind: "context" }, style: CONTEXT_EDGE_STYLE },
          { id: "e_be_rev", source: be.id, target: rev.id, data: { edgeKind: "dependency" }, style: DEP_EDGE_STYLE },
          { id: "e_fe_rev", source: fe.id, target: rev.id, data: { edgeKind: "dependency" }, style: DEP_EDGE_STYLE },
        ],
      };
    },
  },
  {
    id: "dual-racing",
    label: "双 Agent 赛马对比",
    description: "同一份需求同时派给 2 个底座在独立 Worktree 实现，并排比 Diff 择优合并",
    build: (availableAgents) => {
      const aAgent = pickReadyAgent(["dancoder", "codex"], availableAgents);
      const bAgent = pickReadyAgent(["antigravity", "gemini", "dancoder"], availableAgents);
      const note: SpatialWindowState = {
        id: "tpl_race_prd",
        kind: "note",
        title: "赛马题目 / 验收标准",
        agent: "note",
        isolateWorktree: false,
        status: "idle",
        activeTab: "chat",
        messages: [],
        noteContent: "写下你要比拼的需求，点击下方「派发给下游」同时启动两路赛马，跑完直接切到 Diff 面板对比并合并胜出分支。",
        position: { x: 40, y: 180 },
      };
      const a: SpatialWindowState = {
        id: "tpl_race_a",
        kind: "agent",
        title: `赛马 A · ${aAgent}`,
        agent: aAgent,
        isolateWorktree: true,
        status: "idle",
        activeTab: "chat",
        messages: [],
        autoRunPrompt: "请根据上游赛马题目独立完成高质量代码实现并验证通过，输出改动摘要。",
        position: { x: 460, y: 40 },
      };
      const b: SpatialWindowState = {
        id: "tpl_race_b",
        kind: "agent",
        title: `赛马 B · ${bAgent}`,
        agent: bAgent,
        isolateWorktree: true,
        status: "idle",
        activeTab: "chat",
        messages: [],
        autoRunPrompt: "请根据上游赛马题目独立完成高质量代码实现并验证通过，输出改动摘要。",
        position: { x: 460, y: 490 },
      };
      return {
        windows: [note, a, b],
        edges: [
          { id: "e_r_a", source: note.id, target: a.id, data: { edgeKind: "context" }, style: CONTEXT_EDGE_STYLE },
          { id: "e_r_b", source: note.id, target: b.id, data: { edgeKind: "context" }, style: CONTEXT_EDGE_STYLE },
        ],
      };
    },
  },
  {
    id: "simple-handoff",
    label: "极简双窗接力",
    description: "方案设计 → 自动接力编码实现（默认轻量布局）",
    build: (availableAgents) => {
      const planAgent = pickReadyAgent(["antigravity", "dancoder"], availableAgents);
      const buildAgent = pickReadyAgent(["dancoder", "antigravity"], availableAgents);
      const w1: SpatialWindowState = {
        id: "win_plan",
        kind: "agent",
        title: "方案设计",
        agent: planAgent,
        isolateWorktree: false,
        status: "idle",
        activeTab: "chat",
        messages: [],
        autoRunPrompt: "请分析当前项目结构并输出清晰、可执行的实现方案与修改清单。",
        position: { x: 60, y: 80 },
      };
      const w2: SpatialWindowState = {
        id: "win_build",
        kind: "agent",
        title: "编码实现",
        agent: buildAgent,
        isolateWorktree: true,
        status: "idle",
        activeTab: "chat",
        messages: [],
        autoRunPrompt: "请严格按照上游「方案设计」的产出落实代码修改并完成自测验证。",
        position: { x: 620, y: 80 },
      };
      return {
        windows: [w1, w2],
        edges: [{ id: "e_plan_build", source: w1.id, target: w2.id, data: { edgeKind: "dependency" }, style: DEP_EDGE_STYLE }],
      };
    },
  },
];
