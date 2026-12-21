import React, { useEffect, useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { isPlainEnter } from "../../lib/keyboard";
import { Dropdown } from "../../components/Dropdown";
import { useUIStore } from "../../stores/uiStore";
import {
  SettingsBlock,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "../../components/settings/SettingsPrimitives";

export interface GeneralPrefsConfig {
  globalProxyUrl: string;
  sendKey: "enter" | "ctrl-enter";
  chatFontSize: "compact" | "normal" | "comfortable";
  desktopNotify: boolean;
  soundNotify: boolean;
  defaultEditor: "vscode" | "cursor" | "windsurf" | "explorer";
  keepAwake: boolean;
  autoLaunch: boolean;
  tavilyApiKey: string;
  braveApiKey: string;
  searxngUrl: string;
}

export function playSoftNotificationTone(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
    setTimeout(() => void ctx.close().catch(() => {}), 400);
  } catch {
    // ignore audio autoplay restrictions
  }
}

export function applyGeneralPrefsToDom(cfg: Partial<GeneralPrefsConfig>): void {
  if (cfg.chatFontSize) {
    const px = cfg.chatFontSize === "compact" ? "13px" : cfg.chatFontSize === "comfortable" ? "15px" : "14px";
    document.documentElement.style.setProperty("--dc-chat-font-size", px);
  }
  if (cfg.sendKey) {
    try {
      localStorage.setItem("dc_send_key", cfg.sendKey);
    } catch {
      // ignore
    }
  }
  if (typeof cfg.desktopNotify === "boolean") {
    try {
      localStorage.setItem("dc_desktop_notify", cfg.desktopNotify ? "1" : "0");
    } catch {
      // ignore
    }
  }
  if (typeof cfg.soundNotify === "boolean") {
    try {
      localStorage.setItem("dc_sound_notify", cfg.soundNotify ? "1" : "0");
    } catch {
      // ignore
    }
  }
  if (cfg.defaultEditor) {
    try {
      localStorage.setItem("dc_default_editor", cfg.defaultEditor);
    } catch {
      // ignore
    }
  }
  if (typeof cfg.keepAwake === "boolean") {
    const desktopBridge = window.dancoderDesktop;
    void desktopBridge?.setPreventSleep?.(cfg.keepAwake, "general")?.catch?.(() => {});
  }
  if (typeof cfg.autoLaunch === "boolean") {
    const desktopBridge = (
      window as unknown as {
        dancoderDesktop?: { setAutoLaunch?: (v: boolean) => Promise<unknown> };
      }
    ).dancoderDesktop;
    void desktopBridge?.setAutoLaunch?.(cfg.autoLaunch)?.catch?.(() => {});
  }
  window.dispatchEvent(new CustomEvent("dc-general-config-changed", { detail: cfg }));
}

export const GeneralPreferencesCard: React.FC = () => {
  const [cfg, setCfg] = useState<GeneralPrefsConfig>({
    globalProxyUrl: "",
    sendKey: "enter",
    chatFontSize: "normal",
    desktopNotify: true,
    soundNotify: false,
    defaultEditor: "vscode",
    keepAwake: false,
    autoLaunch: false,
    tavilyApiKey: "",
    braveApiKey: "",
    searxngUrl: "",
  });
  const [proxyDraft, setProxyDraft] = useState("");
  const [tavilyDraft, setTavilyDraft] = useState("");
  const [braveDraft, setBraveDraft] = useState("");
  const [searxngDraft, setSearxngDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [showNetworkSection, setShowNetworkSection] = useState(false);
  const experimentalWorkflows = useUIStore((s) => s.experimentalWorkflows);
  const setExperimentalWorkflows = useUIStore((s) => s.setExperimentalWorkflows);
  const [petEnabled, setPetEnabled] = useState(false);
  const [petSkinLabel, setPetSkinLabel] = useState("橘猫动态助手（5态）");

  useEffect(() => {
    fetch("/api/general/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: GeneralPrefsConfig | null) => {
        if (d) {
          setCfg(d);
          setProxyDraft(d.globalProxyUrl || "");
          setTavilyDraft(d.tavilyApiKey || "");
          setBraveDraft(d.braveApiKey || "");
          setSearxngDraft(d.searxngUrl || "");
          applyGeneralPrefsToDom(d);
        }
      })
      .catch(() => {});
    fetch("/api/pet/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { config?: { enabled?: boolean; skinType?: string; skinName?: string } } | null) => {
        if (d?.config) {
          setPetEnabled(Boolean(d.config.enabled));
          setPetSkinLabel(
            d.config.skinType === "custom"
              ? d.config.skinName || "自定义皮肤"
              : d.config.skinType === "sprite"
                ? "极简小精灵"
                : "橘猫动态助手（5态）",
          );
        }
      })
      .catch(() => {});
  }, []);

  const savePatch = async (patch: Partial<GeneralPrefsConfig>, msg?: string) => {
    setSaving(true);
    try {
      const res = await fetch("/api/general/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const next = (await res.json()) as GeneralPrefsConfig;
        setCfg(next);
        setProxyDraft(next.globalProxyUrl || "");
        applyGeneralPrefsToDom(next);
        if (msg) toast.success(msg);
      } else {
        toast.error("保存通用设置失败");
      }
    } catch {
      toast.error("无法连接后端服务");
    } finally {
      setSaving(false);
    }
  };

  const triggerTestNotification = async () => {
    if (cfg.soundNotify) playSoftNotificationTone();
    if (typeof Notification === "undefined") {
      toast.info("当前环境不支持系统桌面通知");
      return;
    }
    let perm = Notification.permission;
    if (perm === "default") {
      perm = await Notification.requestPermission();
    }
    if (perm === "granted") {
      new Notification("DanCoder 通知测试", { body: "任务完成或需要审批时将通过桌面通知提醒你。" });
      toast.success("已发送测试桌面通知");
    } else {
      toast.error("桌面通知权限未开启，请在系统设置中允许通知");
    }
  };

  return (
    <>
      <SettingsSection title="输入、显示与外部编辑器" description="定制对话发送方式、正文阅读字号与一键跳转的外部 IDE">
        <SettingsGroup>
          <SettingsRow title="发送消息快捷键" description="切换 Enter 直接发送或 Ctrl+Enter 发送">
            <div className="w-52">
              <Dropdown
                value={cfg.sendKey}
                options={[
                  { value: "enter", label: "Enter 发送", description: "Shift+Enter 换行" },
                  { value: "ctrl-enter", label: "Ctrl+Enter 发送", description: "Enter 直接换行，适合长提示词" },
                ]}
                onChange={(v) => void savePatch({ sendKey: v as "enter" | "ctrl-enter" }, "已更新发送快捷键")}
                maxWidthClass="max-w-none"
              />
            </div>
          </SettingsRow>
          <SettingsRow title="对话正文字号" description="实时调节聊天消息流与 Markdown 正文大小">
            <div className="w-40">
              <Dropdown
                value={cfg.chatFontSize}
                options={[
                  { value: "compact", label: "紧凑 (13 px)" },
                  { value: "normal", label: "标准 (14 px)" },
                  { value: "comfortable", label: "舒适 (15 px)" },
                ]}
                onChange={(v) =>
                  void savePatch({ chatFontSize: v as "compact" | "normal" | "comfortable" }, "已更新对话字号")
                }
                maxWidthClass="max-w-none"
              />
            </div>
          </SettingsRow>
          <SettingsRow title="默认外部编辑器" description="顶部栏「在编辑器中打开」按钮的默认首选目标">
            <div className="w-44">
              <Dropdown
                value={cfg.defaultEditor}
                options={[
                  { value: "vscode", label: "VS Code" },
                  { value: "cursor", label: "Cursor" },
                  { value: "windsurf", label: "Windsurf" },
                  { value: "explorer", label: "文件资源管理器" },
                ]}
                onChange={(v) =>
                  void savePatch(
                    { defaultEditor: v as "vscode" | "cursor" | "windsurf" | "explorer" },
                    "已更新默认外部编辑器",
                  )
                }
                maxWidthClass="max-w-none"
              />
            </div>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="桌面宠物（独立极速悬浮助手）"
        description="开启后常驻桌面角落，支持 Alt+Space 极速快模型问答、剪贴板/拖放文件秒处理、番茄钟与快捷备忘；关闭主窗口后桌宠仍可独立留驻桌面"
      >
        <SettingsGroup>
          <SettingsSwitchRow
            title="启用桌面宠物悬浮窗"
            description="关闭主窗口时自动最小化至系统托盘，桌宠继续在桌面运行（托盘右键可彻底退出）"
            checked={petEnabled}
            onChange={async (next) => {
              setPetEnabled(next);
              if (window.dancoderDesktop?.setPetEnabled) {
                await window.dancoderDesktop.setPetEnabled(next);
                toast.success(next ? "桌面宠物已启动（按 Alt+Space 随时呼出）" : "已关闭桌面宠物");
              } else {
                await fetch("/api/pet/config", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ enabled: next }),
                });
                toast.info("已保存配置；请在桌面客户端中启用透明悬浮桌宠");
              }
            }}
          />
          <SettingsRow
            title="桌宠外观皮肤"
            description={`当前：${petSkinLabel}（支持透明 PNG / 动态 GIF / WebP / SVG）`}
          >
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (!window.dancoderDesktop?.pickPetSkin) {
                    toast.info("请在桌面端选择本地皮肤图片");
                    return;
                  }
                  const picked = await window.dancoderDesktop.pickPetSkin();
                  if (picked) {
                    setPetSkinLabel(picked.name);
                    toast.success(`已切换桌宠皮肤：${picked.name}`);
                  }
                }}
                className="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-text)] hover:bg-[var(--dc-hover)] cursor-pointer whitespace-nowrap"
              >
                选择皮肤图片
              </button>
              {petSkinLabel !== "橘猫动态助手（5态）" && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await fetch("/api/pet/config", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ skinType: "orange-cat" }),
                    });
                    if (res.ok) {
                      setPetSkinLabel("橘猫动态助手（5态）");
                      toast.success("已切换为橘猫动态助手（5态）");
                    }
                  }}
                  className="rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer whitespace-nowrap"
                >
                  恢复橘猫动态
                </button>
              )}
            </div>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="桌面通知与电源管理"
        description="控制后台任务提醒、提示音、防休眠与开机自启动"
        action={
          <button
            type="button"
            onClick={() => void triggerTestNotification()}
            className="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer whitespace-nowrap"
          >
            测试通知
          </button>
        }
      >
        <SettingsGroup>
          <SettingsSwitchRow
            title="任务完成 / 等待审批时发送桌面通知"
            description="窗口切到后台时，通过系统通知提醒你及时查看结果或放行审批"
            checked={cfg.desktopNotify}
            onChange={(next) => void savePatch({ desktopNotify: next })}
          />
          <SettingsSwitchRow
            title="完成后播放轻提示音"
            description="长任务结束或弹出确认卡片时播放简短柔和提示音"
            checked={cfg.soundNotify}
            onChange={(next) => {
              if (next) playSoftNotificationTone();
              void savePatch({ soundNotify: next });
            }}
          />
          <SettingsSwitchRow
            title="阻止系统自动休眠（Keep Awake）"
            description="适合挂机跑长任务或通过手机 / IM 远程操控电脑时保持在线"
            checked={cfg.keepAwake}
            onChange={(next) => void savePatch({ keepAwake: next })}
          />
          <SettingsSwitchRow
            title="开机自动启动 DanCoder"
            description="登录系统后自动启动，方便开机自动恢复手机远程隧道、IM 机器人与定时任务"
            checked={cfg.autoLaunch}
            onChange={(next) =>
              void savePatch({ autoLaunch: next }, next ? "已开启开机自启" : "已关闭开机自启")
            }
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="网络代理与联网搜索" description="按需配置全局代理或 Tavily / Brave / SearXNG 增强搜索">
        <SettingsGroup>
          <button
            type="button"
            onClick={() => setShowNetworkSection((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-3 text-left text-[13px] font-medium text-[var(--dc-text)] hover:bg-[var(--dc-hover)] transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <span>代理地址与联网搜索 API Key</span>
              {(cfg.globalProxyUrl || cfg.tavilyApiKey || cfg.braveApiKey || cfg.searxngUrl) && (
                <span className="rounded-md bg-[var(--dc-ok-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--dc-ok-ink)]">已配置</span>
              )}
            </span>
            <ChevronDown className={`h-4 w-4 text-[var(--dc-muted)] transition-transform ${showNetworkSection ? "rotate-180" : ""}`} />
          </button>

          {showNetworkSection && (
            <SettingsBlock className="space-y-4">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">全局代理地址（留空跟随系统环境变量）</label>
                <div className="flex items-center gap-2">
                  <input
                    value={proxyDraft}
                    onChange={(e) => setProxyDraft(e.target.value)}
                    onKeyDown={(e) => { if (isPlainEnter(e)) void savePatch({ globalProxyUrl: proxyDraft.trim() }, "已保存全局代理地址"); }}
                    placeholder="例如 http://127.0.0.1:7890"
                    className="min-w-0 flex-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-border-strong)]"
                  />
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void savePatch({ globalProxyUrl: proxyDraft.trim() }, "已保存全局代理地址")}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--dc-accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>应用</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">Tavily API Key</label>
                  <input type="password" value={tavilyDraft} onChange={(e) => setTavilyDraft(e.target.value)} placeholder="tvly-..." className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none" />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">Brave API Key</label>
                  <input type="password" value={braveDraft} onChange={(e) => setBraveDraft(e.target.value)} placeholder="BSA..." className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none" />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">SearXNG 地址</label>
                  <input value={searxngDraft} onChange={(e) => setSearxngDraft(e.target.value)} placeholder="https://searx.example.com" className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none" />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void savePatch({ tavilyApiKey: tavilyDraft.trim(), braveApiKey: braveDraft.trim(), searxngUrl: searxngDraft.trim() }, "已保存联网搜索配置")}
                  className="rounded-lg bg-[var(--dc-accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  保存搜索配置
                </button>
              </div>
            </SettingsBlock>
          )}
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="实验性功能"
        description="默认保持主界面极简，只保留单代理与 Agent Team 主线；按需可开启实验性画布能力"
      >
        <SettingsGroup>
          <SettingsSwitchRow
            title="空间画布与节点编排"
            description="在左侧栏与执行方式中显示多窗口空间画布和 DAG 节点编排入口（默认关闭）"
            checked={experimentalWorkflows}
            onChange={(next) => {
              setExperimentalWorkflows(next);
              toast.success(next ? "已开启空间画布与节点编排" : "已隐藏空间画布与节点编排");
            }}
          />
        </SettingsGroup>
      </SettingsSection>
    </>
  );
};
