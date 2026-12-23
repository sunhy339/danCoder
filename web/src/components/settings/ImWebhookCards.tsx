import React from "react";
import { Loader2, Send } from "lucide-react";

export interface ImWebhookConfigSlice {
  feishu: { enabled: boolean; webhookUrl: string; secret: string };
  dingtalk: { enabled: boolean; webhookUrl: string; secret: string };
  wecom: { enabled: boolean; webhookUrl: string };
}

export interface ImWebhookCardsProps {
  cfg: ImWebhookConfigSlice;
  testingChannel: string | null;
  onToggleChannel: (key: "feishu" | "dingtalk" | "wecom", nextEnabled: boolean) => void;
  onUpdateField: (key: "feishu" | "dingtalk" | "wecom", field: "webhookUrl" | "secret", value: string) => void;
  onTestChannel: (key: "feishu" | "dingtalk" | "wecom") => void;
}

export const ImWebhookCards: React.FC<ImWebhookCardsProps> = ({
  cfg,
  testingChannel,
  onToggleChannel,
  onUpdateField,
  onTestChannel,
}) => {
  const channels = [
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
  ];

  return (
    <div className="space-y-3">
      {channels.map((ch) => (
        <div key={ch.key} className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={ch.enabled}
                onClick={() => onToggleChannel(ch.key, !ch.enabled)}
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
              onClick={() => onTestChannel(ch.key)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-1 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-45 cursor-pointer whitespace-nowrap"
            >
              {testingChannel === ch.key ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
              <span>测试推送</span>
            </button>
          </div>
          <div className={`grid grid-cols-1 gap-2.5 ${ch.hasSecret ? "sm:grid-cols-3" : ""}`}>
            <input
              value={ch.webhookUrl}
              onChange={(e) => onUpdateField(ch.key, "webhookUrl", e.target.value)}
              placeholder={ch.placeholder}
              className={`${ch.hasSecret ? "sm:col-span-2" : ""} rounded-xl border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] text-zinc-900 outline-none focus:border-zinc-400`}
            />
            {ch.hasSecret && (
              <input
                type="password"
                value={ch.secret}
                onChange={(e) => onUpdateField(ch.key, "secret", e.target.value)}
                placeholder="签名密钥（可选）"
                className="rounded-xl border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] text-zinc-900 outline-none focus:border-zinc-400"
              />
            )}
          </div>
        </div>
      ))}
    </div>
  );
};
