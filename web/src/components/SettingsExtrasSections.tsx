import React, { useEffect, useState } from "react";
import { isPlainEnter } from "../lib/keyboard";
import {
  Activity,
  AlertTriangle,
  Bell,
  Bot,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  Globe,
  Keyboard,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Terminal as TerminalIcon,
  Trash2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { AppState } from "../types";
import { Dropdown } from "./Dropdown";
import { MarkdownView } from "./MarkdownView";
import {
  SettingsBlock,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "./settings/SettingsPrimitives";

interface MemoryItem {
  id: string;
  scope: "project" | "global";
  name: string;
  filePath: string;
  sizeBytes: number;
  updatedAt: number;
  content: string;
}

interface AgentRoleItem {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  readOnly: boolean;
  builtIn: boolean;
  source: "built-in" | "user" | "project";
}

interface UsageHistoryData {
  totalTokens: number;
  totalPromptTokens: number;
  totalCachedTokens: number;
  cacheHitRate: number;
  totalSessions: number;
  totalMessages: number;
  activeDays: number;
  streakDays: number;
  daily14: Array<{ date: string; label: string; totalTokens: number; cachedTokens: number; sessions: number }>;
}

function fmtCompactTokens(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)} 亿`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export const MemorySettingsSection: React.FC = () => {
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftContent, setDraftContent] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newScope, setNewScope] = useState<"project" | "global">("project");
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/memories");
      if (res.ok) {
        const data = (await res.json()) as { memories: MemoryItem[] };
        setItems(data.memories || []);
        if (!selectedId && data.memories.length > 0) {
          setSelectedId(data.memories[0].id);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const filtered = items.filter(
    (m) =>
      !query.trim() ||
      m.name.toLowerCase().includes(query.trim().toLowerCase()) ||
      m.content.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const selected = items.find((m) => m.id === selectedId) ?? filtered[0] ?? null;

  const handleSaveExisting = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const res = await fetch("/api/memories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: selected.scope, name: selected.name, content: draftContent }),
      });
      if (res.ok) {
        const data = (await res.json()) as { memories: MemoryItem[] };
        setItems(data.memories || []);
        setEditing(false);
        toast.success("记忆已保存");
      } else {
        toast.error("保存失败");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCreate = async () => {
    if (!newName.trim()) {
      toast.error("请输入记忆文件名");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/memories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope: newScope,
          name: newName.trim(),
          content: `# ${newName.trim().replace(/\.md$/i, "")}\n\n- 在此记录项目约定、偏好或踩坑经验。\n`,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { memories: MemoryItem[] };
        setItems(data.memories || []);
        const fname = newName.trim().endsWith(".md") ? newName.trim() : `${newName.trim()}.md`;
        setSelectedId(`${newScope}:${fname}`);
        setCreating(false);
        setNewName("");
        setEditing(true);
        setDraftContent(`# ${fname.replace(/\.md$/i, "")}\n\n- 在此记录项目约定、偏好或踩坑经验。\n`);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (m: MemoryItem) => {
    const res = await fetch("/api/memories", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: m.scope, name: m.name }),
    });
    if (res.ok) {
      const data = (await res.json()) as { memories: MemoryItem[] };
      setItems(data.memories || []);
      setSelectedId(data.memories?.[0]?.id ?? null);
      setEditing(false);
      toast.success("已删除记忆文件");
    }
  };

  return (
    <>
      <SettingsPageHeader
        title="项目记忆"
        description="查看和编辑 DanCoder 写入的项目/全局 Markdown 记忆文件（自动注入后续对话上下文）"
        action={
          <>
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>刷新</span>
            </button>
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建记忆</span>
            </button>
          </>
        }
      />

      {creating && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-4">
          <Dropdown
            value={newScope}
            onChange={(v) => setNewScope(v as "project" | "global")}
            maxWidthClass="max-w-[140px]"
            triggerClassName="w-auto rounded-lg border-zinc-200 bg-white px-2.5 py-1.5 text-[12.5px] text-zinc-800 font-normal"
            menuClassName="w-[150px]"
            options={[
              { value: "project", label: "当前项目" },
              { value: "global", label: "全局记忆" },
            ]}
          />
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (isPlainEnter(e)) void handleCreate();
            }}
            placeholder="输入文件名"
            className="min-w-[200px] flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12.5px] text-zinc-800 outline-none focus:border-zinc-400"
          />
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleCreate()}
            className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
          >
            创建
          </button>
        </div>
      )}

      <div className="grid min-h-[420px] grid-cols-1 overflow-hidden rounded-2xl border border-zinc-200 bg-white sm:grid-cols-12">
        {/* Left memory list */}
        <div className="border-b border-zinc-200 bg-[#FAFAFA] p-3 sm:col-span-4 sm:border-r sm:border-b-0">
          <div className="mb-2.5 flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 text-zinc-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索记忆文件..."
              className="w-full bg-transparent text-[12px] text-zinc-800 outline-none placeholder:text-zinc-400"
            />
          </div>
          <div className="space-y-1 max-h-[360px] overflow-y-auto">
            {filtered.length === 0 ? (
              <div className="py-10 text-center text-[12px] text-zinc-400">暂无记忆文件</div>
            ) : (
              filtered.map((m) => {
                const active = selected?.id === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(m.id);
                      setEditing(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition-colors cursor-pointer ${
                      active
                        ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                        : "text-zinc-600 hover:bg-zinc-200/45"
                    }`}
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                      <BookOpen className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      <span className="truncate font-mono text-[12px]">{m.name}</span>
                    </span>
                    <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500">
                      {m.scope === "global" ? "全局" : "项目"}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right preview/editor */}
        <div className="flex flex-col sm:col-span-8">
          {selected ? (
            <>
              <div className="flex items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3">
                <div className="min-w-0">
                  <div className="truncate font-mono text-[13px] font-semibold text-zinc-900">{selected.name}</div>
                  <div className="truncate font-mono text-[11px] text-zinc-400">{selected.filePath}</div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {editing ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setEditing(false)}
                        className="rounded-lg px-2.5 py-1 text-[12px] text-zinc-500 hover:bg-zinc-100 cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSaveExisting()}
                        className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                      >
                        <Save className="h-3.5 w-3.5" />
                        <span>保存</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setDraftContent(selected.content);
                          setEditing(true);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>编辑</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(selected)}
                        title="删除记忆"
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
              <div className="flex-1 overflow-y-auto p-4">
                {editing ? (
                  <textarea
                    value={draftContent}
                    onChange={(e) => setDraftContent(e.target.value)}
                    className="h-[340px] w-full resize-none rounded-xl border border-zinc-200 bg-[#FAFAFA] p-3 font-mono text-[12.5px] leading-relaxed text-zinc-800 outline-none focus:border-zinc-400 focus:bg-white"
                  />
                ) : (
                  <MarkdownView content={selected.content || "_（空白记忆文件）_"} />
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-[13px] text-zinc-400">
              选择左侧记忆文件预览，或点击右上角「新建记忆」
            </div>
          )}
        </div>
      </div>
    </>
  );
};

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

export const UsageHistorySection: React.FC<{ state: AppState }> = ({ state }) => {
  const [history, setHistory] = useState<UsageHistoryData | null>(null);

  useEffect(() => {
    fetch("/api/usage/history")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setHistory(d as UsageHistoryData);
      })
      .catch(() => {});
  }, []);

  const maxDayTokens = Math.max(1, ...(history?.daily14.map((d) => d.totalTokens) ?? [1]));

  return (
    <>
      <SettingsPageHeader
        title="Token 用量"
        description="汇总本机全部历史会话消耗、缓存命中率与当前会话上下文状态"
      />

      {/* All-time Hero Card */}
      <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-[12px] text-zinc-500">本机累计总 Token</div>
            <div className="mt-1 font-mono text-[32px] font-bold tracking-tight text-zinc-900">
              {history ? fmtCompactTokens(history.totalTokens) : "—"}
            </div>
          </div>
          <div className="flex flex-wrap gap-3 text-[12px]">
            <div className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2">
              <div className="text-[11px] text-zinc-400">连续活跃</div>
              <div className="font-mono text-[15px] font-semibold text-zinc-900">{history?.streakDays ?? 0} 天</div>
            </div>
            <div className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2">
              <div className="text-[11px] text-zinc-400">历史会话</div>
              <div className="font-mono text-[15px] font-semibold text-zinc-900">{history?.totalSessions ?? 0} 次</div>
            </div>
            <div className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2">
              <div className="text-[11px] text-zinc-400">历史缓存命中</div>
              <div className="font-mono text-[15px] font-semibold text-emerald-700">{history?.cacheHitRate ?? 0}%</div>
            </div>
          </div>
        </div>

        {/* 14-day Bar Chart */}
        {history && (
          <div>
            <div className="mb-2 flex items-center justify-between text-[11.5px] text-zinc-400">
              <span>近 14 天 Token 消耗趋势</span>
              <span>峰值 {fmtCompactTokens(maxDayTokens)}</span>
            </div>
            <div className="flex h-32 items-end gap-1.5 rounded-xl border border-zinc-200/80 bg-white px-3 pt-4 pb-2">
              {history.daily14.map((d) => {
                const pct = d.totalTokens > 0 ? Math.max(6, Math.round((d.totalTokens / maxDayTokens) * 100)) : 2;
                return (
                  <div
                    key={d.date}
                    className="group flex flex-1 flex-col items-center gap-1"
                    title={`${d.date}: ${d.totalTokens.toLocaleString()} tokens (${d.sessions} 会话)`}
                  >
                    <div className="flex h-20 w-full items-end justify-center">
                      <div
                        style={{ height: `${pct}%` }}
                        className={`w-full max-w-[20px] rounded-t-md transition-all ${
                          d.totalTokens > 0
                            ? "bg-zinc-800 group-hover:bg-blue-600"
                            : "bg-zinc-100"
                        }`}
                      />
                    </div>
                    <span className="font-mono text-[9.5px] text-zinc-400">{d.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Current Session Summary */}
      <div>
        <div className="mb-2.5 text-[13px] font-semibold text-zinc-800">当前会话实时统计</div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["当前会话 Tokens", state.usage.totalTokens.toLocaleString()],
            ["缓存命中率", `${state.cacheHitRate}%`],
            ["当前上下文", state.contextTokens.toLocaleString()],
            ["参考费用", `$${state.estimatedCostUsd.toFixed(4)}`],
          ].map(([label, val]) => (
            <div key={label} className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-4">
              <div className="text-[11.5px] text-zinc-400">{label}</div>
              <div className="mt-1 font-mono text-[17px] font-bold text-zinc-900">{val}</div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
};

export const UpdateCheckCard: React.FC = () => {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{
    ok?: boolean;
    hasUpdate?: boolean;
    latestVersion?: string;
    releaseUrl?: string;
    message?: string;
    error?: string;
  } | null>(null);

  const checkUpdate = async () => {
    setChecking(true);
    try {
      const res = await fetch("/api/app/check-update");
      const data = await res.json();
      setResult(data);
    } catch (err) {
      setResult({ ok: false, error: (err as Error).message });
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[13.5px] font-semibold text-zinc-900">应用更新与项目仓库</div>
          <div className="mt-0.5 text-[12px] text-zinc-500">检查 GitHub Releases 最新版本</div>
        </div>
        <div className="flex items-center gap-2">
          <a
            href="https://github.com/sunhy339/danCoder"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50"
          >
            <span>GitHub</span>
            <ExternalLink className="h-3 w-3" />
          </a>
          <button
            type="button"
            disabled={checking}
            onClick={() => void checkUpdate()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
          >
            {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            <span>检查更新</span>
          </button>
        </div>
      </div>

      {result && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-[12px] ${
            result.error
              ? "border-rose-200 bg-rose-50 text-rose-700"
              : result.hasUpdate
                ? "border-blue-200 bg-blue-50 text-blue-700"
                : "border-emerald-200 bg-emerald-50 text-emerald-700"
          }`}
        >
          {result.error ? (
            result.error
          ) : result.hasUpdate ? (
            <span>
              发现新版本 <strong>v{result.latestVersion}</strong> —{" "}
              <a href={result.releaseUrl} target="_blank" rel="noreferrer" className="underline">
                前往下载安装包 ↗
              </a>
            </span>
          ) : (
            result.message || `当前已是最新版本 v${result.latestVersion}`
          )}
        </div>
      )}
    </div>
  );
};

// ============================================================
// 5. Terminal Settings Card (Shell, Font Size, Font Family)
// ============================================================

const TERMINAL_FONT_OPTIONS = [
  { value: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace", label: "Cascadia Code / JetBrains Mono" },
  { value: "'JetBrains Mono', Consolas, monospace", label: "JetBrains Mono" },
  { value: "Consolas, 'Courier New', monospace", label: "Consolas (Windows 默认)" },
  { value: "'Fira Code', Consolas, monospace", label: "Fira Code" },
];

const TERMINAL_SIZE_OPTIONS = [11, 12, 12.5, 13, 14, 15, 16].map((n) => ({
  value: String(n),
  label: `${n} px`,
}));

export const TerminalSettingsCard: React.FC = () => {
  const [shell, setShell] = useState("auto");
  const [fontSize, setFontSize] = useState(12.5);
  const [fontFamily, setFontFamily] = useState(TERMINAL_FONT_OPTIONS[0].value);
  const [shells, setShells] = useState<Array<{ id: string; label: string; available: boolean }>>([
    { id: "auto", label: "自动选择 (PowerShell)", available: true },
    { id: "powershell", label: "Windows PowerShell", available: true },
    { id: "cmd", label: "命令提示符 (CMD)", available: true },
  ]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/terminal/config")
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          d: {
            config?: { shell?: string; fontSize?: number; fontFamily?: string };
            availableShells?: Array<{ id: string; label: string; available: boolean }>;
          } | null,
        ) => {
          if (d?.config) {
            if (d.config.shell) setShell(d.config.shell);
            if (typeof d.config.fontSize === "number") setFontSize(d.config.fontSize);
            if (d.config.fontFamily) setFontFamily(d.config.fontFamily);
          }
          if (Array.isArray(d?.availableShells) && d.availableShells.length > 0) {
            setShells(d.availableShells);
          }
        },
      )
      .catch(() => {});
  }, []);

  const updateConfig = async (patch: Partial<{ shell: string; fontSize: number; fontFamily: string }>) => {
    setSaving(true);
    try {
      const res = await fetch("/api/terminal/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        config?: { shell: string; fontSize: number; fontFamily: string };
      };
      if (res.ok && data.config) {
        setShell(data.config.shell);
        setFontSize(data.config.fontSize);
        setFontFamily(data.config.fontFamily);
        window.dispatchEvent(new CustomEvent("dc-terminal-config-changed", { detail: data.config }));
        toast.success(patch.shell ? "已更新默认 Shell（新开或重置终端后生效）" : "已更新终端外观");
      } else {
        toast.error("保存终端设置失败");
      }
    } catch {
      toast.error("无法连接后端服务");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection
      title="内置终端设置"
      description="字体大小与字体族实时应用于底部终端（Ctrl+`）；切换 Shell 后点击终端右上角「重置」生效"
      action={saving ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-muted)]" /> : undefined}
    >
      <SettingsGroup>
        <SettingsRow title="默认 Shell" description="新开内置终端时优先启动的命令行环境">
          <div className="w-52">
            <Dropdown
              value={shell}
              options={shells
                .filter((s) => s.available)
                .map((s) => ({ value: s.id, label: s.label }))}
              onChange={(v) => void updateConfig({ shell: v })}
              maxWidthClass="max-w-none"
            />
          </div>
        </SettingsRow>
        <SettingsRow title="字体大小" description="底部终端正文渲染字号">
          <div className="w-36">
            <Dropdown
              value={String(fontSize)}
              options={TERMINAL_SIZE_OPTIONS}
              onChange={(v) => void updateConfig({ fontSize: Number(v) })}
              maxWidthClass="max-w-none"
            />
          </div>
        </SettingsRow>
        <SettingsRow title="等宽字体" description="优先使用本机已安装的编程等宽字体">
          <div className="w-52">
            <Dropdown
              value={fontFamily}
              options={TERMINAL_FONT_OPTIONS}
              onChange={(v) => void updateConfig({ fontFamily: v })}
              maxWidthClass="max-w-none"
            />
          </div>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
};

// ============================================================
// 6. Doctor 1-Click Health Check & Safe UI Cache Reset Card
// ============================================================

interface DoctorCheckItem {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  detail: string;
}

export const DoctorDiagnosticsCard: React.FC = () => {
  const [running, setRunning] = useState(false);
  const [checks, setChecks] = useState<DoctorCheckItem[] | null>(null);

  const runDoctor = async () => {
    setRunning(true);
    try {
      const res = await fetch("/api/doctor");
      const data = (await res.json()) as { checks?: DoctorCheckItem[] };
      setChecks(data.checks ?? []);
    } catch (err) {
      toast.error(`健康检查失败: ${(err as Error).message}`);
    } finally {
      setRunning(false);
    }
  };

  const resetUiCache = () => {
    try {
      const keysToClear: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith("dc_") || k.startsWith("dancoder"))) {
          keysToClear.push(k);
        }
      }
      for (const k of keysToClear) localStorage.removeItem(k);
      toast.success("已清理界面布局缓存（模型、会话与记忆不受影响），正在刷新...");
      setTimeout(() => window.location.reload(), 600);
    } catch {
      toast.error("清理缓存失败");
    }
  };

  return (
    <SettingsSection
      title="环境健康检查 (Doctor)"
      description="一键排查 Node、Git、工作区权限、本地存储与当前模型接口连通性"
      action={
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={resetUiCache}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
            <span>重置界面缓存</span>
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void runDoctor()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--dc-accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
            <span>{running ? "诊断中..." : "运行健康检查"}</span>
          </button>
        </div>
      }
    >
      {checks && (
        <SettingsGroup>
          {checks.map((c) => (
            <div key={c.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-[12.5px]">
              <div className="flex items-center gap-2 shrink-0">
                {c.status === "pass" && <CheckCircle2 className="h-4 w-4 text-[var(--dc-ok-ink)] shrink-0" />}
                {c.status === "warn" && <AlertTriangle className="h-4 w-4 text-[var(--dc-wn-ink)] shrink-0" />}
                {c.status === "fail" && <XCircle className="h-4 w-4 text-[var(--dc-er-ink)] shrink-0" />}
                <span className="font-medium text-[var(--dc-text)] whitespace-nowrap">{c.label}</span>
              </div>
              <span className="min-w-0 truncate text-right font-mono text-[11.5px] text-[var(--dc-muted)]" title={c.detail}>
                {c.detail}
              </span>
            </div>
          ))}
        </SettingsGroup>
      )}
    </SettingsSection>
  );
};

// ============================================================
// 7. General Preferences Cards (Global Proxy, Input/Font, Notifications & Power)
// ============================================================

export interface GeneralPrefsConfig {
  globalProxyUrl: string;
  sendKey: "enter" | "ctrl-enter";
  chatFontSize: "compact" | "normal" | "comfortable";
  desktopNotify: boolean;
  soundNotify: boolean;
  defaultEditor: "vscode" | "cursor" | "windsurf" | "explorer";
  keepAwake: boolean;
  autoLaunch: boolean;
  tavilyApiKey: string;
  braveApiKey: string;
  searxngUrl: string;
}

export function playSoftNotificationTone(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
    setTimeout(() => void ctx.close().catch(() => {}), 400);
  } catch {
    // ignore audio autoplay restrictions
  }
}

export function applyGeneralPrefsToDom(cfg: Partial<GeneralPrefsConfig>): void {
  if (cfg.chatFontSize) {
    const px = cfg.chatFontSize === "compact" ? "13px" : cfg.chatFontSize === "comfortable" ? "15px" : "14px";
    document.documentElement.style.setProperty("--dc-chat-font-size", px);
  }
  if (cfg.sendKey) {
    try {
      localStorage.setItem("dc_send_key", cfg.sendKey);
    } catch {
      // ignore
    }
  }
  if (typeof cfg.desktopNotify === "boolean") {
    try {
      localStorage.setItem("dc_desktop_notify", cfg.desktopNotify ? "1" : "0");
    } catch {
      // ignore
    }
  }
  if (typeof cfg.soundNotify === "boolean") {
    try {
      localStorage.setItem("dc_sound_notify", cfg.soundNotify ? "1" : "0");
    } catch {
      // ignore
    }
  }
  if (cfg.defaultEditor) {
    try {
      localStorage.setItem("dc_default_editor", cfg.defaultEditor);
    } catch {
      // ignore
    }
  }
  if (typeof cfg.keepAwake === "boolean") {
    const desktopBridge = (
      window as unknown as {
        dancoderDesktop?: {
          setPreventSleep?: (v: boolean) => Promise<unknown>;
          setAutoLaunch?: (v: boolean) => Promise<unknown>;
        };
      }
    ).dancoderDesktop;
    void desktopBridge?.setPreventSleep?.(cfg.keepAwake)?.catch?.(() => {});
  }
  if (typeof cfg.autoLaunch === "boolean") {
    const desktopBridge = (
      window as unknown as {
        dancoderDesktop?: { setAutoLaunch?: (v: boolean) => Promise<unknown> };
      }
    ).dancoderDesktop;
    void desktopBridge?.setAutoLaunch?.(cfg.autoLaunch)?.catch?.(() => {});
  }
  window.dispatchEvent(new CustomEvent("dc-general-config-changed", { detail: cfg }));
}

export const GeneralPreferencesCard: React.FC = () => {
  const [cfg, setCfg] = useState<GeneralPrefsConfig>({
    globalProxyUrl: "",
    sendKey: "enter",
    chatFontSize: "normal",
    desktopNotify: true,
    soundNotify: false,
    defaultEditor: "vscode",
    keepAwake: false,
    autoLaunch: false,
    tavilyApiKey: "",
    braveApiKey: "",
    searxngUrl: "",
  });
  const [proxyDraft, setProxyDraft] = useState("");
  const [tavilyDraft, setTavilyDraft] = useState("");
  const [braveDraft, setBraveDraft] = useState("");
  const [searxngDraft, setSearxngDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [petEnabled, setPetEnabled] = useState(false);
  const [petSkinLabel, setPetSkinLabel] = useState("橘猫动态助手（5态）");

  useEffect(() => {
    fetch("/api/general/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: GeneralPrefsConfig | null) => {
        if (d) {
          setCfg(d);
          setProxyDraft(d.globalProxyUrl || "");
          setTavilyDraft(d.tavilyApiKey || "");
          setBraveDraft(d.braveApiKey || "");
          setSearxngDraft(d.searxngUrl || "");
          applyGeneralPrefsToDom(d);
        }
      })
      .catch(() => {});
    fetch("/api/pet/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { config?: { enabled?: boolean; skinType?: string; skinName?: string } } | null) => {
        if (d?.config) {
          setPetEnabled(Boolean(d.config.enabled));
          setPetSkinLabel(
            d.config.skinType === "custom"
              ? d.config.skinName || "自定义皮肤"
              : d.config.skinType === "sprite"
                ? "极简小精灵"
                : "橘猫动态助手（5态）",
          );
        }
      })
      .catch(() => {});
  }, []);

  const savePatch = async (patch: Partial<GeneralPrefsConfig>, msg?: string) => {
    setSaving(true);
    try {
      const res = await fetch("/api/general/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const next = (await res.json()) as GeneralPrefsConfig;
        setCfg(next);
        setProxyDraft(next.globalProxyUrl || "");
        applyGeneralPrefsToDom(next);
        if (msg) toast.success(msg);
      } else {
        toast.error("保存通用设置失败");
      }
    } catch {
      toast.error("无法连接后端服务");
    } finally {
      setSaving(false);
    }
  };

  const triggerTestNotification = async () => {
    if (cfg.soundNotify) playSoftNotificationTone();
    if (typeof Notification === "undefined") {
      toast.info("当前环境不支持系统桌面通知");
      return;
    }
    let perm = Notification.permission;
    if (perm === "default") {
      perm = await Notification.requestPermission();
    }
    if (perm === "granted") {
      new Notification("DanCoder 通知测试", { body: "任务完成或需要审批时将通过桌面通知提醒你。" });
      toast.success("已发送测试桌面通知");
    } else {
      toast.error("桌面通知权限未开启，请在系统设置中允许通知");
    }
  };

  return (
    <>
      <SettingsSection title="输入、显示与外部编辑器" description="定制对话发送方式、正文阅读字号与一键跳转的外部 IDE">
        <SettingsGroup>
          <SettingsRow title="发送消息快捷键" description="切换 Enter 直接发送或 Ctrl+Enter 发送">
            <div className="w-52">
              <Dropdown
                value={cfg.sendKey}
                options={[
                  { value: "enter", label: "Enter 发送", description: "Shift+Enter 换行" },
                  { value: "ctrl-enter", label: "Ctrl+Enter 发送", description: "Enter 直接换行，适合长提示词" },
                ]}
                onChange={(v) => void savePatch({ sendKey: v as "enter" | "ctrl-enter" }, "已更新发送快捷键")}
                maxWidthClass="max-w-none"
              />
            </div>
          </SettingsRow>
          <SettingsRow title="对话正文字号" description="实时调节聊天消息流与 Markdown 正文大小">
            <div className="w-40">
              <Dropdown
                value={cfg.chatFontSize}
                options={[
                  { value: "compact", label: "紧凑 (13 px)" },
                  { value: "normal", label: "标准 (14 px)" },
                  { value: "comfortable", label: "舒适 (15 px)" },
                ]}
                onChange={(v) =>
                  void savePatch({ chatFontSize: v as "compact" | "normal" | "comfortable" }, "已更新对话字号")
                }
                maxWidthClass="max-w-none"
              />
            </div>
          </SettingsRow>
          <SettingsRow title="默认外部编辑器" description="顶部栏「在编辑器中打开」按钮的默认首选目标">
            <div className="w-44">
              <Dropdown
                value={cfg.defaultEditor}
                options={[
                  { value: "vscode", label: "VS Code" },
                  { value: "cursor", label: "Cursor" },
                  { value: "windsurf", label: "Windsurf" },
                  { value: "explorer", label: "文件资源管理器" },
                ]}
                onChange={(v) =>
                  void savePatch(
                    { defaultEditor: v as "vscode" | "cursor" | "windsurf" | "explorer" },
                    "已更新默认外部编辑器",
                  )
                }
                maxWidthClass="max-w-none"
              />
            </div>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="全局网络代理"
        description="所有「跟随全局」的模型服务商、GitHub 更新检查及 IM 通道将优先使用此代理；可在「模型配置」里为单个国内模型单独设为「直连」"
      >
        <SettingsGroup>
          <SettingsRow title="代理地址" description="留空则自动跟随系统环境变量 HTTP_PROXY / HTTPS_PROXY" layout="stack">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                value={proxyDraft}
                onChange={(e) => setProxyDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (isPlainEnter(e)) void savePatch({ globalProxyUrl: proxyDraft.trim() }, "已保存全局代理地址");
                }}
                placeholder="输入代理地址"
                className="min-w-0 flex-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-border-strong)]"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => void savePatch({ globalProxyUrl: proxyDraft.trim() }, "已保存全局代理地址")}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[var(--dc-accent)] px-4 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>应用</span>
              </button>
            </div>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="桌面宠物（独立极速悬浮助手）"
        description="开启后常驻桌面角落，支持 Alt+Space 极速快模型问答、剪贴板/拖放文件秒处理、番茄钟与快捷备忘；关闭主窗口后桌宠仍可独立留驻桌面"
      >
        <SettingsGroup>
          <SettingsSwitchRow
            title="启用桌面宠物悬浮窗"
            description="关闭主窗口时自动最小化至系统托盘，桌宠继续在桌面运行（托盘右键可彻底退出）"
            checked={petEnabled}
            onChange={async (next) => {
              setPetEnabled(next);
              if (window.dancoderDesktop?.setPetEnabled) {
                await window.dancoderDesktop.setPetEnabled(next);
                toast.success(next ? "桌面宠物已启动（按 Alt+Space 随时呼出）" : "已关闭桌面宠物");
              } else {
                await fetch("/api/pet/config", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ enabled: next }),
                });
                toast.info("已保存配置；请在桌面客户端中启用透明悬浮桌宠");
              }
            }}
          />
          <SettingsRow
            title="桌宠外观皮肤"
            description={`当前：${petSkinLabel}（支持透明 PNG / 动态 GIF / WebP / SVG）`}
          >
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (!window.dancoderDesktop?.pickPetSkin) {
                    toast.info("请在桌面端选择本地皮肤图片");
                    return;
                  }
                  const picked = await window.dancoderDesktop.pickPetSkin();
                  if (picked) {
                    setPetSkinLabel(picked.name);
                    toast.success(`已切换桌宠皮肤：${picked.name}`);
                  }
                }}
                className="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-text)] hover:bg-[var(--dc-hover)] cursor-pointer whitespace-nowrap"
              >
                选择皮肤图片
              </button>
              {petSkinLabel !== "橘猫动态助手（5态）" && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await fetch("/api/pet/config", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ skinType: "orange-cat" }),
                    });
                    if (res.ok) {
                      setPetSkinLabel("橘猫动态助手（5态）");
                      toast.success("已切换为橘猫动态助手（5态）");
                    }
                  }}
                  className="rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer whitespace-nowrap"
                >
                  恢复橘猫动态
                </button>
              )}
            </div>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="桌面通知与电源管理"
        description="控制后台任务提醒、提示音、防休眠与开机自启动"
        action={
          <button
            type="button"
            onClick={() => void triggerTestNotification()}
            className="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer whitespace-nowrap"
          >
            测试通知
          </button>
        }
      >
        <SettingsGroup>
          <SettingsSwitchRow
            title="任务完成 / 等待审批时发送桌面通知"
            description="窗口切到后台时，通过系统通知提醒你及时查看结果或放行审批"
            checked={cfg.desktopNotify}
            onChange={(next) => void savePatch({ desktopNotify: next })}
          />
          <SettingsSwitchRow
            title="完成后播放轻提示音"
            description="长任务结束或弹出确认卡片时播放简短柔和提示音"
            checked={cfg.soundNotify}
            onChange={(next) => {
              if (next) playSoftNotificationTone();
              void savePatch({ soundNotify: next });
            }}
          />
          <SettingsSwitchRow
            title="阻止系统自动休眠（Keep Awake）"
            description="适合挂机跑长任务或通过手机 / IM 远程操控电脑时保持在线"
            checked={cfg.keepAwake}
            onChange={(next) => void savePatch({ keepAwake: next })}
          />
          <SettingsSwitchRow
            title="开机自动启动 DanCoder"
            description="登录系统后自动启动，方便开机自动恢复手机远程隧道、IM 机器人与定时任务"
            checked={cfg.autoLaunch}
            onChange={(next) =>
              void savePatch({ autoLaunch: next }, next ? "已开启开机自启" : "已关闭开机自启")
            }
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="联网搜索 (WebSearch)"
        description="留空时默认使用内置免费网页搜索；配置 Tavily 或 Brave 后搜索质量与稳定性会显著提升"
        action={
          <button
            type="button"
            disabled={saving}
            onClick={() =>
              void savePatch(
                {
                  tavilyApiKey: tavilyDraft.trim(),
                  braveApiKey: braveDraft.trim(),
                  searxngUrl: searxngDraft.trim(),
                },
                "已保存联网搜索配置并立即生效",
              )
            }
            className="rounded-lg bg-[var(--dc-accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            保存搜索配置
          </button>
        }
      >
        <SettingsGroup>
          <SettingsBlock>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">Tavily API Key</label>
                <input
                  type="password"
                  value={tavilyDraft}
                  onChange={(e) => setTavilyDraft(e.target.value)}
                  placeholder="tvly-..."
                  className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-border-strong)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">Brave Search API Key</label>
                <input
                  type="password"
                  value={braveDraft}
                  onChange={(e) => setBraveDraft(e.target.value)}
                  placeholder="BSA..."
                  className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-border-strong)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">自建 SearXNG 地址（可选）</label>
                <input
                  value={searxngDraft}
                  onChange={(e) => setSearxngDraft(e.target.value)}
                  placeholder="https://searx.example.com"
                  className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-border-strong)]"
                />
              </div>
            </div>
          </SettingsBlock>
        </SettingsGroup>
      </SettingsSection>
    </>
  );
};
