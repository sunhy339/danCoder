import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  Terminal,
  X,
} from "lucide-react";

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
  installHint: string;
  acpConnected?: boolean;
}

interface LocalRuntimePrefs {
  showEngineSwitcherInChat: boolean;
  activeChatEngine: "dancoder" | LocalRuntimeId;
  bridgeMcpToRuntimes: boolean;
}

export const LocalRuntimesSection: React.FC = () => {
  const [runtimes, setRuntimes] = useState<LocalRuntimeStatus[]>([]);
  const [prefs, setPrefs] = useState<LocalRuntimePrefs>({
    showEngineSwitcherInChat: true,
    activeChatEngine: "dancoder",
    bridgeMcpToRuntimes: true,
  });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadRuntimes = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const res = await fetch(forceRefresh ? "/api/runtimes/refresh" : "/api/runtimes", {
        method: forceRefresh ? "POST" : "GET",
      });
      const data = await res.json();
      if (data.ok) {
        if (Array.isArray(data.runtimes)) setRuntimes(data.runtimes);
        if (data.prefs) setPrefs(data.prefs);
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
    try {
      const res = await fetch("/api/runtimes/prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (data.ok && data.prefs) setPrefs(data.prefs);
    } catch {
      // keep optimistic
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-[14.5px] font-semibold text-zinc-900">本地 Agent 运行时</h3>
          <p className="mt-0.5 text-[12px] text-zinc-500">
            与 DanCoder 并行运行本地 CLI Agent，通过 ACP 直接复用其本机登录态，无需额外配置 API Key。
          </p>
        </div>
        <button
          onClick={() => void loadRuntimes(true)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          刷新状态
        </button>
      </div>

      {notice && (
        <div
          className={`flex items-center justify-between rounded-xl border px-3.5 py-2 text-[12.5px] ${
            notice.kind === "ok"
              ? "border-blue-200 bg-blue-50/80 text-blue-900"
              : "border-rose-200 bg-rose-50/80 text-rose-800"
          }`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="ml-2 opacity-60 hover:opacity-100 cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="space-y-3">
        {runtimes.map((rt) => {
          const ready = rt.installed && rt.loggedIn;
          return (
            <div key={rt.id} className="rounded-2xl border border-zinc-200/90 bg-white p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[14.5px] font-semibold text-zinc-900">
                      <Terminal className="h-4 w-4 text-zinc-600" />
                      {rt.name}
                    </span>
                    {ready ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> 已就绪
                      </span>
                    ) : rt.installed ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                        未登录
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-500">
                        未安装
                      </span>
                    )}
                    {rt.version && (
                      <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-600">
                        {rt.version}
                      </span>
                    )}
                    {rt.accountHint && ready && (
                      <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                        {rt.accountHint}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[12px] text-zinc-500">{rt.description}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-zinc-500">
                    {ready ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        可用 {rt.models.length} 个推荐模型 · 支持主对话与工作流节点直接调用
                      </span>
                    ) : !rt.installed ? (
                      <code className="rounded bg-zinc-100 px-2 py-0.5 font-mono text-[11px] text-zinc-600">
                        {rt.installHint}
                      </code>
                    ) : (
                      <span>检测到本机已安装 `{rt.binary}`，点击右侧「一键登录」完成官方授权即可复用。</span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {rt.installed && !rt.loggedIn && (
                    <button
                      onClick={() => void handleLogin(rt.id)}
                      disabled={busyId === `login:${rt.id}`}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
                    >
                      {busyId === `login:${rt.id}` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <LogIn className="h-3.5 w-3.5" />
                      )}
                      一键登录
                    </button>
                  )}
                  {ready && (
                    <button
                      onClick={() => void handleLogout(rt.id)}
                      disabled={busyId === `logout:${rt.id}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-600 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      退出登录
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Shared Runtime Preferences */}
      <div className="divide-y divide-zinc-100 rounded-2xl border border-zinc-200/90 bg-white px-4">
        <div className="flex items-center justify-between gap-4 py-3.5">
          <div>
            <div className="text-[13px] font-medium text-zinc-900">在聊天输入栏显示本地引擎快捷切换</div>
            <div className="mt-0.5 text-[12px] text-zinc-500">
              开启后可在对话输入框直接挂载 DanCoder / Antigravity / Codex / Gemini 引擎执行任务。
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.showEngineSwitcherInChat}
            onClick={() => void updatePref({ showEngineSwitcherInChat: !prefs.showEngineSwitcherInChat })}
            className={`relative inline-flex h-5.5 w-10 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
              prefs.showEngineSwitcherInChat ? "bg-blue-600" : "bg-zinc-200"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                prefs.showEngineSwitcherInChat ? "translate-x-5" : "translate-x-0.5"
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between gap-4 py-3.5">
          <div className="flex items-start gap-2">
            <Cpu className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" />
            <div>
              <div className="flex items-center gap-2 text-[13px] font-medium text-zinc-900">
                本地 MCP 能力桥接
                <span
                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                    prefs.bridgeMcpToRuntimes
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-zinc-100 text-zinc-500"
                  }`}
                >
                  {prefs.bridgeMcpToRuntimes ? "已开启" : "已关闭"}
                </span>
              </div>
              <div className="mt-0.5 text-[12px] text-zinc-500">
                允许通过本地 MCP 向外部 ACP 运行时共享 DanCoder 的工具与工作区上下文能力。
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.bridgeMcpToRuntimes}
            onClick={() => void updatePref({ bridgeMcpToRuntimes: !prefs.bridgeMcpToRuntimes })}
            className={`relative inline-flex h-5.5 w-10 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
              prefs.bridgeMcpToRuntimes ? "bg-blue-600" : "bg-zinc-200"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                prefs.bridgeMcpToRuntimes ? "translate-x-5" : "translate-x-0.5"
              }`}
            />
          </button>
        </div>
      </div>
    </section>
  );
};
