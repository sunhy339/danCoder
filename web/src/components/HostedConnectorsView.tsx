import React, { useEffect, useMemo, useState } from "react";
import { useEscapeKey } from "../lib/keyboard";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  ShieldCheck,
  Unplug,
  X,
} from "lucide-react";

export interface HostedConnectorItem {
  id: string;
  name: string;
  region: "china" | "global";
  category: "office" | "development" | "search" | "maps" | "data" | "design" | "productivity" | "legal";
  description: string;
  example: string;
  requirements: string;
  docsUrl: string;
  endpoint: string;
  auth:
    | { type: "none" }
    | { type: "api-key"; headerName: string; prefix?: string; label: string; placeholder?: string }
    | { type: "oauth" };
  status: "not-installed" | "needs-auth" | "authorizing" | "ready" | "error";
  enabled: boolean;
  hasCredential: boolean;
  toolCount: number;
  toolNames: string[];
  lastCheckedAt?: number;
  lastError?: string;
}

const CATEGORY_LABELS: Record<string, string> = {
  all: "全部场景",
  office: "办公协作",
  development: "开发运维",
  search: "搜索研究",
  maps: "地图出行",
  data: "数据与库",
  design: "设计脑图",
  productivity: "效率流程",
  legal: "法律合规",
};

const STATUS_BADGE: Record<
  HostedConnectorItem["status"],
  { label: string; cls: string }
> = {
  ready: { label: "已就绪", cls: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  authorizing: { label: "授权中", cls: "border-blue-200 bg-blue-50 text-blue-700" },
  "needs-auth": { label: "待授权", cls: "border-amber-200 bg-amber-50 text-amber-700" },
  error: { label: "连接异常", cls: "border-rose-200 bg-rose-50 text-rose-700" },
  "not-installed": { label: "未连接", cls: "border-zinc-200 bg-zinc-50 text-zinc-500" },
};

const AVATAR_TONES = [
  "bg-blue-50 text-blue-700 border-blue-200/70",
  "bg-emerald-50 text-emerald-700 border-emerald-200/70",
  "bg-violet-50 text-violet-700 border-violet-200/70",
  "bg-amber-50 text-amber-700 border-amber-200/70",
  "bg-rose-50 text-rose-700 border-rose-200/70",
  "bg-cyan-50 text-cyan-700 border-cyan-200/70",
];

function toneForId(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length]!;
}

export const HostedConnectorsView: React.FC<{
  search: string;
  onPrefillInput?: (text: string) => void;
  onOpenRegistry?: () => void;
}> = ({ search, onPrefillInput, onOpenRegistry }) => {
  const [items, setItems] = useState<HostedConnectorItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [region, setRegion] = useState<"all" | "china" | "global">("all");
  const [category, setCategory] = useState<string>("all");
  const [onlyConnected, setOnlyConnected] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [busyAction, setBusyAction] = useState<"connect" | "oauth" | "check" | "disconnect" | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEscapeKey(Boolean(selectedId), () => setSelectedId(null));

  const fetchConnectors = async () => {
    try {
      const res = await fetch("/api/connectors");
      if (!res.ok) return;
      const data = (await res.json()) as { connectors?: HostedConnectorItem[] };
      if (Array.isArray(data.connectors)) setItems(data.connectors);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchConnectors();
  }, []);

  // Poll while any connector is awaiting browser OAuth callback
  const hasAuthorizing = items.some((c) => c.status === "authorizing");
  useEffect(() => {
    if (!hasAuthorizing) return;
    const timer = setInterval(() => {
      void fetchConnectors();
    }, 1500);
    return () => clearInterval(timer);
  }, [hasAuthorizing]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((c) => {
      if (region !== "all" && c.region !== region) return false;
      if (category !== "all" && c.category !== category) return false;
      if (onlyConnected && !c.enabled) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
      );
    });
  }, [items, region, category, onlyConnected, search]);

  const selected = items.find((c) => c.id === selectedId) ?? null;

  const openDetail = (item: HostedConnectorItem) => {
    setSelectedId(item.id);
    setApiKeyInput("");
    setConfirmDisconnect(false);
    setActionMsg(null);
  };

  const handleConfigure = async (item: HostedConnectorItem) => {
    setBusyAction("connect");
    setActionMsg(null);
    try {
      const res = await fetch("/api/connectors/configure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, apiKey: apiKeyInput.trim() || undefined }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        connectors?: HostedConnectorItem[];
        connector?: HostedConnectorItem;
        error?: string;
      };
      if (Array.isArray(data.connectors)) setItems(data.connectors);
      if (data.ok) {
        setApiKeyInput("");
        setActionMsg({
          ok: true,
          text: `「${item.name}」已连接并热加载 ${data.connector?.toolCount ?? 0} 个工具，可直接开始对话。`,
        });
      } else {
        setActionMsg({ ok: false, text: data.error || "连接失败，请检查配置。" });
      }
    } catch (err) {
      setActionMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartOAuth = async (item: HostedConnectorItem) => {
    setBusyAction("oauth");
    setActionMsg(null);
    try {
      const res = await fetch("/api/connectors/oauth/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        authUrl?: string;
        connectors?: HostedConnectorItem[];
        error?: string;
      };
      if (Array.isArray(data.connectors)) setItems(data.connectors);
      if (!data.ok || !data.authUrl) {
        setActionMsg({ ok: false, text: data.error || "启动 OAuth 授权失败。" });
        return;
      }
      window.open(data.authUrl, "_blank", "noopener,noreferrer");
      setActionMsg({
        ok: true,
        text: "已打开浏览器登录授权页面，完成后 DanCoder 将自动热加载并切换为「已就绪」。",
      });
    } catch (err) {
      setActionMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheck = async (item: HostedConnectorItem) => {
    setBusyAction("check");
    setActionMsg(null);
    try {
      const res = await fetch("/api/connectors/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        connectors?: HostedConnectorItem[];
        connector?: HostedConnectorItem;
        error?: string;
      };
      if (Array.isArray(data.connectors)) setItems(data.connectors);
      setActionMsg({
        ok: Boolean(data.ok),
        text: data.ok
          ? `连通性检测通过，当前可用工具 ${data.connector?.toolCount ?? 0} 个。`
          : data.error || "检测未通过。",
      });
    } catch (err) {
      setActionMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async (item: HostedConnectorItem) => {
    if (!confirmDisconnect) {
      setConfirmDisconnect(true);
      return;
    }
    setConfirmDisconnect(false);
    setBusyAction("disconnect");
    setActionMsg(null);
    try {
      const res = await fetch("/api/connectors/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id }),
      });
      const data = (await res.json()) as { ok?: boolean; connectors?: HostedConnectorItem[]; error?: string };
      if (Array.isArray(data.connectors)) setItems(data.connectors);
      setActionMsg({
        ok: Boolean(data.ok),
        text: data.ok ? `已断开「${item.name}」并清除本地凭据。` : data.error || "断开失败。",
      });
    } catch (err) {
      setActionMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Region + Status + Category Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(["all", "china", "global"] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRegion(r)}
              className={`rounded-lg px-2.5 py-1 text-[12px] transition-all cursor-pointer ${
                region === r
                  ? "bg-zinc-900 font-medium text-white"
                  : "border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
              }`}
            >
              {r === "all" ? "全部地区" : r === "china" ? "国内服务" : "国际服务"}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setOnlyConnected((v) => !v)}
            className={`rounded-lg px-2.5 py-1 text-[12px] transition-all cursor-pointer ${
              onlyConnected
                ? "border border-emerald-300 bg-emerald-50 font-medium text-emerald-700"
                : "border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
            }`}
          >
            仅看已连接 ({items.filter((i) => i.enabled).length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setCategory(k)}
              className={`rounded-md px-2 py-0.5 text-[11.5px] transition-colors cursor-pointer ${
                category === k
                  ? "bg-zinc-200/90 font-medium text-zinc-900"
                  : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Connector Cards Grid */}
      {loading ? (
        <div className="flex items-center justify-center py-16 text-[13px] text-zinc-400 gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> 加载托管连接器目录...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-200 bg-[#FAFAFA] py-14 text-center space-y-3">
          <div className="text-[13px] text-zinc-400">精选托管目录中暂未匹配到该连接器</div>
          {onOpenRegistry && (
            <button
              type="button"
              onClick={onOpenRegistry}
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-1.5 text-[12.5px] font-medium text-blue-700 hover:bg-blue-100 cursor-pointer"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>去官方 MCP Registry 分页搜索全网服务 →</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((item) => {
            const stBadge = STATUS_BADGE[item.status];
            return (
              <div
                key={item.id}
                onClick={() => openDetail(item)}
                className="group flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-xs cursor-pointer"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border text-[13.5px] font-semibold ${toneForId(item.id)}`}
                      >
                        {item.name.slice(0, 1).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[14px] font-semibold text-zinc-900">{item.name}</span>
                          <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500">
                            {item.region === "china" ? "国内" : "国际"}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          {CATEGORY_LABELS[item.category]} ·{" "}
                          {item.auth.type === "oauth"
                            ? "OAuth 浏览器登录"
                            : item.auth.type === "api-key"
                              ? "API Key"
                              : "免密直连"}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium ${stBadge.cls}`}
                    >
                      {item.status === "authorizing" && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                      {stBadge.label}
                    </span>
                  </div>

                  <p className="text-[12.5px] leading-relaxed text-zinc-600 line-clamp-2">{item.description}</p>
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-zinc-100 pt-2.5 text-[11.5px]">
                  <span className="font-mono text-zinc-400">
                    {item.status === "ready" ? `${item.toolCount} 工具已就绪` : "点击配置连接"}
                  </span>
                  <span className="font-medium text-zinc-700 group-hover:text-zinc-950">
                    {item.status === "ready" ? "管理 / 试用 →" : "去连接 →"}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
        {onOpenRegistry && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-zinc-200/90 bg-[#FAFAFA] px-5 py-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-blue-200/80 bg-blue-50 text-blue-600">
                <Globe className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0">
                <div className="text-[13.5px] font-semibold text-zinc-900">想探索更多公开 MCP 服务？</div>
                <div className="text-[12px] text-zinc-500">
                  支持分页浏览与随时刷新官方 MCP Registry（涵盖数千个云端远程与本地 MCP，免输入关键词即可一直往下逛）。
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenRegistry}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 py-2 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>前往全网 MCP 市场 →</span>
            </button>
          </div>
        )}
        </div>
      )}

      {/* Connector Detail & Auth Modal */}
      {selected && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-xs p-4"
          onClick={() => setSelectedId(null)}
        >
          <div
            className="dc-pop w-full max-w-[540px] max-h-[86vh] overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border text-[16px] font-semibold ${toneForId(selected.id)}`}
                >
                  {selected.name.slice(0, 1).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[16px] font-semibold text-zinc-900">{selected.name}</h3>
                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE[selected.status].cls}`}
                    >
                      {selected.status === "authorizing" && <Loader2 className="h-3 w-3 animate-spin" />}
                      {STATUS_BADGE[selected.status].label}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-zinc-400">
                    <span>{selected.region === "china" ? "国内服务" : "国际服务"}</span>
                    <span>·</span>
                    <span>{CATEGORY_LABELS[selected.category]}</span>
                    <span>·</span>
                    <a
                      href={selected.docsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 text-blue-600 hover:underline"
                    >
                      官方文档 <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-[13px] leading-relaxed text-zinc-700">{selected.description}</p>

            {/* Requirements & Endpoint */}
            <div className="rounded-xl border border-zinc-200/80 bg-[#FAFAFA] p-3.5 space-y-2 text-[12px]">
              <div className="flex items-start gap-2 text-zinc-600">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <span>{selected.requirements}</span>
              </div>
              <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-400">
                <Globe className="h-3 w-3 shrink-0" />
                <span className="truncate">{selected.endpoint}</span>
              </div>
            </div>

            {/* Auth Section */}
            {selected.auth.type === "api-key" && (
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-700">
                  <KeyRound className="h-3.5 w-3.5 text-zinc-500" />
                  <span>{selected.auth.label}</span>
                  {selected.hasCredential && (
                    <span className="ml-auto text-[11px] font-normal text-emerald-600">已保存密钥（留空沿用）</span>
                  )}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={selected.hasCredential ? "输入新密钥以替换，或直接点击检测" : selected.auth.placeholder || "输入 API Key"}
                    className="flex-1 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[12.5px] text-zinc-800 outline-none focus:border-zinc-400"
                  />
                  <button
                    type="button"
                    disabled={busyAction !== null || (!apiKeyInput.trim() && !selected.hasCredential)}
                    onClick={() => void handleConfigure(selected)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 py-2 text-[12.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                  >
                    {busyAction === "connect" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    <span>{selected.hasCredential ? "更新并连接" : "连接并验证"}</span>
                  </button>
                </div>
              </div>
            )}

            {selected.auth.type === "none" && !selected.enabled && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleConfigure(selected)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2.5 text-[13px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
              >
                {busyAction === "connect" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                <span>一键免密连接并热加载</span>
              </button>
            )}

            {selected.auth.type === "oauth" && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleStartOAuth(selected)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2.5 text-[13px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                >
                  {busyAction === "oauth" || selected.status === "authorizing" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ExternalLink className="h-4 w-4" />
                  )}
                  <span>
                    {selected.status === "authorizing"
                      ? "等待浏览器完成 OAuth 授权..."
                      : selected.hasCredential
                        ? "重新去浏览器授权"
                        : "去浏览器登录授权（OAuth 2.0）"}
                  </span>
                </button>
              </div>
            )}

            {/* Discovered Tools Preview */}
            {selected.toolNames.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-zinc-500">已发现工具（{selected.toolCount}）</div>
                <div className="flex flex-wrap gap-1.5">
                  {selected.toolNames.slice(0, 12).map((tn) => (
                    <span
                      key={tn}
                      className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[11px] text-zinc-600"
                    >
                      {tn}
                    </span>
                  ))}
                  {selected.toolNames.length > 12 && (
                    <span className="text-[11px] text-zinc-400">+{selected.toolNames.length - 12} 更多</span>
                  )}
                </div>
              </div>
            )}

            {/* Error or Action Notice */}
            {(actionMsg || selected.lastError) && (
              <div
                className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[12px] ${
                  actionMsg?.ok
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "border-rose-200 bg-rose-50 text-rose-700"
                }`}
              >
                {!actionMsg?.ok && <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                <span>{actionMsg ? actionMsg.text : selected.lastError}</span>
              </div>
            )}

            {/* Footer Actions: Check / Disconnect / Try Example */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3">
              <div className="flex items-center gap-2">
                {selected.enabled && (
                  <>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleCheck(selected)}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
                    >
                      {busyAction === "check" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                      <span>检测连接</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleDisconnect(selected)}
                      onMouseLeave={() => setConfirmDisconnect(false)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px] disabled:opacity-50 cursor-pointer ${
                        confirmDisconnect
                          ? "border-rose-300 bg-rose-50 font-medium text-rose-700"
                          : "border-zinc-200 bg-white text-zinc-500 hover:border-rose-200 hover:text-rose-600"
                      }`}
                    >
                      {busyAction === "disconnect" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unplug className="h-3.5 w-3.5" />}
                      <span>{confirmDisconnect ? "确认断开？" : "断开"}</span>
                    </button>
                  </>
                )}
              </div>

              {selected.status === "ready" && onPrefillInput && (
                <button
                  type="button"
                  onClick={() => {
                    onPrefillInput(selected.example);
                    setSelectedId(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 text-[12.5px] font-medium text-white hover:bg-blue-700 cursor-pointer"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  <span>用示例开始对话</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
