import type { Edge } from "@xyflow/react";
import type { SpatialWindowState } from "./types";

export interface SpatialTemplatePreset {
  id: string;
  label: string;
  description: string;
  build: () => { windows: SpatialWindowState[]; edges: Edge[] };
}

const EDGE_STYLE = { stroke: "#71717a", strokeWidth: 1.8 };

export const SPATIAL_TEMPLATES: SpatialTemplatePreset[] = [
  {
    id: "fullstack-parallel",
    label: "全栈并行协作",
    description: "需求便签 → 后端 + 前端并行 [独立 Worktree] → 审查验收",
    build: () => {
      const note: SpatialWindowState = {
        id: "tpl_prd",
        kind: "note",
        title: "需求 PRD / 约束",
        agent: "note",
        isolateWorktree: false,
        status: "idle",
        activeTab: "chat",
        messages: [],
        noteContent: "在这里写下核心需求、接口约定或注意事项。\n下游所有连线窗口执行时会自动继承这份上下文。",
        position: { x: 40, y: 180 },
      };
      const be: SpatialWindowState = {
        id: "tpl_backend",
        kind: "agent",
        title: "后端实现",
        agent: "codex",
        isolateWorktree: true,
        status: "idle",
        activeTab: "chat",
        messages: [],
        position: { x: 450, y: 40 },
      };
      const fe: SpatialWindowState = {
        id: "tpl_frontend",
        kind: "agent",
        title: "前端实现",
        agent: "antigravity",
        isolateWorktree: true,
        status: "idle",
        activeTab: "chat",
        messages: [],
        position: { x: 450, y: 490 },
      };
      const rev: SpatialWindowState = {
        id: "tpl_review",
        kind: "agent",
        title: "联调审查与测试",
        agent: "dancoder",
        isolateWorktree: false,
        status: "idle",
        activeTab: "chat",
        messages: [],
        position: { x: 1020, y: 260 },
      };
      return {
        windows: [note, be, fe, rev],
        edges: [
          { id: "e_prd_be", source: note.id, target: be.id, style: EDGE_STYLE },
          { id: "e_prd_fe", source: note.id, target: fe.id, style: EDGE_STYLE },
          { id: "e_be_rev", source: be.id, target: rev.id, style: EDGE_STYLE },
          { id: "e_fe_rev", source: fe.id, target: rev.id, style: EDGE_STYLE },
        ],
      };
    },
  },
  {
    id: "dual-racing",
    label: "双 Agent 赛马对比",
    description: "同一份需求同时派给 2 个底座在独立 Worktree 实现，并排比 Diff 择优合并",
    build: () => {
      const note: SpatialWindowState = {
        id: "tpl_race_prd",
        kind: "note",
        title: "赛马题目 / 验收标准",
        agent: "note",
        isolateWorktree: false,
        status: "idle",
        activeTab: "chat",
        messages: [],
        noteContent: "写下你要比拼的需求，然后点击两个右侧窗口同时开跑，跑完直接切到 Diff 面板对比并合并胜出分支。",
        position: { x: 40, y: 180 },
      };
      const a: SpatialWindowState = {
        id: "tpl_race_a",
        kind: "agent",
        title: "赛马 A · Codex",
        agent: "codex",
        isolateWorktree: true,
        status: "idle",
        activeTab: "chat",
        messages: [],
        position: { x: 460, y: 40 },
      };
      const b: SpatialWindowState = {
        id: "tpl_race_b",
        kind: "agent",
        title: "赛马 B · Antigravity",
        agent: "antigravity",
        isolateWorktree: true,
        status: "idle",
        activeTab: "chat",
        messages: [],
        position: { x: 460, y: 490 },
      };
      return {
        windows: [note, a, b],
        edges: [
          { id: "e_r_a", source: note.id, target: a.id, style: EDGE_STYLE },
          { id: "e_r_b", source: note.id, target: b.id, style: EDGE_STYLE },
        ],
      };
    },
  },
  {
    id: "simple-handoff",
    label: "极简双窗接力",
    description: "方案设计 → 编码实现（默认轻量布局）",
    build: () => {
      const w1: SpatialWindowState = {
        id: "win_plan",
        kind: "agent",
        title: "方案设计",
        agent: "antigravity",
        isolateWorktree: false,
        status: "idle",
        activeTab: "chat",
        messages: [],
        position: { x: 60, y: 80 },
      };
      const w2: SpatialWindowState = {
        id: "win_build",
        kind: "agent",
        title: "编码实现",
        agent: "dancoder",
        isolateWorktree: true,
        status: "idle",
        activeTab: "chat",
        messages: [],
        position: { x: 620, y: 80 },
      };
      return {
        windows: [w1, w2],
        edges: [{ id: "e_plan_build", source: w1.id, target: w2.id, style: EDGE_STYLE }],
      };
    },
  },
];
