export type ExecutionMode = "auto" | "single" | "team" | "workflow" | "custom";

export interface RouteRecommendation {
  requestedMode: ExecutionMode;
  recommendedMode: ExecutionMode;
  requiresPlan: boolean;
  confidence: "high" | "medium";
  reason: string;
  isolatedCopySuggested: boolean;
  matchedWorkflowId?: string;
}

const SIMPLE_QA_RE =
  /^(?:解释|说明|介绍|什么是|为什么|怎么用|如何理解|总结一下|翻译|看看这段|帮我读|explain|what is|why does|how does|summarize|translate)\b/i;

const ISOLATION_RE =
  /(?:不要改(?:我的)?原项目|不改原项目|独立副本|独立工作副本|隔离副本|worktree|不要动原目录|先别改原文件)/i;

const COMPLEX_SIGNALS: Array<{ re: RegExp; weight: number; label: string }> = [
  { re: /(?:前后端|前端.*后端|后端.*前端|全栈|跨模块|多模块)/i, weight: 3, label: "涉及前后端/跨模块修改" },
  { re: /(?:团队|多人|并行|分工|协作|各自|同时修改)/i, weight: 3, label: "适合多角色并行协作" },
  { re: /(?:回归测试|单元测试|集成测试|端到端测试|补测试|补充测试|验收测试)/i, weight: 2, label: "包含独立测试验收环节" },
  { re: /(?:修复|重构|改造|迁移|排查.*修复|实现.*功能|开发.*模块)/i, weight: 1, label: "包含代码修改任务" },
  { re: ISOLATION_RE, weight: 2, label: "要求在独立工作副本中执行" },
  { re: /(?:预览差异|审查差异|先预览|确认后应用|先不要合并)/i, weight: 2, label: "需要差异审查与确认应用" },
];

export function recommendExecutionMode(
  prompt: string,
  options?: {
    requestedMode?: ExecutionMode;
    availableWorkflows?: Array<{ id: string; name: string }>;
  },
): RouteRecommendation {
  const text = prompt.trim();
  const requestedMode: ExecutionMode = options?.requestedMode ?? "auto";
  const isolatedCopySuggested = ISOLATION_RE.test(text);

  if (requestedMode === "single") {
    return {
      requestedMode,
      recommendedMode: "single",
      requiresPlan: false,
      confidence: "high",
      reason: "已按你的选择使用单个 AI 直接处理",
      isolatedCopySuggested,
    };
  }

  if (requestedMode === "team") {
    return {
      requestedMode,
      recommendedMode: "team",
      requiresPlan: true,
      confidence: "high",
      reason: "已选择团队协作，将先生成可修改的执行计划供确认",
      isolatedCopySuggested,
    };
  }

  if (requestedMode === "workflow" || requestedMode === "custom") {
    return {
      requestedMode,
      recommendedMode: requestedMode,
      requiresPlan: false,
      confidence: "high",
      reason: requestedMode === "workflow" ? "使用已有工作流执行" : "进入自定义编排画布",
      isolatedCopySuggested,
    };
  }

  // requestedMode === "auto"
  if (!text || text.startsWith("/")) {
    return {
      requestedMode,
      recommendedMode: "single",
      requiresPlan: false,
      confidence: "high",
      reason: "指令或短输入直接由单个 AI 处理",
      isolatedCopySuggested: false,
    };
  }

  // Check if user explicitly mentions an existing workflow by name
  const workflows = options?.availableWorkflows ?? [];
  const matchedWf = workflows.find(
    (wf) => wf.name.length >= 3 && text.toLowerCase().includes(wf.name.toLowerCase()) && /工作流|流水线|workflow/i.test(text),
  );
  if (matchedWf) {
    return {
      requestedMode,
      recommendedMode: "workflow",
      requiresPlan: false,
      confidence: "high",
      reason: `匹配到已有工作流「${matchedWf.name}」`,
      isolatedCopySuggested,
      matchedWorkflowId: matchedWf.id,
    };
  }

  let score = 0;
  const matchedLabels: string[] = [];
  for (const sig of COMPLEX_SIGNALS) {
    if (sig.re.test(text)) {
      score += sig.weight;
      matchedLabels.push(sig.label);
    }
  }

  // Simple Q&A without multi-step engineering signals stays in single chat
  if (SIMPLE_QA_RE.test(text) && score < 3) {
    return {
      requestedMode,
      recommendedMode: "single",
      requiresPlan: false,
      confidence: "high",
      reason: "简单问答或代码解释，直接由单个 AI 回答更快捷",
      isolatedCopySuggested: false,
    };
  }

  if (score >= 3 || (text.length >= 90 && score >= 2)) {
    return {
      requestedMode,
      recommendedMode: "team",
      requiresPlan: true,
      confidence: score >= 4 ? "high" : "medium",
      reason: matchedLabels.slice(0, 2).join("，") || "任务包含多个阶段，建议先确认计划再分步执行",
      isolatedCopySuggested,
    };
  }

  return {
    requestedMode,
    recommendedMode: "single",
    requiresPlan: false,
    confidence: "medium",
    reason: "单步聚焦任务，直接由单个 AI 处理无需多余确认",
    isolatedCopySuggested,
  };
}
