import React, { useEffect, useState } from "react";
import { Bot, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

interface AgentRoleItem {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  readOnly: boolean;
  builtIn: boolean;
  source: "built-in" | "user" | "project";
}

export const AgentsSettingsSection: React.FC = () => {
  const [agents, setAgents] = useState<AgentRoleItem[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [prompt, setPrompt] = useState("");
  const [readOnly, setReadOnly] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    const res = await fetch("/api/agents");
    if (res.ok) {
      const data = (await res.json()) as { agents: AgentRoleItem[] };
      setAgents(data.agents || []);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleCreate = async () => {
    if (!name.trim() || !prompt.trim()) {
      toast.error("请填写 Agent 名称和系统提示词");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          description: desc.trim(),
          systemPrompt: prompt.trim(),
          readOnly,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { agents: AgentRoleItem[] };
        setAgents(data.agents || []);
        setCreating(false);
        setName("");
        setDesc("");
        setPrompt("");
        toast.success("已创建自定义 Agent");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (a: AgentRoleItem) => {
    const res = await fetch("/api/agents", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: a.id, scope: a.source === "project" ? "project" : "user" }),
    });
    if (res.ok) {
      const data = (await res.json()) as { agents: AgentRoleItem[] };
      setAgents(data.agents || []);
      toast.success("已删除 Agent");
    }
  };

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-zinc-900">Agents 子代理角色</h1>
          <p className="mt-1 text-[13px] text-zinc-500">
            管理主 Agent 通过 delegate_subagent 调度的内置与自定义角色（含独立 Verification 验货代理）
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreating((v) => !v)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>创建 Agent</span>
        </button>
      </div>

      {creating && (
        <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-zinc-600">角色名称 *</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="输入子代理名称"
                className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] outline-none focus:border-zinc-400"
              />
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-zinc-600">简短描述</label>
              <input
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder="审查鉴权与 SQL 注入隐患"
                className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] outline-none focus:border-zinc-400"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[12px] font-medium text-zinc-600">角色系统提示词 *</label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={3}
              placeholder="输入该子代理的职责、检查清单与输出格式要求..."
              className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[12.5px] outline-none focus:border-zinc-400"
            />
          </div>
          <div className="flex items-center justify-between">
            <label className="inline-flex items-center gap-2 text-[12.5px] text-zinc-600 cursor-pointer">
              <input
                type="checkbox"
                checked={readOnly}
                onChange={(e) => setReadOnly(e.target.checked)}
                className="rounded border-zinc-300"
              />
              <span>默认只读模式（仅允许检索与读取文件）</span>
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="rounded-lg px-3 py-1.5 text-[12px] text-zinc-500 hover:bg-zinc-200/60 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleCreate()}
                className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
              >
                保存角色
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-2.5">
        {agents.map((a) => (
          <div
            key={a.id}
            className="flex items-start justify-between gap-3 rounded-2xl border border-zinc-200 bg-[#FAFAFA] px-4 py-3.5"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Bot className="h-4 w-4 shrink-0 text-zinc-500" />
                <span className="font-mono text-[13.5px] font-semibold text-zinc-900">{a.name}</span>
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700">
                  已生效
                </span>
                <span className="rounded-md bg-zinc-200/70 px-1.5 py-0.5 text-[10.5px] text-zinc-600">
                  {a.readOnly ? "只读" : "可读写"}
                </span>
                <span className="text-[11px] text-zinc-400">
                  {a.builtIn ? "内置" : a.source === "project" ? "项目自定义" : "全局自定义"}
                </span>
              </div>
              <p className="text-[12.5px] leading-relaxed text-zinc-600">{a.description || a.systemPrompt}</p>
            </div>
            {!a.builtIn && (
              <button
                type="button"
                onClick={() => void handleDelete(a)}
                title="删除角色"
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
};
