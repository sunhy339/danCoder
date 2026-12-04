import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  MessageSquare,
  Monitor,
  Play,
  Send,
  ShieldAlert,
  Square,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

interface ImBotConfig {
  telegram: {
    enabled: boolean;
    botToken: string;
    allowedChatIds: string;
    proxyUrl: string;
    autoStart: boolean;
  };
  feishu: {
    enabled: boolean;
    webhookUrl: string;
    secret: string;
  };
  feishuApp: {
    enabled: boolean;
    appId: string;
    appSecret: string;
    domain: "feishu" | "lark";
    autoStart: boolean;
  };
  dingtalk: {
    enabled: boolean;
    webhookUrl: string;
    secret: string;
  };
  wecom: {
    enabled: boolean;
    webhookUrl: string;
  };
  notifyOnTaskComplete: boolean;
}

interface ImLogEntry {
  time: number;
  channel: string;
  direction: "in" | "out" | "info" | "error";
  summary: string;
}

interface ImStatusSnapshot {
  config: ImBotConfig;
  telegramRunning: boolean;
  telegramBotUsername: string | null;
  telegramLastError: string | null;
  feishuBotRunning: boolean;
  feishuBotLastError: string | null;
  logs: ImLogEntry[];
}

const EMPTY_CONFIG: ImBotConfig = {
  telegram: { enabled: false, botToken: "", allowedChatIds: "", proxyUrl: "", autoStart: false },
  feishu: { enabled: false, webhookUrl: "", secret: "" },
  feishuApp: { enabled: false, appId: "", appSecret: "", domain: "feishu", autoStart: false },
  dingtalk: { enabled: false, webhookUrl: "", secret: "" },
  wecom: { enabled: false, webhookUrl: "" },
  notifyOnTaskComplete: true,
};

export const ImSettingsSection: React.FC = () => {
  const [status, setStatus] = useState<ImStatusSnapshot>({
    config: EMPTY_CONFIG,
    telegramRunning: false,
    telegramBotUsername: null,
    telegramLastError: null,
    feishuBotRunning: false,
    feishuBotLastError: null,
    logs: [],
  });
  const [cfg, setCfg] = useState<ImBotConfig>(EMPTY_CONFIG);
  const [showTgToken, setShowTgToken] = useState(false);
  const [showFeishuSecret, setShowFeishuSecret] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingChannel, setTestingChannel] = useState<string | null>(null);

  const loadStatus = async () => {
    try {
      const res = await fetch("/api/im/status");
      if (res.ok) {
        const d = (await res.json()) as ImStatusSnapshot;
        setStatus(d);
        setCfg(d.config);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadStatus();
  }, []);

  const saveConfig = async (patch: Partial<ImBotConfig>, successMsg?: string) => {
    setSaving(true);
    try {
      const res = await fetch("/api/im/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const d = (await res.json()) as ImStatusSnapshot;
        setStatus(d);
        setCfg(d.config);
        if (successMsg) toast.success(successMsg);
      } else {
        toast.error("保存 IM 配置失败");
      }
    } catch (err) {
      toast.error(`保存失败: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const testChannel = async (channel: "telegram" | "feishu" | "feishu-bot" | "dingtalk" | "wecom") => {
    setTestingChannel(channel);
    try {
      // Save current edits first so the test uses latest values
      await fetch("/api/im/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cfg),
      });
      const res = await fetch("/api/im/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel }),
      });
      const d = (await res.json()) as { ok?: boolean; message?: string; error?: string; status?: ImStatusSnapshot };
      if (d.status) {
        setStatus(d.status);
        setCfg(d.status.config);
      }
      if (d.ok) {
        toast.success(d.message || "测试消息已发送");
      } else {
        toast.error(d.error || "连接测试失败");
      }
    } catch (err) {
      toast.error(`测试失败: ${(err as Error).message}`);
    } finally {
      setTestingChannel(null);
    }
  };

  const stopTelegram = async () => {
    try {
      const res = await fetch("/api/im/telegram/stop", { method: "POST" });
      if (res.ok) {
        const d = (await res.json()) as { status?: ImStatusSnapshot };
        if (d.status) setStatus(d.status);
        toast.success("已停止 Telegram Bot 监听");
      }
    } catch {
      toast.error("停止失败");
    }
  };

  const stopFeishuBot = async () => {
    try {
      const res = await fetch("/api/im/feishu-bot/stop", { method: "POST" });
      if (res.ok) {
        const d = (await res.json()) as { status?: ImStatusSnapshot };
        if (d.status) setStatus(d.status);
        toast.success("已停止飞书长连接机器人");
      }
    } catch {
      toast.error("停止失败");
    }
  };

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-zinc-900">IM 接入与消息推送</h1>
          <p className="mt-1 text-[13px] text-zinc-500">
            通过 Telegram 双向远程控制 DanCoder，或接入飞书、钉钉、企业微信接收定时任务通知
          </p>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() => void saveConfig(cfg, "已保存全部 IM 配置")}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 py-2 text-[12.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
        >
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          <span>保存配置</span>
        </button>
      </div>

      {/* Global Task Notification Switch */}
      <div className="flex items-center justify-between gap-4 rounded-2xl border border-zinc-200 bg-[#FAFAFA] px-5 py-3.5">
        <div>
          <div className="text-[13.5px] font-medium text-zinc-900">定时任务完成后自动推送</div>
          <div className="text-[12px] text-zinc-500">
            定时任务执行完毕后，自动将摘要推送到已启用的飞书 / 钉钉 / 企业微信群机器人
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={cfg.notifyOnTaskComplete}
          onClick={() => {
            const next = !cfg.notifyOnTaskComplete;
            setCfg((prev) => ({ ...prev, notifyOnTaskComplete: next }));
            void saveConfig({ notifyOnTaskComplete: next });
          }}
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
            cfg.notifyOnTaskComplete ? "bg-zinc-900" : "bg-zinc-300"
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
              cfg.notifyOnTaskComplete ? "translate-x-5" : "translate-x-0.5"
            }`}
          />
        </button>
      </div>

      {/* 1. Telegram Bot (Two-way Long Polling) */}
      <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <MessageSquare className="h-4 w-4 text-blue-600 shrink-0" />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[14px] font-semibold text-zinc-900">Telegram 机器人（双向远程控制）</span>
                {status.telegramRunning ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" /> @{status.telegramBotUsername} 运行中
                  </span>
                ) : (
                  <span className="rounded-full bg-zinc-200/70 px-2 py-0.5 text-[11px] text-zinc-500">未启动</span>
                )}
              </div>
              <div className="text-[12px] text-zinc-500">
                无需公网服务器，通过原生 Long-Polling 监听消息；支持 /status、/new、/stop 与直接发任务
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {status.telegramRunning ? (
              <button
                type="button"
                onClick={() => void stopTelegram()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer whitespace-nowrap"
              >
                <Square className="h-3 w-3 fill-current" /> 停止监听
              </button>
            ) : (
              <button
                type="button"
                disabled={testingChannel === "telegram" || !cfg.telegram.botToken.trim()}
                onClick={() => void testChannel("telegram")}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-blue-700 disabled:opacity-45 cursor-pointer whitespace-nowrap"
              >
                {testingChannel === "telegram" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3 w-3 fill-current" />
                )}
                <span>连接并启动</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[12px] font-medium text-zinc-600">Bot Token（从 @BotFather 获取）</label>
            <div className="relative">
              <input
                type={showTgToken ? "text" : "password"}
                value={cfg.telegram.botToken}
                onChange={(e) =>
                  setCfg((p) => ({ ...p, telegram: { ...p.telegram, botToken: e.target.value } }))
                }
                placeholder="123456789:AAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 pr-9 font-mono text-[12px] text-zinc-900 outline-none focus:border-zinc-400"
              />
              <button
                type="button"
                onClick={() => setShowTgToken((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 cursor-pointer"
              >
                {showTgToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[12px] font-medium text-zinc-600">
              允许的 Chat ID 白名单（逗号分隔，留空不限）
            </label>
            <input
              value={cfg.telegram.allowedChatIds}
              onChange={(e) =>
                setCfg((p) => ({ ...p, telegram: { ...p.telegram, allowedChatIds: e.target.value } }))
              }
              placeholder="例如：512345678"
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-[12px] text-zinc-900 outline-none focus:border-zinc-400"
            />
          </div>
          <div>
            <label className="mb-1 block text-[12px] font-medium text-zinc-600">HTTP 代理地址（国内网络推荐）</label>
            <input
              value={cfg.telegram.proxyUrl}
              onChange={(e) =>
                setCfg((p) => ({ ...p, telegram: { ...p.telegram, proxyUrl: e.target.value } }))
              }
              placeholder="http://127.0.0.1:7890"
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-[12px] text-zinc-900 outline-none focus:border-zinc-400"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-1 text-[12px]">
          <label className="inline-flex items-center gap-2 text-zinc-600 cursor-pointer">
            <input
              type="checkbox"
              checked={cfg.telegram.autoStart}
              onChange={(e) =>
                setCfg((p) => ({ ...p, telegram: { ...p.telegram, autoStart: e.target.checked } }))
              }
              className="rounded border-zinc-300"
            />
            <span>应用启动时自动连接 Telegram 机器人</span>
          </label>
          {status.telegramLastError && (
            <span className="inline-flex items-center gap-1 text-rose-600">
              <XCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate max-w-[260px]" title={status.telegramLastError}>
                {status.telegramLastError}
              </span>
            </span>
          )}
        </div>
      </div>

      {/* 1.5 Feishu / Lark Two-way WebSocket Bot */}
      <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <MessageSquare className="h-4 w-4 text-emerald-600 shrink-0" />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[14px] font-semibold text-zinc-900">飞书 / Lark 机器人（双向长连接）</span>
                {status.feishuBotRunning ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" /> 长连接在线
                  </span>
                ) : (
                  <span className="rounded-full bg-zinc-200/70 px-2 py-0.5 text-[11px] text-zinc-500">未启动</span>
                )}
              </div>
              <div className="text-[12px] text-zinc-500">
                使用飞书官方 WebSocket 长连接（无需公网域名），在手机飞书直接发消息驱动 DanCoder 并接收回复
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {status.feishuBotRunning ? (
              <button
                type="button"
                onClick={() => void stopFeishuBot()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer whitespace-nowrap"
              >
                <Square className="h-3 w-3 fill-current" /> 停止监听
              </button>
            ) : (
              <button
                type="button"
                disabled={testingChannel === "feishu-bot" || !cfg.feishuApp.appId.trim() || !cfg.feishuApp.appSecret.trim()}
                onClick={() => void testChannel("feishu-bot")}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-45 cursor-pointer whitespace-nowrap"
              >
                {testingChannel === "feishu-bot" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3 w-3 fill-current" />
                )}
                <span>连接并启动</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[12px] font-medium text-zinc-600">App ID（飞书开放平台应用凭证）</label>
            <input
              value={cfg.feishuApp.appId}
              onChange={(e) =>
                setCfg((p) => ({ ...p, feishuApp: { ...p.feishuApp, appId: e.target.value } }))
              }
              placeholder="cli_xxxxxxxxxxxxxxxx"
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-[12px] text-zinc-900 outline-none focus:border-zinc-400"
            />
          </div>
          <div>
            <label className="mb-1 block text-[12px] font-medium text-zinc-600">App Secret</label>
            <div className="relative">
              <input
                type={showFeishuSecret ? "text" : "password"}
                value={cfg.feishuApp.appSecret}
                onChange={(e) =>
                  setCfg((p) => ({ ...p, feishuApp: { ...p.feishuApp, appSecret: e.target.value } }))
                }
                placeholder="输入应用 App Secret"
                className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 pr-9 font-mono text-[12px] text-zinc-900 outline-none focus:border-zinc-400"
              />
              <button
                type="button"
                onClick={() => setShowFeishuSecret((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 cursor-pointer"
              >
                {showFeishuSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px]">
          <div className="flex items-center gap-4">
            <label className="inline-flex items-center gap-2 text-zinc-600 cursor-pointer">
              <input
                type="checkbox"
                checked={cfg.feishuApp.autoStart}
                onChange={(e) =>
                  setCfg((p) => ({ ...p, feishuApp: { ...p.feishuApp, autoStart: e.target.checked } }))
                }
                className="rounded border-zinc-300"
              />
              <span>应用启动时自动连接</span>
            </label>
            <div className="inline-flex rounded-lg border border-zinc-200 bg-white p-0.5 text-[11px]">
              {(
                [
                  { id: "feishu", label: "飞书 (国内)" },
                  { id: "lark", label: "Lark (国际)" },
                ] as const
              ).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setCfg((p) => ({ ...p, feishuApp: { ...p.feishuApp, domain: d.id } }))}
                  className={`rounded-md px-2 py-0.5 font-medium cursor-pointer ${
                    cfg.feishuApp.domain === d.id ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-100"
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>
          {status.feishuBotLastError && (
            <span className="inline-flex items-center gap-1 text-rose-600">
              <XCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate max-w-[260px]" title={status.feishuBotLastError}>
                {status.feishuBotLastError}
              </span>
            </span>
          )}
        </div>
        <p className="text-[11.5px] text-zinc-400">
          配置指引：在飞书开放平台开启「机器人」能力 → 事件与回调选择「使用长连接接收事件」→ 订阅 <code className="font-mono">im.message.receive_v1</code> 并发布版本即可。
        </p>
      </div>

      {/* 2. Webhook Notification Channels: Feishu / DingTalk / WeCom */}
      <div className="space-y-3">
        {[
          {
            key: "feishu" as const,
            title: "飞书 (Feishu) 群机器人",
            placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/...",
            hasSecret: true,
            enabled: cfg.feishu.enabled,
            webhookUrl: cfg.feishu.webhookUrl,
            secret: cfg.feishu.secret,
          },
          {
            key: "dingtalk" as const,
            title: "钉钉 (DingTalk) 群机器人",
            placeholder: "https://oapi.dingtalk.com/robot/send?access_token=...",
            hasSecret: true,
            enabled: cfg.dingtalk.enabled,
            webhookUrl: cfg.dingtalk.webhookUrl,
            secret: cfg.dingtalk.secret,
          },
          {
            key: "wecom" as const,
            title: "企业微信 (WeCom) 群机器人",
            placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
            hasSecret: false,
            enabled: cfg.wecom.enabled,
            webhookUrl: cfg.wecom.webhookUrl,
            secret: "",
          },
        ].map((ch) => (
          <div key={ch.key} className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={ch.enabled}
                  onClick={() =>
                    setCfg((p) => ({
                      ...p,
                      [ch.key]: { ...p[ch.key], enabled: !ch.enabled },
                    }))
                  }
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    ch.enabled ? "bg-zinc-900" : "bg-zinc-300"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                      ch.enabled ? "translate-x-5" : "translate-x-0.5"
                    }`}
                  />
                </button>
                <span className="text-[13.5px] font-semibold text-zinc-900">{ch.title}</span>
              </div>
              <button
                type="button"
                disabled={testingChannel === ch.key || !ch.webhookUrl.trim()}
                onClick={() => void testChannel(ch.key)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-1 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-45 cursor-pointer whitespace-nowrap"
              >
                {testingChannel === ch.key ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Send className="h-3 w-3" />
                )}
                <span>测试推送</span>
              </button>
            </div>
            <div className={`grid grid-cols-1 gap-2.5 ${ch.hasSecret ? "sm:grid-cols-3" : ""}`}>
              <input
                value={ch.webhookUrl}
                onChange={(e) =>
                  setCfg((p) => ({
                    ...p,
                    [ch.key]: { ...p[ch.key], webhookUrl: e.target.value },
                  }))
                }
                placeholder={ch.placeholder}
                className={`${ch.hasSecret ? "sm:col-span-2" : ""} rounded-xl border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] text-zinc-900 outline-none focus:border-zinc-400`}
              />
              {ch.hasSecret && (
                <input
                  type="password"
                  value={ch.secret}
                  onChange={(e) =>
                    setCfg((p) => ({
                      ...p,
                      [ch.key]: { ...p[ch.key], secret: e.target.value },
                    }))
                  }
                  placeholder="签名密钥（可选）"
                  className="rounded-xl border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] text-zinc-900 outline-none focus:border-zinc-400"
                />
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Recent Activity Logs */}
      {status.logs.length > 0 && (
        <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-4 space-y-2">
          <div className="text-[12.5px] font-semibold text-zinc-800">最近 IM 活动日志</div>
          <div className="max-h-40 overflow-y-auto divide-y divide-zinc-100 rounded-xl border border-zinc-200/80 bg-white">
            {status.logs.slice(0, 15).map((log, i) => (
              <div key={`${log.time}-${i}`} className="flex items-center justify-between gap-3 px-3 py-1.5 text-[11.5px]">
                <span className="inline-flex min-w-0 items-center gap-2">
                  <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-600">
                    {log.channel}
                  </span>
                  <span className={`truncate ${log.direction === "error" ? "text-rose-600" : "text-zinc-700"}`}>
                    {log.summary}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[10.5px] text-zinc-400">
                  {new Date(log.time).toLocaleTimeString("zh-CN", { hour12: false })}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
};

export const ComputerUseSettingsSection: React.FC = () => {
  const [status, setStatus] = useState<{
    enabled: boolean;
    requireApproval: boolean;
    platform: string;
    supported: boolean;
  }>({
    enabled: false,
    requireApproval: true,
    platform: "win32",
    supported: true,
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/computer-use/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setStatus(d);
      })
      .catch(() => {});
  }, []);

  const update = async (patch: Partial<{ enabled: boolean; requireApproval: boolean }>) => {
    setSaving(true);
    try {
      const res = await fetch("/api/computer-use/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const d = await res.json();
        setStatus(d);
        toast.success(
          patch.enabled !== undefined
            ? patch.enabled
              ? "已开启操作电脑能力"
              : "已关闭操作电脑能力"
            : "已更新安全配置",
        );
      } else {
        toast.error("更新失败");
      }
    } catch {
      toast.error("无法连接后端服务");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-zinc-900">操作电脑 (Computer Use)</h1>
          <p className="mt-1 text-[13px] text-zinc-500">
            授权 DanCoder 查看桌面窗口、截取屏幕并在审批后执行鼠标点击与键盘输入（Windows 原生）
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2.5 pt-1">
          <span className={`text-[12.5px] font-medium whitespace-nowrap ${status.enabled ? "text-blue-600" : "text-zinc-400"}`}>
            {status.enabled ? "已开启" : "已关闭"}
          </span>
          <button
            type="button"
            disabled={saving || !status.supported}
            role="switch"
            aria-checked={status.enabled}
            onClick={() => void update({ enabled: !status.enabled })}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-40 ${
              status.enabled ? "bg-blue-600" : "bg-zinc-200"
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                status.enabled ? "translate-x-5.5" : "translate-x-0.5"
              }`}
            />
          </button>
        </div>
      </div>

      {/* Safety Notice */}
      <div className="flex items-start gap-3 rounded-2xl border border-amber-200/80 bg-amber-50/70 px-4 py-3.5 text-[12.5px] text-amber-900">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
        <div className="space-y-1">
          <div className="font-semibold">安全提示</div>
          <div className="text-amber-800/90 leading-relaxed">
            开启后，AI 可调用桌面窗口枚举、截屏以及鼠标/键盘模拟工具。鼠标点击与按键发送默认属于高危操作，执行前会弹出审批确认卡片；网页任务仍建议优先使用「浏览器操控」。
          </div>
        </div>
      </div>

      {/* Available Native Tools */}
      <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-3">
        <div className="inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
          <Monitor className="h-4 w-4 text-zinc-500" /> 已内置原生桌面工具
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {[
            { name: "desktop_list_windows", risk: "只读", desc: "枚举当前可见桌面应用窗口标题与进程" },
            { name: "desktop_screenshot", risk: "只读", desc: "截取主屏幕 PNG 并保存到工作区供分析" },
            { name: "desktop_click", risk: "高危审批", desc: "在指定屏幕坐标执行左键 / 右键 / 双击" },
            { name: "desktop_send_keys", risk: "高危审批", desc: "向当前焦点窗口发送文本或快捷键组合" },
          ].map((t) => (
            <div key={t.name} className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[12px] font-semibold text-zinc-800">{t.name}</span>
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${
                    t.risk === "只读" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"
                  }`}
                >
                  {t.risk}
                </span>
              </div>
              <div className="mt-1 text-[11.5px] text-zinc-500">{t.desc}</div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
};
