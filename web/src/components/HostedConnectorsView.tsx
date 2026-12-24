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

import { HostedConnectorAuthModal } from "../features/connectors/HostedConnectorAuthModal";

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
                  ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                  : "border border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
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
                ? "border border-[var(--dc-ok-border)] bg-[var(--dc-ok-soft)] font-medium text-[var(--dc-ok-ink)]"
                : "border border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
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
                  ? "bg-[var(--dc-active)] font-medium text-[var(--dc-text)]"
                  : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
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


      {selected && (
        <HostedConnectorAuthModal
          selected={selected}
          statusBadge={STATUS_BADGE}
          categoryLabels={CATEGORY_LABELS}
          toneForId={toneForId}
          apiKeyInput={apiKeyInput}
          setApiKeyInput={setApiKeyInput}
          busyAction={busyAction}
          actionMsg={actionMsg}
          confirmDisconnect={confirmDisconnect}
          setConfirmDisconnect={setConfirmDisconnect}
          onClose={() => setSelectedId(null)}
          onConfigure={handleConfigure}
          onStartOAuth={handleStartOAuth}
          onCheck={handleCheck}
          onDisconnect={handleDisconnect}
          onPrefillInput={onPrefillInput}
        />
      )}
    </div>
  );
};
