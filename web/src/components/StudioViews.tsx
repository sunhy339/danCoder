import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  BarChart3,
  BookOpen,
  CornerDownLeft,
  Cpu,
  Globe,
  Info,
  KeyRound,
  MessageSquare,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Shield,
  Sliders,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { AppState, SessionSummary } from "../types";
import { Dropdown } from "./Dropdown";

interface SkillEntry {
  name: string;
  description: string;
  scope: string;
  filePath: string;
  body: string;
}

export const ConnectorsView: React.FC<{
  state: AppState;
  onQuickCommand: (cmd: string) => void;
}> = ({ state, onQuickCommand }) => {
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");

  // Skills state
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [skillName, setSkillName] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillBody, setSkillBody] = useState("");
  const [expandedSkill, setExpandedSkill] = useState<string | null>(null);

  // MCP Add form
  const [mcpName, setMcpName] = useState("");
  const [mcpTarget, setMcpTarget] = useState("");

  const loadSkills = async () => {
    try {
      const res = await fetch("/api/skills");
      const data = (await res.json()) as { skills?: SkillEntry[] };
      setSkills(data.skills ?? []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadSkills();
  }, []);

  const handleScaffold = () => {
    if (!newName.trim()) return;
    onQuickCommand(`/plugins scaffold ${newName.trim()} ${newDesc.trim()}`);
    setNewName("");
    setNewDesc("");
  };

  const handleCreateSkill = async () => {
    if (!skillName.trim()) return;
    const res = await fetch("/api/skills", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: skillName.trim(),
        description: skillDesc.trim() || "Custom workflow skill",
        content: skillBody.trim() || "# Steps\n1. Inspect target files.\n2. Execute carefully and verify.",
      }),
    });
    if (res.ok) {
      toast.success(`已保存 Skill: /${skillName.trim()}`);
      setSkillName("");
      setSkillDesc("");
      setSkillBody("");
      void loadSkills();
    }
  };

  const handleAddMcp = async () => {
    if (!mcpName.trim() || !mcpTarget.trim()) return;
    const isUrl = /^https?:\/\//i.test(mcpTarget.trim());
    const parts = mcpTarget.trim().split(/\s+/);
    const body = isUrl
      ? { name: mcpName.trim(), url: mcpTarget.trim() }
      : { name: mcpName.trim(), command: parts[0], args: parts.slice(1) };
    const res = await fetch("/api/mcp-add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    if (res.ok) {
      toast.success(data.message || `已保存 MCP: ${mcpName}`);
      setMcpName("");
      setMcpTarget("");
    } else {
      toast.error(data.error || "添加 MCP 失败");
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white px-10 py-8">
      <div className="mx-auto max-w-4xl space-y-7">
        <div>
          <h1 className="text-[20px] font-semibold text-zinc-900">技能 · 连接器 · 插件中心</h1>
          <p className="mt-1 text-[13px] text-zinc-500">
            图形化管理 SKILL.md 技能、Mini-Cordis 热插拔插件、常驻 LSP 引擎与 MCP 服务器
          </p>
        </div>

        {/* Skills Manager */}
        <section className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
          <div className="inline-flex items-center gap-2 text-[14.5px] font-semibold text-zinc-900">
            <BookOpen className="h-4 w-4 text-emerald-600" /> 技能库 (SKILL.md · {skills.length})
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              value={skillName}
              onChange={(e) => setSkillName(e.target.value)}
              placeholder="技能名称（如 code-review）"
              className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-blue-500"
            />
            <input
              value={skillDesc}
              onChange={(e) => setSkillDesc(e.target.value)}
              placeholder="简短描述..."
              className="sm:col-span-2 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-blue-500"
            />
          </div>
          <div className="flex gap-2">
            <textarea
              rows={2}
              value={skillBody}
              onChange={(e) => setSkillBody(e.target.value)}
              placeholder="技能执行步骤（Markdown）..."
              className="flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-blue-500"
            />
            <button
              onClick={() => void handleCreateSkill()}
              className="self-end rounded-lg bg-zinc-900 px-3.5 py-2 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              + 保存 Skill
            </button>
          </div>

          {skills.length > 0 && (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {skills.map((s) => (
                <div key={s.name} className="rounded-xl border border-zinc-200 bg-white p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[13px] font-semibold text-blue-600">/{s.name}</span>
                    <button
                      onClick={() => setExpandedSkill(expandedSkill === s.name ? null : s.name)}
                      className="text-[11.5px] text-zinc-500 hover:text-zinc-800 cursor-pointer"
                    >
                      {expandedSkill === s.name ? "收起" : "查看正文"}
                    </button>
                  </div>
                  <div className="mt-1 text-[12px] text-zinc-500">{s.description}</div>
                  {expandedSkill === s.name && (
                    <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap rounded-lg bg-[#FAFAFA] p-2.5 font-mono text-[11.5px] text-zinc-600">
                      {s.body}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Mini-Cordis Plugins Section */}
        <section className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-2 text-[14.5px] font-semibold text-zinc-900">
              <Puzzle className="h-4 w-4 text-blue-600" /> Mini-Cordis 插件 ({state.plugins.length})
            </div>
            <button
              onClick={() => onQuickCommand("/plugins reload")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" /> 全部热重载
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="插件名称（如 sql-guard）"
              className="w-48 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-blue-500"
            />
            <input
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="一句话描述插件用途..."
              className="min-w-[200px] flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-blue-500"
            />
            <button
              onClick={handleScaffold}
              className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> 生成脚手架
            </button>
          </div>

          {state.plugins.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-300 bg-white p-5 text-center text-[13px] text-zinc-400">
              当前暂无插件。上方输入名称即可一键生成 .dancoder/plugins/&lt;name&gt;/index.mjs 并热加载。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {state.plugins.map((p) => (
                <div key={p.name} className="rounded-xl border border-zinc-200 bg-white p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[14px] font-semibold text-zinc-900">
                        {p.name}
                        {p.version && (
                          <span className="ml-1.5 font-mono text-[11px] font-normal text-zinc-400">
                            v{p.version}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[12px] text-zinc-500">
                        {p.description || `${p.scope} plugin`}
                      </div>
                    </div>
                    <button
                      onClick={() =>
                        onQuickCommand(p.enabled ? `/plugins disable ${p.name}` : `/plugins enable ${p.name}`)
                      }
                      className={`rounded-full px-3 py-0.5 text-[11px] font-semibold cursor-pointer ${
                        p.enabled
                          ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                          : "bg-zinc-100 text-zinc-500 ring-1 ring-zinc-200"
                      }`}
                    >
                      {p.enabled ? "已启用" : "已停用"}
                    </button>
                  </div>
                  <div className="mt-3 flex items-center justify-between font-mono text-[11px] text-zinc-400">
                    <span>
                      {p.toolCount} tools · {p.commandCount} cmds
                    </span>
                    <button
                      onClick={() => onQuickCommand(`/plugins reload ${p.name}`)}
                      className="text-blue-600 hover:underline cursor-pointer"
                    >
                      热重载
                    </button>
                  </div>
                  {p.error && (
                    <div className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 font-mono text-[11.5px] text-rose-600">
                      {p.error}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* MCP & LSP */}
        <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-3">
            <div className="inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
              <Shield className="h-4 w-4 text-emerald-600" /> MCP 连接器 (Stdio &amp; HTTP)
            </div>
            <div className="flex gap-1.5">
              <input
                value={mcpName}
                onChange={(e) => setMcpName(e.target.value)}
                placeholder="名称"
                className="w-24 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] outline-none"
              />
              <input
                value={mcpTarget}
                onChange={(e) => setMcpTarget(e.target.value)}
                placeholder="https://... 或 npx -y @mcp/..."
                className="flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] outline-none"
              />
              <button
                onClick={() => void handleAddMcp()}
                className="rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
              >
                添加
              </button>
            </div>
            <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-zinc-600">
              {state.mcpSummary}
            </pre>
          </div>
          <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5">
            <div className="mb-2 inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
              <Cpu className="h-4 w-4 text-blue-600" /> 常驻 LSP 语言服务
            </div>
            <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-zinc-600">
              {state.lspSummary}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
};

type SettingsTabId = "model" | "general" | "browser" | "mcp" | "plugins" | "usage" | "diagnostics" | "about";

interface BrowserAutomationStatus {
  enabled: boolean;
  connected: boolean;
  headless: boolean;
  channel: "msedge" | "chrome";
  cdpUrl: string;
  currentUrl: string | null;
  detectedBrowsers: {
    chrome: boolean;
    edge: boolean;
  };
}

export const SettingsView: React.FC<{
  state: AppState;
  models: string[];
  onQuickCommand: (cmd: string) => void;
  onRefreshState?: () => void;
}> = ({ state, models, onQuickCommand, onRefreshState }) => {
  const [section, setSection] = useState<SettingsTabId>("model");
  const [navFilter, setNavFilter] = useState("");
  const filterRef = useRef<HTMLInputElement>(null);

  const [maxCtx, setMaxCtx] = useState(String(state.maxContextTokens));
  const [ratio, setRatio] = useState(String(Math.round(state.compactThresholdRatio * 100)));

  const [provName, setProvName] = useState("custom");
  const [provProtocol, setProvProtocol] = useState<"openai" | "anthropic">(state.protocol ?? "openai");
  const [provUrl, setProvUrl] = useState(state.baseUrl);
  const [provKey, setProvKey] = useState("");
  const [provModel, setProvModel] = useState(state.model);

  // Browser automation state
  const [browserStatus, setBrowserStatus] = useState<BrowserAutomationStatus>({
    enabled: false,
    connected: false,
    headless: false,
    channel: "msedge",
    cdpUrl: "",
    currentUrl: null,
    detectedBrowsers: { chrome: false, edge: false },
  });
  const [browserCdpInput, setBrowserCdpInput] = useState("");
  const [browserSaving, setBrowserSaving] = useState(false);

  const loadBrowserStatus = async () => {
    try {
      const res = await fetch("/api/browser/status");
      if (res.ok) {
        const data = (await res.json()) as BrowserAutomationStatus;
        setBrowserStatus(data);
        setBrowserCdpInput(data.cdpUrl || "");
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (section === "browser") {
      void loadBrowserStatus();
    }
  }, [section]);

  const applyBrowserConfig = async (
    patch: Partial<{ enabled: boolean; headless: boolean; channel: "msedge" | "chrome"; cdpUrl: string }>,
    msg?: string,
  ) => {
    setBrowserSaving(true);
    try {
      const res = await fetch("/api/browser/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const data = (await res.json()) as BrowserAutomationStatus;
        setBrowserStatus(data);
        setBrowserCdpInput(data.cdpUrl || "");
      } else {
        toast.error("更新浏览器操控配置失败");
      }
    } catch (err) {
      toast.error(`请求失败: ${(err as Error).message}`);
    } finally {
      setBrowserSaving(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
        e.preventDefault();
        filterRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleSaveProvider = async () => {
    const res = await fetch("/api/provider", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: provName.trim() || "custom",
        protocol: provProtocol,
        baseUrl: provUrl.trim(),
        apiKey: provKey.trim() || undefined,
        model: provModel.trim() || state.model,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (res.ok) {
      toast.success(`Provider "${provName}" 已热切换并保存`);
      setProvKey("");
      onRefreshState?.();
    } else {
      toast.error(data.error || "保存失败");
    }
  };

  const modelOpts = (models.includes(state.model) ? models : [state.model, ...models]).map((m) => ({
    value: m,
    label: m,
  }));

  const navItems: Array<{ id: SettingsTabId; label: string; icon: React.ReactNode }> = [
    { id: "model", label: "模型配置", icon: <KeyRound className="h-4 w-4" /> },
    { id: "general", label: "通用", icon: <Sliders className="h-4 w-4" /> },
    { id: "browser", label: "浏览器操控", icon: <Globe className="h-4 w-4" /> },
    { id: "mcp", label: "MCP", icon: <Plug className="h-4 w-4" /> },
    { id: "plugins", label: "插件", icon: <Puzzle className="h-4 w-4" /> },
    { id: "usage", label: "Token 用量", icon: <BarChart3 className="h-4 w-4" /> },
    { id: "diagnostics", label: "诊断", icon: <Activity className="h-4 w-4" /> },
    { id: "about", label: "关于", icon: <Info className="h-4 w-4" /> },
  ].filter((it) => !navFilter.trim() || it.label.toLowerCase().includes(navFilter.trim().toLowerCase()));

  return (
    <div className="flex flex-1 overflow-hidden bg-white">
      {/* Left Settings Navigation Column */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-[#EAEAEA] bg-[#FAFAFA] px-3 py-4">
        <div className="mb-3 px-2 text-[14px] font-semibold text-zinc-900">设置</div>
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5">
          <Search className="h-3.5 w-3.5 text-zinc-400" />
          <input
            ref={filterRef}
            value={navFilter}
            onChange={(e) => setNavFilter(e.target.value)}
            placeholder="查找"
            className="w-full bg-transparent text-[12.5px] text-zinc-800 outline-none placeholder:text-zinc-400"
          />
          <span className="rounded border border-zinc-200 bg-[#FAFAFA] px-1 font-mono text-[10px] text-zinc-400">
            /
          </span>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto">
          {navItems.map((it) => {
            const active = section === it.id;
            return (
              <button
                key={it.id}
                onClick={() => setSection(it.id)}
                className={`relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-all cursor-pointer ${
                  active
                    ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/70"
                    : "text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900"
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r-full bg-blue-600" />
                )}
                <span className={active ? "text-zinc-800" : "text-zinc-400"}>{it.icon}</span>
                <span>{it.label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Right Settings Content Panel */}
      <div className="flex-1 overflow-y-auto px-10 py-8">
        <div className="mx-auto max-w-3xl space-y-6">
          {section === "model" && (
            <>
              <div>
                <h1 className="text-[20px] font-semibold text-zinc-900">模型配置</h1>
                <p className="mt-1 text-[13px] text-zinc-500">
                  管理多协议 LLM 供应商（OpenAI 兼容 / Anthropic 原生）、API Key 与默认模型，修改自动持久化至 ~/.dancoder/settings.json
                </p>
              </div>

              <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
                <div className="inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
                  <KeyRound className="h-4 w-4 text-blue-600" /> 供应商与 API Key
                </div>
                {state.providers && state.providers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {state.providers.map((p) => (
                      <button
                        key={p.name}
                        onClick={() => {
                          setProvName(p.name);
                          setProvProtocol(p.protocol);
                          setProvUrl(p.baseUrl);
                          if (p.defaultModel) setProvModel(p.defaultModel);
                        }}
                        className="rounded-full border border-zinc-200 bg-white px-3 py-1 text-[12px] text-zinc-700 hover:border-blue-400 hover:text-blue-600 cursor-pointer"
                      >
                        {p.name} ({p.protocol})
                      </button>
                    ))}
                  </div>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">配置名称</label>
                    <input
                      value={provName}
                      onChange={(e) => setProvName(e.target.value)}
                      className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[13px] outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">通信协议</label>
                    <Dropdown
                      value={provProtocol}
                      options={[
                        { value: "openai", label: "OpenAI 兼容协议 (/v1/chat/completions)" },
                        { value: "anthropic", label: "Anthropic 原生协议 (/v1/messages + Cache)" },
                      ]}
                      onChange={(v) => setProvProtocol(v as "openai" | "anthropic")}
                      maxWidthClass="max-w-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">Base URL</label>
                    <input
                      value={provUrl}
                      onChange={(e) => setProvUrl(e.target.value)}
                      className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12.5px] outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">API Key（留空保持当前）</label>
                    <input
                      type="password"
                      value={provKey}
                      onChange={(e) => setProvKey(e.target.value)}
                      placeholder="sk-..."
                      className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12.5px] outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">默认模型</label>
                    <input
                      value={provModel}
                      onChange={(e) => setProvModel(e.target.value)}
                      className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12.5px] outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    onClick={() => void handleSaveProvider()}
                    className="rounded-lg bg-zinc-900 px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                  >
                    热切换并保存 Provider
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
                <div className="text-[14px] font-semibold text-zinc-900">快速切换当前活动模型</div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">当前模型</label>
                    <Dropdown
                      searchable
                      value={state.model}
                      options={modelOpts}
                      onChange={(v) => onQuickCommand(`/config set model ${v}`)}
                      maxWidthClass="max-w-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">推理强度</label>
                    <Dropdown
                      value={state.reasoningEffort}
                      options={[
                        { value: "none", label: "none (关闭)" },
                        { value: "low", label: "low (快速)" },
                        { value: "medium", label: "medium (均衡)" },
                        { value: "high", label: "high (深度推理)" },
                      ]}
                      onChange={(v) => onQuickCommand(`/config set effort ${v}`)}
                      maxWidthClass="max-w-none"
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {section === "general" && (
            <>
              <div>
                <h1 className="text-[20px] font-semibold text-zinc-900">通用与安全</h1>
                <p className="mt-1 text-[13px] text-zinc-500">
                  配置工具权限确认策略、免 Docker 轻量沙箱与上下文自动压缩阈值
                </p>
              </div>

              <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
                <div className="inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
                  <Shield className="h-4 w-4 text-emerald-600" /> 权限与命令沙箱
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">权限模式</label>
                    <Dropdown
                      value={state.permissionMode}
                      options={[
                        { value: "default", label: "Default", description: "读写与 Shell 均需确认", dotClass: "bg-blue-500" },
                        { value: "auto-edit", label: "Auto-Edit", description: "自动改文件，Shell 需确认", dotClass: "bg-emerald-500" },
                        { value: "plan", label: "Plan", description: "纯只读规划模式", dotClass: "bg-purple-500" },
                        { value: "bypass", label: "Turbo (Bypass)", description: "自动放行所有非高危操作", dotClass: "bg-rose-500" },
                      ]}
                      onChange={(v) => onQuickCommand(`/config set mode ${v}`)}
                      maxWidthClass="max-w-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">命令沙箱后端</label>
                    <Dropdown
                      value={state.sandboxMode}
                      options={[
                        { value: "local", label: "local", description: "本地路径与高危命令护栏" },
                        { value: "os-sandbox", label: "os-sandbox", description: "无 Docker 环境变量脱敏+整树强杀" },
                        { value: "docker", label: "docker", description: "会话级持久隔离容器 (--network none)" },
                      ]}
                      onChange={(v) => onQuickCommand(`/config set sandbox ${v}`)}
                      maxWidthClass="max-w-none"
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
                <div className="text-[14px] font-semibold text-zinc-900">上下文窗口与自动压缩</div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">最大上下文预算 (tokens)</label>
                    <div className="flex gap-2">
                      <input
                        value={maxCtx}
                        onChange={(e) => setMaxCtx(e.target.value)}
                        className="flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[13px] outline-none focus:border-blue-500"
                      />
                      <button
                        onClick={() => onQuickCommand(`/config set maxContextTokens ${maxCtx}`)}
                        className="rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">自动摘要压缩阈值 (%)</label>
                    <div className="flex gap-2">
                      <input
                        value={ratio}
                        onChange={(e) => setRatio(e.target.value)}
                        className="flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[13px] outline-none focus:border-blue-500"
                      />
                      <button
                        onClick={() => onQuickCommand(`/config set compactThresholdRatio ${ratio}%`)}
                        className="rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}

          {section === "browser" && (
            <>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-[20px] font-semibold text-zinc-900">浏览器操控</h1>
                  <p className="mt-1 text-[13px] text-zinc-500">
                    基于 Playwright Core / CDP 的可选浏览器自动化，按需动态注入 5 个浏览器工具
                  </p>
                </div>
                <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                  <span className="text-[12.5px] font-medium text-zinc-700">启用浏览器操控</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={browserStatus.enabled}
                    disabled={browserSaving}
                    onClick={() =>
                      void applyBrowserConfig(
                        { enabled: !browserStatus.enabled },
                        !browserStatus.enabled ? "已启用浏览器操控（已注册 5 个浏览器工具）" : "已关闭浏览器操控（零 Token 消耗）",
                      )
                    }
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer disabled:opacity-60 ${
                      browserStatus.enabled ? "bg-blue-600" : "bg-zinc-300"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        browserStatus.enabled ? "translate-x-6" : "translate-x-1"
                      }`}
                    />
                  </button>
                </label>
              </div>

              {!browserStatus.enabled && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-[12.5px] text-amber-900">
                  浏览器操控已关闭，不会向模型注入任何浏览器工具定义（零 Token 消耗）
                </div>
              )}

              <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
                <div className="inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
                  <Globe className="h-4 w-4 text-blue-600" /> 本地检测到的浏览器
                </div>
                <div className="flex flex-wrap gap-2">
                  {[
                    {
                      channel: "msedge" as const,
                      label: "Microsoft Edge",
                      detected: browserStatus.detectedBrowsers.edge,
                    },
                    {
                      channel: "chrome" as const,
                      label: "Google Chrome",
                      detected: browserStatus.detectedBrowsers.chrome,
                    },
                  ].map((b) => {
                    const selected = browserStatus.channel === b.channel;
                    return (
                      <button
                        key={b.channel}
                        type="button"
                        onClick={() => setBrowserStatus((prev) => ({ ...prev, channel: b.channel }))}
                        className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[12.5px] transition-colors cursor-pointer ${
                          selected
                            ? "border-blue-500 bg-blue-50/70 font-medium text-blue-700"
                            : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300"
                        }`}
                      >
                        <span
                          className={`h-2 w-2 rounded-full ${
                            b.detected ? "bg-emerald-500" : "bg-zinc-300"
                          }`}
                        />
                        <span>{b.label}</span>
                        <span className="text-[11px] text-zinc-400">
                          {b.detected ? "已检测到" : "未检测到"}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between rounded-xl border border-zinc-200 bg-white px-4 py-3">
                  <div>
                    <div className="text-[13px] font-medium text-zinc-900">无头模式 (Headless)</div>
                    <div className="text-[12px] text-zinc-500">
                      开启后在后台静默运行浏览器窗口，适合自动化抓取与测试
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={browserStatus.headless}
                    onClick={() => setBrowserStatus((prev) => ({ ...prev, headless: !prev.headless }))}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      browserStatus.headless ? "bg-blue-600" : "bg-zinc-300"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        browserStatus.headless ? "translate-x-6" : "translate-x-1"
                      }`}
                    />
                  </button>
                </div>

                <div>
                  <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                    CDP 附着地址（可选，如 http://127.0.0.1:9222）
                  </label>
                  <input
                    value={browserCdpInput}
                    onChange={(e) => setBrowserCdpInput(e.target.value)}
                    placeholder="留空则按需自动启动本机 Edge / Chrome"
                    className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12.5px] text-zinc-800 outline-none focus:border-blue-500"
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <div className="text-[12px] text-zinc-400">
                    {browserStatus.connected
                      ? `已连接页面：${browserStatus.currentUrl || "about:blank"}`
                      : browserStatus.enabled
                        ? "已就绪（将在首次调用 browser_* 工具时懒启动）"
                        : "未启动"}
                  </div>
                  <button
                    type="button"
                    disabled={browserSaving}
                    onClick={() =>
                      void applyBrowserConfig(
                        {
                          enabled: browserStatus.enabled,
                          headless: browserStatus.headless,
                          channel: browserStatus.channel,
                          cdpUrl: browserCdpInput.trim(),
                        },
                        "已保存并应用浏览器操控配置",
                      )
                    }
                    className="rounded-lg bg-zinc-900 px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer disabled:opacity-60"
                  >
                    保存并应用
                  </button>
                </div>
              </div>
            </>
          )}

          {section === "mcp" && (
            <>
              <div>
                <h1 className="text-[20px] font-semibold text-zinc-900">MCP 服务器</h1>
                <p className="mt-1 text-[13px] text-zinc-500">支持本地 Stdio 与远程 Streamable HTTP MCP 扩展</p>
              </div>
              <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5">
                <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-zinc-600">
                  {state.mcpSummary}
                </pre>
              </div>
            </>
          )}

          {section === "plugins" && (
            <>
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-[20px] font-semibold text-zinc-900">Mini-Cordis 插件</h1>
                  <p className="mt-1 text-[13px] text-zinc-500">支持热重载与可逆资源卸载的微内核插件体系</p>
                </div>
                <button
                  onClick={() => onQuickCommand("/plugins reload")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> 热重载全部
                </button>
              </div>
              <div className="space-y-2">
                {state.plugins.length === 0 ? (
                  <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-6 text-center text-[13px] text-zinc-400">
                    暂无已加载插件，可前往「技能 · 连接器 · 插件」一键创建脚手架
                  </div>
                ) : (
                  state.plugins.map((p) => (
                    <div
                      key={p.name}
                      className="flex items-center justify-between rounded-xl border border-zinc-200 bg-[#FAFAFA] px-4 py-3"
                    >
                      <div>
                        <div className="text-[13.5px] font-semibold text-zinc-900">
                          {p.name} <span className="font-mono text-[11px] text-zinc-400">{p.scope}</span>
                        </div>
                        <div className="text-[12px] text-zinc-500">
                          {p.description || "Mini-Cordis 插件"} · {p.toolCount} 工具 · {p.commandCount} 命令
                        </div>
                      </div>
                      <button
                        onClick={() => onQuickCommand(`/plugins ${p.enabled ? "disable" : "enable"} ${p.name}`)}
                        className="rounded-lg border border-zinc-200 bg-white px-3 py-1 text-[12px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                      >
                        {p.enabled ? "禁用" : "启用"}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {section === "usage" && (
            <>
              <div>
                <h1 className="text-[20px] font-semibold text-zinc-900">Token 用量与缓存</h1>
                <p className="mt-1 text-[13px] text-zinc-500">实时统计当前会话 Prompt / Completion / 缓存命中与费用估算</p>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ["总 Tokens", state.usage.totalTokens.toLocaleString()],
                  ["缓存命中率", `${state.cacheHitRate}%`],
                  ["当前上下文", state.contextTokens.toLocaleString()],
                  ["预估花费", `$${state.estimatedCostUsd.toFixed(4)}`],
                ].map(([label, val]) => (
                  <div key={label} className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-4">
                    <div className="text-[11.5px] text-zinc-400">{label}</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-zinc-900">{val}</div>
                  </div>
                ))}
              </div>
            </>
          )}

          {section === "diagnostics" && (
            <>
              <div>
                <h1 className="text-[20px] font-semibold text-zinc-900">系统诊断</h1>
                <p className="mt-1 text-[13px] text-zinc-500">检查常驻 LSP 引擎、后台任务与子代理运行状态</p>
              </div>
              <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-3">
                <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-zinc-600">
                  {state.lspSummary}
                  {"\n\n"}
                  {state.tasksSummary}
                  {"\n\n"}
                  {state.subagentsSummary}
                </pre>
              </div>
            </>
          )}

          {section === "about" && (
            <>
              <div>
                <h1 className="text-[20px] font-semibold text-zinc-900">关于 DanCoder</h1>
                <p className="mt-1 text-[13px] text-zinc-500">
                  30 节点架构驱动的本地 Terminal + Desktop Coding Agent Harness
                </p>
              </div>
              <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-2 text-[13px] text-zinc-600">
                <div>当前版本：<span className="font-mono font-medium text-zinc-900">v0.1.0</span></div>
                <div>当前工作区：<span className="font-mono text-zinc-800">{state.workspaceRoot}</span></div>
                <div>快捷键：<span className="font-mono text-zinc-700">Ctrl+K</span> 全局搜索 · <span className="font-mono text-zinc-700">Ctrl+`</span> 终端 · <span className="font-mono text-zinc-700">Ctrl+T</span> 浏览器 · <span className="font-mono text-zinc-700">Ctrl+P</span> 文件</div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export const CommandPalette: React.FC<{
  sessions: SessionSummary[];
  onClose: () => void;
  onResumeSession: (id: string) => void;
  onOpenFile?: (relPath: string) => void;
  onQuickCommand: (cmd: string) => void;
  onNavigate: (view: "chat" | "connectors" | "settings") => void;
}> = ({ sessions, onClose, onResumeSession, onOpenFile, onQuickCommand, onNavigate }) => {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [fileHits, setFileHits] = useState<Array<{ path: string; isDir: boolean }>>([]);
  const q = query.toLowerCase();

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setFileHits([]);
      return;
    }
    const t = setTimeout(() => {
      fetch(`/api/files-search?q=${encodeURIComponent(trimmed)}`)
        .then((r) => (r.ok ? r.json() : { items: [] }))
        .then((d: { items?: Array<{ path: string; isDir: boolean }> }) =>
          setFileHits((d.items ?? []).filter((x) => !x.isDir).slice(0, 6)),
        )
        .catch(() => setFileHits([]));
    }, 100);
    return () => clearTimeout(t);
  }, [query]);

  const fmtTime = (ts: number) => {
    const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (sec < 60) return "刚刚";
    const m = Math.floor(sec / 60);
    if (m < 60) return `${m}分钟前`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}小时前`;
    return `${Math.floor(h / 24)}天前`;
  };

  const matchedSessions = sessions.filter((s) => !q || s.preview.toLowerCase().includes(q)).slice(0, 8);
  const actions = [
    { label: "打开设置中心", sub: "Provider、API Key、上下文、沙箱与权限", run: () => onNavigate("settings") },
    { label: "打开技能 · 连接器 · 插件中心", sub: "SKILL.md / Mini-Cordis / LSP / MCP", run: () => onNavigate("connectors") },
    { label: "立即压缩上下文 (/compact)", sub: "写入非破坏性摘要锚点", run: () => onQuickCommand("/compact") },
    { label: "查看工作区 Git Diff (/diff)", sub: "彩色行级改动审查", run: () => onQuickCommand("/diff") },
    { label: "生成代码库 RepoMap (/repomap)", sub: "跨文件引用中心度索引", run: () => onQuickCommand("/repomap") },
  ].filter((a) => !q || a.label.toLowerCase().includes(q) || a.sub.toLowerCase().includes(q));

  const flatItems: Array<{ key: string; run: () => void }> = [
    ...fileHits.map((f) => ({ key: `f:${f.path}`, run: () => onOpenFile?.(f.path) })),
    ...matchedSessions.map((s) => ({ key: `s:${s.sessionId}`, run: () => onResumeSession(s.sessionId) })),
    ...actions.map((a) => ({ key: `a:${a.label}`, run: a.run })),
  ];

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" && flatItems.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % flatItems.length);
    } else if (e.key === "ArrowUp" && flatItems.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === "Enter" && flatItems[activeIdx]) {
      e.preventDefault();
      flatItems[activeIdx].run();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 pt-[13vh] backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="dc-pop w-full max-w-xl overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="p-3 pb-2">
          <div className="flex items-center gap-2.5 rounded-xl border border-zinc-400 bg-white px-3.5 py-2.5 shadow-2xs">
            <Search className="h-4 w-4 shrink-0 text-zinc-400" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索工作区文件、近期会话或快捷命令..."
              className="flex-1 bg-transparent text-[14px] text-zinc-900 placeholder-zinc-400 outline-none"
            />
            <button
              onClick={onClose}
              className="rounded-md border border-zinc-200 bg-[#FAFAFA] px-1.5 py-0.5 font-mono text-[11px] text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              esc
            </button>
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto px-2 pb-2 space-y-2">
          {fileHits.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11.5px] font-medium text-zinc-400">工作区文件</div>
              {fileHits.map((f, idx) => {
                const isAct = activeIdx === idx;
                return (
                  <button
                    key={f.path}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      onOpenFile?.(f.path);
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                      isAct ? "bg-zinc-100 font-medium text-zinc-900" : "text-zinc-700 hover:bg-zinc-50"
                    }`}
                  >
                    <span className="truncate font-mono">{f.path}</span>
                    <span className="shrink-0 text-[11px] text-zinc-400">打开文件</span>
                  </button>
                );
              })}
            </div>
          )}

          {matchedSessions.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11.5px] font-medium text-zinc-400">近期会话</div>
              {matchedSessions.map((s, idx) => {
                const isAct = activeIdx === fileHits.length + idx;
                return (
                  <button
                    key={s.sessionId}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      onResumeSession(s.sessionId);
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                      isAct ? "bg-[#F4F4F5] text-zinc-900 font-medium" : "text-zinc-700 hover:bg-[#FAFAFA]"
                    }`}
                  >
                    <span className="inline-flex min-w-0 items-center gap-2.5">
                      <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      <span className="truncate">{s.preview}</span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-2 text-[11.5px] text-zinc-400">
                      <span>{fmtTime(s.createdAt)}</span>
                      {isAct && (
                        <span className="rounded border border-zinc-200 bg-white p-0.5 text-zinc-500">
                          <CornerDownLeft className="h-3 w-3" />
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {actions.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11.5px] font-medium text-zinc-400">快捷操作</div>
              {actions.map((a, idx) => {
                const flatIndex = fileHits.length + matchedSessions.length + idx;
                const isAct = activeIdx === flatIndex;
                return (
                  <button
                    key={a.label}
                    onMouseEnter={() => setActiveIdx(flatIndex)}
                    onClick={() => {
                      a.run();
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                      isAct ? "bg-[#F4F4F5] text-zinc-900 font-medium" : "text-zinc-700 hover:bg-[#FAFAFA]"
                    }`}
                  >
                    <span className="truncate">{a.label}</span>
                    <span className="inline-flex shrink-0 items-center gap-2 text-[11.5px] text-zinc-400">
                      <span>{a.sub}</span>
                      {isAct && (
                        <span className="rounded border border-zinc-200 bg-white p-0.5 text-zinc-500">
                          <CornerDownLeft className="h-3 w-3" />
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {flatItems.length === 0 && (
            <div className="py-8 text-center text-[12.5px] text-zinc-400">没有匹配的会话或命令</div>
          )}
        </div>

        <div className="flex items-center gap-4 border-t border-zinc-100 bg-[#FAFAFA] px-4 py-2 text-[11px] text-zinc-400">
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-zinc-200 bg-white px-1 py-0.5 font-mono text-[10px] text-zinc-500">↑</kbd>
            <kbd className="rounded border border-zinc-200 bg-white px-1 py-0.5 font-mono text-[10px] text-zinc-500">↓</kbd>
            <span>导航</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-zinc-200 bg-white px-1 py-0.5 font-mono text-[10px] text-zinc-500">↵</kbd>
            <span>选择</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-zinc-200 bg-white px-1 py-0.5 font-mono text-[10px] text-zinc-500">esc</kbd>
            <span>关闭</span>
          </span>
        </div>
      </div>
    </div>
  );
};
