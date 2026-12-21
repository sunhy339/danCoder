import React, { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  Cpu,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  Terminal,
  X,
} from "lucide-react";
import type { AppState } from "../../types";
import { Dropdown } from "../../components/Dropdown";
import { BypassPermissionModal } from "../../components/ui/ConfirmModal";
import { updateCachedRuntimePrefs } from "../chat/useRuntimeModels";
import { PERMISSION_MODE_OPTIONS } from "./GeneralSecurityAndAdvanced";

type LocalRuntimeId = "antigravity" | "codex" | "gemini";

interface LocalRuntimeStatus {
  id: LocalRuntimeId;
  name: string;
  binary: string;
  description: string;
  installed: boolean;
  loggedIn: boolean;
  version?: string;
  accountHint?: string;
  models: string[];
  modelGroups?: Array<{ id: string; name: string }>;
  installHint: string;
}

interface LocalRuntimePrefs {
  showEngineSwitcherInChat: boolean;
  activeChatEngine: "dancoder" | LocalRuntimeId;
  bridgeMcpToRuntimes: boolean;
}

export const LocalRuntimesSection: React.FC<{
  state?: AppState;
  onQuickCommand?: (cmd: string) => void;
}> = ({ state, onQuickCommand }) => {
  const [runtimes, setRuntimes] = useState<LocalRuntimeStatus[]>([]);
  const [prefs, setPrefs] = useState<LocalRuntimePrefs>({
    showEngineSwitcherInChat: true,
    activeChatEngine: "dancoder",
    bridgeMcpToRuntimes: true,
  });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [showMoreRuntimes, setShowMoreRuntimes] = useState(false);
  const [confirmBypassOpen, setConfirmBypassOpen] = useState(false);

  const loadRuntimes = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const res = await fetch(forceRefresh ? "/api/runtimes/refresh" : "/api/runtimes", {
        method: forceRefresh ? "POST" : "GET",
      });
      const data = await res.json();
      if (data.ok) {
        if (Array.isArray(data.runtimes)) setRuntimes(data.runtimes);
        if (data.prefs) {
          setPrefs(data.prefs);
          updateCachedRuntimePrefs(data.prefs);
        }
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRuntimes(false);
  }, [loadRuntimes]);

  const handleLogin = async (runtimeId: LocalRuntimeId) => {
    setBusyId(`login:${runtimeId}`);
    setNotice(null);
    try {
      const res = await fetch("/api/runtimes/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runtimeId }),
      });
      const data = await res.json();
      setNotice({ kind: data.ok ? "ok" : "err", text: data.message || (data.ok ? "已启动登录" : "启动失败") });
    } catch (err) {
      setNotice({ kind: "err", text: (err as Error).message || "启动失败" });
    } finally {
      setBusyId(null);
    }
  };

  const handleLogout = async (runtimeId: LocalRuntimeId) => {
    setBusyId(`logout:${runtimeId}`);
    setNotice(null);
    try {
      const res = await fetch("/api/runtimes/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runtimeId }),
      });
      const data = await res.json();
      if (Array.isArray(data.runtimes)) setRuntimes(data.runtimes);
      setNotice({ kind: data.ok ? "ok" : "err", text: data.message || "操作完成" });
    } catch (err) {
      setNotice({ kind: "err", text: (err as Error).message || "退出失败" });
    } finally {
      setBusyId(null);
    }
  };

  const updatePref = async (patch: Partial<LocalRuntimePrefs>) => {
    const optimistic = { ...prefs, ...patch };
    setPrefs(optimistic);
    updateCachedRuntimePrefs(optimistic);
    try {
      const res = await fetch("/api/runtimes/prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (data.ok && data.prefs) {
        setPrefs(data.prefs);
        updateCachedRuntimePrefs(data.prefs);
      }
    } catch {
      // keep optimistic
    }
  };

  const installedRuntimes = runtimes.filter((r) => r.installed);
  const uninstalledRuntimes = runtimes.filter((r) => !r.installed);

  const renderRuntimeCard = (rt: LocalRuntimeStatus, showInlinePrefs: boolean) => {
    const ready = rt.installed && rt.loggedIn;
    const modelCount = rt.modelGroups?.length || rt.models.length;
    return (
      <div key={rt.id} className="overflow-hidden rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] divide-y divide-[var(--dc-border-subtle)]">
        <div className="p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[14.5px] font-semibold text-[var(--dc-text)]">
                  <Terminal className="h-4 w-4 text-[var(--dc-muted)]" />
                  {rt.name}
                </span>
                {ready ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--dc-ok-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--dc-ok-ink)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> 已就绪
                  </span>
                ) : rt.installed ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--dc-wn-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--dc-wn-ink)]">
                    未登录
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--dc-surface-2)] px-2 py-0.5 text-[11px] font-medium text-[var(--dc-muted)]">
                    未安装
                  </span>
                )}
                {rt.version && (
                  <span className="rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-text-2)]">
                    {rt.version}
                  </span>
                )}
                {rt.accountHint && ready && (
                  <span className="rounded-md bg-[var(--dc-brand-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--dc-brand-ink)]">
                    {rt.accountHint}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[12px] text-[var(--dc-muted)]">{rt.description}</p>
              <div className="mt-1.5 text-[12px] text-[var(--dc-text-2)]">
                {ready ? (
                  <span>已连接 · 可用 {modelCount} 个模型。</span>
                ) : !rt.installed ? (
                  <code className="rounded bg-[var(--dc-surface-2)] px-2 py-0.5 font-mono text-[11px] text-[var(--dc-muted)]">
                    {rt.installHint}
                  </code>
                ) : (
                  <span>检测到本机已安装 `{rt.binary}`，点击右侧「一键登录」完成授权即可复用。</span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {rt.installed && !rt.loggedIn && (
                <button
                  onClick={() => void handleLogin(rt.id)}
                  disabled={busyId === `login:${rt.id}`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--dc-accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 cursor-pointer disabled:opacity-50"
                >
                  {busyId === `login:${rt.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogIn className="h-3.5 w-3.5" />}
                  一键登录
                </button>
              )}
              {ready && (
                <button
                  onClick={() => void handleLogout(rt.id)}
                  disabled={busyId === `logout:${rt.id}`}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--dc-muted)] hover:bg-[var(--dc-er-soft)] hover:text-[var(--dc-er-ink)] cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  退出登录
                </button>
              )}
              <button
                onClick={() => void loadRuntimes(true)}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                刷新状态
              </button>
            </div>
          </div>
        </div>

        {showInlinePrefs && (
          <>
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <div>
                <div className="text-[13px] font-medium text-[var(--dc-text)]">在新建会话中显示 {rt.name}</div>
                <div className="mt-0.5 text-[12px] text-[var(--dc-muted)]">
                  在新建会话输入栏下方显示 DanCoder / {rt.name} 双引擎切换器。
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={prefs.showEngineSwitcherInChat}
                onClick={() => void updatePref({ showEngineSwitcherInChat: !prefs.showEngineSwitcherInChat })}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  prefs.showEngineSwitcherInChat ? "bg-[var(--dc-brand)]" : "bg-[var(--dc-border-strong)]"
                }`}
              >
                <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${prefs.showEngineSwitcherInChat ? "translate-x-4.5" : "translate-x-0.5"}`} />
              </button>
            </div>

            {state && onQuickCommand && (
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[var(--dc-text)]">新建会话默认权限</div>
                  <div className="mt-0.5 text-[12px] text-[var(--dc-muted)]">
                    与「常规 → 默认会话权限」通用同步，同时作用于新建的 DanCoder 与 {rt.name} 会话。
                  </div>
                </div>
                <div className="w-40 shrink-0">
                  <Dropdown
                    value={state.permissionMode}
                    options={PERMISSION_MODE_OPTIONS}
                    onChange={(v) => {
                      if (v === "bypass" && state.permissionMode !== "bypass") {
                        setConfirmBypassOpen(true);
                        return;
                      }
                      onQuickCommand(`/config set mode ${v}`);
                    }}
                    maxWidthClass="max-w-none"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="flex items-start gap-2">
                <Cpu className="mt-0.5 h-4 w-4 shrink-0 text-[var(--dc-muted)]" />
                <div>
                  <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--dc-text)]">
                    本地 MCP 能力桥接
                    <span className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${prefs.bridgeMcpToRuntimes ? "bg-[var(--dc-ok-soft)] text-[var(--dc-ok-ink)]" : "bg-[var(--dc-surface-2)] text-[var(--dc-muted)]"}`}>
                      {prefs.bridgeMcpToRuntimes ? "已开启" : "已关闭"}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[12px] text-[var(--dc-muted)]">
                    通过本地 MCP 向外部 ACP 会话共享已启用的工具能力。
                  </div>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={prefs.bridgeMcpToRuntimes}
                onClick={() => void updatePref({ bridgeMcpToRuntimes: !prefs.bridgeMcpToRuntimes })}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  prefs.bridgeMcpToRuntimes ? "bg-[var(--dc-brand)]" : "bg-[var(--dc-border-strong)]"
                }`}
              >
                <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${prefs.bridgeMcpToRuntimes ? "translate-x-4.5" : "translate-x-0.5"}`} />
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-[14.5px] font-semibold text-[var(--dc-text)]">本地 Agent 运行时</h3>
        <p className="mt-0.5 text-[12px] text-[var(--dc-muted)]">
          与 DanCoder 并行运行本地 CLI Agent，直接复用其本机登录态，无需额外配置 API Key。
        </p>
      </div>

      {notice && (
        <div
          className={`flex items-center justify-between rounded-xl border px-3.5 py-2 text-[12.5px] ${
            notice.kind === "ok"
              ? "border-[var(--dc-brand-border)] bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)]"
              : "border-[var(--dc-er-border)] bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)]"
          }`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="ml-2 opacity-60 hover:opacity-100 cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="space-y-3">
        {installedRuntimes.map((rt, idx) => renderRuntimeCard(rt, idx === 0))}
      </div>

      {uninstalledRuntimes.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)]">
          <button
            type="button"
            onClick={() => setShowMoreRuntimes((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-3 text-left text-[12.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
          >
            <span>更多支持的本地运行时（{uninstalledRuntimes.map((r) => r.name).join("、")}）</span>
            <ChevronDown className={`h-4 w-4 text-[var(--dc-muted)] transition-transform ${showMoreRuntimes ? "rotate-180" : ""}`} />
          </button>
          {showMoreRuntimes && (
            <div className="space-y-2.5 border-t border-[var(--dc-border-subtle)] p-3">
              {uninstalledRuntimes.map((rt) => renderRuntimeCard(rt, false))}
            </div>
          )}
        </div>
      )}

      <BypassPermissionModal
        open={confirmBypassOpen}
        workspaceRoot={state?.workspaceRoot}
        onCancel={() => setConfirmBypassOpen(false)}
        onConfirm={() => {
          setConfirmBypassOpen(false);
          onQuickCommand?.("/config set mode bypass");
        }}
      />
    </section>
  );
};
