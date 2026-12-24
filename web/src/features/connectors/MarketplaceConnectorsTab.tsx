import React from "react";
import { Check, Globe, Loader2, Package, Plus, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import { HostedConnectorsView } from "../../components/HostedConnectorsView";
import {
  CONNECTOR_CATEGORIES,
  CONNECTOR_PRESETS,
  type RemoteMcpItem,
} from "../../data/connectorsCatalog";
import type { McpModalState } from "./types";

export interface MarketplaceConnectorsTabProps {
  connSource: "hosted" | "featured" | "registry";
  setConnSource: (v: "hosted" | "featured" | "registry") => void;
  connCat: string;
  setConnCat: (v: string) => void;
  search: string;
  setSearch: (v: string) => void;
  registryType: "all" | "remote" | "package";
  setRegistryType: (v: "all" | "remote" | "package") => void;
  setRegistryRefreshTick: React.Dispatch<React.SetStateAction<number>>;
  registryPage: number;
  remoteLoading: boolean;
  loadingMore: boolean;
  remoteError: string | null;
  remoteMcps: RemoteMcpItem[];
  mcpNextCursor: string | null;
  filteredConnectors: typeof CONNECTOR_PRESETS;
  installedMcpNames: Set<string>;
  setMcpModal: (m: McpModalState | null) => void;
  loadMoreMcps: (replacePage?: boolean) => Promise<void>;
  onPrefillInput?: (text: string) => void;
}

export const MarketplaceConnectorsTab: React.FC<MarketplaceConnectorsTabProps> = ({
  connSource, setConnSource, connCat, setConnCat, search, setSearch,
  registryType, setRegistryType, setRegistryRefreshTick, registryPage,
  remoteLoading, loadingMore, remoteError, remoteMcps, mcpNextCursor,
  filteredConnectors, installedMcpNames, setMcpModal, loadMoreMcps, onPrefillInput,
}) => (
          <>
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-0.5 text-[12px]">
                <button
                  onClick={() => setConnSource("hosted")}
                  className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    connSource === "hosted" ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs" : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
                  }`}
                >
                  云端连接器
                </button>
                <button
                  onClick={() => setConnSource("featured")}
                  className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    connSource === "featured" ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs" : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
                  }`}
                >
                  本地预设
                </button>
                <button
                  onClick={() => setConnSource("registry")}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    connSource === "registry" ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs" : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
                  }`}
                >
                  <Globe className="h-3.5 w-3.5 text-blue-600" />
                  <span>官方 MCP Registry</span>
                </button>
              </div>
              <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2 focus-within:border-zinc-400 transition-colors">
                <Search className="h-4 w-4 text-[var(--dc-subtle)]" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={connSource === "registry" ? "实时搜索官方 MCP Registry..." : "搜索精选连接器..."}
                  className="w-full bg-transparent text-[13px] text-[var(--dc-text)] placeholder-zinc-400 outline-none"
                />
              </div>
              <button
                onClick={() => setMcpModal({ name: "", target: "" })}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>自定义 MCP</span>
              </button>
            </div>

            {connSource === "hosted" ? (
              <HostedConnectorsView
                search={search}
                onPrefillInput={onPrefillInput}
                onOpenRegistry={() => setConnSource("registry")}
              />
            ) : connSource === "featured" ? (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  {CONNECTOR_CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      onClick={() => setConnCat(cat)}
                      className={`rounded-lg px-3 py-1 text-[12.5px] transition-colors cursor-pointer ${
                        connCat === cat
                          ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                          : "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)] hover:bg-zinc-200/70 hover:text-[var(--dc-text)]"
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
                  {filteredConnectors.map((c) => {
                    const added = installedMcpNames.has(c.id.toLowerCase());
                    const openDetail = () =>
                      setMcpModal({
                        name: c.id,
                        displayName: c.name,
                        target: c.target,
                        desc: c.desc,
                        protocol: c.protocol,
                        platforms: c.platforms,
                        sourceLabel: c.sourceLabel,
                        homepage: c.homepage,
                        authNote: c.authNote,
                        envFields: c.envFields,
                        envValues: {},
                        examplePrompt: c.examplePrompt,
                      });
                    return (
                      <div
                        key={c.id}
                        onClick={openDetail}
                        className="group flex flex-col justify-between rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4 transition-all hover:border-[var(--dc-border-strong)] hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)] cursor-pointer"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex min-w-0 items-start gap-3">
                            <span
                              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-mono text-[12px] font-bold shadow-2xs ${c.badgeBg}`}
                            >
                              {c.badge}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[14.5px] font-semibold text-[var(--dc-text)]">{c.name}</span>
                                {added && (
                                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                                    已添加
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--dc-muted)]">{c.desc}</p>
                            </div>
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              openDetail();
                            }}
                            title={`查看并添加 ${c.name}`}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-muted)] hover:border-[var(--dc-border-strong)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
                          >
                            {added ? <Check className="h-4 w-4 text-emerald-600" /> : <Plus className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: "all", label: "全部服务" },
                        { id: "remote", label: "仅云端远程" },
                        { id: "package", label: "仅本地包 (npx/uvx)" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setRegistryType(opt.id)}
                        className={`rounded-lg px-3 py-1 text-[12px] transition-colors cursor-pointer ${
                          registryType === opt.id
                            ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                            : "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)] hover:bg-zinc-200/70 hover:text-[var(--dc-text)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2 text-[12px] text-[var(--dc-muted)]">
                    <span>第 {registryPage} 页 · 当前 {remoteMcps.length} 项</span>
                    <button
                      type="button"
                      onClick={() => setRegistryRefreshTick((n) => n + 1)}
                      disabled={remoteLoading}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${remoteLoading ? "animate-spin" : ""}`} />
                      <span>刷新</span>
                    </button>
                    {mcpNextCursor && (
                      <button
                        type="button"
                        onClick={() => void loadMoreMcps(true)}
                        disabled={loadingMore || remoteLoading}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] disabled:opacity-50 cursor-pointer"
                      >
                        <span>换一批 →</span>
                      </button>
                    )}
                  </div>
                </div>
                {remoteError && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-[12.5px] text-rose-700">
                    {remoteError}
                  </div>
                )}
                {remoteLoading ? (
                  <div className="flex items-center justify-center py-16 text-[13px] text-[var(--dc-subtle)]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在检索官方 MCP Registry...
                  </div>
                ) : remoteMcps.length === 0 ? (
                  <div className="py-16 text-center text-[13px] text-[var(--dc-subtle)]">未找到匹配的在线 MCP 服务</div>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
                    {remoteMcps.map((m) => {
                      const added = installedMcpNames.has(m.id.toLowerCase());
                      const isRemote = m.transport === "remote" || /^https?:\/\//i.test(m.target);
                      return (
                        <div
                          key={m.id + m.target}
                          className="flex flex-col justify-between rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4 transition-all hover:border-[var(--dc-border-strong)] hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)]"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-[14px] font-semibold text-[var(--dc-text)]">{m.name}</span>
                                <span
                                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    isRemote
                                      ? "bg-blue-50 text-blue-700"
                                      : "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)]"
                                  }`}
                                >
                                  {isRemote ? "云端远程" : "本地包"}
                                </span>
                                {m.version && (
                                  <span className="shrink-0 rounded bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--dc-muted)]">
                                    v{m.version}
                                  </span>
                                )}
                                {added && (
                                  <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                                    已添加
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--dc-muted)]">{m.desc}</p>
                            </div>
                            <button
                              onClick={() =>
                                setMcpModal({
                                  name: m.id,
                                  displayName: m.name,
                                  target: m.target,
                                  desc: m.desc,
                                  homepage: m.websiteUrl,
                                  envFields: m.envFields,
                                })
                              }
                              title={`一键安装 ${m.name}`}
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-muted)] hover:border-[var(--dc-border-strong)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
                            >
                              {added ? <Check className="h-4 w-4 text-emerald-600" /> : <Plus className="h-4 w-4" />}
                            </button>
                          </div>
                          <div className="mt-3 truncate rounded-lg bg-[var(--dc-surface-2)] px-2.5 py-1 font-mono text-[11px] text-[var(--dc-subtle)]">
                            {m.target}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {!remoteLoading && mcpNextCursor && (
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => void loadMoreMcps(false)}
                      disabled={loadingMore}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-2 text-[12.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{loadingMore ? "正在加载下一页..." : `加载更多 MCP 服务（已加载 ${remoteMcps.length} 项）`}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadMoreMcps(true)}
                      disabled={loadingMore}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      <span>换一批（下一页）→</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
);
