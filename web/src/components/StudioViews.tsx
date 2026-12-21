import React, { useEffect, useRef, useState } from "react";
import {
  BarChart3,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  Copy,
  Globe,
  Info,
  KeyRound,
  MessageSquare,
  Monitor,
  Search,
  Sliders,
} from "lucide-react";
import type { AppState } from "../types";
import { InlineFeedbackBanner } from "./ui/ConfirmModal";
import { GeneralSecurityAndAdvanced, ModelAndAuthSettingsTab } from "../features/settings";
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

declare const __APP_VERSION__: string;

interface BrowserAutomationStatus {
  enabled: boolean;
  connected: boolean;
  headless: boolean;
  channel: "msedge" | "chrome";
  cdpUrl: string;
  currentUrl: string | null;
  detectedBrowsers: { chrome: boolean; edge: boolean };
}

interface SettingsNavGroup {
  groupLabel: string;
  items: Array<{
    id: SettingsTabId;
    label: string;
    icon: React.ReactNode;
    keywords: string[];
  }>;
}

const SETTINGS_NAV_GROUPS: SettingsNavGroup[] = [
  {
    groupLabel: "基础",
    items: [
      {
        id: "general",
        label: "常规",
        icon: <Sliders className="h-4 w-4" />,
        keywords: ["general", "permission", "sandbox", "compact", "context", "theme", "font", "terminal", "shell", "常规", "通用", "权限", "安全", "沙箱", "压缩", "字体", "终端", "桌宠"],
      },
      {
        id: "model",
        label: "模型与运行时",
        icon: <KeyRound className="h-4 w-4" />,
        keywords: ["model", "api", "key", "provider", "proxy", "antigravity", "claude", "openai", "gemini", "deepseek", "模型", "运行时", "官方登录", "供应商", "接口"],
      },
      {
        id: "memory",
        label: "项目记忆",
        icon: <BookOpen className="h-4 w-4" />,
        keywords: ["memory", "markdown", "context", "记忆", "规范", "偏好"],
      },
    ],
  },
  {
    groupLabel: "能力扩展",
    items: [
      {
        id: "agents",
        label: "Agents",
        icon: <Bot className="h-4 w-4" />,
        keywords: ["agent", "subagent", "team", "role", "智能体", "子代理", "角色"],
      },
      {
        id: "browser",
        label: "浏览器操控",
        icon: <Globe className="h-4 w-4" />,
        keywords: ["browser", "playwright", "cdp", "chrome", "edge", "headless", "浏览器", "网页"],
      },
      {
        id: "computer",
        label: "操作电脑",
        icon: <Monitor className="h-4 w-4" />,
        keywords: ["computer", "desktop", "screen", "mouse", "keyboard", "电脑", "桌面", "键鼠"],
      },
      {
        id: "im",
        label: "IM 接入",
        icon: <MessageSquare className="h-4 w-4" />,
        keywords: ["im", "telegram", "feishu", "lark", "bot", "webhook", "飞书", "机器人"],
      },
    ],
  },
  {
    groupLabel: "系统",
    items: [
      {
        id: "usage",
        label: "用量统计",
        icon: <BarChart3 className="h-4 w-4" />,
        keywords: ["token", "usage", "cost", "cache", "stats", "用量", "费用", "缓存", "统计"],
      },
      {
        id: "about",
        label: "关于与诊断",
        icon: <Info className="h-4 w-4" />,
        keywords: ["about", "doctor", "diagnostics", "version", "update", "关于", "诊断", "版本", "更新"],
      },
    ],
  },
];

export const SettingsView: React.FC<{
  state: AppState;
  models: string[];
  onQuickCommand: (cmd: string) => void;
  onRefreshState?: () => void;
}> = ({ state, models, onQuickCommand, onRefreshState }) => {
  const rawSection = useUIStore((s) => s.activeSettingsTab);
  const setSection = useUIStore((s) => s.setActiveSettingsTab);
  const section: SettingsTabId = rawSection === "permissions" ? "general" : rawSection;

  const [navFilter, setNavFilter] = useState("");
  const filterRef = useRef<HTMLInputElement>(null);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);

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
    if (section === "browser") void loadBrowserStatus();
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

  const qNav = navFilter.trim().toLowerCase();
  const filteredGroups = SETTINGS_NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter(
      (it) =>
        !qNav ||
        it.label.toLowerCase().includes(qNav) ||
        it.id.toLowerCase().includes(qNav) ||
        it.keywords.some((kw) => kw.includes(qNav)),
    ),
  })).filter((g) => g.items.length > 0);

  const appVersion = typeof __APP_VERSION__ === "string" && __APP_VERSION__ ? __APP_VERSION__ : "0.2.19";

  return (
    <div className="flex flex-1 overflow-hidden bg-[var(--dc-bg)]">
      {/* Left Settings Navigation Column (CC-Haha clean grouped rail) */}
      <aside className="flex w-52 shrink-0 flex-col border-r border-[var(--dc-border)] bg-[var(--dc-sidebar)] px-3 py-4">
        <div className="mb-3 px-2 text-[14px] font-semibold text-[var(--dc-text)]">设置</div>
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5">
          <Search className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
          <input
            ref={filterRef}
            value={navFilter}
            onChange={(e) => setNavFilter(e.target.value)}
            placeholder="查找设置"
            className="w-full bg-transparent text-[12.5px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-subtle)]"
          />
          <Kbd>/</Kbd>
        </div>

        <nav className="flex-1 space-y-4 overflow-y-auto">
          {filteredGroups.map((group) => (
            <div key={group.groupLabel} className="space-y-0.5">
              <div className="px-2.5 pb-1 text-[11px] font-medium text-[var(--dc-muted)]">{group.groupLabel}</div>
              {group.items.map((it) => {
                const active = section === it.id;
                return (
                  <button
                    key={it.id}
                    onClick={() => setSection(it.id)}
                    className={`relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-all cursor-pointer ${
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
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>

      {/* Right Settings Content Panel */}
      <div className="flex-1 overflow-y-auto px-10 py-8">
        <div className="mx-auto max-w-3xl space-y-7">
          {section === "model" && (
            <ModelAndAuthSettingsTab
              state={state}
              models={models}
              onQuickCommand={onQuickCommand}
              onRefreshState={onRefreshState ?? (() => {})}
            />
          )}

          {section === "general" && (
            <>
              <SettingsPageHeader
                title="常规"
                description="管理默认权限、执行安全、显示偏好、通知与高级运行参数"
              />
              <GeneralSecurityAndAdvanced
                state={state}
                models={models}
                onQuickCommand={onQuickCommand}
                onRefreshState={onRefreshState}
              />
              <GeneralPreferencesCard />
              <TerminalSettingsCard />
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
                        { channel: "msedge" as const, label: "Microsoft Edge", detected: browserStatus.detectedBrowsers.edge },
                        { channel: "chrome" as const, label: "Google Chrome", detected: browserStatus.detectedBrowsers.chrome },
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
                            <span className={`h-2 w-2 rounded-full ${b.detected ? "bg-emerald-500" : "bg-zinc-300"}`} />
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
                    <span className="font-mono text-[13px] font-medium text-[var(--dc-text)]">v{appVersion}</span>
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
                    <ChevronDown className={`h-4 w-4 text-[var(--dc-muted)] transition-transform ${showDiagnostics ? "rotate-180" : ""}`} />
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
