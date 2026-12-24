import React, { useEffect, useMemo, useState } from "react";
import { Loader2, Package, Sparkles } from "lucide-react";
import { toast } from "sonner";
import type { AppState } from "../types";
import { SkillDetailView, type SkillDetailPayload } from "./SkillDetailView";
import { SelfEvolutionPanel } from "./SelfEvolutionPanel";
import { useEscapeKey } from "../lib/keyboard";
import {
  InstalledHubTab,
  MarketplaceConnectorsTab,
  MarketplaceModals,
  MarketplaceSkillsTab,
  useMarketplaceFeeds,
  type McpModalState,
} from "../features/connectors";
import {
  CONNECTOR_PRESETS,
  SKILL_PRESETS,
  type McpServerEntry,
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
  const [registryType, setRegistryType] = useState<"all" | "remote" | "package">("all");
  const [registryRefreshTick, setRegistryRefreshTick] = useState(0);
  const [clawhubSort, setClawhubSort] = useState<"downloads" | "updated" | "stars">("downloads");
  const [mineSkillQuery, setMineSkillQuery] = useState("");
  const [mineSkillScope, setMineSkillScope] = useState<"all" | "user" | "project">("all");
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

  const {
    remoteMcps, mcpNextCursor, registryPage, remoteSkills, clawhubSkills, clawhubNextCursor,
    remoteLoading, loadingMore, remoteError, installingSkill, setInstallingSkill,
    loadMoreMcps, loadMoreClawHub, openClawHubDetail, openSkillsShDetail,
    openLocalSkillDetail, openPresetSkillDetail, installClawHubSkill, installRemoteSkill,
  } = useMarketplaceFeeds({
    tab, connSource, skillSource, search, registryType, registryRefreshTick, clawhubSort,
    loadSkills, setActiveSkillDetail, setDetailLoading,
  });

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
    <div className="flex-1 overflow-y-auto bg-[var(--dc-surface)] px-8 py-7 relative">
      {detailLoading && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--dc-surface)] backdrop-blur-[1px]">
          <div className="inline-flex items-center gap-2 rounded-xl border border-[#E5E5E5] bg-[var(--dc-surface)] px-4 py-2.5 text-[13px] font-medium text-[#222] shadow-lg">
            <Loader2 className="w-4 h-4 animate-spin text-[#111]" />
            <span>正在加载技能详情与安全报告...</span>
          </div>
        </div>
      )}
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Top Marketplace Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[21px] font-semibold tracking-tight text-[var(--dc-text)]">技能·连接器</h1>
            <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
              {tab === "connectors"
                ? "连接常用开发、检索与协作服务（MCP），一键写入本地配置。"
                : tab === "skills"
                  ? "浏览精选工程技能（SKILL.md），一键安装到当前项目即可通过 /命令 调用。"
                  : "管理已安装的本地技能、热插拔插件与 MCP 连接器。"}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-0.5 text-[12.5px]">
              <button
                onClick={() => {
                  setTab("connectors");
                  setSearch("");
                }}
                className={`rounded-lg px-3.5 py-1.5 transition-all cursor-pointer ${
                  tab === "connectors"
                    ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs"
                    : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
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
                    ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs"
                    : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
                }`}
              >
                技能
              </button>
            </div>

            <button
              onClick={() => setTab("mine")}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-[12.5px] font-medium transition-all cursor-pointer ${
                tab === "mine"
                  ? "border-[var(--dc-border-strong)] bg-[var(--dc-accent)] text-[var(--dc-accent-fg)]"
                  : "border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
              }`}
            >
              <Package className="h-3.5 w-3.5" />
              <span>我的已安装</span>
              {installedTotal > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.2 font-mono text-[10.5px] ${
                    tab === "mine" ? "bg-[var(--dc-surface)] text-white" : "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)]"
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
                  ? "border-[var(--dc-border-strong)] bg-[var(--dc-accent)] text-[var(--dc-accent-fg)]"
                  : "border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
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
          <MarketplaceConnectorsTab
            connSource={connSource}
            setConnSource={setConnSource}
            connCat={connCat}
            setConnCat={setConnCat}
            search={search}
            setSearch={setSearch}
            registryType={registryType}
            setRegistryType={setRegistryType}
            setRegistryRefreshTick={setRegistryRefreshTick}
            registryPage={registryPage}
            remoteLoading={remoteLoading}
            loadingMore={loadingMore}
            remoteError={remoteError}
            remoteMcps={remoteMcps}
            mcpNextCursor={mcpNextCursor}
            filteredConnectors={filteredConnectors}
            installedMcpNames={installedMcpNames}
            setMcpModal={setMcpModal}
            loadMoreMcps={loadMoreMcps}
            onPrefillInput={onPrefillInput}
          />
        )}

        {tab === "skills" && (
          <MarketplaceSkillsTab
            showTipBanner={showTipBanner}
            setShowTipBanner={setShowTipBanner}
            skillSource={skillSource}
            setSkillSource={setSkillSource}
            skillCat={skillCat}
            setSkillCat={setSkillCat}
            search={search}
            setSearch={setSearch}
            clawhubSort={clawhubSort}
            setClawhubSort={setClawhubSort}
            remoteLoading={remoteLoading}
            loadingMore={loadingMore}
            remoteError={remoteError}
            clawhubSkills={clawhubSkills}
            clawhubNextCursor={clawhubNextCursor}
            remoteSkills={remoteSkills}
            filteredSkills={filteredSkills}
            installedSkillNames={installedSkillNames}
            installingSkill={installingSkill}
            setShowSkillModal={setShowSkillModal}
            openClawHubDetail={openClawHubDetail}
            openSkillsShDetail={openSkillsShDetail}
            openPresetSkillDetail={openPresetSkillDetail}
            installClawHubSkill={installClawHubSkill}
            installRemoteSkill={installRemoteSkill}
            installSkillPreset={installSkillPreset}
            loadMoreClawHub={loadMoreClawHub}
          />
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
