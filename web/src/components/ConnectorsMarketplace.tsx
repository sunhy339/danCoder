import React, { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  Download,
  ExternalLink,
  Globe,
  Info,
  Loader2,
  Package,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { AppState } from "../types";
import { SkillDetailView, type SkillDetailPayload } from "./SkillDetailView";
import { SelfEvolutionPanel } from "./SelfEvolutionPanel";
import { PluginBundleSection } from "./PluginBundleSection";
import { HostedConnectorsView } from "./HostedConnectorsView";
import { useEscapeKey } from "../lib/keyboard";
import { InstalledHubTab, MarketplaceModals, type McpModalState } from "../features/connectors";

import {
  CONNECTOR_CATEGORIES,
  CONNECTOR_PRESETS,
  SKILL_CATEGORIES,
  SKILL_PRESETS,
  fmtInstalls,
  type ClawHubSkillCard,
  type ConnectorEnvField,
  type ConnectorPreset,
  type McpServerEntry,
  type RemoteMcpItem,
  type RemoteSkillItem,
  type SkillEntry,
  type SkillPreset,
} from "../data/connectorsCatalog";


export const ConnectorsMarketplace: React.FC<{
  state: AppState;
  onQuickCommand: (cmd: string) => void;
  onPrefillInput?: (text: string) => void;
}> = ({ state, onQuickCommand, onPrefillInput }) => {
  const [tab, setTab] = useState<"connectors" | "skills" | "mine" | "evolve">("connectors");
  const [mineSubTab, setMineSubTab] = useState<"skills" | "mcp" | "plugins">("skills");
  const [connSource, setConnSource] = useState<"hosted" | "featured" | "registry">("hosted");
  const [skillSource, setSkillSource] = useState<"clawhub" | "skillsh" | "featured">("clawhub");
  const [search, setSearch] = useState("");
  const [connCat, setConnCat] = useState<string>("全部");
  const [skillCat, setSkillCat] = useState<string>("全部");
  const [showTipBanner, setShowTipBanner] = useState(true);

  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerEntry[]>([]);
  const [remoteMcps, setRemoteMcps] = useState<RemoteMcpItem[]>([]);
  const [mcpNextCursor, setMcpNextCursor] = useState<string | null>(null);
  const [registryType, setRegistryType] = useState<"all" | "remote" | "package">("all");
  const [registryRefreshTick, setRegistryRefreshTick] = useState(0);
  const [registryPage, setRegistryPage] = useState(1);
  const [remoteSkills, setRemoteSkills] = useState<RemoteSkillItem[]>([]);
  const [clawhubSkills, setClawhubSkills] = useState<ClawHubSkillCard[]>([]);
  const [clawhubNextCursor, setClawhubNextCursor] = useState<string | null>(null);
  const [clawhubSort, setClawhubSort] = useState<"downloads" | "updated" | "stars">("downloads");
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [mineSkillQuery, setMineSkillQuery] = useState("");
  const [mineSkillScope, setMineSkillScope] = useState<"all" | "user" | "project">("all");
  const [installingSkill, setInstallingSkill] = useState<string | null>(null);
  const [activeSkillDetail, setActiveSkillDetail] = useState<SkillDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Connector Detail / Add MCP Modal
  const [mcpModal, setMcpModal] = useState<McpModalState | null>(null);
  const [savingMcp, setSavingMcp] = useState(false);

  // Custom Skill Modal
  const [showSkillModal, setShowSkillModal] = useState(false);
  const [skillName, setSkillName] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillBody, setSkillBody] = useState("");

  // Mini-Cordis plugin scaffold modal
  const [showPluginModal, setShowPluginModal] = useState(false);

  useEscapeKey(Boolean(mcpModal), () => setMcpModal(null));
  useEscapeKey(showPluginModal, () => setShowPluginModal(false));
  const [newPluginName, setNewPluginName] = useState("");
  const [newPluginDesc, setNewPluginDesc] = useState("");

  const loadSkills = async () => {
    try {
      const res = await fetch("/api/skills");
      const data = (await res.json()) as { skills?: SkillEntry[] };
      setSkills(data.skills ?? []);
    } catch {
      // ignore
    }
  };

  const loadMcpList = async () => {
    try {
      const res = await fetch("/api/mcp-list");
      const data = (await res.json()) as { servers?: McpServerEntry[] };
      setMcpServers(data.servers ?? []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadSkills();
    void loadMcpList();
  }, [state.workspaceRoot, tab]);

  // Live online MCP Registry search & paginated browse
  useEffect(() => {
    if (tab !== "connectors" || connSource !== "registry") return;
    let cancelled = false;
    setRemoteLoading(true);
    setRemoteError(null);
    setMcpNextCursor(null);
    setRegistryPage(1);
    const t = setTimeout(() => {
      fetch(
        `/api/marketplace/mcp?q=${encodeURIComponent(search.trim())}&type=${encodeURIComponent(registryType)}`,
      )
        .then((r) => r.json())
        .then((d: { servers?: RemoteMcpItem[]; nextCursor?: string; error?: string }) => {
          if (cancelled) return;
          setRemoteMcps(d.servers ?? []);
          setMcpNextCursor(d.nextCursor || null);
          setRemoteError(d.error || null);
        })
        .catch((err) => {
          if (!cancelled) setRemoteError((err as Error).message);
        })
        .finally(() => {
          if (!cancelled) setRemoteLoading(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [tab, connSource, search, registryType, registryRefreshTick]);

  const loadMoreMcps = async (replacePage = false) => {
    if (!mcpNextCursor || loadingMore) return;
    const reqQuery = search.trim();
    const reqType = registryType;
    setLoadingMore(true);
    try {
      const r = await fetch(
        `/api/marketplace/mcp?q=${encodeURIComponent(reqQuery)}&type=${encodeURIComponent(reqType)}&cursor=${encodeURIComponent(mcpNextCursor)}`,
      );
      const d = (await r.json()) as { servers?: RemoteMcpItem[]; nextCursor?: string; error?: string };
      // Discard stale pagination response if user changed search/type mid-flight
      if (reqQuery !== search.trim() || reqType !== registryType) return;
      if (d.error) {
        toast.error(d.error);
      } else {
        const incoming = d.servers ?? [];
        if (replacePage) {
          setRemoteMcps(incoming);
        } else {
          setRemoteMcps((prev) => {
            const seen = new Set(prev.map((x) => `${x.id}:${x.target}`));
            const appended = incoming.filter((x) => !seen.has(`${x.id}:${x.target}`));
            return [...prev, ...appended];
          });
        }
        setRegistryPage((p) => p + 1);
        setMcpNextCursor(d.nextCursor || null);
      }
    } catch {
      toast.error("加载更多 MCP 服务失败");
    } finally {
      setLoadingMore(false);
    }
  };

  // Live online ClawHub search & popular list
  useEffect(() => {
    if (tab !== "skills" || skillSource !== "clawhub") return;
    let cancelled = false;
    setRemoteLoading(true);
    setRemoteError(null);
    setClawhubNextCursor(null);
    const q = search.trim();
    const t = setTimeout(() => {
      fetch(`/api/marketplace/clawhub?q=${encodeURIComponent(q)}&sort=${encodeURIComponent(clawhubSort)}`)
        .then((r) => r.json())
        .then((d: { skills?: ClawHubSkillCard[]; nextCursor?: string; error?: string }) => {
          if (cancelled) return;
          setClawhubSkills(d.skills ?? []);
          setClawhubNextCursor(d.nextCursor || null);
          setRemoteError(d.error || null);
        })
        .catch((err) => {
          if (!cancelled) setRemoteError((err as Error).message);
        })
        .finally(() => {
          if (!cancelled) setRemoteLoading(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [tab, skillSource, search, clawhubSort]);

  const loadMoreClawHub = async () => {
    if (!clawhubNextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await fetch(
        `/api/marketplace/clawhub?q=${encodeURIComponent(search.trim())}&sort=${encodeURIComponent(clawhubSort)}&cursor=${encodeURIComponent(clawhubNextCursor)}`,
      );
      const d = (await r.json()) as { skills?: ClawHubSkillCard[]; nextCursor?: string; error?: string };
      if (d.error) {
        toast.error(d.error);
      } else {
        setClawhubSkills((prev) => {
          const seen = new Set(prev.map((x) => `${x.ownerHandle}:${x.slug}`));
          const appended = (d.skills ?? []).filter((x) => !seen.has(`${x.ownerHandle}:${x.slug}`));
          return [...prev, ...appended];
        });
        setClawhubNextCursor(d.nextCursor || null);
      }
    } catch {
      toast.error("加载更多技能失败");
    } finally {
      setLoadingMore(false);
    }
  };

  // Live online Skills.sh search
  useEffect(() => {
    if (tab !== "skills" || skillSource !== "skillsh") return;
    let cancelled = false;
    setRemoteLoading(true);
    setRemoteError(null);
    const q = search.trim() || "agent";
    const t = setTimeout(() => {
      fetch(`/api/marketplace/skills?q=${encodeURIComponent(q)}`)
        .then((r) => r.json())
        .then((d: { skills?: RemoteSkillItem[]; error?: string }) => {
          if (cancelled) return;
          setRemoteSkills(d.skills ?? []);
          setRemoteError(d.error || null);
        })
        .catch((err) => {
          if (!cancelled) setRemoteError((err as Error).message);
        })
        .finally(() => {
          if (!cancelled) setRemoteLoading(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [tab, skillSource, search]);

  const openClawHubDetail = async (slug: string, owner?: string) => {
    setDetailLoading(true);
    try {
      const ownerQuery = owner ? `&owner=${encodeURIComponent(owner)}` : "";
      const r = await fetch(`/api/marketplace/clawhub/detail?slug=${encodeURIComponent(slug)}${ownerQuery}`);
      const d = (await r.json()) as { detail?: SkillDetailPayload; error?: string };
      if (r.ok && d.detail) {
        setActiveSkillDetail(d.detail);
      } else {
        toast.error(d.error || "加载技能详情失败");
      }
    } catch {
      toast.error("加载技能详情失败");
    } finally {
      setDetailLoading(false);
    }
  };

  const openSkillsShDetail = async (item: RemoteSkillItem) => {
    setDetailLoading(true);
    try {
      const r = await fetch(
        `/api/marketplace/skills/detail?source=${encodeURIComponent(item.source)}&skillId=${encodeURIComponent(item.skillId)}&installs=${item.installs ?? 0}`,
      );
      const d = (await r.json()) as { detail?: SkillDetailPayload; error?: string };
      if (r.ok && d.detail) {
        setActiveSkillDetail(d.detail);
      } else {
        toast.error(d.error || "加载技能详情失败");
      }
    } catch {
      toast.error("加载技能详情失败");
    } finally {
      setDetailLoading(false);
    }
  };

  const openLocalSkillDetail = async (name: string) => {
    setDetailLoading(true);
    try {
      const r = await fetch(`/api/skills/detail?name=${encodeURIComponent(name)}`);
      const d = (await r.json()) as { detail?: SkillDetailPayload; error?: string };
      if (r.ok && d.detail) {
        setActiveSkillDetail(d.detail);
      } else {
        toast.error(d.error || "加载本地技能详情失败");
      }
    } catch {
      toast.error("加载本地技能详情失败");
    } finally {
      setDetailLoading(false);
    }
  };

  const openPresetSkillDetail = (preset: SkillPreset) => {
    setActiveSkillDetail({
      sourceKind: "preset",
      slug: preset.name,
      displayName: preset.title,
      summary: preset.desc,
      version: preset.version,
      author: preset.author,
      sourceLabel: "DanCoder 官方精选",
      license: "MIT",
      category: preset.category,
      tags: preset.tags,
      featured: true,
      stats: { downloads: 0, installs: 0, stars: 0, fileCount: 1 },
      skillMd: preset.body,
      frontmatter: { name: preset.name, description: preset.desc, userInvocable: true, extra: {} },
      files: [{ path: "SKILL.md", size: preset.body.length }],
      changelog: [],
      security: { status: "clean", dimensions: [], localRisks: [] },
    });
  };

  const installClawHubSkill = async (slug: string, scope: "user" | "project" = "user", owner?: string) => {
    if (installingSkill) return;
    setInstallingSkill(slug);
    try {
      const res = await fetch("/api/marketplace/clawhub/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, scope, owner }),
      });
      const data = (await res.json()) as { ok?: boolean; name?: string; filesInstalled?: number; error?: string };
      if (res.ok && data.ok) {
        toast.success(`已安装 /${data.name || slug}（共写入 ${data.filesInstalled ?? 1} 个文件）`);
        await loadSkills();
      } else {
        toast.error(data.error || "安装失败");
      }
    } catch {
      toast.error("安装请求失败");
    } finally {
      setInstallingSkill(null);
    }
  };

  const installRemoteSkill = async (item: RemoteSkillItem, scope: "user" | "project" = "user") => {
    if (installingSkill) return;
    setInstallingSkill(item.id);
    try {
      const res = await fetch("/api/marketplace/skills/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: item.source, skillId: item.skillId, scope }),
      });
      const data = (await res.json()) as { ok?: boolean; name?: string; error?: string };
      if (res.ok && data.ok) {
        toast.success(`已从 Skills.sh 安装技能 /${data.name || item.skillId}`);
        await loadSkills();
      } else {
        toast.error(data.error || "安装失败");
      }
    } catch {
      toast.error("安装请求失败");
    } finally {
      setInstallingSkill(null);
    }
  };

  const installedSkillNames = useMemo(() => new Set(skills.map((s) => s.name.toLowerCase())), [skills]);

  const filteredConnectors = useMemo(() => {
    const q = search.trim().toLowerCase();
    return CONNECTOR_PRESETS.filter((c) => {
      if (connCat !== "全部" && c.category !== connCat) return false;
      if (!q) return true;
      return c.name.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q) || c.category.includes(q);
    });
  }, [search, connCat]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    return SKILL_PRESETS.filter((s) => {
      if (skillCat !== "全部" && s.category !== skillCat) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.desc.toLowerCase().includes(q) ||
        s.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [search, skillCat]);

  const installSkillPreset = async (preset: SkillPreset, scope: "user" | "project" = "project") => {
    if (installingSkill) return;
    setInstallingSkill(preset.name);
    try {
      const res = await fetch("/api/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: preset.name,
          description: preset.desc,
          content: preset.body,
          scope,
        }),
      });
      if (res.ok) {
        toast.success(`已安装技能 /${preset.name}`);
        await loadSkills();
      } else {
        toast.error("安装技能失败");
      }
    } catch {
      toast.error("网络请求失败");
    } finally {
      setInstallingSkill(null);
    }
  };

  const handleCreateCustomSkill = async () => {
    if (!skillName.trim()) return;
    const res = await fetch("/api/skills", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: skillName.trim(),
        description: skillDesc.trim() || "自定义工作流技能",
        content: skillBody.trim() || "# 执行步骤\n1. 检查目标文件。\n2. 严谨修改并验证。",
      }),
    });
    if (res.ok) {
      toast.success(`已保存 Skill: /${skillName.trim()}`);
      setSkillName("");
      setSkillDesc("");
      setSkillBody("");
      setShowSkillModal(false);
      await loadSkills();
    }
  };

  const handleSaveMcp = async () => {
    if (!mcpModal || !mcpModal.name.trim() || !mcpModal.target.trim()) return;
    setSavingMcp(true);
    try {
      const target = mcpModal.target.trim();
      const isUrl = /^https?:\/\//i.test(target);
      const parts = target.split(/\s+/);
      const env = mcpModal.envValues && Object.keys(mcpModal.envValues).length > 0 ? mcpModal.envValues : undefined;
      const body = isUrl
        ? { name: mcpModal.name.trim(), url: target }
        : { name: mcpModal.name.trim(), command: parts[0], args: parts.slice(1), env };
      const res = await fetch("/api/mcp-add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (res.ok) {
        toast.success(`已添加连接器 ${mcpModal.displayName || mcpModal.name.trim()}`);
        setMcpModal(null);
        await loadMcpList();
      } else {
        toast.error(data.error || "添加连接器失败");
      }
    } catch {
      toast.error("保存连接器失败");
    } finally {
      setSavingMcp(false);
    }
  };

  const handleToggleMcp = async (name: string, nextDisabled: boolean) => {
    try {
      const res = await fetch("/api/mcp-toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, disabled: nextDisabled }),
      });
      if (res.ok) {
        await loadMcpList();
        toast.success(nextDisabled ? `已停用 MCP: ${name}` : `已启用 MCP: ${name}`);
      } else {
        toast.error("切换 MCP 状态失败");
      }
    } catch {
      toast.error("切换 MCP 状态失败");
    }
  };

  const handleDeleteMcp = async (name: string) => {
    try {
      const res = await fetch("/api/mcp", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (res.ok) {
        await loadMcpList();
      } else {
        toast.error("移除连接器失败");
      }
    } catch {
      toast.error("移除连接器失败");
    }
  };

  const handleScaffoldPlugin = () => {
    if (!newPluginName.trim()) return;
    onQuickCommand(`/plugins scaffold ${newPluginName.trim()} ${newPluginDesc.trim()}`);
    setNewPluginName("");
    setNewPluginDesc("");
    setShowPluginModal(false);
  };

  const installedTotal = skills.length + mcpServers.length + state.plugins.length;

  const installedMcpNames = useMemo(() => new Set(mcpServers.map((m) => m.name.toLowerCase())), [mcpServers]);

  if (activeSkillDetail) {
    const isInstalled = installedSkillNames.has(activeSkillDetail.slug.toLowerCase());
    return (
      <SkillDetailView
        detail={activeSkillDetail}
        installed={isInstalled}
        installing={installingSkill === activeSkillDetail.slug}
        onBack={() => setActiveSkillDetail(null)}
        onInstall={async (scope) => {
          if (activeSkillDetail.sourceKind === "clawhub") {
            await installClawHubSkill(activeSkillDetail.slug, scope, activeSkillDetail.authorHandle);
          } else if (activeSkillDetail.sourceKind === "skillsh" && activeSkillDetail.repoSource) {
            await installRemoteSkill(
              {
                id: `${activeSkillDetail.repoSource}/${activeSkillDetail.slug}`,
                source: activeSkillDetail.repoSource,
                skillId: activeSkillDetail.slug,
                name: activeSkillDetail.displayName,
              },
              scope,
            );
          } else if (activeSkillDetail.sourceKind === "preset") {
            const preset = SKILL_PRESETS.find((p) => p.name === activeSkillDetail.slug);
            if (preset) await installSkillPreset(preset, scope);
          }
        }}
        onUninstall={async () => {
          const r = await fetch("/api/skills", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: activeSkillDetail.slug }),
          });
          const d = (await r.json()) as { ok?: boolean; error?: string };
          if (r.ok && d.ok) {
            toast.success(`已卸载技能 /${activeSkillDetail.slug}`);
            await loadSkills();
            setActiveSkillDetail(null);
          } else {
            toast.error(d.error || "卸载失败");
          }
        }}
        onUseSkill={(slug) => {
          if (onPrefillInput) {
            onPrefillInput(`/${slug} `);
          } else {
            onQuickCommand(`/${slug}`);
          }
        }}
      />
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-white px-8 py-7 relative">
      {detailLoading && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-white/60 backdrop-blur-[1px]">
          <div className="inline-flex items-center gap-2 rounded-xl border border-[#E5E5E5] bg-white px-4 py-2.5 text-[13px] font-medium text-[#222] shadow-lg">
            <Loader2 className="w-4 h-4 animate-spin text-[#111]" />
            <span>正在加载技能详情与安全报告...</span>
          </div>
        </div>
      )}
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Top Marketplace Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[21px] font-semibold tracking-tight text-zinc-900">技能·连接器</h1>
            <p className="mt-1 text-[13px] text-zinc-500">
              {tab === "connectors"
                ? "连接常用开发、检索与协作服务（MCP），一键写入本地配置。"
                : tab === "skills"
                  ? "浏览精选工程技能（SKILL.md），一键安装到当前项目即可通过 /命令 调用。"
                  : "管理已安装的本地技能、Mini-Cordis 热插拔插件与 MCP 连接器。"}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-xl border border-zinc-200/90 bg-[#F4F4F5] p-0.5 text-[12.5px]">
              <button
                onClick={() => {
                  setTab("connectors");
                  setSearch("");
                }}
                className={`rounded-lg px-3.5 py-1.5 transition-all cursor-pointer ${
                  tab === "connectors"
                    ? "bg-white font-medium text-zinc-900 shadow-2xs"
                    : "text-zinc-500 hover:text-zinc-800"
                }`}
              >
                连接器
              </button>
              <button
                onClick={() => {
                  setTab("skills");
                  setSearch("");
                }}
                className={`rounded-lg px-3.5 py-1.5 transition-all cursor-pointer ${
                  tab === "skills"
                    ? "bg-white font-medium text-zinc-900 shadow-2xs"
                    : "text-zinc-500 hover:text-zinc-800"
                }`}
              >
                技能
              </button>
            </div>

            <button
              onClick={() => setTab("mine")}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-[12.5px] font-medium transition-all cursor-pointer ${
                tab === "mine"
                  ? "border-zinc-900 bg-zinc-900 text-white"
                  : "border-zinc-200/90 bg-white text-zinc-700 hover:bg-zinc-50"
              }`}
            >
              <Package className="h-3.5 w-3.5" />
              <span>我的已安装</span>
              {installedTotal > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.2 font-mono text-[10.5px] ${
                    tab === "mine" ? "bg-white/20 text-white" : "bg-zinc-100 text-zinc-600"
                  }`}
                >
                  {installedTotal}
                </span>
              )}
            </button>

            <button
              onClick={() => setTab("evolve")}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-[12.5px] font-medium transition-all cursor-pointer ${
                tab === "evolve"
                  ? "border-zinc-900 bg-zinc-900 text-white"
                  : "border-zinc-200/90 bg-white text-zinc-700 hover:bg-zinc-50"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>自我进化</span>
            </button>
          </div>
        </div>

        {/* TAB 4: Controlled Self-Evolution (RSI) */}
        {tab === "evolve" && <SelfEvolutionPanel onSkillsMutated={() => void loadSkills()} />}

        {/* TAB 1: Connectors Marketplace */}
        {tab === "connectors" && (
          <>
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex rounded-xl border border-zinc-200/90 bg-[#F4F4F5] p-0.5 text-[12px]">
                <button
                  onClick={() => setConnSource("hosted")}
                  className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    connSource === "hosted" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  云端连接器
                </button>
                <button
                  onClick={() => setConnSource("featured")}
                  className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    connSource === "featured" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  本地预设
                </button>
                <button
                  onClick={() => setConnSource("registry")}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    connSource === "registry" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Globe className="h-3.5 w-3.5 text-blue-600" />
                  <span>官方 MCP Registry</span>
                </button>
              </div>
              <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-zinc-200/90 bg-white px-3.5 py-2 focus-within:border-zinc-400 transition-colors">
                <Search className="h-4 w-4 text-zinc-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={connSource === "registry" ? "实时搜索官方 MCP Registry..." : "搜索精选连接器..."}
                  className="w-full bg-transparent text-[13px] text-zinc-800 placeholder-zinc-400 outline-none"
                />
              </div>
              <button
                onClick={() => setMcpModal({ name: "", target: "" })}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200/90 bg-white px-3.5 py-2 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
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
                          ? "bg-zinc-900 font-medium text-white"
                          : "bg-[#F4F4F5] text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900"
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
                        className="group flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)] cursor-pointer"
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
                                <span className="truncate text-[14.5px] font-semibold text-zinc-900">{c.name}</span>
                                {added && (
                                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                                    已添加
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-500">{c.desc}</p>
                            </div>
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              openDetail();
                            }}
                            title={`查看并添加 ${c.name}`}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-zinc-200/90 bg-white text-zinc-500 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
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
                            ? "bg-zinc-900 font-medium text-white"
                            : "bg-[#F4F4F5] text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2 text-[12px] text-zinc-500">
                    <span>第 {registryPage} 页 · 当前 {remoteMcps.length} 项</span>
                    <button
                      type="button"
                      onClick={() => setRegistryRefreshTick((n) => n + 1)}
                      disabled={remoteLoading}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[12px] text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${remoteLoading ? "animate-spin" : ""}`} />
                      <span>刷新</span>
                    </button>
                    {mcpNextCursor && (
                      <button
                        type="button"
                        onClick={() => void loadMoreMcps(true)}
                        disabled={loadingMore || remoteLoading}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[12px] text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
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
                  <div className="flex items-center justify-center py-16 text-[13px] text-zinc-400">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在检索官方 MCP Registry...
                  </div>
                ) : remoteMcps.length === 0 ? (
                  <div className="py-16 text-center text-[13px] text-zinc-400">未找到匹配的在线 MCP 服务</div>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
                    {remoteMcps.map((m) => {
                      const added = installedMcpNames.has(m.id.toLowerCase());
                      const isRemote = m.transport === "remote" || /^https?:\/\//i.test(m.target);
                      return (
                        <div
                          key={m.id + m.target}
                          className="flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)]"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-[14px] font-semibold text-zinc-900">{m.name}</span>
                                <span
                                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    isRemote
                                      ? "bg-blue-50 text-blue-700"
                                      : "bg-zinc-100 text-zinc-600"
                                  }`}
                                >
                                  {isRemote ? "云端远程" : "本地包"}
                                </span>
                                {m.version && (
                                  <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
                                    v{m.version}
                                  </span>
                                )}
                                {added && (
                                  <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                                    已添加
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-500">{m.desc}</p>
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
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-zinc-200/90 bg-white text-zinc-500 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 cursor-pointer"
                            >
                              {added ? <Check className="h-4 w-4 text-emerald-600" /> : <Plus className="h-4 w-4" />}
                            </button>
                          </div>
                          <div className="mt-3 truncate rounded-lg bg-[#FAFAFA] px-2.5 py-1 font-mono text-[11px] text-zinc-400">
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
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200/90 bg-white px-4 py-2 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
                    >
                      {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{loadingMore ? "正在加载下一页..." : `加载更多 MCP 服务（已加载 ${remoteMcps.length} 项）`}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadMoreMcps(true)}
                      disabled={loadingMore}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200/90 bg-zinc-50 px-3.5 py-2 text-[12.5px] font-medium text-zinc-600 hover:bg-zinc-100 disabled:opacity-50 cursor-pointer"
                    >
                      <span>换一批（下一页）→</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {/* TAB 2: Skills Marketplace */}
        {tab === "skills" && (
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
              <div className="inline-flex rounded-xl border border-zinc-200/90 bg-[#F4F4F5] p-0.5 text-[12px]">
                <button
                  onClick={() => setSkillSource("clawhub")}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    skillSource === "clawhub" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5 text-blue-600" />
                  <span>ClawHub 市场</span>
                </button>
                <button
                  onClick={() => setSkillSource("skillsh")}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    skillSource === "skillsh" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Globe className="h-3.5 w-3.5 text-emerald-600" />
                  <span>Skills.sh</span>
                </button>
                <button
                  onClick={() => setSkillSource("featured")}
                  className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    skillSource === "featured" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  官方精选
                </button>
              </div>
              <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-zinc-200/90 bg-white px-3.5 py-2 focus-within:border-zinc-400 transition-colors">
                <Search className="h-4 w-4 text-zinc-400" />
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
                  className="w-full bg-transparent text-[13px] text-zinc-800 placeholder-zinc-400 outline-none"
                />
              </div>
              <button
                onClick={() => setShowSkillModal(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200/90 bg-white px-3.5 py-2 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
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
                            ? "bg-zinc-900 font-medium text-white"
                            : "bg-[#F4F4F5] text-zinc-600 hover:bg-zinc-200/70"
                        }`}
                      >
                        {topic || "热门推荐"}
                      </button>
                    ))}
                  </div>
                  {!search.trim() && (
                    <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-[#F4F4F5] p-0.5 text-[11.5px]">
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
                              ? "bg-white font-medium text-zinc-900 shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                              : "text-zinc-500 hover:text-zinc-800"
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
                  <div className="flex items-center justify-center py-16 text-[13px] text-zinc-400">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在从 ClawHub 拉取在线技能...
                  </div>
                ) : clawhubSkills.length === 0 ? (
                  <div className="py-16 text-center text-[13px] text-zinc-400">未找到匹配的 ClawHub 技能</div>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
                    {clawhubSkills.map((item) => {
                      const isInstalled = installedSkillNames.has(item.slug.toLowerCase());
                      const isBusy = installingSkill === item.slug;
                      return (
                        <div
                          key={`${item.ownerHandle}:${item.slug}`}
                          onClick={() => void openClawHubDetail(item.slug, item.ownerHandle)}
                          className="flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.05)] cursor-pointer"
                        >
                          <div>
                            <div className="flex items-start gap-3">
                              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-200/80 bg-[#FAFAFA] font-mono text-[14px] font-semibold text-zinc-700">
                                {(item.displayName || item.slug)[0].toUpperCase()}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-[14px] font-semibold text-zinc-900">
                                    {item.displayName}
                                  </span>
                                  {item.version && (
                                    <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
                                      v{item.version.replace(/^v/, "")}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 truncate text-[11.5px] text-zinc-400">
                                  {item.ownerName} · ClawHub
                                </div>
                              </div>
                            </div>
                            {item.summary && (
                              <p className="mt-2.5 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-600">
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
                                <span key={cat} className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[10.5px] text-zinc-500">
                                  {cat}
                                </span>
                              ))}
                            </div>
                          </div>

                          <div className="mt-3.5 flex items-center justify-between border-t border-zinc-100 pt-3">
                            <div className="flex items-center gap-2.5 font-mono text-[11px] text-zinc-400">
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
                                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1 text-[12px] font-medium text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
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
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200/90 bg-white px-4 py-2 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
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
                          ? "bg-zinc-900 font-medium text-white"
                          : "bg-[#F4F4F5] text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900"
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                <div className="text-[12px] text-zinc-400">共 {filteredSkills.length} 个精选工程技能</div>

                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
                  {filteredSkills.map((s) => {
                    const isInstalled = installedSkillNames.has(s.name.toLowerCase());
                    const isBusy = installingSkill === s.name;
                    return (
                      <div
                        key={s.name}
                        onClick={() => openPresetSkillDetail(s)}
                        className="flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)] cursor-pointer"
                      >
                        <div>
                          <div className="flex items-start gap-3">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-200/80 bg-[#FAFAFA] font-mono text-[14px] font-semibold text-zinc-700">
                              {s.name[0].toUpperCase()}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[14px] font-semibold text-zinc-900">{s.title}</span>
                                <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
                                  {s.version}
                                </span>
                              </div>
                              <div className="mt-0.5 text-[11.5px] text-zinc-400">
                                {s.author} · /{s.name}
                              </div>
                            </div>
                          </div>
                          <p className="mt-3 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-600">{s.desc}</p>
                          <div className="mt-3 flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                              <ShieldCheck className="h-3 w-3" /> 官方验证
                            </span>
                            {s.tags.map((t) => (
                              <span key={t} className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-500">
                                {t}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div className="mt-4 flex items-center justify-between border-t border-zinc-100 pt-3">
                          <span className="font-mono text-[11px] text-zinc-400">{s.category}</span>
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
                              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1 text-[12px] font-medium text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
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
                          ? "bg-zinc-900 font-medium text-white"
                          : "bg-[#F4F4F5] text-zinc-600 hover:bg-zinc-200/70"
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
                  <div className="flex items-center justify-center py-16 text-[13px] text-zinc-400">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在从 Skills.sh 拉取在线技能...
                  </div>
                ) : remoteSkills.length === 0 ? (
                  <div className="py-16 text-center text-[13px] text-zinc-400">未找到匹配的 Skills.sh 技能</div>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
                    {remoteSkills.map((item) => {
                      const isInstalled = installedSkillNames.has(item.skillId.toLowerCase());
                      const isBusy = installingSkill === item.id;
                      return (
                        <div
                          key={item.id}
                          onClick={() => void openSkillsShDetail(item)}
                          className="flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)] cursor-pointer"
                        >
                          <div className="flex items-start gap-3">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-200/80 bg-[#FAFAFA] font-mono text-[14px] font-semibold text-zinc-700">
                              {(item.name || "S")[0].toUpperCase()}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[14px] font-semibold text-zinc-900">{item.name}</div>
                              <div className="mt-0.5 truncate font-mono text-[11.5px] text-zinc-400">
                                Skills.sh · {item.source}
                              </div>
                            </div>
                          </div>

                          <div className="mt-4 flex items-center justify-between border-t border-zinc-100 pt-3">
                            <span className="font-mono text-[11.5px] text-zinc-400">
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
                                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1 text-[12px] font-medium text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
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
        )}

        {/* TAB 3: My Installed — Clean Sub-Tabs (Skills / Connectors / Plugins) */}
        {tab === "mine" && (
          <InstalledHubTab
            state={state}
            skills={skills}
            mcpServers={mcpServers}
            mineSubTab={mineSubTab}
            setMineSubTab={setMineSubTab}
            mineSkillScope={mineSkillScope}
            setMineSkillScope={setMineSkillScope}
            mineSkillQuery={mineSkillQuery}
            setMineSkillQuery={setMineSkillQuery}
            setTab={setTab}
            setShowSkillModal={setShowSkillModal}
            setMcpModal={setMcpModal}
            setShowPluginModal={setShowPluginModal}
            openLocalSkillDetail={openLocalSkillDetail}
            handleToggleMcp={handleToggleMcp}
            handleDeleteMcp={handleDeleteMcp}
            loadSkills={loadSkills}
            loadMcpList={loadMcpList}
            onQuickCommand={onQuickCommand}
          />
        )}
      </div>

      <MarketplaceModals
        mcpModal={mcpModal}
        setMcpModal={setMcpModal}
        installedMcpNames={installedMcpNames}
        savingMcp={savingMcp}
        onSaveMcp={handleSaveMcp}
        onDeleteMcp={handleDeleteMcp}
        onPrefillInput={onPrefillInput}
        onQuickCommand={onQuickCommand}
        showSkillModal={showSkillModal}
        setShowSkillModal={setShowSkillModal}
        skillName={skillName}
        setSkillName={setSkillName}
        skillDesc={skillDesc}
        setSkillDesc={setSkillDesc}
        skillBody={skillBody}
        setSkillBody={setSkillBody}
        onCreateCustomSkill={handleCreateCustomSkill}
        showPluginModal={showPluginModal}
        setShowPluginModal={setShowPluginModal}
        newPluginName={newPluginName}
        setNewPluginName={setNewPluginName}
        newPluginDesc={newPluginDesc}
        setNewPluginDesc={setNewPluginDesc}
        onScaffoldPlugin={handleScaffoldPlugin}
      />
    </div>
  );
};
