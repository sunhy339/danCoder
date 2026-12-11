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
  | "iteration"
  | "image_gen"
  | "http";

export type NodePermissionMode = "chat" | "readonly" | "workspace-write" | "auto";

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

export type OutputFieldType = "String" | "Number" | "Boolean" | "Array[File]" | "Object";

export interface OutputFieldSpec {
  key: string;
  type: OutputFieldType;
  desc: string;
}

export const SYSTEM_OUTPUT_SCHEMA: Array<OutputFieldSpec & { sourceHint: string }> = [
  { key: "sys.goal", type: "String", desc: "本次流水线的任务目标", sourceHint: "运行时输入" },
  { key: "sys.workspace", type: "String", desc: "当前工作区根目录路径", sourceHint: "自动读取" },
  { key: "sys.branch", type: "String", desc: "当前 Git 分支名", sourceHint: "自动读取" },
  { key: "sys.changed_files", type: "Array[File]", desc: "运行前工作区已改动文件列表", sourceHint: "自动读取" },
  { key: "sys.files", type: "Array[File]", desc: "本次上传或 @ 附带的输入文件列表（支持跨目录外部文件）", sourceHint: "上传 / 自动读取" },
  { key: "sys.chat_summary", type: "String", desc: "主对话近期上下文摘要（从聊天页发起时自动注入）", sourceHint: "自动读取" },
];

export const NODE_OUTPUT_SCHEMA: Record<WorkflowNodeKind, OutputFieldSpec[]> = {
  start: [
    { key: "goal", type: "String", desc: "用户输入的任务目标" },
    { key: "workspace", type: "String", desc: "当前工作区路径" },
    { key: "branch", type: "String", desc: "当前 Git 分支" },
    { key: "changed_files", type: "Array[File]", desc: "当前改动文件列表" },
  ],
  agent: [
    { key: "text", type: "String", desc: "Agent 最终结论与回复内容" },
    { key: "changed_files", type: "Array[File]", desc: "本节点修改或新建的文件清单" },
    { key: "git_diff", type: "String", desc: "本节点产生的代码变更 Diff" },
    { key: "duration_ms", type: "Number", desc: "节点执行耗时（毫秒）" },
    { key: "isSuccess", type: "Boolean", desc: "是否执行成功" },
    { key: "errorBody", type: "String", desc: "失败时的错误详情（异常兜底时可用）" },
  ],
  loop: [
    { key: "text", type: "String", desc: "自愈循环最终总结" },
    { key: "passed", type: "Boolean", desc: "验证命令是否通过" },
    { key: "iterations", type: "Number", desc: "实际执行的循环轮数" },
    { key: "last_verify_output", type: "String", desc: "最后一轮验证命令输出日志" },
    { key: "changed_files", type: "Array[File]", desc: "循环中改动的文件清单" },
    { key: "git_diff", type: "String", desc: "循环产生的代码 Diff" },
  ],
  shell: [
    { key: "exit_code", type: "Number", desc: "命令退出码（0 表示成功）" },
    { key: "stdout", type: "String", desc: "标准输出内容" },
    { key: "stderr", type: "String", desc: "标准错误输出" },
    { key: "passed", type: "Boolean", desc: "退出码是否为 0" },
    { key: "text", type: "String", desc: "完整命令与输出日志" },
    { key: "isSuccess", type: "Boolean", desc: "命令是否成功执行" },
    { key: "errorBody", type: "String", desc: "失败时的错误输出" },
  ],
  condition: [
    { key: "matched", type: "Boolean", desc: "条件是否命中" },
    { key: "branch", type: "String", desc: "命中的分支（true / false）" },
    { key: "text", type: "String", desc: "透传的上游判断值" },
  ],
  approval: [
    { key: "approved", type: "Boolean", desc: "人工审批是否通过" },
    { key: "note", type: "String", desc: "审批人填写的批注" },
    { key: "text", type: "String", desc: "透传的上游产物文本" },
  ],
  merge: [
    { key: "text", type: "String", desc: "合并后的最终文本" },
    { key: "branch_count", type: "Number", desc: "汇聚的并行上游路数" },
  ],
  tool: [
    { key: "output", type: "String", desc: "工具 / MCP 返回的原始结果" },
    { key: "text", type: "String", desc: "同 output，便于下游直接引用" },
    { key: "ok", type: "Boolean", desc: "工具调用是否成功" },
    { key: "isSuccess", type: "Boolean", desc: "工具调用是否成功（标准布尔字段）" },
    { key: "errorBody", type: "String", desc: "调用失败时的错误信息" },
  ],
  review: [
    { key: "report", type: "String", desc: "多视角对抗审查 Markdown 报告" },
    { key: "text", type: "String", desc: "同 report，便于下游直接引用" },
    { key: "passed", type: "Boolean", desc: "是否未发现阻断级缺陷" },
    { key: "issue_count", type: "Number", desc: "发现的问题数量" },
    { key: "isSuccess", type: "Boolean", desc: "审查是否成功执行" },
  ],
  iteration: [
    { key: "text", type: "String", desc: "全部条目并发处理后的汇总结果" },
    { key: "isSuccess", type: "Boolean", desc: "批量迭代是否全部完成" },
  ],
  image_gen: [
    { key: "image_path", type: "String", desc: "生成图片的工作区相对路径（下游代码/文档可直接引用）" },
    { key: "markdown", type: "String", desc: "Markdown 图片预览语法（End 节点可直接内联展示）" },
    { key: "changed_files", type: "Array[File]", desc: "生成的图片文件路径清单" },
    { key: "prompt", type: "String", desc: "实际渲染使用的绘画提示词" },
    { key: "isSuccess", type: "Boolean", desc: "是否生成成功" },
    { key: "errorBody", type: "String", desc: "失败时的错误详情" },
  ],
  http: [
    { key: "status_code", type: "Number", desc: "HTTP 响应状态码（如 200）" },
    { key: "body", type: "String", desc: "HTTP 响应正文（最多保留 16K 字符）" },
    { key: "text", type: "String", desc: "同 body，便于下游直接引用" },
    { key: "isSuccess", type: "Boolean", desc: "请求是否返回 2xx 成功状态" },
    { key: "errorBody", type: "String", desc: "请求失败时的错误详情" },
  ],
  end: [
    { key: "text", type: "String", desc: "最终交付报告正文" },
    { key: "output_file", type: "String", desc: "自动写入的工作区文件路径（如有）" },
  ],
};

export interface WorkflowVariableItem {
  token: string;
  label: string;
  group: "系统变量" | "开始表单" | "上游节点" | "循环上下文";
  desc: string;
  valueType?: OutputFieldType;
  nodeName?: string;
  nodeKind?: WorkflowNodeKind;
  fieldKey?: string;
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
    { token: "{{goal}}", label: "sys.goal", group: "系统变量", desc: "本次流水线的核心任务目标", valueType: "String", nodeName: "开始", nodeKind: "start", fieldKey: "sys.goal" },
    { token: "{{sys.workspace}}", label: "sys.workspace", group: "系统变量", desc: "当前工作区根目录路径", valueType: "String", nodeName: "开始", nodeKind: "start", fieldKey: "sys.workspace" },
    { token: "{{sys.branch}}", label: "sys.branch", group: "系统变量", desc: "当前 Git 分支名", valueType: "String", nodeName: "开始", nodeKind: "start", fieldKey: "sys.branch" },
    { token: "{{sys.changed_files}}", label: "sys.changed_files", group: "系统变量", desc: "当前工作区已改动文件列表", valueType: "Array[File]", nodeName: "开始", nodeKind: "start", fieldKey: "sys.changed_files" },
    { token: "{{sys.files}}", label: "sys.files", group: "系统变量", desc: "对话中 @ 附带的文件列表", valueType: "Array[File]", nodeName: "开始", nodeKind: "start", fieldKey: "sys.files" },
    { token: "{{prev_output}}", label: "prev_output", group: "系统变量", desc: "所有直接上游节点的输出汇总", valueType: "String", nodeName: "上游汇总", fieldKey: "prev_output" },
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
          valueType: "String",
          nodeName: n.name || "开始",
          nodeKind: "start",
          fieldKey: `input.${field.key}`,
        });
      }
    }
  }

  if (opts.selectedKind === "loop") {
    list.push(
      { token: "{{loop.iteration}}", label: "loop.iteration", group: "循环上下文", desc: "当前循环轮次（1, 2, ...）", valueType: "Number", nodeName: "循环", nodeKind: "loop", fieldKey: "loop.iteration" },
      { token: "{{loop.last_error}}", label: "loop.last_error", group: "循环上下文", desc: "上一轮验证失败的报错日志", valueType: "String", nodeName: "循环", nodeKind: "loop", fieldKey: "loop.last_error" },
    );
  }

  if (opts.selectedKind === "iteration") {
    list.push(
      { token: "{{iter.item}}", label: "iter.item", group: "循环上下文", desc: "当前批量迭代处理的条目内容", valueType: "String", nodeName: "迭代", nodeKind: "iteration", fieldKey: "iter.item" },
      { token: "{{iter.index}}", label: "iter.index", group: "循环上下文", desc: "当前条目序号（1, 2, ...）", valueType: "Number", nodeName: "迭代", nodeKind: "iteration", fieldKey: "iter.index" },
    );
  }

  const depSet = new Set(opts.dependsOn);
  // Put direct upstream nodes first, then other non-start nodes
  const orderedNodes = [...opts.allNodes]
    .filter((n) => n.id !== opts.selectedNodeId && n.kind !== "start")
    .sort((a, b) => Number(depSet.has(b.id)) - Number(depSet.has(a.id)));

  for (const n of orderedNodes) {
    const kind: WorkflowNodeKind = n.kind ?? "agent";
    const schema = NODE_OUTPUT_SCHEMA[kind] ?? [{ key: "text", type: "String" as OutputFieldType, desc: "节点输出" }];
    for (const f of schema) {
      list.push({
        token: `{{node.${n.id}.${f.key}}}`,
        label: `${n.name} / ${f.key}`,
        group: "上游节点",
        desc: `${f.desc}${depSet.has(n.id) ? "" : "（非直接上游）"}`,
        valueType: f.type,
        nodeName: n.name,
        nodeKind: kind,
        fieldKey: f.key,
      });
    }
  }

  return list;
}
