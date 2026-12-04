import React, { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  Download,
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
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { AppState } from "../types";

interface SkillEntry {
  name: string;
  description: string;
  scope: string;
  source?: string;
  filePath: string;
  body: string;
}

interface ConnectorPreset {
  id: string;
  name: string;
  desc: string;
  category: "开发协作" | "搜索检索" | "文档办公" | "数据与云";
  badge: string;
  badgeBg: string;
  target: string;
}

interface SkillPreset {
  name: string;
  title: string;
  version: string;
  author: string;
  category: "开发编程" | "代码审查" | "架构规划" | "测试调试" | "Git 与发布" | "文档写作";
  desc: string;
  tags: string[];
  body: string;
}

const CONNECTOR_PRESETS: ConnectorPreset[] = [
  {
    id: "github",
    name: "GitHub",
    desc: "检索仓库代码、Issue、Pull Request 与 CI 工作流状态。",
    category: "开发协作",
    badge: "GH",
    badgeBg: "bg-zinc-900 text-white",
    target: "npx -y @modelcontextprotocol/server-github",
  },
  {
    id: "context7",
    name: "Context7",
    desc: "实时拉取主流开源库的最新官方文档与准确用法示例。",
    category: "开发协作",
    badge: "C7",
    badgeBg: "bg-emerald-600 text-white",
    target: "npx -y @upstash/context7-mcp@latest",
  },
  {
    id: "notion",
    name: "Notion",
    desc: "搜索工作区文档、整理需求页面与同步项目知识库。",
    category: "文档办公",
    badge: "N",
    badgeBg: "bg-zinc-800 text-white",
    target: "npx -y @notionhq/notion-mcp-server",
  },
  {
    id: "linear",
    name: "Linear",
    desc: "查询任务、迭代进度与缺陷单，直接衔接研发工作流。",
    category: "开发协作",
    badge: "LN",
    badgeBg: "bg-indigo-600 text-white",
    target: "https://mcp.linear.app/sse",
  },
  {
    id: "sentry",
    name: "Sentry",
    desc: "查看线上异常堆栈、追踪错误根因与服务健康状态。",
    category: "开发协作",
    badge: "ST",
    badgeBg: "bg-violet-600 text-white",
    target: "npx -y @sentry/mcp-server",
  },
  {
    id: "tavily",
    name: "Tavily",
    desc: "面向 AI 的高质量联网搜索与网页正文结构化提取。",
    category: "搜索检索",
    badge: "TV",
    badgeBg: "bg-blue-600 text-white",
    target: "npx -y tavily-mcp@latest",
  },
  {
    id: "exa",
    name: "Exa",
    desc: "语义级网页与技术代码资料检索，适合深度调研。",
    category: "搜索检索",
    badge: "EX",
    badgeBg: "bg-blue-700 text-white",
    target: "npx -y exa-mcp-server",
  },
  {
    id: "supabase",
    name: "Supabase",
    desc: "查看数据库表结构、执行只读查询与管理边缘函数。",
    category: "数据与云",
    badge: "SB",
    badgeBg: "bg-emerald-500 text-white",
    target: "npx -y @supabase/mcp-server-supabase@latest",
  },
  {
    id: "postgres",
    name: "PostgreSQL",
    desc: "直连本地或远程 Postgres 数据库查看 Schema 与 SQL 分析。",
    category: "数据与云",
    badge: "PG",
    badgeBg: "bg-sky-700 text-white",
    target: "npx -y @modelcontextprotocol/server-postgres",
  },
  {
    id: "sqlite",
    name: "SQLite",
    desc: "读取和分析本地 SQLite 数据库文件，辅助数据排错。",
    category: "数据与云",
    badge: "SQ",
    badgeBg: "bg-cyan-600 text-white",
    target: "npx -y mcp-sqlite",
  },
  {
    id: "filesystem",
    name: "Filesystem",
    desc: "安全挂载额外本地目录，支持跨项目文件读取与检索。",
    category: "文档办公",
    badge: "FS",
    badgeBg: "bg-amber-500 text-white",
    target: "npx -y @modelcontextprotocol/server-filesystem .",
  },
  {
    id: "memory",
    name: "Knowledge Memory",
    desc: "基于知识图谱持久化跨会话记忆与项目约定。",
    category: "文档办公",
    badge: "MM",
    badgeBg: "bg-purple-600 text-white",
    target: "npx -y @modelcontextprotocol/server-memory",
  },
  {
    id: "sequential-thinking",
    name: "Sequential Thinking",
    desc: "分步结构化推理工具，适合复杂架构权衡与多步排错。",
    category: "开发协作",
    badge: "ST",
    badgeBg: "bg-teal-600 text-white",
    target: "npx -y @modelcontextprotocol/server-sequential-thinking",
  },
  {
    id: "brave-search",
    name: "Brave Search",
    desc: "轻量快速的独立网页与新闻搜索接口。",
    category: "搜索检索",
    badge: "BR",
    badgeBg: "bg-orange-500 text-white",
    target: "npx -y @modelcontextprotocol/server-brave-search",
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    desc: "检索开源模型、数据集与最新机器学习研究资料。",
    category: "数据与云",
    badge: "HF",
    badgeBg: "bg-yellow-500 text-zinc-900",
    target: "https://huggingface.co/mcp",
  },
];

const SKILL_PRESETS: SkillPreset[] = [
  {
    name: "code-review",
    title: "Code Review 深度审查",
    version: "v1.2.0",
    author: "DanCoder 官方",
    category: "代码审查",
    desc: "从正确性、边界条件、安全隐患与可维护性四个维度逐行审查当前 Git Diff。",
    tags: ["审查", "质量"],
    body: `# Code Review 审查流程\n1. 先运行 git diff 查看全部改动与上下文。\n2. 重点检查空值/边界条件、错误处理、并发竞态与安全风险。\n3. 按严重程度（Critical / Warning / Nit）输出带文件路径与行号的改进建议。`,
  },
  {
    name: "tdd-workflow",
    title: "TDD 测试驱动开发",
    version: "v1.1.0",
    author: "DanCoder 官方",
    category: "测试调试",
    desc: "严格遵循 Red → Green → Refactor 循环：先写失败测试，再实现最小代码并重构。",
    tags: ["测试", "TDD"],
    body: `# TDD 工作流\n1. 先明确验收行为，在对应 __tests__ 目录编写覆盖边界条件的失败用例。\n2. 运行测试确认失败（Red）。\n3. 编写最简洁的实现让测试通过（Green），随后清理重复代码并复测（Refactor）。`,
  },
  {
    name: "architecture-plan",
    title: "架构方案规划",
    version: "v1.0.5",
    author: "DanCoder 官方",
    category: "架构规划",
    desc: "动代码前先梳理模块边界、数据流与风险权衡，输出清晰的分步实施计划。",
    tags: ["架构", "规划"],
    body: `# 架构规划步骤\n1. 调研现有代码目录与核心接口约束。\n2. 列出 2 套可行方案并对比复杂度、扩展性与改动面。\n3. 输出分阶段实施清单与验证标准，待确认后再编码。`,
  },
  {
    name: "bug-diagnosis",
    title: "根因排错诊断",
    version: "v1.3.0",
    author: "DanCoder 官方",
    category: "测试调试",
    desc: "先复现、再提出可证伪假设、用最小实验定位真正根因，避免盲目猜测修补。",
    tags: ["排错", "调试"],
    body: `# 根因诊断循环\n1. 收集完整报错堆栈、复现步骤与最近改动。\n2. 列出 Top 3 假设并设计最小验证手段逐一排除。\n3. 定位根因后修复，并补充回归测试防止复发。`,
  },
  {
    name: "commit-craft",
    title: "规范 Commit 助手",
    version: "v1.0.2",
    author: "DanCoder 官方",
    category: "Git 与发布",
    desc: "分析暂存区与工作区改动，按 Conventional Commits 规范拆分并生成精准提交说明。",
    tags: ["Git", "提交"],
    body: `# 规范提交\n1. 查看 git status 与 git diff。\n2. 按 feat/fix/refactor/docs/chore 分类总结改动动机与范围。\n3. 确认无敏感文件（.env 等）后再执行提交。`,
  },
  {
    name: "pr-writer",
    title: "PR 说明生成器",
    version: "v1.0.4",
    author: "DanCoder 官方",
    category: "Git 与发布",
    desc: "自动汇总分支提交历史与关键 Diff，生成结构化的背景、变更清单与测试计划。",
    tags: ["PR", "协作"],
    body: `# PR 描述生成\n1. 对比当前分支与主分支的提交日志与文件变更。\n2. 按「变更背景 / 核心改动 / 验证方式 / 风险说明」四段式输出 Markdown。`,
  },
  {
    name: "refactor-clean",
    title: "安全渐进重构",
    version: "v1.1.0",
    author: "DanCoder 官方",
    category: "开发编程",
    desc: "在保持外部行为 100% 不变的前提下，消除坏味道、提炼深模块并每步跑通测试。",
    tags: ["重构", "整洁"],
    body: `# 安全重构准则\n1. 重构前先跑通现有测试作为安全网。\n2. 小步拆分提取，严禁同时混入功能需求改动。\n3. 每完成一步立刻执行类型检查与单元测试。`,
  },
  {
    name: "security-audit",
    title: "安全漏洞审计",
    version: "v1.0.3",
    author: "DanCoder 官方",
    category: "代码审查",
    desc: "扫描注入风险、路径穿越、鉴权绕过、密钥硬编码与不安全依赖配置。",
    tags: ["安全", "审计"],
    body: `# 安全审计清单\n1. 检查所有用户输入入口的校验、转义与路径边界限制。\n2. 检查鉴权逻辑、敏感配置与依赖版本。\n3. 给出具体风险等级与最小修复补丁。`,
  },
  {
    name: "perf-profile",
    title: "性能瓶颈分析",
    version: "v1.0.1",
    author: "DanCoder 官方",
    category: "开发编程",
    desc: "定位不必要的重渲染、N+1 查询、同步阻塞与内存泄漏，给出可量化优化方案。",
    tags: ["性能", "优化"],
    body: `# 性能分析流程\n1. 先建立基准耗时指标，避免凭感觉优化。\n2. 识别热点路径（I/O、循环、渲染、序列化）。\n3. 落地优化后重新测量对比提升幅度。`,
  },
  {
    name: "api-docs",
    title: "API 文档自动生成",
    version: "v1.0.0",
    author: "DanCoder 官方",
    category: "文档写作",
    desc: "扫描路由与类型定义，输出清晰的接口路径、入参出参表格与 curl 调用示例。",
    tags: ["文档", "API"],
    body: `# API 文档生成\n1. 扫描服务端路由与 TypeScript 请求/响应类型。\n2. 为每个接口生成用途说明、字段表与可执行的 curl 示例。`,
  },
  {
    name: "sql-optimizer",
    title: "SQL 与索引优化",
    version: "v1.0.0",
    author: "DanCoder 官方",
    category: "开发编程",
    desc: "分析复杂 SQL 查询与表索引设计，消除全表扫描并给出安全迁移脚本。",
    tags: ["SQL", "数据库"],
    body: `# SQL 优化\n1. 检查 WHERE / JOIN / ORDER BY 条件与现有索引匹配度。\n2. 建议复合索引顺序与查询改写，并评估写入开销。`,
  },
  {
    name: "release-notes",
    title: "发版日志撰写",
    version: "v1.0.0",
    author: "DanCoder 官方",
    category: "文档写作",
    desc: "将原始 git log 提炼为面向用户的新功能亮点、问题修复与升级注意事项。",
    tags: ["发版", "日志"],
    body: `# 发版日志\n1. 读取自上一个 Tag 以来的提交记录。\n2. 合并同类变更，按「新特性 / 体验优化 / 问题修复」分组撰写中文 Changelog。`,
  },
];

const CONNECTOR_CATEGORIES = ["全部", "开发协作", "搜索检索", "文档办公", "数据与云"] as const;
const SKILL_CATEGORIES = ["全部", "开发编程", "代码审查", "架构规划", "测试调试", "Git 与发布", "文档写作"] as const;

interface McpServerEntry {
  name: string;
  url?: string;
  command?: string;
  args?: string[];
}

interface RemoteMcpItem {
  id: string;
  name: string;
  desc: string;
  version: string;
  target: string;
  websiteUrl?: string;
}

interface RemoteSkillItem {
  id: string;
  source: string;
  skillId: string;
  name: string;
  installs?: number;
}

function fmtInstalls(n?: number): string {
  if (!n) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export const ConnectorsMarketplace: React.FC<{
  state: AppState;
  onQuickCommand: (cmd: string) => void;
}> = ({ state, onQuickCommand }) => {
  const [tab, setTab] = useState<"connectors" | "skills" | "mine">("connectors");
  const [mineSubTab, setMineSubTab] = useState<"skills" | "mcp" | "plugins">("skills");
  const [connSource, setConnSource] = useState<"featured" | "registry">("featured");
  const [skillSource, setSkillSource] = useState<"featured" | "skillsh">("featured");
  const [search, setSearch] = useState("");
  const [connCat, setConnCat] = useState<string>("全部");
  const [skillCat, setSkillCat] = useState<string>("全部");
  const [showTipBanner, setShowTipBanner] = useState(true);

  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerEntry[]>([]);
  const [remoteMcps, setRemoteMcps] = useState<RemoteMcpItem[]>([]);
  const [remoteSkills, setRemoteSkills] = useState<RemoteSkillItem[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [mineSkillQuery, setMineSkillQuery] = useState("");
  const [mineSkillScope, setMineSkillScope] = useState<"all" | "user" | "project">("all");
  const [installingSkill, setInstallingSkill] = useState<string | null>(null);
  const [expandedSkill, setExpandedSkill] = useState<string | null>(null);

  // Add MCP Modal
  const [mcpModal, setMcpModal] = useState<{ name: string; target: string; desc?: string } | null>(null);
  const [savingMcp, setSavingMcp] = useState(false);

  // Custom Skill Modal
  const [showSkillModal, setShowSkillModal] = useState(false);
  const [skillName, setSkillName] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillBody, setSkillBody] = useState("");

  // Mini-Cordis plugin scaffold modal
  const [showPluginModal, setShowPluginModal] = useState(false);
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

  // Live online MCP Registry search
  useEffect(() => {
    if (tab !== "connectors" || connSource !== "registry") return;
    let cancelled = false;
    setRemoteLoading(true);
    setRemoteError(null);
    const t = setTimeout(() => {
      fetch(`/api/marketplace/mcp?q=${encodeURIComponent(search.trim())}`)
        .then((r) => r.json())
        .then((d: { servers?: RemoteMcpItem[]; error?: string }) => {
          if (cancelled) return;
          setRemoteMcps(d.servers ?? []);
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
  }, [tab, connSource, search]);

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

  const installRemoteSkill = async (item: RemoteSkillItem) => {
    if (installingSkill) return;
    setInstallingSkill(item.id);
    try {
      const res = await fetch("/api/marketplace/skills/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: item.source, skillId: item.skillId, scope: "user" }),
      });
      const data = (await res.json()) as { ok?: boolean; name?: string; error?: string };
      if (res.ok && data.ok) {
        toast.success(`已从 Skills.sh 安装全局技能 /${data.name || item.skillId}`);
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

  const installSkillPreset = async (preset: SkillPreset) => {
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
      const body = isUrl
        ? { name: mcpModal.name.trim(), url: target }
        : { name: mcpModal.name.trim(), command: parts[0], args: parts.slice(1) };
      const res = await fetch("/api/mcp-add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (res.ok) {
        toast.success(`已添加连接器 ${mcpModal.name.trim()}`);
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

  return (
    <div className="flex-1 overflow-y-auto bg-white px-8 py-7">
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
          </div>
        </div>

        {/* TAB 1: Connectors Marketplace */}
        {tab === "connectors" && (
          <>
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex rounded-xl border border-zinc-200/90 bg-[#F4F4F5] p-0.5 text-[12px]">
                <button
                  onClick={() => setConnSource("featured")}
                  className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    connSource === "featured" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  精选推荐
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
                  placeholder={connSource === "registry" ? "实时搜索官方 MCP Registry（如 github、postgres、slack）..." : "搜索精选连接器..."}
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

            {connSource === "featured" ? (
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
                  {filteredConnectors.map((c) => (
                    <div
                      key={c.id}
                      className="group flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)]"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <span
                            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-mono text-[12px] font-bold shadow-2xs ${c.badgeBg}`}
                          >
                            {c.badge}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-[14.5px] font-semibold text-zinc-900">{c.name}</div>
                            <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-500">{c.desc}</p>
                          </div>
                        </div>
                        <button
                          onClick={() => setMcpModal({ name: c.id, target: c.target, desc: c.desc })}
                          title={`添加 ${c.name} 连接器`}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-zinc-200/90 bg-white text-zinc-500 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="space-y-3">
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
                    {remoteMcps.map((m) => (
                      <div
                        key={m.id + m.target}
                        className="flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)]"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[14px] font-semibold text-zinc-900">{m.name}</span>
                              {m.version && (
                                <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
                                  v{m.version}
                                </span>
                              )}
                            </div>
                            <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-500">{m.desc}</p>
                          </div>
                          <button
                            onClick={() => setMcpModal({ name: m.id, target: m.target, desc: m.desc })}
                            title={`一键安装 ${m.name}`}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-zinc-200/90 bg-white text-zinc-500 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 cursor-pointer"
                          >
                            <Plus className="h-4 w-4" />
                          </button>
                        </div>
                        <div className="mt-3 truncate rounded-lg bg-[#FAFAFA] px-2.5 py-1 font-mono text-[11px] text-zinc-400">
                          {m.target}
                        </div>
                      </div>
                    ))}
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
                  onClick={() => setSkillSource("featured")}
                  className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    skillSource === "featured" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  精选技能
                </button>
                <button
                  onClick={() => setSkillSource("skillsh")}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition-all cursor-pointer ${
                    skillSource === "skillsh" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Globe className="h-3.5 w-3.5 text-emerald-600" />
                  <span>Skills.sh 在线市场</span>
                </button>
              </div>
              <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-zinc-200/90 bg-white px-3.5 py-2 focus-within:border-zinc-400 transition-colors">
                <Search className="h-4 w-4 text-zinc-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={skillSource === "skillsh" ? "实时搜索 Skills.sh 社区技能（如 react、python、docker、ui）..." : "按名称、关键词搜索技能..."}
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

            {skillSource === "featured" ? (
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
                        className="flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)]"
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
                              onClick={() => void installSkillPreset(s)}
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
                          className="flex flex-col justify-between rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-[0_4px_16px_rgba(0,0,0,0.04)]"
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
                                onClick={() => void installRemoteSkill(item)}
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
                  <div className="flex items-center gap-2 rounded-xl border border-zinc-200/90 bg-white px-3.5 py-2 focus-within:border-zinc-400">
                    <Search className="h-4 w-4 text-zinc-400" />
                    <input
                      value={mineSkillQuery}
                      onChange={(e) => setMineSkillQuery(e.target.value)}
                      placeholder="搜索已发现的全局或项目技能（~/.agents/skills、~/.claude/skills、.dancoder/skills）..."
                      className="w-full bg-transparent text-[13px] text-zinc-800 outline-none placeholder-zinc-400"
                    />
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
                          className="rounded-2xl border border-zinc-200/90 bg-white p-4 transition-all hover:border-zinc-300"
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
                              <button
                                onClick={() => setExpandedSkill(expandedSkill === s.name ? null : s.name)}
                                className="text-[11.5px] text-zinc-500 hover:text-zinc-900 cursor-pointer"
                              >
                                {expandedSkill === s.name ? "收起" : "详情"}
                              </button>
                            </div>
                          </div>
                          <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-500">{s.description}</p>
                          {s.source && (
                            <div className="mt-2 truncate font-mono text-[11px] text-zinc-400">{s.source}</div>
                          )}
                          {expandedSkill === s.name && (
                            <pre className="mt-2.5 max-h-48 overflow-auto whitespace-pre-wrap rounded-xl border border-zinc-100 bg-[#FAFAFA] p-3 font-mono text-[11.5px] text-zinc-600">
                              {s.body}
                            </pre>
                          )}
                        </div>
                      ))}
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
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-900 font-mono text-[11px] font-bold text-white">
                            {m.name.slice(0, 2).toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-[14px] font-semibold text-zinc-900">{m.name}</div>
                            <div className="text-[11px] text-emerald-600">已配置 · {m.url ? "HTTP/SSE" : "Stdio"}</div>
                          </div>
                        </div>
                        <button
                          onClick={() => void handleDeleteMcp(m.name)}
                          title="移除连接器"
                          className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="mt-3 truncate rounded-lg bg-[#FAFAFA] px-2.5 py-1.5 font-mono text-[11.5px] text-zinc-500">
                        {m.url || [m.command, ...(m.args || [])].filter(Boolean).join(" ")}
                      </div>
                    </div>
                  ))}
                </div>
              )
            )}

            {/* Sub-tab 3: Runtime Plugins (Mini-Cordis) */}
            {mineSubTab === "plugins" && (
              state.plugins.length === 0 ? (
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
              )
            )}
          </div>
        )}
      </div>

      {/* Add MCP Modal */}
      {mcpModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-xs p-4"
          onClick={() => setMcpModal(null)}
        >
          <div
            className="dc-pop w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="text-[15px] font-semibold text-zinc-900">
                {mcpModal.name ? `添加连接器 · ${mcpModal.name}` : "添加自定义 MCP 连接器"}
              </div>
              <button
                onClick={() => setMcpModal(null)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {mcpModal.desc && <p className="text-[12.5px] text-zinc-500">{mcpModal.desc}</p>}
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-zinc-600">连接器名称</label>
                <input
                  value={mcpModal.name}
                  onChange={(e) => setMcpModal({ ...mcpModal, name: e.target.value })}
                  placeholder="如 github、notion"
                  className="w-full rounded-xl border border-zinc-200 px-3 py-2 text-[13px] outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-zinc-600">启动命令或 SSE/HTTP 地址</label>
                <input
                  value={mcpModal.target}
                  onChange={(e) => setMcpModal({ ...mcpModal, target: e.target.value })}
                  placeholder="npx -y @modelcontextprotocol/... 或 https://..."
                  className="w-full rounded-xl border border-zinc-200 px-3 py-2 font-mono text-[12.5px] outline-none focus:border-blue-500"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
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
                <span>确认添加</span>
              </button>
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
                    placeholder="如 my-review"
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
                  placeholder="如 sql-guard"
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
