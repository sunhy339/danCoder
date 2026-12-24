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

import {
  COLOR_STYLES,
  EFFORT_LABELS,
  READONLY_TOOLS,
  type AgentColorId,
  type AgentEffortPref,
  type AgentRoleItem,
} from "./settings/agentRoleMeta";
import { AgentRoleEditModal } from "./settings/AgentRoleEditModal";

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
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>返回列表</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openOverrideModal(selectedAgent)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer whitespace-nowrap"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>调整模型</span>
            </button>
            {selectedAgent.builtIn ? (
              <span className="inline-flex items-center gap-1 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5 text-[12px] text-[var(--dc-muted)]">
                <Lock className="h-3.5 w-3.5" /> 只读
              </span>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => openEditModal(selectedAgent)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer whitespace-nowrap"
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
            <h1 className="text-[22px] font-bold tracking-tight text-[var(--dc-text)]">{selectedAgent.name}</h1>
          </div>
          <div className="flex items-center gap-1.5 text-[11.5px]">
            <span className="rounded-md bg-[var(--dc-surface-2)] px-2 py-0.5 font-medium text-[var(--dc-text-2)]">
              {selectedAgent.source === "built-in" ? "内置" : selectedAgent.source === "project" ? "项目" : "用户"}
            </span>
            <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">已生效</span>
          </div>
          <p className="text-[13.5px] leading-relaxed text-[var(--dc-text-2)]">{selectedAgent.description}</p>
        </div>

        {/* Agent Profile Card */}
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-[var(--dc-text)]">Agent 档案</div>
          <div className="divide-y divide-[var(--dc-border)] rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-2xs">
            <div className="flex items-center justify-between px-4 py-3.5 text-[13px]">
              <span className="font-medium text-[var(--dc-text)]">配置模型</span>
              <span className="font-mono text-[12.5px] text-[var(--dc-muted)]">
                {selectedAgent.model === "inherit" ? "继承主 Agent" : selectedAgent.model}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-3.5 text-[13px]">
              <div>
                <div className="font-medium text-[var(--dc-text)]">配置的思考强度</div>
                <div className="text-[11.5px] text-[var(--dc-subtle)]">如果所选模型不支持，运行时可能降低或忽略此配置。</div>
              </div>
              <span className="text-[12.5px] text-[var(--dc-muted)]">
                {EFFORT_LABELS[selectedAgent.reasoningEffort || "inherit"]}
              </span>
            </div>
            <div className="px-4 py-3.5 space-y-2">
              <div className="flex items-center justify-between text-[13px]">
                <span className="font-medium text-[var(--dc-text)]">工具权限</span>
                <span className="text-[12px] text-[var(--dc-muted)]">
                  {isAllTools ? "全部工具" : `${selectedAgent.tools.length} 个工具`}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(isAllTools ? ["*"] : selectedAgent.tools).map((t) => (
                  <span
                    key={t}
                    className="rounded-md border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--dc-text-2)]"
                  >
                    {t}
                  </span>
                ))}
              </div>
              {selectedAgent.disallowedTools && selectedAgent.disallowedTools.length > 0 && (
                <div className="pt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11.5px] text-[var(--dc-subtle)]">禁止工具:</span>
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
            <div className="text-[13px] font-semibold text-[var(--dc-text)]">系统提示词</div>
            <div className="text-[12px] text-[var(--dc-subtle)]">阅读当前 system prompt，并确认这个 Agent 的职责范围。</div>
          </div>
          <div className="overflow-hidden rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-2xs">
            <div className="border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-4 py-2 font-mono text-[11.5px] text-[var(--dc-subtle)]">
              {selectedAgent.source}
            </div>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words px-5 py-4 text-[13px] leading-relaxed text-[var(--dc-text)] font-sans">
              {selectedAgent.systemPrompt}
            </pre>
          </div>
        </div>

        {/* Adjust Model Dialog */}
        <Dialog open={overrideModalOpen} onOpenChange={setOverrideModalOpen}>
          <DialogContent className="max-w-md p-0 overflow-hidden">
            <div className="border-b border-[var(--dc-border)] px-5 py-4">
              <DialogTitle className="text-[16px] font-semibold text-[var(--dc-text)]">
                调整模型 · {selectedAgent.name}
              </DialogTitle>
            </div>
            <div className="space-y-4 px-5 py-4">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--dc-text-2)]">运行模型</label>
                <Dropdown
                  value={overrideModel}
                  options={modelOptions}
                  onChange={setOverrideModel}
                  searchable
                  maxWidthClass="max-w-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--dc-text-2)]">思考强度</label>
                <Dropdown
                  value={overrideEffort}
                  options={effortOptions}
                  onChange={(v) => setOverrideEffort(v as AgentEffortPref)}
                  maxWidthClass="max-w-none"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-5 py-3">
              <button
                type="button"
                onClick={() => setOverrideModalOpen(false)}
                className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-1.5 text-[13px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveOverride()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--dc-accent)] px-4 py-1.5 text-[13px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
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
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[var(--dc-accent)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 cursor-pointer whitespace-nowrap"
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
            className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-3.5 shadow-2xs"
          >
            <div className="text-[12px] text-[var(--dc-muted)]">{stat.label}</div>
            <div className="mt-1 text-[24px] font-bold tracking-tight text-[var(--dc-text)]">{stat.value}</div>
          </div>
        ))}
      </div>

      {/* Grouped Agent Lists */}
      {loading ? (
        <div className="flex items-center justify-center py-12 text-[13px] text-[var(--dc-subtle)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 加载中...
        </div>
      ) : (
        <div className="space-y-5">
          {groups.map((grp) => (
            <div key={grp.key} className="space-y-2">
              <div className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--dc-muted)]">
                <Box className="h-3.5 w-3.5" />
                <span>{grp.label}</span>
                <span className="font-mono text-[var(--dc-subtle)]">{grp.items.length}</span>
              </div>

              <div className="divide-y divide-[var(--dc-border)] overflow-hidden rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-2xs">
                {grp.items.map((a) => {
                  const cs = COLOR_STYLES[a.color || "default"] ?? COLOR_STYLES.default;
                  const isAllTools = !a.tools || a.tools.includes("*");
                  return (
                    <button
                      key={`${a.source}:${a.id}`}
                      type="button"
                      onClick={() => setSelectedId(a.id)}
                      className="flex w-full items-start gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-[var(--dc-surface-2)] cursor-pointer"
                    >
                      <div
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${cs.iconBg} ${cs.iconText}`}
                      >
                        <Bot className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-[var(--dc-text)]">{a.name}</span>
                          <span className="rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-text-2)]">
                            {a.model || "inherit"}
                          </span>
                          <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                            已生效
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--dc-muted)]">
                          {a.description || "自定义专业子代理角色"}
                        </p>
                        <div className="mt-1.5 flex items-center gap-2.5 text-[11.5px] text-[var(--dc-subtle)]">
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


      <AgentRoleEditModal
        modalOpen={modalOpen}
        setModalOpen={setModalOpen}
        editingAgent={editingAgent}
        scope={scope}
        setScope={setScope}
        name={name}
        setName={setName}
        description={description}
        setDescription={setDescription}
        systemPrompt={systemPrompt}
        setSystemPrompt={setSystemPrompt}
        model={model}
        setModel={setModel}
        effort={effort}
        setEffort={setEffort}
        toolMode={toolMode}
        setToolMode={setToolMode}
        customTools={customTools}
        setCustomTools={setCustomTools}
        color={color}
        setColor={setColor}
        modelOptions={modelOptions}
        effortOptions={effortOptions}
        colorOptions={colorOptions}
        saving={saving}
        saveAgent={saveAgent}
      />
    </>
  );
};
