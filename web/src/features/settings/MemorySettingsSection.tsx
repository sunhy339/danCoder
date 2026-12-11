import React, { useEffect, useState } from "react";
import { BookOpen, Pencil, Plus, RefreshCw, Save, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { isPlainEnter } from "../../lib/keyboard";
import { Dropdown } from "../../components/Dropdown";
import { MarkdownView } from "../../components/MarkdownView";
import { SettingsPageHeader } from "../../components/settings/SettingsPrimitives";

interface MemoryItem {
  id: string;
  scope: "project" | "global";
  name: string;
  filePath: string;
  sizeBytes: number;
  updatedAt: number;
  content: string;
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
