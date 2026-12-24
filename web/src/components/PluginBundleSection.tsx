import React, { useEffect, useState } from "react";
import { CheckCircle2, Download, Loader2, Package, Trash2, X } from "lucide-react";
import { isPlainEnter } from "../lib/keyboard";

interface BundleConfigField {
  key: string;
  label: string;
  description?: string;
  required?: boolean;
  secret?: boolean;
  default?: string;
}

interface InspectedManifest {
  name: string;
  version: string;
  description: string;
  author?: string;
  configSchema: BundleConfigField[];
  skills: Array<{ name: string }>;
  mcpServers: Array<{ name: string }>;
  hooks: Array<{ event: string }>;
  agents: Array<{ name: string }>;
}

interface InstalledBundle {
  slug: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  source: string;
  installedAt: number;
  ownedSkills: string[];
  ownedMcpNames: string[];
  ownedHooks: Array<{ event: string }>;
  ownedAgentIds: string[];
}

export const PluginBundleSection: React.FC<{
  workspaceRoot: string;
  onRefreshAll?: () => void;
}> = ({ workspaceRoot, onRefreshAll }) => {
  const [bundles, setBundles] = useState<InstalledBundle[]>([]);
  const [sourceInput, setSourceInput] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [removingSlug, setRemovingSlug] = useState<string | null>(null);
  const [confirmRemoveSlug, setConfirmRemoveSlug] = useState<string | null>(null);
  const [inspected, setInspected] = useState<InspectedManifest | null>(null);
  const [configValues, setConfigValues] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const loadBundles = async () => {
    try {
      const res = await fetch("/api/bundles");
      if (!res.ok) return;
      const data = (await res.json()) as { bundles?: InstalledBundle[] };
      setBundles(Array.isArray(data.bundles) ? data.bundles : []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadBundles();
  }, [workspaceRoot]);

  const handleInspect = async () => {
    const trimmed = sourceInput.trim();
    if (!trimmed || inspecting) return;
    setInspecting(true);
    setNotice(null);
    setInspected(null);
    try {
      const res = await fetch("/api/bundles/inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: trimmed }),
      });
      const data = (await res.json()) as { ok?: boolean; manifest?: InspectedManifest; error?: string };
      if (!res.ok || !data.ok || !data.manifest) {
        setNotice({ ok: false, text: data.error || "解析 plugin.json 失败" });
        return;
      }
      setInspected(data.manifest);
      const defaults: Record<string, string> = {};
      for (const f of data.manifest.configSchema ?? []) {
        defaults[f.key] = f.default ?? "";
      }
      setConfigValues(defaults);
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setInspecting(false);
    }
  };

  const handleInstall = async () => {
    if (!inspected || installing) return;
    setInstalling(true);
    setNotice(null);
    try {
      const res = await fetch("/api/bundles/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: sourceInput.trim(), configValues }),
      });
      const data = (await res.json()) as { ok?: boolean; bundles?: InstalledBundle[]; error?: string };
      if (!res.ok || !data.ok) {
        setNotice({ ok: false, text: data.error || "安装失败" });
        return;
      }
      if (Array.isArray(data.bundles)) setBundles(data.bundles);
      setNotice({
        ok: true,
        text: `已安装复合插件包「${inspected.name}」（Skill ${inspected.skills.length} · MCP ${inspected.mcpServers.length} · Hook ${inspected.hooks.length} · 子代理 ${inspected.agents.length}）。`,
      });
      setInspected(null);
      setSourceInput("");
      onRefreshAll?.();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setInstalling(false);
    }
  };

  const handleUninstall = async (slug: string) => {
    if (confirmRemoveSlug !== slug) {
      setConfirmRemoveSlug(slug);
      return;
    }
    setConfirmRemoveSlug(null);
    setRemovingSlug(slug);
    setNotice(null);
    try {
      const res = await fetch(`/api/bundles?slug=${encodeURIComponent(slug)}`, { method: "DELETE" });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string; bundles?: InstalledBundle[] };
      if (Array.isArray(data.bundles)) setBundles(data.bundles);
      setNotice({ ok: Boolean(data.ok), text: data.ok ? data.message || "已卸载" : data.error || "卸载失败" });
      if (data.ok) onRefreshAll?.();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setRemovingSlug(null);
    }
  };

  return (
    <div className="mb-5 rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4 space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Package className="h-4 w-4 text-[var(--dc-text-2)]" />
          <span className="text-[13.5px] font-semibold text-[var(--dc-text)]">复合插件包（plugin.json）</span>
          <span className="rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)]">
            Skill + MCP + Hook + SubAgent 一体化安装
          </span>
        </div>
        <span className="font-mono text-[11px] text-[var(--dc-subtle)]">{bundles.length} 已安装</span>
      </div>

      {/* GitHub URL / Local Path Installer */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={sourceInput}
          onChange={(e) => setSourceInput(e.target.value)}
          onKeyDown={(e) => {
            if (isPlainEnter(e)) {
              e.preventDefault();
              void handleInspect();
            }
          }}
          placeholder="输入 GitHub 仓库（owner/repo 或 URL）或本地含 plugin.json 的目录路径"
          className="flex-1 min-w-[240px] rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5 text-[12.5px] text-[var(--dc-text)] placeholder:text-[var(--dc-subtle)] outline-none focus:border-[var(--dc-text-2)] focus:bg-[var(--dc-surface)]"
        />
        <button
          type="button"
          disabled={!sourceInput.trim() || inspecting}
          onClick={() => void handleInspect()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--dc-accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-40 cursor-pointer"
        >
          {inspecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          <span>解析清单</span>
        </button>
      </div>

      {notice && (
        <div
          className={`rounded-xl px-3 py-2 text-[12px] ${
            notice.ok
              ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
              : "border border-rose-200 bg-rose-50 text-rose-700"
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Inspected Manifest Preview & Dynamic Config Form */}
      {inspected && (
        <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[13.5px] font-semibold text-[var(--dc-text)]">{inspected.name}</span>
                <span className="font-mono text-[11px] text-[var(--dc-muted)]">v{inspected.version}</span>
              </div>
              <div className="mt-0.5 text-[12px] text-[var(--dc-text-2)]">{inspected.description}</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[11px] text-[var(--dc-muted)]">
                <span className="rounded bg-[var(--dc-surface)] border border-[var(--dc-border)] px-1.5 py-0.5">Skills: {inspected.skills.length}</span>
                <span className="rounded bg-[var(--dc-surface)] border border-[var(--dc-border)] px-1.5 py-0.5">MCP: {inspected.mcpServers.length}</span>
                <span className="rounded bg-[var(--dc-surface)] border border-[var(--dc-border)] px-1.5 py-0.5">Hooks: {inspected.hooks.length}</span>
                <span className="rounded bg-[var(--dc-surface)] border border-[var(--dc-border)] px-1.5 py-0.5">Agents: {inspected.agents.length}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setInspected(null)}
              className="rounded-lg p-1 text-[var(--dc-subtle)] hover:bg-zinc-200/60 hover:text-[var(--dc-text)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {inspected.configSchema.length > 0 && (
            <div className="space-y-2 border-t border-[var(--dc-border)] pt-3">
              <div className="text-[11.5px] font-medium text-[var(--dc-text-2)]">插件参数配置</div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {inspected.configSchema.map((field) => (
                  <div key={field.key}>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-text-2)]">
                      {field.label} {field.required && <span className="text-rose-500">*</span>}
                    </label>
                    <input
                      type={field.secret ? "password" : "text"}
                      value={configValues[field.key] ?? ""}
                      onChange={(e) => setConfigValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      placeholder={field.description || field.default || field.key}
                      className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-text-2)]"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setInspected(null)}
              className="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={installing}
              onClick={() => void handleInstall()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--dc-accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              <span>确认一键安装</span>
            </button>
          </div>
        </div>
      )}

      {/* Installed Composite Bundles */}
      {bundles.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {bundles.map((b) => (
            <div key={b.slug} className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3.5 py-3 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-semibold text-[var(--dc-text)]">{b.name}</span>
                    <span className="font-mono text-[10.5px] text-[var(--dc-subtle)]">v{b.version}</span>
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-[var(--dc-muted)] line-clamp-2">{b.description}</div>
                </div>
                <button
                  type="button"
                  disabled={removingSlug === b.slug}
                  onClick={() => void handleUninstall(b.slug)}
                  onMouseLeave={() => {
                    if (confirmRemoveSlug === b.slug) setConfirmRemoveSlug(null);
                  }}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] cursor-pointer disabled:opacity-50 ${
                    confirmRemoveSlug === b.slug
                      ? "border-rose-300 bg-rose-50 font-medium text-rose-700"
                      : "border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-muted)] hover:border-rose-200 hover:text-rose-600"
                  }`}
                >
                  {removingSlug === b.slug ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                  <span>{confirmRemoveSlug === b.slug ? "确认卸载？" : "卸载"}</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] text-[var(--dc-muted)]">
                <span>Skill {b.ownedSkills.length}</span>
                <span>·</span>
                <span>MCP {b.ownedMcpNames.length}</span>
                <span>·</span>
                <span>Hook {b.ownedHooks.length}</span>
                <span>·</span>
                <span>Agent {b.ownedAgentIds.length}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
