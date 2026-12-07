import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Bot,
  Box,
  Folder,
  Loader2,
  Lock,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  User,
} from "lucide-react";
import { toast } from "sonner";
import { Dropdown } from "./Dropdown";
import { SettingsPageHeader } from "./settings/SettingsPrimitives";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";

type AgentColorId = "default" | "blue" | "emerald" | "purple" | "amber" | "rose";
type AgentEffortPref = "inherit" | "none" | "low" | "medium" | "high" | "xhigh" | "max";

interface AgentRoleItem {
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

const COLOR_STYLES: Record<AgentColorId, { iconBg: string; iconText: string; dot: string; label: string }> = {
  default: { iconBg: "bg-zinc-100", iconText: "text-zinc-600", dot: "bg-zinc-500", label: "默认" },
  blue: { iconBg: "bg-blue-50", iconText: "text-blue-600", dot: "bg-blue-500", label: "蓝色" },
  emerald: { iconBg: "bg-emerald-50", iconText: "text-emerald-600", dot: "bg-emerald-500", label: "绿色" },
  purple: { iconBg: "bg-purple-50", iconText: "text-purple-600", dot: "bg-purple-500", label: "紫色" },
  amber: { iconBg: "bg-amber-50", iconText: "text-amber-600", dot: "bg-amber-500", label: "琥珀色" },
  rose: { iconBg: "bg-rose-50", iconText: "text-rose-600", dot: "bg-rose-500", label: "红色" },
};

const EFFORT_LABELS: Record<AgentEffortPref, string> = {
  inherit: "继承主 Agent",
  none: "关闭",
  low: "低 (Low)",
  medium: "中 (Medium)",
  high: "高 (High)",
  xhigh: "超高 (xhigh)",
  max: "极限 (max)",
};

const READONLY_TOOLS = ["read_file", "glob", "grep", "list_dir"];
const ALL_BUILTIN_TOOL_NAMES = [
  "read_file",
  "write_file",
  "edit_file",
  "delete_file",
  "list_dir",
  "glob",
  "grep",
  "run_shell",
];

export const AgentsSettingsSection: React.FC<{ models?: string[] }> = ({ models = [] }) => {
  const [agents, setAgents] = useState<AgentRoleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentRoleItem | null>(null);
  const [scope, setScope] = useState<"user" | "project">("user");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [model, setModel] = useState("inherit");
  const [effort, setEffort] = useState<AgentEffortPref>("inherit");
  const [toolMode, setToolMode] = useState<"all" | "readonly" | "custom">("all");
  const [customTools, setCustomTools] = useState<string[]>(READONLY_TOOLS);
  const [color, setColor] = useState<AgentColorId>("default");
  const [saving, setSaving] = useState(false);

  // Quick model override modal (works for built-in & custom)
  const [overrideModalOpen, setOverrideModalOpen] = useState(false);
  const [overrideModel, setOverrideModel] = useState("inherit");
  const [overrideEffort, setOverrideEffort] = useState<AgentEffortPref>("inherit");

  const loadAgents = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/agents");
      if (res.ok) {
        const d = (await res.json()) as { agents?: AgentRoleItem[] };
        setAgents(d.agents ?? []);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAgents();
  }, []);

  const selectedAgent = useMemo(
    () => (selectedId ? agents.find((a) => a.id === selectedId) ?? null : null),
    [agents, selectedId],
  );

  const modelOptions = useMemo(() => {
    const uniq = Array.from(new Set(models.filter(Boolean)));
    return [
      { value: "inherit", label: "继承主 Agent", description: "跟随当前会话默认模型" },
      ...uniq.map((m) => ({ value: m, label: m })),
    ];
  }, [models]);

  const effortOptions = [
    { value: "inherit", label: "继承主 Agent" },
    { value: "none", label: "关闭" },
    { value: "low", label: "低 (Low)" },
    { value: "medium", label: "中 (Medium)" },
    { value: "high", label: "高 (High)" },
    { value: "xhigh", label: "超高 (xhigh)" },
    { value: "max", label: "极限 (max)" },
  ];

  const colorOptions = (Object.keys(COLOR_STYLES) as AgentColorId[]).map((c) => ({
    value: c,
    label: COLOR_STYLES[c].label,
    dotClass: COLOR_STYLES[c].dot,
  }));

  const openCreateModal = () => {
    setEditingAgent(null);
    setScope("user");
    setName("");
    setDescription("");
    setSystemPrompt("");
    setModel("inherit");
    setEffort("inherit");
    setToolMode("all");
    setCustomTools(READONLY_TOOLS);
    setColor("default");
    setModalOpen(true);
  };

  const openEditModal = (a: AgentRoleItem) => {
    setEditingAgent(a);
    setScope(a.source === "project" ? "project" : "user");
    setName(a.name);
    setDescription(a.description);
    setSystemPrompt(a.systemPrompt);
    setModel(a.model || "inherit");
    setEffort(a.reasoningEffort || "inherit");
    if (!a.tools || a.tools.includes("*")) {
      setToolMode("all");
      setCustomTools(READONLY_TOOLS);
    } else if (a.readOnly && a.tools.every((t) => READONLY_TOOLS.includes(t))) {
      setToolMode("readonly");
      setCustomTools(a.tools);
    } else {
      setToolMode("custom");
      setCustomTools(a.tools);
    }
    setColor(a.color || "default");
    setModalOpen(true);
  };

  const openOverrideModal = (a: AgentRoleItem) => {
    setOverrideModel(a.model || "inherit");
    setOverrideEffort(a.reasoningEffort || "inherit");
    setOverrideModalOpen(true);
  };

  const saveAgent = async () => {
    if (!name.trim() || !systemPrompt.trim()) {
      toast.error("请填写 Agent 名称和系统提示词");
      return;
    }
    setSaving(true);
    try {
      const tools =
        toolMode === "all"
          ? ["*"]
          : toolMode === "readonly"
            ? READONLY_TOOLS
            : customTools.length > 0
              ? customTools
              : READONLY_TOOLS;
      const readOnly = toolMode === "readonly" || tools.every((t) => READONLY_TOOLS.includes(t));
      const res = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingAgent?.id,
          name: name.trim(),
          description: description.trim(),
          systemPrompt: systemPrompt.trim(),
          scope,
          readOnly,
          model,
          reasoningEffort: effort,
          tools,
          color,
        }),
      });
      const d = (await res.json()) as { ok?: boolean; agents?: AgentRoleItem[]; error?: string };
      if (res.ok && d.agents) {
        setAgents(d.agents);
        setModalOpen(false);
        toast.success(editingAgent ? `已更新 Agent「${name.trim()}」` : `已创建 Agent「${name.trim()}」`);
      } else {
        toast.error(d.error || "保存失败");
      }
    } catch (err) {
      toast.error(`保存失败: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const saveOverride = async () => {
    if (!selectedAgent) return;
    setSaving(true);
    try {
      const endpoint = selectedAgent.builtIn ? "/api/agents/override" : "/api/agents";
      const payload = selectedAgent.builtIn
        ? { id: selectedAgent.id, model: overrideModel, reasoningEffort: overrideEffort }
        : {
            ...selectedAgent,
            scope: selectedAgent.source === "project" ? "project" : "user",
            model: overrideModel,
            reasoningEffort: overrideEffort,
          };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = (await res.json()) as { agents?: AgentRoleItem[]; error?: string };
      if (res.ok && d.agents) {
        setAgents(d.agents);
        setOverrideModalOpen(false);
        toast.success(`已更新「${selectedAgent.name}」的模型与思考强度`);
      } else {
        toast.error(d.error || "更新失败");
      }
    } finally {
      setSaving(false);
    }
  };

  const deleteAgent = async (a: AgentRoleItem) => {
    if (a.builtIn) return;
    try {
      const res = await fetch("/api/agents", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: a.id, scope: a.source }),
      });
      const d = (await res.json()) as { agents?: AgentRoleItem[] };
      if (res.ok && d.agents) {
        setAgents(d.agents);
        setSelectedId(null);
        toast.success(`已删除 Agent「${a.name}」`);
      }
    } catch {
      toast.error("删除失败");
    }
  };

  const groups = useMemo(() => {
    const builtIn = agents.filter((a) => a.source === "built-in");
    const user = agents.filter((a) => a.source === "user");
    const project = agents.filter((a) => a.source === "project");
    return [
      { key: "built-in", label: "内置", items: builtIn },
      { key: "user", label: "用户", items: user },
      { key: "project", label: "项目", items: project },
    ].filter((g) => g.items.length > 0);
  }, [agents]);

  const activeCount = agents.filter((a) => a.enabled !== false).length;

  // ============================================================
  // Detail View
  // ============================================================
  if (selectedAgent) {
    const cs = COLOR_STYLES[selectedAgent.color || "default"] ?? COLOR_STYLES.default;
    const isAllTools = !selectedAgent.tools || selectedAgent.tools.includes("*");
    return (
      <>
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>返回列表</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openOverrideModal(selectedAgent)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer whitespace-nowrap"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>调整模型</span>
            </button>
            {selectedAgent.builtIn ? (
              <span className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-[12px] text-zinc-500">
                <Lock className="h-3.5 w-3.5" /> 只读
              </span>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => openEditModal(selectedAgent)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer whitespace-nowrap"
                >
                  <Pencil className="h-3.5 w-3.5" /> 编辑
                </button>
                <button
                  type="button"
                  onClick={() => void deleteAgent(selectedAgent)}
                  className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12.5px] font-medium text-rose-600 hover:bg-rose-100 cursor-pointer whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" /> 删除
                </button>
              </>
            )}
          </div>
        </div>

        {/* Title Header */}
        <div className="space-y-2">
          <div className="flex items-center gap-2.5">
            <span className={`h-2.5 w-2.5 rounded-full ${cs.dot}`} />
            <h1 className="text-[22px] font-bold tracking-tight text-zinc-900">{selectedAgent.name}</h1>
          </div>
          <div className="flex items-center gap-1.5 text-[11.5px]">
            <span className="rounded-md bg-zinc-100 px-2 py-0.5 font-medium text-zinc-600">
              {selectedAgent.source === "built-in" ? "内置" : selectedAgent.source === "project" ? "项目" : "用户"}
            </span>
            <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">已生效</span>
          </div>
          <p className="text-[13.5px] leading-relaxed text-zinc-600">{selectedAgent.description}</p>
        </div>

        {/* Agent Profile Card */}
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-zinc-900">Agent 档案</div>
          <div className="divide-y divide-zinc-100 rounded-2xl border border-zinc-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between px-4 py-3.5 text-[13px]">
              <span className="font-medium text-zinc-800">配置模型</span>
              <span className="font-mono text-[12.5px] text-zinc-500">
                {selectedAgent.model === "inherit" ? "继承主 Agent" : selectedAgent.model}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-3.5 text-[13px]">
              <div>
                <div className="font-medium text-zinc-800">配置的思考强度</div>
                <div className="text-[11.5px] text-zinc-400">如果所选模型不支持，运行时可能降低或忽略此配置。</div>
              </div>
              <span className="text-[12.5px] text-zinc-500">
                {EFFORT_LABELS[selectedAgent.reasoningEffort || "inherit"]}
              </span>
            </div>
            <div className="px-4 py-3.5 space-y-2">
              <div className="flex items-center justify-between text-[13px]">
                <span className="font-medium text-zinc-800">工具权限</span>
                <span className="text-[12px] text-zinc-500">
                  {isAllTools ? "全部工具" : `${selectedAgent.tools.length} 个工具`}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(isAllTools ? ["*"] : selectedAgent.tools).map((t) => (
                  <span
                    key={t}
                    className="rounded-md border border-zinc-200 bg-[#FAFAFA] px-2 py-0.5 font-mono text-[11.5px] text-zinc-700"
                  >
                    {t}
                  </span>
                ))}
              </div>
              {selectedAgent.disallowedTools && selectedAgent.disallowedTools.length > 0 && (
                <div className="pt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11.5px] text-zinc-400">禁止工具:</span>
                  {selectedAgent.disallowedTools.map((t) => (
                    <span
                      key={t}
                      className="rounded-md border border-rose-200/80 bg-rose-50/70 px-2 py-0.5 font-mono text-[11.5px] text-rose-700"
                    >
                      {t}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* System Prompt Card */}
        <div className="space-y-2">
          <div>
            <div className="text-[13px] font-semibold text-zinc-900">系统提示词</div>
            <div className="text-[12px] text-zinc-400">阅读当前 system prompt，并确认这个 Agent 的职责范围。</div>
          </div>
          <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xs">
            <div className="border-b border-zinc-100 bg-[#FAFAFA] px-4 py-2 font-mono text-[11.5px] text-zinc-400">
              {selectedAgent.source}
            </div>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words px-5 py-4 text-[13px] leading-relaxed text-zinc-800 font-sans">
              {selectedAgent.systemPrompt}
            </pre>
          </div>
        </div>

        {/* Adjust Model Dialog */}
        <Dialog open={overrideModalOpen} onOpenChange={setOverrideModalOpen}>
          <DialogContent className="max-w-md p-0 overflow-hidden">
            <div className="border-b border-zinc-100 px-5 py-4">
              <DialogTitle className="text-[16px] font-semibold text-zinc-900">
                调整模型 · {selectedAgent.name}
              </DialogTitle>
            </div>
            <div className="space-y-4 px-5 py-4">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">运行模型</label>
                <Dropdown
                  value={overrideModel}
                  options={modelOptions}
                  onChange={setOverrideModel}
                  searchable
                  maxWidthClass="max-w-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">思考强度</label>
                <Dropdown
                  value={overrideEffort}
                  options={effortOptions}
                  onChange={(v) => setOverrideEffort(v as AgentEffortPref)}
                  maxWidthClass="max-w-none"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-zinc-100 bg-[#FAFAFA] px-5 py-3">
              <button
                type="button"
                onClick={() => setOverrideModalOpen(false)}
                className="rounded-xl border border-zinc-200 bg-white px-4 py-1.5 text-[13px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveOverride()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-1.5 text-[13px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>保存</span>
              </button>
            </div>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  // ============================================================
  // List View
  // ============================================================
  return (
    <>
      <SettingsPageHeader
        title="Agents"
        description="浏览与定制 DanCoder 可用的专业子代理角色，包括内置、用户和项目来源；开启「智能体团队」后自动协同调度。"
        action={
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 py-2 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>创建 Agent</span>
          </button>
        }
      />

      {/* 3 Summary Stat Cards */}
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Agent 总数", value: agents.length },
          { label: "生效中", value: activeCount },
          { label: "来源类型", value: groups.length },
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-2xl border border-zinc-200/90 bg-white px-4 py-3.5 shadow-2xs"
          >
            <div className="text-[12px] text-zinc-500">{stat.label}</div>
            <div className="mt-1 text-[24px] font-bold tracking-tight text-zinc-900">{stat.value}</div>
          </div>
        ))}
      </div>

      {/* Grouped Agent Lists */}
      {loading ? (
        <div className="flex items-center justify-center py-12 text-[13px] text-zinc-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 加载中...
        </div>
      ) : (
        <div className="space-y-5">
          {groups.map((grp) => (
            <div key={grp.key} className="space-y-2">
              <div className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-zinc-500">
                <Box className="h-3.5 w-3.5" />
                <span>{grp.label}</span>
                <span className="font-mono text-zinc-400">{grp.items.length}</span>
              </div>

              <div className="divide-y divide-zinc-100 overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-2xs">
                {grp.items.map((a) => {
                  const cs = COLOR_STYLES[a.color || "default"] ?? COLOR_STYLES.default;
                  const isAllTools = !a.tools || a.tools.includes("*");
                  return (
                    <button
                      key={`${a.source}:${a.id}`}
                      type="button"
                      onClick={() => setSelectedId(a.id)}
                      className="flex w-full items-start gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-[#FAFAFA] cursor-pointer"
                    >
                      <div
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${cs.iconBg} ${cs.iconText}`}
                      >
                        <Bot className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-zinc-900">{a.name}</span>
                          <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-600">
                            {a.model || "inherit"}
                          </span>
                          <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                            已生效
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-500">
                          {a.description || "自定义专业子代理角色"}
                        </p>
                        <div className="mt-1.5 flex items-center gap-2.5 text-[11.5px] text-zinc-400">
                          <span>{isAllTools ? "未限制工具" : `${a.tools.length} 个工具`}</span>
                          <span className="font-mono">{a.source}</span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Agent Modal */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-xl p-0 overflow-hidden">
          <div className="border-b border-zinc-100 px-6 py-4">
            <DialogTitle className="text-[17px] font-semibold text-zinc-900">
              {editingAgent ? `编辑 Agent · ${editingAgent.name}` : "创建 Agent"}
            </DialogTitle>
          </div>

          <div className="max-h-[75vh] overflow-y-auto px-6 py-4 space-y-4">
            {/* Scope Selector */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">
                配置范围 <span className="text-rose-500">*</span>
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                {[
                  { id: "user" as const, label: "用户", icon: <User className="h-4 w-4" /> },
                  { id: "project" as const, label: "项目", icon: <Folder className="h-4 w-4" /> },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setScope(opt.id)}
                    className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] font-medium transition-all cursor-pointer ${
                      scope === opt.id
                        ? "border-blue-500 bg-blue-50/50 text-zinc-900 ring-1 ring-blue-500/20"
                        : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                    }`}
                  >
                    <span className={scope === opt.id ? "text-blue-600" : "text-zinc-400"}>{opt.icon}</span>
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Name */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">
                名称 <span className="text-rose-500">*</span>
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="code-reviewer"
                className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[13px] text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>

            {/* Description */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">
                描述 <span className="text-rose-500">*</span>
              </label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="说明主 Agent 应在什么场景下委派给它。"
                className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[13px] text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>

            {/* System Prompt */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">
                系统提示词 <span className="text-rose-500">*</span>
              </label>
              <textarea
                rows={5}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder="定义这个 Agent 的职责、边界和预期输出。"
                className="w-full resize-y rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[13px] leading-relaxed text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>

            {/* Model + Reasoning Effort */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">模型</label>
                <Dropdown
                  value={model}
                  options={modelOptions}
                  onChange={setModel}
                  searchable
                  maxWidthClass="max-w-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">思考强度</label>
                <Dropdown
                  value={effort}
                  options={effortOptions}
                  onChange={(v) => setEffort(v as AgentEffortPref)}
                  maxWidthClass="max-w-none"
                />
              </div>
            </div>

            {/* Tools */}
            <div className="space-y-2">
              <label className="block text-[12.5px] font-medium text-zinc-700">工具</label>
              <Dropdown
                value={toolMode}
                options={[
                  { value: "all", label: "全部工具", description: "不限制工具，该 Agent 可使用全部内置工具" },
                  { value: "readonly", label: "仅只读探索工具", description: "仅允许 read_file / glob / grep / list_dir" },
                  { value: "custom", label: "自定义工具白名单", description: "手动勾选允许使用的工具" },
                ]}
                onChange={(v) => setToolMode(v as "all" | "readonly" | "custom")}
                maxWidthClass="max-w-none"
              />
              {toolMode === "custom" && (
                <div className="flex flex-wrap gap-1.5 rounded-xl border border-zinc-200 bg-[#FAFAFA] p-2.5">
                  {ALL_BUILTIN_TOOL_NAMES.map((t) => {
                    const checked = customTools.includes(t);
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() =>
                          setCustomTools((prev) =>
                            prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t],
                          )
                        }
                        className={`rounded-lg border px-2 py-1 font-mono text-[11.5px] transition-colors cursor-pointer ${
                          checked
                            ? "border-zinc-900 bg-zinc-900 text-white"
                            : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                        }`}
                      >
                        {t}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Color */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">颜色</label>
              <Dropdown
                value={color}
                options={colorOptions}
                onChange={(v) => setColor(v as AgentColorId)}
                maxWidthClass="max-w-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-zinc-100 bg-[#FAFAFA] px-6 py-3.5">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-xl border border-zinc-200 bg-white px-4 py-1.5 text-[13px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving || !name.trim() || !systemPrompt.trim()}
              onClick={() => void saveAgent()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-1.5 text-[13px] font-medium text-white hover:bg-zinc-800 disabled:opacity-45 cursor-pointer"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>保存</span>
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};
