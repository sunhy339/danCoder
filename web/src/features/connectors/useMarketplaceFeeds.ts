import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { SkillDetailPayload } from "../../components/SkillDetailView";
import {
  type ClawHubSkillCard,
  type RemoteMcpItem,
  type RemoteSkillItem,
  type SkillPreset,
} from "../../data/connectorsCatalog";

export function useMarketplaceFeeds(params: {
  tab: "connectors" | "skills" | "mine" | "evolve";
  connSource: "hosted" | "featured" | "registry";
  skillSource: "clawhub" | "skillsh" | "featured";
  search: string;
  registryType: "all" | "remote" | "package";
  registryRefreshTick: number;
  clawhubSort: "downloads" | "updated" | "stars";
  loadSkills: () => Promise<void>;
  setActiveSkillDetail: (d: SkillDetailPayload | null) => void;
  setDetailLoading: (v: boolean) => void;
}) {
  const {
    tab, connSource, skillSource, search, registryType,
    registryRefreshTick, clawhubSort, loadSkills, setActiveSkillDetail, setDetailLoading,
  } = params;
  const [remoteMcps, setRemoteMcps] = useState<RemoteMcpItem[]>([]);
  const [mcpNextCursor, setMcpNextCursor] = useState<string | null>(null);
  const [registryPage, setRegistryPage] = useState(1);
  const [remoteSkills, setRemoteSkills] = useState<RemoteSkillItem[]>([]);
  const [clawhubSkills, setClawhubSkills] = useState<ClawHubSkillCard[]>([]);
  const [clawhubNextCursor, setClawhubNextCursor] = useState<string | null>(null);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [installingSkill, setInstallingSkill] = useState<string | null>(null);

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


  return {
    remoteMcps, mcpNextCursor, registryPage, remoteSkills, clawhubSkills, clawhubNextCursor,
    remoteLoading, loadingMore, remoteError, installingSkill, setInstallingSkill,
    loadMoreMcps, loadMoreClawHub, openClawHubDetail, openSkillsShDetail,
    openLocalSkillDetail, openPresetSkillDetail, installClawHubSkill, installRemoteSkill,
  };
}
