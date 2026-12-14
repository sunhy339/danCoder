import React, { useEffect, useRef, useState } from "react";
import {
  BarChart3,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  Copy,
  CornerDownLeft,
  Cpu,
  Globe,
  Info,
  KeyRound,
  MessageSquare,
  Monitor,
  Plus,
  Search,
  Shield,
  ShieldCheck,
  Sliders,
  X,
} from "lucide-react";
import type { AppState, SessionSummary } from "../types";
import { Dropdown } from "./Dropdown";
import { BypassPermissionModal, InlineFeedbackBanner } from "./ui/ConfirmModal";
import { ModelAndAuthSettingsTab } from "../features/settings";
import {
  DoctorDiagnosticsCard,
  GeneralPreferencesCard,
  MemorySettingsSection,
  TerminalSettingsCard,
  UpdateCheckCard,
  UsageHistorySection,
} from "./SettingsExtrasSections";
import { AgentsSettingsSection } from "./AgentsSettingsSection";
import { ComputerUseSettingsSection, ImSettingsSection } from "./ImSettingsSection";
import { PermissionsSection } from "./PermissionsSection";
import { Kbd } from "./ui/Kbd";
import { Switch } from "./ui/Switch";
import {
  SettingsBlock,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "./settings/SettingsPrimitives";
import { useUIStore, type SettingsTabId } from "../stores/uiStore";
export { ConnectorsMarketplace as ConnectorsView } from "./ConnectorsMarketplace";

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
  const section = useUIStore((s) => s.activeSettingsTab);
  const setSection = useUIStore((s) => s.setActiveSettingsTab);
  const [navFilter, setNavFilter] = useState("");
  const filterRef = useRef<HTMLInputElement>(null);

  const [maxCtx, setMaxCtx] = useState(String(state.maxContextTokens));
  const [ratio, setRatio] = useState(String(Math.round(state.compactThresholdRatio * 100)));
  useEffect(() => {
    setMaxCtx(String(state.maxContextTokens));
  }, [state.maxContextTokens, state.model]);
  useEffect(() => {
    setRatio(String(Math.round(state.compactThresholdRatio * 100)));
  }, [state.compactThresholdRatio]);
  const [confirmBypassOpen, setConfirmBypassOpen] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [streamTimeoutSec, setStreamTimeoutSec] = useState(
    String(Math.round((state.streamIdleTimeoutMs ?? 90_000) / 1000)),
  );
  const [maxSubagents, setMaxSubagents] = useState(String(state.maxConcurrentSubagents ?? 4));
  const [maxCostUsdInput, setMaxCostUsdInput] = useState(String(state.maxSessionCostUsd ?? 0));
  useEffect(() => {
    setMaxCostUsdInput(String(state.maxSessionCostUsd ?? 0));
  }, [state.maxSessionCostUsd]);
  const [customShellInput, setCustomShellInput] = useState(state.customShellPath ?? "");
  const [retentionDays, setRetentionDays] = useState(String(state.sessionRetentionDays ?? 0));
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);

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
  ) => {
    setBrowserSaving(true);
    setBrowserError(null);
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
        setBrowserError("更新浏览器操控配置失败");
      }
    } catch (err) {
      setBrowserError(`请求失败: ${(err as Error).message}`);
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

  const shadowedRuleCount = state.runtimeCapabilities?.shadowedRuleCount ?? 0;
  const primaryNavItems: Array<{
    id: SettingsTabId;
    label: string;
    icon: React.ReactNode;
    keywords: string[];
    badge?: number;
  }> = [
    {
      id: "model",
      label: "模型配置",
      icon: <KeyRound className="h-4 w-4" />,
      keywords: ["model", "api", "key", "provider", "proxy", "claude", "openai", "gemini", "deepseek", "模型", "供应商", "代理", "接口"],
    },
    {
      id: "general",
      label: "通用与安全",
      icon: <Sliders className="h-4 w-4" />,
      keywords: ["general", "sandbox", "compact", "context", "theme", "font", "terminal", "shell", "通用", "安全", "沙箱", "压缩", "主题", "字体", "终端"],
    },
    {
      id: "permissions",
      label: "权限与规则",
      icon: <ShieldCheck className="h-4 w-4" />,
      keywords: ["permission", "allow", "deny", "shadowed", "rule", "dontask", "bypass", "权限", "规则", "放行", "拒绝", "覆盖"],
      badge: shadowedRuleCount > 0 ? shadowedRuleCount : undefined,
    },
    {
      id: "im",
      label: "IM 接入",
      icon: <MessageSquare className="h-4 w-4" />,
      keywords: ["im", "telegram", "feishu", "lark", "bot", "webhook", "飞书", "机器人", "消息"],
    },
    {
      id: "agents",
      label: "Agents",
      icon: <Bot className="h-4 w-4" />,
      keywords: ["agent", "subagent", "team", "role", "coordinator", "智能体", "子代理", "角色"],
    },
    {
      id: "memory",
      label: "项目记忆",
      icon: <BookOpen className="h-4 w-4" />,
      keywords: ["memory", "markdown", "context", "记忆", "规范", "偏好"],
    },
    {
      id: "browser",
      label: "浏览器操控",
      icon: <Globe className="h-4 w-4" />,
      keywords: ["browser", "playwright", "cdp", "chrome", "edge", "headless", "浏览器", "网页", "自动化"],
    },
    {
      id: "computer",
      label: "操作电脑",
      icon: <Monitor className="h-4 w-4" />,
      keywords: ["computer", "desktop", "screen", "mouse", "keyboard", "电脑", "桌面", "键鼠"],
    },
    {
      id: "usage",
      label: "Token 用量",
      icon: <BarChart3 className="h-4 w-4" />,
      keywords: ["token", "usage", "cost", "cache", "stats", "用量", "费用", "缓存", "统计"],
    },
  ];
  const aboutNavItem = {
    id: "about" as SettingsTabId,
    label: "关于与诊断",
    icon: <Info className="h-4 w-4" />,
    keywords: ["about", "doctor", "diagnostics", "version", "update", "关于", "诊断", "版本", "更新"],
  };
  const qNav = navFilter.trim().toLowerCase();
  const matchesNav = (it: { label: string; id: string; keywords: string[] }) =>
    !qNav ||
    it.label.toLowerCase().includes(qNav) ||
    it.id.toLowerCase().includes(qNav) ||
    it.keywords.some((kw) => kw.includes(qNav));
  const navItems = primaryNavItems.filter(matchesNav);
  const showAboutNav = matchesNav(aboutNavItem);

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
          <Kbd>/</Kbd>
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
                    ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs ring-1 ring-[var(--dc-border)]"
                    : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r-full bg-[var(--dc-brand)]" />
                )}
                <span className={active ? "text-[var(--dc-text)]" : "text-[var(--dc-subtle)]"}>{it.icon}</span>
                <span className="flex-1 truncate">{it.label}</span>
                {it.badge !== undefined && it.badge > 0 && (
                  <span className="rounded-full border border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] px-1.5 py-0.2 font-mono text-[10.5px] font-semibold text-[var(--dc-wn-ink)]">
                    {it.badge}
                  </span>
                )}
              </button>
            );
          })}
          {showAboutNav && (
            <div className="mt-2 border-t border-[var(--dc-border)] pt-2">
              <button
                onClick={() => setSection("about")}
                className={`relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-all cursor-pointer ${
                  section === "about"
                    ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs ring-1 ring-[var(--dc-border)]"
                    : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                }`}
              >
                {section === "about" && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r-full bg-[var(--dc-brand)]" />
                )}
                <span className={section === "about" ? "text-[var(--dc-text)]" : "text-[var(--dc-subtle)]"}>
                  {aboutNavItem.icon}
                </span>
                <span className="flex-1 truncate">{aboutNavItem.label}</span>
              </button>
            </div>
          )}
        </nav>
      </aside>

      {/* Right Settings Content Panel */}
      <div className="flex-1 overflow-y-auto px-10 py-8">
        <div className="mx-auto max-w-3xl space-y-6">
          {section === "model" && (
            <ModelAndAuthSettingsTab
              state={state}
              models={models}
              onQuickCommand={onQuickCommand}
              onRefreshState={onRefreshState}
            />
          )}

          {section === "general" && (
            <>
              <SettingsPageHeader
                title="通用与安全"
                description="配置工具权限确认策略、免 Docker 轻量沙箱、上下文自动压缩阈值与外观偏好"
              />

              <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
                <div className="inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
                  <Shield className="h-4 w-4 text-zinc-500" /> 权限与命令沙箱
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">默认权限模式</label>
                    <Dropdown
                      value={state.permissionMode}
                      options={[
                        { value: "default", label: "询问权限", description: "读写文件与执行命令前确认", dotClass: "bg-blue-500" },
                        { value: "auto-edit", label: "自动编辑", description: "自动改代码，执行命令前确认", dotClass: "bg-emerald-500" },
                        { value: "plan", label: "规划模式", description: "仅只读分析与制定方案", dotClass: "bg-purple-500" },
                        { value: "dontAsk", label: "免打扰模式", description: "未放行操作自动静默拒绝不弹窗", dotClass: "bg-amber-500" },
                        { value: "bypass", label: "Turbo 自动放行", description: "自动放行所有非高危操作", dotClass: "bg-rose-500" },
                      ]}
                      onChange={(v) => {
                        if (v === "bypass" && state.permissionMode !== "bypass") {
                          setConfirmBypassOpen(true);
                          return;
                        }
                        onQuickCommand(`/config set mode ${v}`);
                      }}
                      maxWidthClass="max-w-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">默认推理强度</label>
                    <Dropdown
                      value={state.reasoningEffort}
                      options={[
                        { value: "none", label: "关闭 (None)", description: "最快响应，不开启深度思考" },
                        { value: "low", label: "低 (Low)", description: "轻度推理，兼顾速度" },
                        { value: "medium", label: "中 (Medium)", description: "默认平衡档位" },
                        { value: "high", label: "高 (High)", description: "复杂架构与疑难排错深度思考" },
                        { value: "xhigh", label: "超高 (xhigh)", description: "复杂攻坚档位（GPT-5/6 / Codex）" },
                        { value: "max", label: "极限 (max)", description: "最大思考预算（Claude / Gemini / 回退 xhigh）" },
                      ]}
                      onChange={(v) => onQuickCommand(`/effort ${v}`)}
                      maxWidthClass="max-w-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">命令执行隔离</label>
                    <Dropdown
                      value={state.sandboxMode}
                      options={[
                        { value: "local", label: "本地护栏", description: "工作区路径校验与高危命令拦截" },
                        { value: "os-sandbox", label: "轻量隔离 (免 Docker)", description: "敏感环境变量脱敏与进程树清理" },
                        { value: "docker", label: "Docker 容器隔离", description: "会话级持久隔离容器 (无外网)" },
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
                  <div className="space-y-2">
                    <label className="block text-[12px] font-medium text-zinc-600">
                      当前模型上下文上限（<span className="font-mono text-zinc-800">{state.model}</span>）
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {[64000, 128000, 200000, 1000000].map((preset) => {
                        const active = Number(maxCtx) === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setMaxCtx(String(preset));
                              onQuickCommand(`/config set modelContext ${preset}`);
                            }}
                            className={`rounded-lg border px-2.5 py-1 font-mono text-[11.5px] transition-colors cursor-pointer ${
                              active
                                ? "border-zinc-900 bg-zinc-900 text-white"
                                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                            }`}
                          >
                            {preset >= 1000000 ? `${preset / 1000000}M` : `${preset / 1000}k`}
                          </button>
                        );
                      })}
                      <input
                        value={maxCtx}
                        onChange={(e) => setMaxCtx(e.target.value)}
                        onBlur={() => {
                          if (maxCtx.trim() && Number(maxCtx) !== state.maxContextTokens) {
                            onQuickCommand(`/config set modelContext ${maxCtx.trim()}`);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && maxCtx.trim()) {
                            onQuickCommand(`/config set modelContext ${maxCtx.trim()}`);
                          }
                        }}
                        className="w-24 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <label className="block text-[12px] font-medium text-zinc-600">自动摘要压缩阈值 (%)</label>
                    <div className="flex flex-wrap gap-1.5">
                      {[70, 80, 90].map((preset) => {
                        const active = Number(ratio) === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setRatio(String(preset));
                              onQuickCommand(`/config set compactThresholdRatio ${preset}%`);
                            }}
                            className={`rounded-lg border px-2.5 py-1 font-mono text-[11.5px] transition-colors cursor-pointer ${
                              active
                                ? "border-zinc-900 bg-zinc-900 text-white"
                                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                            }`}
                          >
                            {preset}%
                          </button>
                        );
                      })}
                      <input
                        value={ratio}
                        onChange={(e) => setRatio(e.target.value)}
                        onBlur={() => {
                          if (ratio.trim()) {
                            onQuickCommand(`/config set compactThresholdRatio ${ratio.trim()}%`);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            onQuickCommand(`/config set compactThresholdRatio ${ratio.trim()}%`);
                          }
                        }}
                        className="w-16 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
                <div>
                  <div className="text-[14px] font-semibold text-zinc-900">Agent 引擎与运行高级参数</div>
                  <p className="mt-0.5 text-[12px] text-zinc-500">
                    快慢模型分层加速、SSE 假死看门狗、子代理并发闸门、自定义 Shell 与回复风格
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {(() => {
                    const uniqueModels = Array.from(
                      new Set([
                        ...(state.fastModel ? [state.fastModel] : []),
                        ...(state.fallbackModel ? [state.fallbackModel] : []),
                        ...(state.model ? [state.model] : []),
                        ...models,
                      ]),
                    );
                    const fastOptions = [
                      {
                        value: "off",
                        label: `继承主模型 (${state.model})`,
                        description: "默认与当前主模型保持一致",
                      },
                      ...uniqueModels.map((m) => ({ value: m, label: m })),
                    ];
                    const fallbackOptions = [
                      {
                        value: "off",
                        label: "自动回退（快模型 / 主模型）",
                        description: "不单独指定兜底模型",
                      },
                      ...uniqueModels.map((m) => ({ value: m, label: m })),
                    ];
                    return (
                      <>
                        <div>
                          <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                            快模型路由（压缩摘要、记忆提炼 & 只读子代理）
                          </label>
                          <Dropdown
                            searchable
                            value={state.fastModel || "off"}
                            options={fastOptions}
                            onChange={(v) => onQuickCommand(`/config set fastModel ${v}`)}
                            maxWidthClass="max-w-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                            容灾兜底模型（主模型 503/529 过载自动切换）
                          </label>
                          <Dropdown
                            searchable
                            value={state.fallbackModel || "off"}
                            options={fallbackOptions}
                            onChange={(v) => onQuickCommand(`/config set fallbackModel ${v}`)}
                            maxWidthClass="max-w-none"
                          />
                        </div>
                      </>
                    );
                  })()}
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">输出风格（Output Style）</label>
                    <Dropdown
                      value={state.outputStyle ?? "default"}
                      options={[
                        { value: "default", label: "默认均衡", description: "兼顾简洁与必要说明" },
                        { value: "concise", label: "极简精炼", description: "短句要点直出结论" },
                        { value: "detailed", label: "详细讲解", description: "附带逐步推演与架构说明" },
                      ]}
                      onChange={(v) => onQuickCommand(`/config set outputStyle ${v}`)}
                      maxWidthClass="max-w-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                      流式空闲看门狗超时（秒，10–600）
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={600}
                      value={streamTimeoutSec}
                      onChange={(e) => setStreamTimeoutSec(e.target.value)}
                      onBlur={() => {
                        const sec = Number(streamTimeoutSec);
                        const curSec = Math.round((state.streamIdleTimeoutMs ?? 90_000) / 1000);
                        if (Number.isFinite(sec) && sec >= 10 && sec <= 600 && sec !== curSec) {
                          onQuickCommand(`/config set streamIdleTimeoutMs ${sec}s`);
                        }
                      }}
                      className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                        子代理最大并发（1–16）
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={16}
                        value={maxSubagents}
                        onChange={(e) => setMaxSubagents(e.target.value)}
                        onBlur={() => {
                          const n = Number(maxSubagents);
                          if (Number.isFinite(n) && n >= 1 && n <= 16 && n !== (state.maxConcurrentSubagents ?? 4)) {
                            onQuickCommand(`/config set maxConcurrentSubagents ${n}`);
                          }
                        }}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                        会话保留天数（0=永久）
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={3650}
                        value={retentionDays}
                        onChange={(e) => setRetentionDays(e.target.value)}
                        onBlur={() => {
                          const n = Number(retentionDays);
                          if (Number.isFinite(n) && n >= 0 && n <= 3650 && n !== (state.sessionRetentionDays ?? 0)) {
                            onQuickCommand(`/config set sessionRetentionDays ${n}`);
                          }
                        }}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                      单会话费用上限（USD，0=不限，超限自动弹出确认）
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      step={0.5}
                      value={maxCostUsdInput}
                      onChange={(e) => setMaxCostUsdInput(e.target.value)}
                      onBlur={() => {
                        const n = Number(maxCostUsdInput);
                        if (Number.isFinite(n) && n >= 0 && n <= 10000 && n !== (state.maxSessionCostUsd ?? 0)) {
                          onQuickCommand(`/config set maxSessionCostUsd ${n}`);
                        }
                      }}
                      className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                    />
                  </div>
                  <div className="sm:col-span-2 flex items-center justify-between gap-4 rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5">
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-zinc-800">
                        独立只读 Verifier 自动验收门禁（Auto Verify）
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-zinc-500">
                        多文件代码修改收尾前，自动派发独立只读评审核查 Diff 与需求符合度，发现阻断缺陷自动回炉修复
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(state.autoVerify)}
                      onClick={() => onQuickCommand(`/config set autoVerify ${state.autoVerify ? "off" : "on"}`)}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                        state.autoVerify ? "bg-blue-600" : "bg-zinc-200"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                          state.autoVerify ? "translate-x-4.5" : "translate-x-0.5"
                        }`}
                      />
                    </button>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                      自定义 Shell 路径（可选，如 Windows Git Bash: C:\Program Files\Git\bin\bash.exe）
                    </label>
                    <input
                      value={customShellInput}
                      onChange={(e) => setCustomShellInput(e.target.value)}
                      onBlur={() => {
                        const next = customShellInput.trim();
                        if (next !== (state.customShellPath ?? "")) {
                          onQuickCommand(`/config set customShellPath ${next || "default"}`);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          onQuickCommand(`/config set customShellPath ${customShellInput.trim() || "default"}`);
                        }
                      }}
                      placeholder="留空使用系统默认（Windows PowerShell / macOS & Linux sh）"
                      className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                    />
                  </div>
                </div>
              </div>

              <GeneralPreferencesCard />

              <TerminalSettingsCard />

              <BypassPermissionModal
                open={confirmBypassOpen}
                workspaceRoot={state.workspaceRoot}
                onCancel={() => setConfirmBypassOpen(false)}
                onConfirm={() => {
                  setConfirmBypassOpen(false);
                  onQuickCommand("/config set mode bypass");
                }}
              />
            </>
          )}

          {section === "browser" && (
            <>
              <InlineFeedbackBanner message={browserError} onDismiss={() => setBrowserError(null)} />
              <SettingsPageHeader
                title="浏览器操控"
                description="基于 Playwright Core / CDP 的可选浏览器自动化，按需动态注入 5 个浏览器工具"
                action={
                  <label className="inline-flex items-center gap-2.5 cursor-pointer select-none whitespace-nowrap">
                    <span className="text-[12.5px] font-medium text-[var(--dc-text-2)]">启用浏览器操控</span>
                    <Switch
                      checked={browserStatus.enabled}
                      disabled={browserSaving}
                      onChange={(checked) => void applyBrowserConfig({ enabled: checked })}
                    />
                  </label>
                }
              />

              <SettingsSection title="浏览器内核与运行模式" description="切换内核与无头模式后即时生效">
                <SettingsGroup>
                  <SettingsRow title="浏览器内核" description="优先使用本机已安装的 Edge 或 Chrome 浏览器">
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
                            disabled={browserSaving}
                            onClick={() => void applyBrowserConfig({ channel: b.channel })}
                            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[12.5px] transition-colors cursor-pointer disabled:opacity-60 ${
                              selected
                                ? "border-[var(--dc-accent)] bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                                : "border-[var(--dc-border)] bg-[var(--dc-surface-2)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                            }`}
                          >
                            <span
                              className={`h-2 w-2 rounded-full ${
                                b.detected ? "bg-emerald-500" : "bg-zinc-300"
                              }`}
                            />
                            <span>{b.label}</span>
                            <span className={`text-[11px] ${selected ? "opacity-80" : "text-[var(--dc-muted)]"}`}>
                              {b.detected ? "已检测到" : "未检测到"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </SettingsRow>

                  <SettingsSwitchRow
                    title="无头模式 (Headless)"
                    description="开启后在后台静默运行浏览器窗口，适合自动化抓取与测试"
                    checked={browserStatus.headless}
                    disabled={browserSaving}
                    onChange={(checked) => void applyBrowserConfig({ headless: checked })}
                  />

                  <SettingsRow
                    title="CDP 附着地址（可选）"
                    description="如 http://127.0.0.1:9222；留空则按需自动启动本机 Edge / Chrome"
                    layout="stack"
                  >
                    <div className="flex gap-2">
                      <input
                        value={browserCdpInput}
                        onChange={(e) => setBrowserCdpInput(e.target.value)}
                        placeholder="留空则按需自动启动本机 Edge / Chrome"
                        className="min-w-0 flex-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-border-strong)]"
                      />
                      <button
                        type="button"
                        disabled={browserSaving}
                        onClick={() => void applyBrowserConfig({ cdpUrl: browserCdpInput.trim() })}
                        className="shrink-0 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer disabled:opacity-60"
                      >
                        应用地址
                      </button>
                    </div>
                  </SettingsRow>

                  <SettingsBlock className="text-[12px] text-[var(--dc-muted)]">
                    {browserStatus.connected
                      ? `已连接页面：${browserStatus.currentUrl || "about:blank"}`
                      : browserStatus.enabled
                        ? "已就绪（将在首次调用浏览器工具时按需启动）"
                        : "已关闭（不向模型注入浏览器工具，零 Token 消耗）"}
                  </SettingsBlock>
                </SettingsGroup>
              </SettingsSection>
            </>
          )}

          {section === "permissions" && (
            <PermissionsSection state={state} onRefreshState={onRefreshState} />
          )}

          {section === "im" && <ImSettingsSection />}

          {section === "agents" && <AgentsSettingsSection models={models} />}

          {section === "memory" && <MemorySettingsSection />}

          {section === "computer" && <ComputerUseSettingsSection />}

          {section === "usage" && <UsageHistorySection state={state} />}

          {section === "about" && (
            <>
              <SettingsPageHeader
                title="关于与诊断"
                description="本地优先的 Terminal + Desktop Coding Agent 运行信息、环境体检与版本更新"
              />

              <SettingsSection title="应用信息">
                <SettingsGroup>
                  <SettingsRow title="当前版本">
                    <span className="font-mono text-[13px] font-medium text-[var(--dc-text)]">v0.2.2</span>
                  </SettingsRow>
                  <SettingsRow title="当前工作区">
                    <span className="block max-w-[380px] truncate font-mono text-[12px] text-[var(--dc-text-2)]" title={state.workspaceRoot}>
                      {state.workspaceRoot}
                    </span>
                  </SettingsRow>
                </SettingsGroup>
              </SettingsSection>

              <DoctorDiagnosticsCard />

              <UpdateCheckCard />

              <SettingsSection title="常用快捷键" description="桌面端全局高频快捷键一览">
                <SettingsGroup>
                  {[
                    ["全局命令与搜索", "Ctrl", "K"],
                    ["切换底部内置终端", "Ctrl", "`"],
                    ["切换右侧工作台", "Ctrl", "P"],
                    ["快速切换标签页", "Ctrl", "T"],
                  ].map(([desc, mod, key]) => (
                    <SettingsRow key={`${mod}+${key}`} title={desc}>
                      <span className="inline-flex items-center gap-1">
                        <Kbd>{mod}</Kbd>
                        <Kbd>{key}</Kbd>
                      </span>
                    </SettingsRow>
                  ))}
                </SettingsGroup>
              </SettingsSection>

              <SettingsSection title="系统诊断信息" description="展开查看 LSP 语言服务、后台任务与子代理实时快照">
                <SettingsGroup>
                  <button
                    type="button"
                    onClick={() => setShowDiagnostics((v) => !v)}
                    className="flex w-full items-center justify-between px-4 py-3 text-left text-[13px] font-medium text-[var(--dc-text)] hover:bg-[var(--dc-hover)] transition-colors cursor-pointer"
                  >
                    <span>LSP / 后台任务 / 子代理状态详情</span>
                    <ChevronDown
                      className={`h-4 w-4 text-[var(--dc-muted)] transition-transform ${showDiagnostics ? "rotate-180" : ""}`}
                    />
                  </button>
                  {showDiagnostics && (
                    <SettingsBlock className="space-y-2.5">
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            const text = [state.lspSummary, state.tasksSummary, state.subagentsSummary].join("\n\n");
                            navigator.clipboard?.writeText(text);
                            setCopiedDiag(true);
                            setTimeout(() => setCopiedDiag(false), 1500);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
                        >
                          {copiedDiag ? <Check className="h-3 w-3 text-[var(--dc-ok-ink)]" /> : <Copy className="h-3 w-3" />}
                          <span>{copiedDiag ? "已复制" : "复制诊断信息"}</span>
                        </button>
                      </div>
                      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-3 font-mono text-[12px] leading-relaxed text-[var(--dc-text-2)]">
                        {[state.lspSummary, state.tasksSummary, state.subagentsSummary].filter(Boolean).join("\n\n")}
                      </pre>
                    </SettingsBlock>
                  )}
                </SettingsGroup>
              </SettingsSection>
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
    if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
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
