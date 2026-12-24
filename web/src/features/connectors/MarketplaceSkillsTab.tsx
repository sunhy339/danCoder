import React from "react";
import { Check, Download, Globe, Info, Loader2, Plus, Search, ShieldCheck, Sparkles, Star, X } from "lucide-react";
import {
  SKILL_CATEGORIES,
  fmtInstalls,
  type ClawHubSkillCard,
  type RemoteSkillItem,
  type SkillPreset,
} from "../../data/connectorsCatalog";

export interface MarketplaceSkillsTabProps {
  showTipBanner: boolean;
  setShowTipBanner: (v: boolean) => void;
  skillSource: "clawhub" | "skillsh" | "featured";
  setSkillSource: (v: "clawhub" | "skillsh" | "featured") => void;
  skillCat: string;
  setSkillCat: (v: string) => void;
  search: string;
  setSearch: (v: string) => void;
  clawhubSort: "downloads" | "updated" | "stars";
  setClawhubSort: (v: "downloads" | "updated" | "stars") => void;
  remoteLoading: boolean;
  loadingMore: boolean;
  remoteError: string | null;
  clawhubSkills: ClawHubSkillCard[];
  clawhubNextCursor: string | null;
  remoteSkills: RemoteSkillItem[];
  filteredSkills: SkillPreset[];
  installedSkillNames: Set<string>;
  installingSkill: string | null;
  setShowSkillModal: (v: boolean) => void;
  openClawHubDetail: (slug: string, owner?: string) => Promise<void>;
  openSkillsShDetail: (item: RemoteSkillItem) => Promise<void>;
  openPresetSkillDetail: (preset: SkillPreset) => void;
  installClawHubSkill: (slug: string, scope?: "user" | "project", owner?: string) => Promise<void>;
  installRemoteSkill: (item: RemoteSkillItem, scope?: "user" | "project") => Promise<void>;
  installSkillPreset: (preset: SkillPreset, scope?: "user" | "project") => Promise<void>;
  loadMoreClawHub: () => Promise<void>;
}

export const MarketplaceSkillsTab: React.FC<MarketplaceSkillsTabProps> = ({
  showTipBanner, setShowTipBanner, skillSource, setSkillSource, skillCat, setSkillCat,
  search, setSearch, clawhubSort, setClawhubSort,
  remoteLoading, loadingMore, remoteError,
  clawhubSkills, clawhubNextCursor, remoteSkills, filteredSkills,
  installedSkillNames, installingSkill, setShowSkillModal,
  openClawHubDetail, openSkillsShDetail, openPresetSkillDetail,
  installClawHubSkill, installRemoteSkill, installSkillPreset, loadMoreClawHub,
}) => (
          <>
            {showTipBanner && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200/80 bg-amber-50/60 px-4 py-2.5 text-[12.5px] text-amber-800">
                <div className="inline-flex items-center gap-2">
                  <Info className="h-4 w-4 shrink-0 text-amber-600" />
                  <span>安装后的技能将保存为本地 `.dancoder/skills/&lt;name&gt;/SKILL.md`，可随时查看、修改或在对话中输入 `/` 调用。</span>
                </div>
                <button
                  onClick={() => setShowTipBanner(false)}
                  className="rounded p-0.5 text-amber-600/70 hover:text-amber-900 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-0.5 text-[12px]">
                <button
                  onClick={() => setSkillSource("clawhub")}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    skillSource === "clawhub" ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs" : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5 text-blue-600" />
                  <span>ClawHub 市场</span>
                </button>
                <button
                  onClick={() => setSkillSource("skillsh")}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    skillSource === "skillsh" ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs" : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
                  }`}
                >
                  <Globe className="h-3.5 w-3.5 text-emerald-600" />
                  <span>Skills.sh</span>
                </button>
                <button
                  onClick={() => setSkillSource("featured")}
                  className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    skillSource === "featured" ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs" : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
                  }`}
                >
                  官方精选
                </button>
              </div>
              <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2 focus-within:border-zinc-400 transition-colors">
                <Search className="h-4 w-4 text-[var(--dc-subtle)]" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={
                    skillSource === "clawhub"
                      ? "搜索 ClawHub 技能市场..."
                      : skillSource === "skillsh"
                        ? "实时搜索 Skills.sh 社区技能..."
                        : "按名称、关键词搜索技能..."
                  }
                  className="w-full bg-transparent text-[13px] text-[var(--dc-text)] placeholder-zinc-400 outline-none"
                />
              </div>
              <button
                onClick={() => setShowSkillModal(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建自定义技能</span>
              </button>
            </div>

            {skillSource === "clawhub" ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {["", "planning", "browser", "github", "coding", "design", "research", "security"].map((topic) => (
                      <button
                        key={topic || "hot"}
                        onClick={() => setSearch(topic)}
                        className={`rounded-lg px-2.5 py-1 text-[12px] transition-colors cursor-pointer ${
                          search.trim().toLowerCase() === topic
                            ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                            : "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)] hover:bg-zinc-200/70"
                        }`}
                      >
                        {topic || "热门推荐"}
                      </button>
                    ))}
                  </div>
                  {!search.trim() && (
                    <div className="inline-flex items-center rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-0.5 text-[11.5px]">
                      {(
                        [
                          ["downloads", "最热下载"],
                          ["updated", "最新更新"],
                          ["stars", "最多星标"],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setClawhubSort(key)}
                          className={`rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                            clawhubSort === key
                              ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                              : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {remoteError && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-[12.5px] text-rose-700">
                    {remoteError}
                  </div>
                )}
                {remoteLoading ? (
                  <div className="flex items-center justify-center py-16 text-[13px] text-[var(--dc-subtle)]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在从 ClawHub 拉取在线技能...
                  </div>
                ) : clawhubSkills.length === 0 ? (
                  <div className="py-16 text-center text-[13px] text-[var(--dc-subtle)]">未找到匹配的 ClawHub 技能</div>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
                    {clawhubSkills.map((item) => {
                      const isInstalled = installedSkillNames.has(item.slug.toLowerCase());
                      const isBusy = installingSkill === item.slug;
                      return (
                        <div
                          key={`${item.ownerHandle}:${item.slug}`}
                          onClick={() => void openClawHubDetail(item.slug, item.ownerHandle)}
                          className="flex flex-col justify-between rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4 transition-all hover:border-[var(--dc-border-strong)] hover:shadow-[0_4px_16px_rgba(0,0,0,0.05)] cursor-pointer"
                        >
                          <div>
                            <div className="flex items-start gap-3">
                              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] font-mono text-[14px] font-semibold text-[var(--dc-text-2)]">
                                {(item.displayName || item.slug)[0].toUpperCase()}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-[14px] font-semibold text-[var(--dc-text)]">
                                    {item.displayName}
                                  </span>
                                  {item.version && (
                                    <span className="shrink-0 rounded bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--dc-muted)]">
                                      v{item.version.replace(/^v/, "")}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 truncate text-[11.5px] text-[var(--dc-subtle)]">
                                  {item.ownerName} · ClawHub
                                </div>
                              </div>
                            </div>
                            {item.summary && (
                              <p className="mt-2.5 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--dc-text-2)]">
                                {item.summary}
                              </p>
                            )}
                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                              {item.featured && (
                                <span className="rounded-md bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-medium text-blue-700">
                                  精选
                                </span>
                              )}
                              {item.categories.slice(0, 2).map((cat) => (
                                <span key={cat} className="rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 text-[10.5px] text-[var(--dc-muted)]">
                                  {cat}
                                </span>
                              ))}
                            </div>
                          </div>

                          <div className="mt-3.5 flex items-center justify-between border-t border-[var(--dc-border)] pt-3">
                            <div className="flex items-center gap-2.5 font-mono text-[11px] text-[var(--dc-subtle)]">
                              <span>↓ {fmtInstalls(item.downloads) || "0"}</span>
                              {item.stars > 0 && (
                                <span className="inline-flex items-center gap-0.5">
                                  <Star className="w-3 h-3" /> {item.stars}
                                </span>
                              )}
                            </div>
                            {isInstalled ? (
                              <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-[12px] font-medium text-emerald-700">
                                <Check className="h-3.5 w-3.5" /> 已安装
                              </span>
                            ) : (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void installClawHubSkill(item.slug, "user", item.ownerHandle);
                                }}
                                disabled={isBusy}
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--dc-text-2)] hover:border-[var(--dc-border-strong)] hover:bg-[var(--dc-hover)] disabled:opacity-50 cursor-pointer"
                              >
                                {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                                <span>安装</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {!remoteLoading && clawhubNextCursor && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      onClick={() => void loadMoreClawHub()}
                      disabled={loadingMore}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-2 text-[12.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{loadingMore ? "正在加载更多..." : `加载更多技能（已加载 ${clawhubSkills.length} 项）`}</span>
                    </button>
                  </div>
                )}
              </div>
            ) : skillSource === "featured" ? (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  {SKILL_CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      onClick={() => setSkillCat(cat)}
                      className={`rounded-lg px-3 py-1 text-[12.5px] transition-colors cursor-pointer ${
                        skillCat === cat
                          ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                          : "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)] hover:bg-zinc-200/70 hover:text-[var(--dc-text)]"
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                <div className="text-[12px] text-[var(--dc-subtle)]">共 {filteredSkills.length} 个精选工程技能</div>

                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
                  {filteredSkills.map((s) => {
                    const isInstalled = installedSkillNames.has(s.name.toLowerCase());
                    const isBusy = installingSkill === s.name;
                    return (
                      <div
                        key={s.name}
                        onClick={() => openPresetSkillDetail(s)}
                        className="flex flex-col justify-between rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4 transition-all hover:border-[var(--dc-border-strong)] hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)] cursor-pointer"
                      >
                        <div>
                          <div className="flex items-start gap-3">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] font-mono text-[14px] font-semibold text-[var(--dc-text-2)]">
                              {s.name[0].toUpperCase()}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[14px] font-semibold text-[var(--dc-text)]">{s.title}</span>
                                <span className="shrink-0 rounded bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--dc-muted)]">
                                  {s.version}
                                </span>
                              </div>
                              <div className="mt-0.5 text-[11.5px] text-[var(--dc-subtle)]">
                                {s.author} · /{s.name}
                              </div>
                            </div>
                          </div>
                          <p className="mt-3 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--dc-text-2)]">{s.desc}</p>
                          <div className="mt-3 flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                              <ShieldCheck className="h-3 w-3" /> 官方验证
                            </span>
                            {s.tags.map((t) => (
                              <span key={t} className="rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)]">
                                {t}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div className="mt-4 flex items-center justify-between border-t border-[var(--dc-border)] pt-3">
                          <span className="font-mono text-[11px] text-[var(--dc-subtle)]">{s.category}</span>
                          {isInstalled ? (
                            <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-[12px] font-medium text-emerald-700">
                              <Check className="h-3.5 w-3.5" /> 已安装
                            </span>
                          ) : (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                void installSkillPreset(s);
                              }}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--dc-text-2)] hover:border-[var(--dc-border-strong)] hover:bg-[var(--dc-hover)] disabled:opacity-50 cursor-pointer"
                            >
                              {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                              <span>安装</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {["agent", "react", "typescript", "python", "ui", "git", "testing", "security"].map((topic) => (
                    <button
                      key={topic}
                      onClick={() => setSearch(topic)}
                      className={`rounded-lg px-2.5 py-1 font-mono text-[12px] transition-colors cursor-pointer ${
                        (search.trim().toLowerCase() || "agent") === topic
                          ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                          : "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)] hover:bg-zinc-200/70"
                      }`}
                    >
                      {topic}
                    </button>
                  ))}
                </div>
                {remoteError && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-[12.5px] text-rose-700">
                    {remoteError}
                  </div>
                )}
                {remoteLoading ? (
                  <div className="flex items-center justify-center py-16 text-[13px] text-[var(--dc-subtle)]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在从 Skills.sh 拉取在线技能...
                  </div>
                ) : remoteSkills.length === 0 ? (
                  <div className="py-16 text-center text-[13px] text-[var(--dc-subtle)]">未找到匹配的 Skills.sh 技能</div>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
                    {remoteSkills.map((item) => {
                      const isInstalled = installedSkillNames.has(item.skillId.toLowerCase());
                      const isBusy = installingSkill === item.id;
                      return (
                        <div
                          key={item.id}
                          onClick={() => void openSkillsShDetail(item)}
                          className="flex flex-col justify-between rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4 transition-all hover:border-[var(--dc-border-strong)] hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)] cursor-pointer"
                        >
                          <div className="flex items-start gap-3">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] font-mono text-[14px] font-semibold text-[var(--dc-text-2)]">
                              {(item.name || "S")[0].toUpperCase()}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[14px] font-semibold text-[var(--dc-text)]">{item.name}</div>
                              <div className="mt-0.5 truncate font-mono text-[11.5px] text-[var(--dc-subtle)]">
                                Skills.sh · {item.source}
                              </div>
                            </div>
                          </div>

                          <div className="mt-4 flex items-center justify-between border-t border-[var(--dc-border)] pt-3">
                            <span className="font-mono text-[11.5px] text-[var(--dc-subtle)]">
                              {item.installs ? `↓ ${fmtInstalls(item.installs)}` : "社区技能"}
                            </span>
                            {isInstalled ? (
                              <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-[12px] font-medium text-emerald-700">
                                <Check className="h-3.5 w-3.5" /> 已安装
                              </span>
                            ) : (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void installRemoteSkill(item);
                                }}
                                disabled={isBusy}
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--dc-text-2)] hover:border-[var(--dc-border-strong)] hover:bg-[var(--dc-hover)] disabled:opacity-50 cursor-pointer"
                              >
                                {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                                <span>安装</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
);
