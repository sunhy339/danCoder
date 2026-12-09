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
  const [mcpModal, setMcpModal] = useState<{
    name: string;
    displayName?: string;
    target: string;
    desc?: string;
    protocol?: string;
    platforms?: string;
    sourceLabel?: string;
    homepage?: string;
    authNote?: string;
    envFields?: ConnectorEnvField[];
    envValues?: Record<string, string>;
    examplePrompt?: string;
  } | null>(null);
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
    setLoadingMore(true);
    try {
      const r = await fetch(
        `/api/marketplace/mcp?q=${encodeURIComponent(search.trim())}&type=${encodeURIComponent(registryType)}&cursor=${encodeURIComponent(mcpNextCursor)}`,
      );
      const d = (await r.json()) as { servers?: RemoteMcpItem[]; nextCursor?: string; error?: string };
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
          <div className="space-y-4">
            {/* 3 Summary Stat Cards */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => setMineSubTab("skills")}
                className={`rounded-2xl border p-4 text-left transition-all cursor-pointer ${
                  mineSubTab === "skills"
                    ? "border-zinc-900 bg-white shadow-2xs"
                    : "border-zinc-200/90 bg-[#FAFAFA] hover:bg-white"
                }`}
              >
                <div className="text-[11.5px] font-medium text-zinc-500">已安装技能 (Skills)</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-[22px] font-semibold text-zinc-900">{skills.length}</span>
                  <span className="text-[11.5px] text-zinc-400">按需注入专业工作流</span>
                </div>
              </button>
              <button
                type="button"
                onClick={() => setMineSubTab("mcp")}
                className={`rounded-2xl border p-4 text-left transition-all cursor-pointer ${
                  mineSubTab === "mcp"
                    ? "border-zinc-900 bg-white shadow-2xs"
                    : "border-zinc-200/90 bg-[#FAFAFA] hover:bg-white"
                }`}
              >
                <div className="text-[11.5px] font-medium text-zinc-500">MCP 连接器（已启用 / 总计）</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-[22px] font-semibold text-zinc-900">
                    {mcpServers.filter((m) => !m.disabled).length}
                    <span className="text-[14px] font-normal text-zinc-400"> / {mcpServers.length}</span>
                  </span>
                  <span className="text-[11.5px] text-zinc-400">支持单个启停</span>
                </div>
              </button>
              <button
                type="button"
                onClick={() => setMineSubTab("plugins")}
                className={`rounded-2xl border p-4 text-left transition-all cursor-pointer ${
                  mineSubTab === "plugins"
                    ? "border-zinc-900 bg-white shadow-2xs"
                    : "border-zinc-200/90 bg-[#FAFAFA] hover:bg-white"
                }`}
              >
                <div className="text-[11.5px] font-medium text-zinc-500">运行时插件 (Mini-Cordis)</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-[22px] font-semibold text-zinc-900">{state.plugins.length}</span>
                  <span className="text-[11.5px] text-zinc-400">热加载自定义工具与命令</span>
                </div>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center gap-1 rounded-xl border border-zinc-200/90 bg-[#F4F4F5] p-0.5 text-[12.5px]">
                <button
                  onClick={() => setMineSubTab("skills")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    mineSubTab === "skills"
                      ? "bg-white font-medium text-zinc-900 shadow-2xs"
                      : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>技能</span>
                  <span className="font-mono text-[11px] text-zinc-400">{skills.length}</span>
                </button>
                <button
                  onClick={() => setMineSubTab("mcp")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    mineSubTab === "mcp"
                      ? "bg-white font-medium text-zinc-900 shadow-2xs"
                      : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Plug className="h-3.5 w-3.5" />
                  <span>连接器</span>
                  <span className="font-mono text-[11px] text-zinc-400">{mcpServers.length}</span>
                </button>
                <button
                  onClick={() => setMineSubTab("plugins")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    mineSubTab === "plugins"
                      ? "bg-white font-medium text-zinc-900 shadow-2xs"
                      : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Puzzle className="h-3.5 w-3.5" />
                  <span>运行时插件</span>
                  <span className="font-mono text-[11px] text-zinc-400">{state.plugins.length}</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                {mineSubTab === "skills" && (
                  <>
                    <div className="inline-flex rounded-lg border border-zinc-200 bg-white p-0.5 text-[11.5px]">
                      {(["all", "user", "project"] as const).map((sc) => (
                        <button
                          key={sc}
                          onClick={() => setMineSkillScope(sc)}
                          className={`rounded-md px-2.5 py-0.5 cursor-pointer ${
                            mineSkillScope === sc ? "bg-zinc-900 text-white font-medium" : "text-zinc-500 hover:text-zinc-800"
                          }`}
                        >
                          {sc === "all" ? "全部" : sc === "user" ? "全局" : "项目"}
                        </button>
                      ))}
                    </div>
                    <button
                      onClick={() => setShowSkillModal(true)}
                      className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" /> 新建技能
                    </button>
                  </>
                )}
                {mineSubTab === "mcp" && (
                  <button
                    onClick={() => setMcpModal({ name: "", target: "" })}
                    className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" /> 添加连接器
                  </button>
                )}
                {mineSubTab === "plugins" && (
                  <>
                    <button
                      onClick={() => onQuickCommand("/plugins reload")}
                      className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> 热重载
                    </button>
                    <button
                      onClick={() => setShowPluginModal(true)}
                      className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" /> 开发者脚手架
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Sub-tab 1: Installed Skills */}
            {mineSubTab === "skills" && (
              <div className="space-y-3.5">
                {skills.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="flex min-w-[240px] flex-1 items-center gap-2 rounded-xl border border-zinc-200/90 bg-white px-3.5 py-2 focus-within:border-zinc-400">
                      <Search className="h-4 w-4 text-zinc-400" />
                      <input
                        value={mineSkillQuery}
                        onChange={(e) => setMineSkillQuery(e.target.value)}
                        placeholder="搜索已发现的全局或项目技能..."
                        className="w-full bg-transparent text-[13px] text-zinc-800 outline-none placeholder-zinc-400"
                      />
                    </div>
                    <div className="shrink-0 rounded-xl border border-zinc-200/80 bg-[#FAFAFA] px-3.5 py-2 text-[12px] text-zinc-500">
                      共 <span className="font-mono font-semibold text-zinc-900">{skills.length}</span> 个技能 · 索引约{" "}
                      <span className="font-mono font-semibold text-zinc-900">
                        {Math.ceil(
                          skills.reduce((sum, s) => sum + (s.name.length + (s.description || "").length + 24) / 3.5, 0),
                        ).toLocaleString()}
                      </span>{" "}
                      tokens
                    </div>
                  </div>
                )}

                {skills.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-zinc-200 bg-[#FAFAFA] py-14 text-center space-y-2.5">
                    <div className="text-[13.5px] font-medium text-zinc-600">暂未发现本地或全局技能</div>
                    <div className="text-[12px] text-zinc-400">
                      可前往「技能」市场一键安装，或将 SKILL.md 放入 ~/.agents/skills / ~/.dancoder/skills
                    </div>
                    <button
                      onClick={() => setTab("skills")}
                      className="mt-1 rounded-xl border border-zinc-200 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                    >
                      浏览技能市场
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {skills
                      .filter((s) => {
                        if (mineSkillScope !== "all" && s.scope !== mineSkillScope) return false;
                        const q = mineSkillQuery.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          s.name.toLowerCase().includes(q) ||
                          s.description.toLowerCase().includes(q) ||
                          (s.source || "").toLowerCase().includes(q)
                        );
                      })
                      .map((s) => (
                        <div
                          key={s.name}
                          onClick={() => void openLocalSkillDetail(s.name)}
                          className="rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)] cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono text-[13.5px] font-semibold text-zinc-900">/{s.name}</span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span
                                className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${
                                  s.scope === "project"
                                    ? "bg-blue-50 text-blue-700"
                                    : "bg-zinc-100 text-zinc-600"
                                }`}
                              >
                                {s.scope === "project" ? "项目" : "全局"}
                              </span>
                              <span className="text-[11.5px] text-zinc-400">详情 →</span>
                            </div>
                          </div>
                          <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-500">{s.description}</p>
                          <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                            <span className="truncate font-mono">{s.source || ""}</span>
                            <span className="shrink-0 font-mono">
                              约 {Math.max(12, Math.ceil((s.name.length + (s.description || "").length + 24) / 3.5))} tokens
                            </span>
                          </div>
                        </div>
                      ))}
                  </div>
                )}
                {!remoteLoading && mcpNextCursor && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      onClick={() => void loadMoreMcps()}
                      disabled={loadingMore}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200/90 bg-white px-4 py-2 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
                    >
                      {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{loadingMore ? "正在加载更多..." : `加载更多 MCP 服务（已加载 ${remoteMcps.length} 项）`}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Sub-tab 2: Configured MCP Connectors */}
            {mineSubTab === "mcp" && (
              mcpServers.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-zinc-200 bg-[#FAFAFA] py-14 text-center space-y-2.5">
                  <div className="text-[13.5px] font-medium text-zinc-600">尚未连接外部服务</div>
                  <div className="text-[12px] text-zinc-400">
                    在连接器市场添加 GitHub、Context7、Notion、Supabase 等 MCP 服务后，助手会在对话中自动按需调用
                  </div>
                  <button
                    onClick={() => setTab("connectors")}
                    className="mt-1 rounded-xl border border-zinc-200 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                  >
                    浏览连接器市场
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {mcpServers.map((m) => (
                    <div
                      key={m.name}
                      className="flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl font-mono text-[11px] font-bold text-white ${m.disabled ? "bg-zinc-400" : "bg-zinc-900"}`}>
                            {m.name.slice(0, 2).toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-[14px] font-semibold text-zinc-900">{m.name}</div>
                            <div className={`text-[11px] ${m.disabled ? "text-zinc-400" : "text-emerald-600"}`}>
                              {m.disabled ? "已停用" : "已启用"} · {m.url ? "HTTP/SSE" : "Stdio"}
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleToggleMcp(m.name, !m.disabled)}
                            title={m.disabled ? "启用此 MCP 连接器" : "停用此 MCP 连接器"}
                            className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors cursor-pointer ${
                              m.disabled ? "bg-zinc-200" : "bg-emerald-500"
                            }`}
                          >
                            <span
                              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                                m.disabled ? "translate-x-1" : "translate-x-4.5"
                              }`}
                            />
                          </button>
                          <button
                            onClick={() => void handleDeleteMcp(m.name)}
                            title="移除连接器"
                            className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="mt-3 truncate rounded-lg bg-[#FAFAFA] px-2.5 py-1.5 font-mono text-[11.5px] text-zinc-500">
                        {m.url || [m.command, ...(m.args || [])].filter(Boolean).join(" ")}
                      </div>
                    </div>
                  ))}
                </div>
              )
            )}

            {/* Sub-tab 3: Composite Plugin Bundles + Runtime Plugins (Mini-Cordis) */}
            {mineSubTab === "plugins" && (
              <>
                <PluginBundleSection
                  workspaceRoot={state.workspaceRoot}
                  onRefreshAll={() => {
                    void loadSkills();
                    void loadMcpList();
                  }}
                />
                {state.plugins.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-zinc-200 bg-[#FAFAFA] py-14 text-center space-y-2.5">
                  <div className="text-[13.5px] font-medium text-zinc-600">暂无自定义运行时插件</div>
                  <div className="text-[12px] text-zinc-400">
                    运行时插件支持自动挂载工具、拦截工具调用（Pre/Post Hook）与服务注入，无需在提示词中手动提及
                  </div>
                  <button
                    onClick={() => setShowPluginModal(true)}
                    className="mt-1 rounded-xl border border-zinc-200 bg-white px-3.5 py-1.5 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                  >
                    + 生成插件脚手架
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {state.plugins.map((p) => (
                    <div key={p.name} className="rounded-2xl border border-zinc-200/90 bg-white p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[14px] font-semibold text-zinc-900">{p.name}</div>
                          <div className="mt-0.5 text-[12px] text-zinc-500">{p.description || `${p.scope} plugin`}</div>
                        </div>
                        <button
                          onClick={() =>
                            onQuickCommand(p.enabled ? `/plugins disable ${p.name}` : `/plugins enable ${p.name}`)
                          }
                          title={p.enabled ? "停用插件" : "启用插件"}
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                            p.enabled ? "bg-blue-600" : "bg-zinc-200"
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                              p.enabled ? "translate-x-4.5" : "translate-x-0.5"
                            }`}
                          />
                        </button>
                      </div>
                      <div className="flex items-center justify-between border-t border-zinc-100 pt-2.5 font-mono text-[11px] text-zinc-400">
                        <span>{p.toolCount} 工具 · {p.commandCount} 命令</span>
                        <button
                          onClick={() => onQuickCommand(`/plugins reload ${p.name}`)}
                          className="text-zinc-500 hover:text-zinc-900 cursor-pointer"
                        >
                          热重载
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Structured Connector Detail / Add MCP Modal */}
      {mcpModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-xs p-4"
          onClick={() => setMcpModal(null)}
        >
          <div
            className="dc-pop w-full max-w-[540px] max-h-[86vh] overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-[19px] font-bold text-zinc-900">
                  {mcpModal.displayName || mcpModal.name || "添加自定义 MCP 连接器"}
                </h2>
                {mcpModal.desc && <p className="mt-1 text-[13px] text-zinc-500">{mcpModal.desc}</p>}
                <div className="mt-2.5 flex items-center gap-1.5">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                      installedMcpNames.has(mcpModal.name.toLowerCase())
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-zinc-100 text-zinc-600"
                    }`}
                  >
                    {installedMcpNames.has(mcpModal.name.toLowerCase()) ? "已添加" : "未添加"}
                  </span>
                  <span className="rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-[11px] text-zinc-600">
                    {mcpModal.protocol || "MCP"}
                  </span>
                </div>
              </div>
              <button
                onClick={() => setMcpModal(null)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {mcpModal.authNote && (
              <div className="text-[12.5px] leading-relaxed text-zinc-600">{mcpModal.authNote}</div>
            )}

            {/* Metadata table */}
            {(mcpModal.platforms || mcpModal.sourceLabel) && (
              <div className="border-y border-zinc-100 py-3 space-y-2 text-[12.5px]">
                {mcpModal.platforms && (
                  <div className="grid grid-cols-[92px_1fr] gap-2">
                    <span className="text-zinc-400">支持平台</span>
                    <span className="text-zinc-800">{mcpModal.platforms}</span>
                  </div>
                )}
                {mcpModal.sourceLabel && (
                  <div className="grid grid-cols-[92px_1fr] gap-2">
                    <span className="text-zinc-400">来源</span>
                    <span className="flex items-center gap-2 text-zinc-800 font-mono text-[12px]">
                      <span>{mcpModal.sourceLabel}</span>
                      {mcpModal.homepage && (
                        <a
                          href={mcpModal.homepage}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 font-sans text-zinc-500 hover:text-zinc-900 underline underline-offset-2"
                        >
                          项目主页 <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Config inputs */}
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11.5px] font-medium text-zinc-500">连接器标识</label>
                  <input
                    value={mcpModal.name}
                    onChange={(e) => setMcpModal({ ...mcpModal, name: e.target.value })}
                    placeholder="输入服务名称"
                    className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 text-[12.5px] font-mono outline-none focus:border-zinc-900"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11.5px] font-medium text-zinc-500">启动命令或 Remote URL</label>
                  <input
                    value={mcpModal.target}
                    onChange={(e) => setMcpModal({ ...mcpModal, target: e.target.value })}
                    placeholder="npx -y ... 或 https://..."
                    className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] outline-none focus:border-zinc-900"
                  />
                </div>
              </div>

              {mcpModal.envFields && mcpModal.envFields.length > 0 && (
                <div className="space-y-2 rounded-xl bg-[#FAFAFA] border border-zinc-100 p-3">
                  <div className="text-[11.5px] font-medium text-zinc-500">环境变量 / API 凭证（仅保存在本地配置）</div>
                  {mcpModal.envFields.map((field) => (
                    <div key={field.key}>
                      <label className="mb-1 block text-[11.5px] text-zinc-600">
                        {field.label} <span className="font-mono text-zinc-400">({field.key})</span>
                      </label>
                      <input
                        type="password"
                        value={mcpModal.envValues?.[field.key] ?? ""}
                        onChange={(e) =>
                          setMcpModal({
                            ...mcpModal,
                            envValues: { ...(mcpModal.envValues ?? {}), [field.key]: e.target.value },
                          })
                        }
                        placeholder={field.placeholder}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] outline-none focus:border-zinc-900"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {mcpModal.examplePrompt && (
              <div className="border-t border-zinc-100 pt-3 space-y-1.5">
                <div className="text-[12px] font-medium text-zinc-400">示例</div>
                <div className="flex items-center justify-between gap-2 rounded-xl bg-[#FAFAFA] px-3 py-2 text-[12.5px] text-zinc-700">
                  <span>{mcpModal.examplePrompt}</span>
                  {installedMcpNames.has(mcpModal.name.toLowerCase()) && (
                    <button
                      onClick={() => {
                        const prompt = mcpModal.examplePrompt!;
                        setMcpModal(null);
                        if (onPrefillInput) {
                          onPrefillInput(prompt);
                        } else {
                          onQuickCommand(prompt);
                        }
                      }}
                      className="shrink-0 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                    >
                      去试试
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2">
              {installedMcpNames.has(mcpModal.name.toLowerCase()) ? (
                <button
                  onClick={async () => {
                    await handleDeleteMcp(mcpModal.name);
                    setMcpModal(null);
                  }}
                  className="rounded-xl border border-rose-200 px-3 py-1.5 text-[12.5px] text-rose-600 hover:bg-rose-50 cursor-pointer"
                >
                  移除连接器
                </button>
              ) : (
                <span className="text-[11.5px] text-zinc-400">凭证仅独立保存在本机配置中</span>
              )}
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setMcpModal(null)}
                  className="rounded-xl border border-zinc-200 px-3.5 py-1.5 text-[12.5px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                >
                  取消
                </button>
                <button
                  onClick={() => void handleSaveMcp()}
                  disabled={savingMcp || !mcpModal.name.trim() || !mcpModal.target.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                >
                  {savingMcp && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{installedMcpNames.has(mcpModal.name.toLowerCase()) ? "保存更新" : "添加"}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create Custom Skill Modal */}
      {showSkillModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-xs p-4"
          onClick={() => setShowSkillModal(false)}
        >
          <div
            className="dc-pop w-full max-w-lg rounded-2xl border border-zinc-200 bg-white p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="text-[15px] font-semibold text-zinc-900">新建自定义技能 (SKILL.md)</div>
              <button
                onClick={() => setShowSkillModal(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-zinc-600">技能标识</label>
                  <input
                    value={skillName}
                    onChange={(e) => setSkillName(e.target.value)}
                    placeholder="输入技能名称"
                    className="w-full rounded-xl border border-zinc-200 px-3 py-2 font-mono text-[12.5px] outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-zinc-600">一句话说明</label>
                  <input
                    value={skillDesc}
                    onChange={(e) => setSkillDesc(e.target.value)}
                    placeholder="描述触发场景与目标"
                    className="w-full rounded-xl border border-zinc-200 px-3 py-2 text-[12.5px] outline-none focus:border-blue-500"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-zinc-600">执行指令 (Markdown)</label>
                <textarea
                  rows={6}
                  value={skillBody}
                  onChange={(e) => setSkillBody(e.target.value)}
                  placeholder="# 步骤&#10;1. 检查相关文件...&#10;2. 输出改动并验证..."
                  className="w-full resize-none rounded-xl border border-zinc-200 p-3 font-mono text-[12.5px] outline-none focus:border-blue-500"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowSkillModal(false)}
                className="rounded-xl border border-zinc-200 px-3.5 py-1.5 text-[12.5px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void handleCreateCustomSkill()}
                disabled={!skillName.trim()}
                className="rounded-xl bg-zinc-900 px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
              >
                保存技能
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Developer Plugin Scaffold Modal */}
      {showPluginModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-xs p-4"
          onClick={() => setShowPluginModal(false)}
        >
          <div
            className="dc-pop w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="text-[15px] font-semibold text-zinc-900">生成运行时插件脚手架</div>
              <button
                onClick={() => setShowPluginModal(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[12.5px] text-zinc-500">
              将在 .dancoder/plugins/&lt;name&gt;/index.mjs 生成可热插拔插件模板并自动加载。
            </p>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-zinc-600">插件名称</label>
                <input
                  value={newPluginName}
                  onChange={(e) => setNewPluginName(e.target.value)}
                  placeholder="输入插件名称"
                  className="w-full rounded-xl border border-zinc-200 px-3 py-2 font-mono text-[12.5px] outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-zinc-600">用途描述</label>
                <input
                  value={newPluginDesc}
                  onChange={(e) => setNewPluginDesc(e.target.value)}
                  placeholder="一句话描述插件用途..."
                  className="w-full rounded-xl border border-zinc-200 px-3 py-2 text-[13px] outline-none focus:border-blue-500"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowPluginModal(false)}
                className="rounded-xl border border-zinc-200 px-3.5 py-1.5 text-[12.5px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleScaffoldPlugin}
                disabled={!newPluginName.trim()}
                className="rounded-xl bg-zinc-900 px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
              >
                生成并加载
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
