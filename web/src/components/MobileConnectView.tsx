import React, { useEffect, useState } from "react";
import {
  Check,
  Cloud,
  Copy,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Terminal,
  Wifi,
} from "lucide-react";
import { toast } from "sonner";

interface MobileGatewayStatus {
  enabled: boolean;
  port: number | null;
  lanIp: string;
  lanUrl: string | null;
  publicUrl: string | null;
  qrDataUrl: string | null;
  cloudflaredAvailable: boolean;
  tunnelRunning: boolean;
  tunnelError: string | null;
  tokenPreview: string;
}

export const MobileConnectView: React.FC = () => {
  const [status, setStatus] = useState<MobileGatewayStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const loadStatus = async () => {
    try {
      const res = await fetch("/api/mobile/status");
      if (res.ok) {
        setStatus((await res.json()) as MobileGatewayStatus);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStatus();
  }, []);

  const postAction = async (endpoint: string, actionKey: string, successMsg?: string) => {
    setBusyAction(actionKey);
    try {
      const res = await fetch(endpoint, { method: "POST" });
      const data = (await res.json()) as MobileGatewayStatus & { error?: string };
      if (!res.ok) {
        toast.error(data.error || "操作失败");
        return;
      }
      setStatus(data);
      if (data.tunnelError && actionKey === "tunnel_start") {
        toast.error(data.tunnelError);
      } else if (successMsg) {
        toast.success(successMsg);
      }
    } catch (err) {
      toast.error(`请求失败: ${(err as Error).message}`);
    } finally {
      setBusyAction(null);
    }
  };

  const copyText = (text: string, field: string, label: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedField(field);
    toast.success(`已复制${label}`);
    setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 1800);
  };

  if (loading || !status) {
    return (
      <div className="flex flex-1 items-center justify-center bg-white text-[13px] text-zinc-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在加载手机连接网关状态...
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-white px-10 py-8">
      <div className="mx-auto max-w-3xl space-y-6">
        {/* Header + Master Toggle */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2">
              <h1 className="text-[20px] font-semibold text-zinc-900">手机连接</h1>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  status.enabled
                    ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                    : "bg-zinc-100 text-zinc-500 ring-1 ring-zinc-200"
                }`}
              >
                {status.enabled ? "运行中" : "未开启"}
              </span>
            </div>
            <p className="mt-1 text-[13px] text-zinc-500">
              在手机浏览器中远程查看实时对话流、审批工具权限并发送指令（支持局域网直连与 Cloudflare 公网穿透）
            </p>
          </div>

          <button
            disabled={busyAction !== null}
            onClick={() =>
              void postAction(
                status.enabled ? "/api/mobile/stop" : "/api/mobile/start",
                "toggle",
                status.enabled ? "已关闭手机连接网关" : "已开启手机连接网关",
              )
            }
            role="switch"
            aria-checked={status.enabled}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-60 ${
              status.enabled ? "bg-blue-600" : "bg-zinc-300"
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                status.enabled ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>

        {!status.enabled ? (
          <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-8 text-center space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-white border border-zinc-200 text-zinc-500">
              <Smartphone className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <div className="text-[14.5px] font-semibold text-zinc-900">远程手机控制尚未开启</div>
              <p className="mx-auto max-w-md text-[12.5px] text-zinc-500">
                开启后将启动独立的局域网安全代理（强制 256-bit 随机配对码与 HttpOnly Cookie 鉴权），扫码即可在手机上实时掌控当前桌面端会话。
              </p>
            </div>
            <button
              disabled={busyAction !== null}
              onClick={() => void postAction("/api/mobile/start", "toggle", "已开启手机连接网关")}
              className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-5 py-2.5 text-[13px] font-medium text-white hover:bg-zinc-800 cursor-pointer disabled:opacity-60"
            >
              {busyAction === "toggle" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <QrCode className="h-4 w-4" />
              )}
              <span>开启手机连接</span>
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            {/* QR Code + LAN URL Card */}
            <section className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-6">
              <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
                <div className="flex shrink-0 flex-col items-center">
                  <div className="rounded-2xl border border-zinc-200 bg-white p-3 shadow-2xs">
                    {status.qrDataUrl ? (
                      <img
                        src={status.qrDataUrl}
                        alt="DanCoder Mobile QR Code"
                        className="h-44 w-44 rounded-lg"
                      />
                    ) : (
                      <div className="flex h-44 w-44 items-center justify-center text-[12px] text-zinc-400">
                        二维码生成中
                      </div>
                    )}
                  </div>
                  <span className="mt-2 inline-flex items-center gap-1 text-[11.5px] font-medium text-zinc-500">
                    {status.tunnelRunning ? (
                      <>
                        <Cloud className="h-3.5 w-3.5 text-blue-600" />
                        <span>当前扫码地址：Cloudflare 公网</span>
                      </>
                    ) : (
                      <>
                        <Wifi className="h-3.5 w-3.5 text-emerald-600" />
                        <span>当前扫码地址：局域网 Wi-Fi</span>
                      </>
                    )}
                  </span>
                </div>

                <div className="min-w-0 flex-1 space-y-4">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-zinc-900">
                      <Wifi className="h-4 w-4 text-emerald-600" /> 局域网访问地址 (LAN)
                    </div>
                    <p className="mt-0.5 text-[12px] text-zinc-500">
                      手机与电脑处于同一 Wi-Fi 下时，直接扫码或复制下方链接打开
                    </p>
                    {status.lanUrl && (
                      <div className="mt-2 flex items-center gap-2">
                        <input
                          readOnly
                          value={status.lanUrl}
                          className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] text-zinc-700 outline-none"
                        />
                        <button
                          onClick={() => copyText(status.lanUrl!, "lan", "局域网链接")}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                        >
                          {copiedField === "lan" ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          <span>复制</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5 text-[12px] text-zinc-600 flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <KeyRound className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      <span>配对码：</span>
                      <span className="font-mono font-medium text-zinc-900">{status.tokenPreview}</span>
                    </span>
                    <button
                      disabled={busyAction !== null}
                      onClick={() =>
                        void postAction("/api/mobile/rotate-token", "rotate", "已重置配对码，旧手机会话已失效")
                      }
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-[#FAFAFA] px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${busyAction === "rotate" ? "animate-spin" : ""}`}
                      />
                      <span>重置配对码</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* Cloudflare Tunnel Public Access Card */}
            <section className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
                    <Cloud className="h-4 w-4 text-blue-600" /> Cloudflare Tunnel 公网访问
                  </div>
                  <p className="mt-0.5 text-[12px] text-zinc-500">
                    一键建立临时 HTTPS 加密隧道，出门用 4G/5G 也能安全访问本地 DanCoder
                  </p>
                </div>

                {status.tunnelRunning ? (
                  <button
                    disabled={busyAction !== null}
                    onClick={() =>
                      void postAction("/api/mobile/tunnel/stop", "tunnel_stop", "已关闭 Cloudflare 公网隧道")
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-1.5 text-[12.5px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer disabled:opacity-60"
                  >
                    {busyAction === "tunnel_stop" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>关闭公网隧道</span>
                  </button>
                ) : (
                  <button
                    disabled={busyAction !== null || !status.cloudflaredAvailable}
                    onClick={() =>
                      void postAction("/api/mobile/tunnel/start", "tunnel_start", "Cloudflare 公网隧道已就绪")
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-[12.5px] font-medium text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
                  >
                    {busyAction === "tunnel_start" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Cloud className="h-3.5 w-3.5" />
                    )}
                    <span>开启公网访问</span>
                  </button>
                )}
              </div>

              {!status.cloudflaredAvailable && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-[12.5px] text-amber-900 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-medium">尚未检测到 cloudflared</div>
                      <div className="mt-0.5 text-[12px] text-amber-800">
                        一键下载官方二进制至 ~/.dancoder/bin（免重启立即生效）
                      </div>
                    </div>
                    <button
                      onClick={() =>
                        void runAction(
                          "install-cf",
                          "/api/mobile/cloudflared/install",
                          "cloudflared 安装成功，现在可以直接开启公网隧道",
                        )
                      }
                      disabled={busyAction !== null}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                    >
                      {busyAction === "install-cf" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : null}
                      {busyAction === "install-cf" ? "正在安装..." : "一键安装 cloudflared"}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-1.5 font-mono text-[11.5px] text-zinc-700">
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <Terminal className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                      <span>winget install Cloudflare.cloudflared</span>
                    </span>
                    <button
                      onClick={() => copyText("winget install Cloudflare.cloudflared", "cmd", "安装命令")}
                      className="shrink-0 text-[11.5px] font-sans font-medium text-blue-600 hover:underline cursor-pointer"
                    >
                      复制命令
                    </button>
                  </div>
                </div>
              )}

              {status.tunnelError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] text-rose-700">
                  {status.tunnelError}
                </div>
              )}

              {status.publicUrl && (
                <div className="flex items-center gap-2">
                  <input
                    readOnly
                    value={status.publicUrl}
                    className="min-w-0 flex-1 rounded-lg border border-blue-200 bg-white px-3 py-1.5 font-mono text-[12px] text-blue-700 outline-none"
                  />
                  <button
                    onClick={() => copyText(status.publicUrl!, "public", "公网链接")}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                  >
                    {copiedField === "public" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>复制公网链接</span>
                  </button>
                </div>
              )}
            </section>

            {/* Security Note */}
            <div className="flex items-start gap-2.5 rounded-xl border border-zinc-200/80 bg-[#FAFAFA] px-4 py-3 text-[12px] text-zinc-500">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              <span>
                所有移动端 API 请求均经过配对码常量时间校验；首次扫码后通过 HttpOnly Cookie 自动保持登录态，点击「重置配对码」可立即踢出所有已连接设备。
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
