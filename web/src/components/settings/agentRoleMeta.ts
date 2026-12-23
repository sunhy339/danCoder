export type AgentColorId = "default" | "blue" | "emerald" | "purple" | "amber" | "rose";
export type AgentEffortPref = "inherit" | "none" | "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentRoleItem {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  readOnly: boolean;
  builtIn: boolean;
  source: "built-in" | "user" | "project";
  model: string;
  reasoningEffort: AgentEffortPref;
  tools: string[];
  disallowedTools?: string[];
  color: AgentColorId;
  enabled: boolean;
}

export const COLOR_STYLES: Record<AgentColorId, { iconBg: string; iconText: string; dot: string; label: string }> = {
  default: { iconBg: "bg-zinc-100", iconText: "text-zinc-600", dot: "bg-zinc-500", label: "默认" },
  blue: { iconBg: "bg-blue-50", iconText: "text-blue-600", dot: "bg-blue-500", label: "蓝色" },
  emerald: { iconBg: "bg-emerald-50", iconText: "text-emerald-600", dot: "bg-emerald-500", label: "绿色" },
  purple: { iconBg: "bg-purple-50", iconText: "text-purple-600", dot: "bg-purple-500", label: "紫色" },
  amber: { iconBg: "bg-amber-50", iconText: "text-amber-600", dot: "bg-amber-500", label: "琥珀色" },
  rose: { iconBg: "bg-rose-50", iconText: "text-rose-600", dot: "bg-rose-500", label: "红色" },
};

export const EFFORT_LABELS: Record<AgentEffortPref, string> = {
  inherit: "继承主 Agent",
  none: "关闭",
  low: "低 (Low)",
  medium: "中 (Medium)",
  high: "高 (High)",
  xhigh: "超高 (xhigh)",
  max: "极限 (max)",
};

export const READONLY_TOOLS = ["read_file", "glob", "grep", "list_dir"];
export const ALL_BUILTIN_TOOL_NAMES = [
  "read_file",
  "write_file",
  "edit_file",
  "delete_file",
  "list_dir",
  "glob",
  "grep",
  "run_shell",
];

