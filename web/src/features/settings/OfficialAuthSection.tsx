import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { Dropdown } from "../../components/Dropdown";

export type OfficialProviderId = "chatgpt" | "github-copilot" | "qwen" | "openrouter";

interface PendingSession {
  providerId: OfficialProviderId;
  flowType: "pkce-loopback" | "device-code";
  status: "pending" | "completed" | "failed" | "cancelled";
  authUrl: string;
  userCode?: string;
  verificationUri?: string;
  startedAt: number;
  expiresAt: number;
  error?: string;
}

interface OfficialProviderItem {
  meta: {
    id: OfficialProviderId;
    name: string;
    subtitle: string;
    flowType: "pkce-loopback" | "device-code";
    protocol: string;
    defaultBaseUrl: string;
    defaultModel: string;
    recommendedModels: string[];
    profileName: string;
  };
  connected: boolean;
  accountLabel?: string;
  expiresAt?: number;
  resourceUrl?: string;
  apiKeyRef: string;
  pending?: PendingSession;
}

interface OfficialAuthSectionProps {
  onRefreshState: () => void;
}

const PROVIDER_BADGE: Record<OfficialProviderId, { text: string; accent: string }> = {
  chatgpt: { text: "OAuth", accent: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  "github-copilot": { text: "推荐 · 多模型", accent: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  qwen: { text: "国内直连", accent: "bg-violet-50 text-violet-700 border-violet-200" },
  openrouter: { text: "全网聚合", accent: "bg-amber-50 text-amber-700 border-amber-200" },
};

export const OfficialAuthSection: React.FC<OfficialAuthSectionProps> = ({ onRefreshState }) => {
  const [providers, setProviders] = useState<OfficialProviderItem[]>([]);
  const [activeRef, setActiveRef] = useState<string | null>(null);
  const [activeModel, setActiveModel] = useState<string>("");
  const [selectedModels, setSelectedModels] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadStatuses = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch("/api/auth/official");
      const data = await res.json();
      if (data.ok && Array.isArray(data.providers)) {
        setProviders(data.providers);
        setActiveRef(data.activeApiKeyRef ?? null);
        setActiveModel(data.activeModel ?? "");
        setSelectedModels((prev) => {
          const next = { ...prev };
          for (const item of data.providers as OfficialProviderItem[]) {
            if (!next[item.meta.id]) {
              next[item.meta.id] =
                data.activeApiKeyRef === item.apiKeyRef && data.activeModel
                  ? data.activeModel
                  : item.meta.defaultModel;
            }
          }
          return next;
        });
      }
    } catch {
      // ignore transient network errors
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatuses();
  }, [loadStatuses]);

  // Poll automatically while any OAuth flow is pending
  const hasPending = providers.some((p) => p.pending?.status === "pending");
  useEffect(() => {
    if (!hasPending) return;
    const timer = window.setInterval(() => {
      void loadStatuses(true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [hasPending, loadStatuses]);

  const handleStartLogin = async (providerId: OfficialProviderId) => {
    setBusyId(providerId);
    setNotice(null);
    try {
      const res = await fetch("/api/auth/official/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId, openBrowser: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setNotice({ kind: "err", text: data.error || "发起官方登录失败" });
      } else {
        if (Array.isArray(data.providers)) setProviders(data.providers);
        setNotice({
          kind: "ok",
          text:
            data.session?.flowType === "device-code"
              ? "已生成授权码并在浏览器打开授权页，输入下方授权码即可完成登录。"
              : "已在浏览器打开官方授权页，完成登录后将自动回调并保存凭证。",
        });
      }
    } catch (err) {
      setNotice({ kind: "err", text: (err as Error).message || "请求失败" });
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (providerId: OfficialProviderId) => {
    await fetch("/api/auth/official/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerId }),
    });
    await loadStatuses(true);
  };

  const handleLogout = async (providerId: OfficialProviderId) => {
    setBusyId(providerId);
    setNotice(null);
    try {
      await fetch("/api/auth/official/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId }),
      });
      await loadStatuses(true);
      setNotice({ kind: "ok", text: "已退出登录并清除本地凭证。" });
    } finally {
      setBusyId(null);
    }
  };

  const handleActivate = async (providerId: OfficialProviderId) => {
    setBusyId(`act:${providerId}`);
    setNotice(null);
    try {
      const model = selectedModels[providerId];
      const res = await fetch("/api/auth/official/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId, model }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setNotice({ kind: "err", text: data.error || "切换模型失败" });
      } else {
        setActiveRef(`oauth:${providerId}`);
        setActiveModel(data.activeProvider?.model || model);
        onRefreshState();
        setNotice({
          kind: "ok",
          text: `已将 ${data.activeProvider?.name}（${data.activeProvider?.model}）设为 DanCoder 当前主力模型。`,
        });
      }
    } catch (err) {
      setNotice({ kind: "err", text: (err as Error).message || "切换失败" });
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyCode = (code: string) => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopiedCode(code);
    window.setTimeout(() => setCopiedCode(null), 1800);
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-[14.5px] font-semibold text-zinc-900">官方账号直连（免 API Key）</h3>
          <p className="mt-0.5 text-[12px] text-zinc-500">
            通过官方 OAuth / Device Flow 登录，凭证本地加密持久化并自动刷新，直接驱动 DanCoder 自有底座与工作流。
          </p>
        </div>
        <button
          onClick={() => void loadStatuses()}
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
              ? "border-emerald-200 bg-emerald-50/80 text-emerald-800"
              : "border-rose-200 bg-rose-50/80 text-rose-800"
          }`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="ml-2 opacity-60 hover:opacity-100 cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="space-y-2.5">
        {providers.map((item) => {
          const { meta, connected, accountLabel, pending, apiKeyRef } = item;
          const isCurrent = activeRef === apiKeyRef;
          const isPending = pending?.status === "pending";
          const badge = PROVIDER_BADGE[meta.id];
          const chosenModel = selectedModels[meta.id] || meta.defaultModel;

          return (
            <div
              key={meta.id}
              className={`rounded-2xl border p-4 transition-all ${
                isCurrent
                  ? "border-zinc-900/25 bg-white shadow-xs ring-1 ring-zinc-900/10"
                  : "border-zinc-200/90 bg-white hover:border-zinc-300"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                      connected ? "bg-emerald-500" : isPending ? "bg-amber-400 animate-pulse" : "bg-zinc-300"
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-semibold text-zinc-900">{meta.name}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${badge.accent}`}>
                        {badge.text}
                      </span>
                      {connected && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                          <CheckCircle2 className="h-3 w-3" />
                          {accountLabel || "已授权"}
                        </span>
                      )}
                      {isCurrent && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-zinc-900 px-2 py-0.5 text-[10.5px] font-medium text-white">
                          <Sparkles className="h-2.5 w-2.5" /> 当前使用中 · {activeModel}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[12px] text-zinc-500">{meta.subtitle}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {!connected ? (
                    <button
                      onClick={() => void handleStartLogin(meta.id)}
                      disabled={busyId === meta.id}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
                    >
                      {busyId === meta.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <KeyRound className="h-3.5 w-3.5" />
                      )}
                      {isPending ? "重新打开授权" : "官方登录"}
                    </button>
                  ) : (
                    <button
                      onClick={() => void handleLogout(meta.id)}
                      disabled={busyId === meta.id}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-600 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      退出登录
                    </button>
                  )}
                </div>
              </div>

              {/* Pending Device Flow / PKCE Progress Bar */}
              {isPending && pending && (
                <div className="mt-3 rounded-xl border border-amber-200/80 bg-amber-50/70 p-3 text-[12px] text-amber-950">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-600" />
                      <span>
                        {pending.flowType === "device-code"
                          ? "等待浏览器输入授权码并确认..."
                          : "正在等待浏览器完成 OAuth 回调..."}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {pending.authUrl && (
                        <a
                          href={pending.authUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-white px-2 py-1 text-[11.5px] font-medium text-amber-900 hover:bg-amber-100/50"
                        >
                          <ExternalLink className="h-3 w-3" /> 打开授权页
                        </a>
                      )}
                      <button
                        onClick={() => void handleCancel(meta.id)}
                        className="rounded-md px-2 py-1 text-[11.5px] text-amber-700 hover:bg-amber-100 cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                  {pending.userCode && (
                    <div className="mt-2.5 flex items-center gap-2.5">
                      <span className="text-[11.5px] text-amber-800">授权码：</span>
                      <code className="rounded-lg border border-amber-300 bg-white px-3 py-1 font-mono text-[15px] font-bold tracking-widest text-zinc-900">
                        {pending.userCode}
                      </code>
                      <button
                        onClick={() => handleCopyCode(pending.userCode!)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11.5px] font-medium text-amber-900 hover:bg-amber-100/60 cursor-pointer"
                      >
                        {copiedCode === pending.userCode ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600" /> 已复制
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" /> 复制授权码
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Connected Model Switcher Bar */}
              {connected && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 border-t border-zinc-100 pt-3">
                  <div className="flex min-w-[220px] flex-1 items-center gap-2">
                    <span className="shrink-0 text-[12px] text-zinc-500">默认模型</span>
                    <div className="w-60 max-w-full">
                      <Dropdown
                        value={chosenModel}
                        options={meta.recommendedModels.map((m) => ({ value: m, label: m }))}
                        onChange={(v) => setSelectedModels((prev) => ({ ...prev, [meta.id]: v }))}
                      />
                    </div>
                  </div>
                  <button
                    onClick={() => void handleActivate(meta.id)}
                    disabled={busyId === `act:${meta.id}`}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium cursor-pointer disabled:opacity-50 ${
                      isCurrent && activeModel === chosenModel
                        ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                        : "bg-zinc-900 text-white hover:bg-zinc-800"
                    }`}
                  >
                    {busyId === `act:${meta.id}` && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {isCurrent && activeModel === chosenModel ? "已激活为主力模型" : "设为当前主力模型"}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
