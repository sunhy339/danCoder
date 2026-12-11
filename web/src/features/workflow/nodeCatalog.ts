import type React from "react";
import {
  Bot,
  Flag,
  GitBranch,
  GitMerge,
  Globe,
  Image as ImageIcon,
  Layers,
  PlayCircle,
  Repeat,
  SearchCheck,
  ShieldCheck,
  Terminal,
  Wrench,
} from "lucide-react";
import type { NodePermissionMode, WorkflowNodeKind } from "../../lib/workflowPresets";
import type { AcpWorkflowNode } from "./types";

export const NODE_WIDTH = 268;
export const NODE_HEIGHT = 128;

export const IMAGE_SIZE_PRESETS: Array<{ value: string; label: string }> = [
  { value: "1024x1024", label: "1024x1024（方图 1:1）" },
  { value: "2048x2048", label: "2048x2048（高清方图 1:1）" },
  { value: "1536x1024", label: "1536x1024（横版 3:2）" },
  { value: "1024x1536", label: "1024x1536（竖版 2:3）" },
  { value: "1792x1024", label: "1792x1024（宽屏 16:9）" },
  { value: "1024x1792", label: "1024x1792（竖屏 9:16）" },
  { value: "1920x1080", label: "1920x1080（全高清 16:9）" },
  { value: "1080x1920", label: "1080x1920（手机海报 9:16）" },
  { value: "1280x960", label: "1280x960（标准横图 4:3）" },
  { value: "960x1280", label: "960x1280（标准竖图 3:4）" },
  { value: "512x512", label: "512x512（小图标 1:1）" },
];

export const IMAGE_SIZE_PRESET_SET = new Set(IMAGE_SIZE_PRESETS.map((p) => p.value));

export const NODE_CONTRACT_GUIDE: Record<
  WorkflowNodeKind,
  { what: string; input: string; output: string }
> = {
  start: {
    what: "整条工作流的入口：收集本次「任务目标」和下方自定义表单参数。",
    input: "右侧「试运行」面板填参数，或在聊天窗口发送 /wf 命令传入。",
    output: "自动转为 {{goal}} 与 {{input.键名}}，供下游所有节点直接引用。",
  },
  agent: {
    what: "调用指定 AI 引擎（DanCoder / Claude / Codex / Gemini）阅读或修改代码并生成结果。",
    input: "通过指令里的变量胶囊接收 {{goal}}、入参字段与上游节点产出。",
    output: "本节点生成的回复/结论文本，自动作为下游的 {{prev_output}}。",
  },
  loop: {
    what: "循环修复：AI 改完代码后自动跑验收命令，报错则把日志喂回 AI 继续修，直到通过或达上限。",
    input: "任务目标 + 上游方案；每轮失败后自动附带上一轮报错日志。",
    output: "最终通过（PASS）或达上限（FAIL）的总结与验收命令输出。",
  },
  condition: {
    what: "按规则检查上游文本（包含/正则/非空等），决定走「通过」还是「未通过」分支。",
    input: "自动读取直接上游节点的输出文本（若上游设了“失败继续”，也会收到报错文本）。",
    output: "原样透传上游文本，仅激活命中的那条分支，未命中分支自动跳过。",
  },
  shell: {
    what: "在工作区终端直接执行测试、构建、Git 等确定性命令（不消耗模型 Token）。",
    input: "命令中可引用 {{goal}} 或上游变量；在「高级设置」可指定子目录。",
    output: "命令退出码 + 标准输出/错误日志（退出码非 0 视为失败）。",
  },
  tool: {
    what: "直接调用已连接的 MCP 工具或内置工具，执行确定性外部操作。",
    input: "参数表单中支持用变量引用任务目标和上游产出。",
    output: "工具返回的原始文本/JSON 结果，流向下一节点。",
  },
  review: {
    what: "并行启动安全边界、逻辑架构、测试性能 3 视角审查当前代码变更。",
    input: "直接读取工作区 Git diff（可指定对比基线或仅暂存区）。",
    output: "去重后的结构化 Markdown 缺陷报告。",
  },
  iteration: {
    what: "将上游列表（按行/逗号/JSON数组）拆分成多条，并发让 AI 逐条处理并汇总。",
    input: "自动拆分直接上游输出，每条作为 {{iter.item}} 传入指令。",
    output: "全部条目的处理结果按序号拼接后流向下游。",
  },
  image_gen: {
    what: "调用模型配置中启用的生图接口生成图片并自动保存到工作区。",
    input: "画面提示词（可直接引用上游 AI 润色后的提示词）+ 尺寸与保存路径。",
    output: "产出 image_path 与 markdown 图片语法，下游节点可直接引用展示或写入代码。",
  },
  http: {
    what: "发送 HTTP / Webhook 请求（如推送飞书/钉钉/企业微信通知或调用外部 API），零 LLM 消耗。",
    input: "请求 URL、方法、可选 JSON Headers 与 Body 模板（支持引用上游节点变量）。",
    output: "产出 status_code 与 body，供下游判断或记录。",
  },
  approval: {
    what: "人工确认门控：运行到此节点自动暂停，弹出上游产物由你决定放行或驳回。",
    input: "展示直接上游节点的产出预览，供人工把关。",
    output: "通过后附带你的批注继续向下流转；驳回则中止后续节点。",
  },
  merge: {
    what: "合并结果：等待多条并行上游分支全部完成后，将结果合并成一份数据。",
    input: "接收所有连入本节点的并行上游分支产出。",
    output: "按“分节拼接 / 首个成功 / JSON”策略合并后的文本。",
  },
  end: {
    what: "流水线终点：整理最终交付报告，并可选择自动保存到工作区文件。",
    input: "可编排多个上游结果，留空则直接透传上游汇总内容。",
    output: "展示在「试运行」与「结果」报告页，并可一键复制到剪贴板或发回对话。",
  },
};

export function getHarnessBadgeStyle(agentId: string): { bg: string; text: string; dot: string; minimap: string } {
  const id = agentId.toLowerCase();
  if (id === "claude-code")
    return { bg: "bg-amber-50 border-amber-200", text: "text-amber-800", dot: "bg-amber-500", minimap: "#f59e0b" };
  if (id === "codex")
    return { bg: "bg-emerald-50 border-emerald-200", text: "text-emerald-800", dot: "bg-emerald-500", minimap: "#10b981" };
  if (id === "gemini")
    return { bg: "bg-indigo-50 border-indigo-200", text: "text-indigo-800", dot: "bg-indigo-500", minimap: "#6366f1" };
  if (id === "antigravity")
    return { bg: "bg-cyan-50 border-cyan-200", text: "text-cyan-800", dot: "bg-cyan-500", minimap: "#06b6d4" };
  if (id === "dancoder")
    return { bg: "bg-zinc-100 border-zinc-200", text: "text-zinc-800", dot: "bg-zinc-700", minimap: "#52525b" };
  return { bg: "bg-purple-50 border-purple-200", text: "text-purple-800", dot: "bg-purple-500", minimap: "#a855f7" };
}

export function getKindMeta(kind: WorkflowNodeKind): {
  label: string;
  headerBg: string;
  iconBg: string;
  minimap: string;
  Icon: React.FC<{ className?: string }>;
} {
  switch (kind) {
    case "start":
      return {
        label: "开始输入",
        headerBg: "bg-emerald-50/75 border-b border-emerald-100",
        iconBg: "bg-emerald-600 text-white",
        minimap: "#10b981",
        Icon: PlayCircle,
      };
    case "loop":
      return {
        label: "循环修复",
        headerBg: "bg-violet-50/75 border-b border-violet-100",
        iconBg: "bg-violet-600 text-white",
        minimap: "#7c3aed",
        Icon: Repeat,
      };
    case "shell":
      return {
        label: "执行命令",
        headerBg: "bg-slate-50 border-b border-slate-100",
        iconBg: "bg-slate-800 text-white",
        minimap: "#334155",
        Icon: Terminal,
      };
    case "approval":
      return {
        label: "人工确认",
        headerBg: "bg-amber-50/70 border-b border-amber-100",
        iconBg: "bg-amber-500 text-white",
        minimap: "#f59e0b",
        Icon: ShieldCheck,
      };
    case "condition":
      return {
        label: "条件判断",
        headerBg: "bg-cyan-50/70 border-b border-cyan-100",
        iconBg: "bg-cyan-600 text-white",
        minimap: "#0891b2",
        Icon: GitBranch,
      };
    case "merge":
      return {
        label: "合并结果",
        headerBg: "bg-teal-50/70 border-b border-teal-100",
        iconBg: "bg-teal-600 text-white",
        minimap: "#0d9488",
        Icon: GitMerge,
      };
    case "end":
      return {
        label: "结束输出",
        headerBg: "bg-rose-50/60 border-b border-rose-100",
        iconBg: "bg-rose-600 text-white",
        minimap: "#e11d48",
        Icon: Flag,
      };
    case "tool":
      return {
        label: "调用工具",
        headerBg: "bg-sky-50/75 border-b border-sky-100",
        iconBg: "bg-sky-600 text-white",
        minimap: "#0284c7",
        Icon: Wrench,
      };
    case "review":
      return {
        label: "代码审查",
        headerBg: "bg-orange-50/75 border-b border-orange-100",
        iconBg: "bg-orange-600 text-white",
        minimap: "#ea580c",
        Icon: SearchCheck,
      };
    case "iteration":
      return {
        label: "批量处理",
        headerBg: "bg-fuchsia-50/70 border-b border-fuchsia-100",
        iconBg: "bg-fuchsia-600 text-white",
        minimap: "#c026d3",
        Icon: Layers,
      };
    case "image_gen":
      return {
        label: "生成图片",
        headerBg: "bg-pink-50/75 border-b border-pink-100",
        iconBg: "bg-pink-600 text-white",
        minimap: "#db2777",
        Icon: ImageIcon,
      };
    case "http":
      return {
        label: "发送请求",
        headerBg: "bg-sky-50/75 border-b border-sky-100",
        iconBg: "bg-sky-600 text-white",
        minimap: "#0284c7",
        Icon: Globe,
      };
    default:
      return {
        label: "AI 处理",
        headerBg: "bg-indigo-50/50 border-b border-indigo-100/70",
        iconBg: "bg-indigo-600 text-white",
        minimap: "#6366f1",
        Icon: Bot,
      };
  }
}

export const PERMISSION_LABEL: Record<NodePermissionMode, string> = {
  chat: "纯推理",
  readonly: "只读",
  "workspace-write": "可写",
  auto: "自动",
};

export type NodeMenuItem = {
  kind: WorkflowNodeKind;
  label: string;
  desc: string;
  Icon: React.FC<{ className?: string }>;
};

export const CORE_NODE_MENU: NodeMenuItem[] = [
  { kind: "agent", label: "AI 处理", desc: "写方案、写代码或分析内容", Icon: Bot },
  { kind: "image_gen", label: "生成图片", desc: "按提示词生图并传给下游", Icon: ImageIcon },
  { kind: "condition", label: "条件判断", desc: "按结果分流通过 / 未通过", Icon: GitBranch },
  { kind: "start", label: "开始输入", desc: "设置启动时的输入表单", Icon: PlayCircle },
  { kind: "end", label: "结束输出", desc: "汇总最终结果或保存文件", Icon: Flag },
];

export const ADVANCED_NODE_MENU: NodeMenuItem[] = [
  { kind: "loop", label: "循环修复", desc: "写代码→跑测试→报错自动修", Icon: Repeat },
  { kind: "shell", label: "执行命令", desc: "跑构建、测试或 Git 命令", Icon: Terminal },
  { kind: "tool", label: "调用工具", desc: "调用 MCP 或内置工具", Icon: Wrench },
  { kind: "http", label: "发送请求", desc: "调外部接口或发群通知", Icon: Globe },
  { kind: "iteration", label: "批量处理", desc: "拆分列表并发逐条处理", Icon: Layers },
  { kind: "merge", label: "合并结果", desc: "等待多条分支完成后汇总", Icon: GitMerge },
  { kind: "review", label: "代码审查", desc: "自动多视角检查代码改动", Icon: SearchCheck },
  { kind: "approval", label: "人工确认", desc: "暂停等待你确认后再继续", Icon: ShieldCheck },
];

export const NODE_KIND_MENU: NodeMenuItem[] = [...CORE_NODE_MENU, ...ADVANCED_NODE_MENU];

export function getNodePreviewText(node: AcpWorkflowNode): string {
  const kind: WorkflowNodeKind = node.kind ?? "agent";
  if (kind === "start") {
    const count = node.inputSchema?.length ?? 0;
    return count > 0
      ? `启动表单（${count} 个字段：${node.inputSchema!.map((f) => f.label || f.key).join(" / ")}）`
      : "流水线起点（接收本次任务目标）";
  }
  if (kind === "shell") return node.shellCommand || node.promptTemplate || "";
  if (kind === "loop") {
    const maxN = node.loopMaxIterations ?? 3;
    return `最多 ${maxN} 轮 · 验收：${node.loopVerifyCommand || node.loopStopPattern || "单轮完成"}`;
  }
  if (kind === "approval") return node.approvalPrompt || "暂停并等待人工确认通过后继续";
  if (kind === "condition") {
    if (node.conditionMode === "non_empty") return "上游输出非空 → 通过 / 否则未通过";
    const modeLabel =
      node.conditionMode === "not_contains"
        ? "不包含"
        : node.conditionMode === "regex"
          ? "正则匹配"
          : node.conditionMode === "equals"
            ? "等于"
            : "包含";
    return node.conditionPattern ? `上游 ${modeLabel} "${node.conditionPattern}"` : "默认放行（请设置条件）";
  }
  if (kind === "merge") {
    const s =
      node.mergeStrategy === "first_success"
        ? "取首个成功分支"
        : node.mergeStrategy === "json"
          ? "合并为 JSON 对象"
          : "按顺序拼接全部并行分支";
    return `合并策略：${s}`;
  }
  if (kind === "end") {
    return node.outputFilePath ? `交付汇总并写入：${node.outputFilePath}` : "汇总上游产出作为最终结果";
  }
  if (kind === "tool") {
    return node.toolName ? `调用工具：${node.toolName}` : "请选择要调用的 MCP 或内置工具";
  }
  if (kind === "review") {
    return node.reviewStaged
      ? "审查暂存区变更 (git diff --staged)"
      : node.reviewRef
        ? `审查指定范围：${node.reviewRef}`
        : "多视角审查当前工作区全部改动";
  }
  if (kind === "iteration") {
    const mode = node.iterationSplit === "json_array" ? "JSON数组" : node.iterationSplit === "comma" ? "逗号分隔" : "按行拆分";
    return `${mode} · 并发 ${node.iterationConcurrency ?? 3} · 上限 ${node.iterationMaxItems ?? 10} 项`;
  }
  if (kind === "image_gen") {
    const sz = node.imageSize || "1024x1024";
    return `尺寸 ${sz}${node.imageOutputPath ? ` · 保存至 ${node.imageOutputPath}` : " · 自动保存到 assets/"}`;
  }
  if (kind === "http") {
    return `${node.httpMethod || "POST"} ${node.httpUrl || "(未填 URL)"}`;
  }
  return node.promptTemplate.replace(/\s+/g, " ").trim();
}
