export type WorkflowNodeKind =
  | "start"
  | "agent"
  | "loop"
  | "shell"
  | "condition"
  | "approval"
  | "merge"
  | "end"
  | "tool"
  | "review"
  | "iteration";

export type NodePermissionMode = "readonly" | "workspace-write" | "auto";

export interface AgentRolePreset {
  id: string;
  label: string;
  badge: string;
  permissionMode: NodePermissionMode;
  promptTemplate: string;
}

export const AGENT_ROLE_PRESETS: AgentRolePreset[] = [
  {
    id: "architect",
    label: "架构师",
    badge: "只读方案",
    permissionMode: "readonly",
    promptTemplate:
      "请只读调研当前代码库，针对以下目标输出简洁可执行的技术设计方案（含改动文件清单、接口契约与边界条件）：\n\n{{goal}}",
  },
  {
    id: "backend",
    label: "后端开发",
    badge: "编码实现",
    permissionMode: "workspace-write",
    promptTemplate:
      "请严格基于上游方案完成后端业务逻辑、数据校验与单元测试：\n\n[原始目标]\n{{goal}}\n\n[上游方案]\n{{prev_output}}",
  },
  {
    id: "frontend",
    label: "前端开发",
    badge: "UI 与交互",
    permissionMode: "workspace-write",
    promptTemplate:
      "请基于上游方案完成前端组件实现、交互状态与响应式样式，确保类型检查通过：\n\n[原始目标]\n{{goal}}\n\n[上游方案]\n{{prev_output}}",
  },
  {
    id: "tester",
    label: "测试工程",
    badge: "单测回归",
    permissionMode: "workspace-write",
    promptTemplate:
      "请针对上游改动补充关键路径与边界条件的自动化测试，并运行验证：\n\n[原始目标]\n{{goal}}\n\n[实现摘要]\n{{prev_output}}",
  },
  {
    id: "reviewer",
    label: "安全审查",
    badge: "对抗复核",
    permissionMode: "readonly",
    promptTemplate:
      "请只读审查当前改动中的安全漏洞、逻辑缺陷、并发竞态与回归风险，按 P0/P1/P2 列出必须修复项：\n\n[原始目标]\n{{goal}}\n\n[上游产出]\n{{prev_output}}",
  },
  {
    id: "writer",
    label: "交付总结",
    badge: "文档报告",
    permissionMode: "readonly",
    promptTemplate:
      "请整合上游全部结果，输出结构化交付报告（改动摘要、验证结论、遗留风险与后续建议）：\n\n[目标]\n{{goal}}\n\n[上游汇总]\n{{prev_output}}",
  },
];

export interface WorkflowVariableItem {
  token: string;
  label: string;
  group: "系统变量" | "开始表单" | "上游节点" | "循环上下文";
  desc: string;
}

export function buildAvailableVariables(opts: {
  selectedKind: WorkflowNodeKind;
  allNodes: ReadonlyArray<{
    id: string;
    name: string;
    kind?: WorkflowNodeKind;
    inputSchema?: Array<{ key: string; label: string }>;
  }>;
  selectedNodeId: string;
  dependsOn: readonly string[];
}): WorkflowVariableItem[] {
  const list: WorkflowVariableItem[] = [
    { token: "{{goal}}", label: "goal", group: "系统变量", desc: "本次流水线的核心任务目标" },
    { token: "{{prev_output}}", label: "prev_output", group: "系统变量", desc: "所有直接上游节点的输出汇总" },
  ];

  // Collect Start node input fields
  for (const n of opts.allNodes) {
    if (n.kind === "start" && Array.isArray(n.inputSchema)) {
      for (const field of n.inputSchema) {
        if (!field.key) continue;
        list.push({
          token: `{{input.${field.key}}}`,
          label: `input.${field.key}`,
          group: "开始表单",
          desc: field.label || field.key,
        });
      }
    }
  }

  if (opts.selectedKind === "loop") {
    list.push(
      { token: "{{loop.iteration}}", label: "loop.iteration", group: "循环上下文", desc: "当前循环轮次（1, 2, ...）" },
      { token: "{{loop.last_error}}", label: "loop.last_error", group: "循环上下文", desc: "上一轮验证失败的报错日志" },
    );
  }

  if (opts.selectedKind === "iteration") {
    list.push(
      { token: "{{iter.item}}", label: "iter.item", group: "循环上下文", desc: "当前批量迭代处理的条目内容" },
      { token: "{{iter.index}}", label: "iter.index", group: "循环上下文", desc: "当前条目序号（1, 2, ...）" },
    );
  }

  const depSet = new Set(opts.dependsOn);
  for (const n of opts.allNodes) {
    if (n.id === opts.selectedNodeId) continue;
    list.push({
      token: `{{node.${n.id}.output}}`,
      label: `${n.name} (${n.id})`,
      group: "上游节点",
      desc: depSet.has(n.id) ? "直接上游节点输出" : "其他节点输出",
    });
  }

  return list;
}
