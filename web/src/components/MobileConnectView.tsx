import React, { useEffect, useState } from "react";
import {
  Check,
  Cloud,
  Copy,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  Terminal,
  Wifi,
} from "lucide-react";
import { toast } from "sonner";

import { SshRelayConfigCard } from "./mobile/SshRelayConfigCard";

interface SshRelayConfig {
  host: string;
  sshPort: number;
  username: string;
  keyPath: string;
  remotePort: number;
  publicBaseUrl?: string;
  autoStart?: boolean;
  preventSleep?: boolean;
}

interface MobileGatewayStatus {
  enabled: boolean;
  port: number | null;
  lanIp: string;
  lanUrl: string | null;
  publicUrl: string | null;
  qrDataUrl: string | null;
  cloudflaredAvailable: boolean;
  tunnelRunning: boolean;
  tunnelMode: "none" | "cloudflare" | "ssh";
  tunnelError: string | null;
  tokenPreview: string;
  sshRelayConfig: SshRelayConfig | null;
}

export const MobileConnectView: React.FC = () => {
  const [status, setStatus] = useState<MobileGatewayStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [sshHost, setSshHost] = useState("");
  const [sshPort, setSshPort] = useState("22");
  const [sshUser, setSshUser] = useState("root");
  const [sshKeyPath, setSshKeyPath] = useState("");
  const [sshRemotePort, setSshRemotePort] = useState("18084");
  const [sshPublicBaseUrl, setSshPublicBaseUrl] = useState("");
  const [sshAutoStart, setSshAutoStart] = useState(false);
  const [sshPreventSleep, setSshPreventSleep] = useState(false);
  const [showCfFallback, setShowCfFallback] = useState(false);

  const syncSshForm = (cfg: SshRelayConfig | null | undefined) => {
    if (!cfg) return;
    setSshHost(cfg.host || "");
    setSshPort(String(cfg.sshPort || 22));
    setSshUser(cfg.username || "root");
    setSshKeyPath(cfg.keyPath || "");
    setSshRemotePort(String(cfg.remotePort || 18084));
    setSshPublicBaseUrl(cfg.publicBaseUrl || "");
    setSshAutoStart(Boolean(cfg.autoStart));
    setSshPreventSleep(Boolean(cfg.preventSleep));
  };

  useEffect(() => {
    const desk = window.dancoderDesktop;
    if (desk?.setPreventSleep) {
      void desk.setPreventSleep(Boolean(status?.tunnelRunning && sshPreventSleep), "mobile");
    }
  }, [status?.tunnelRunning, sshPreventSleep]);

  const loadStatus = async () => {
    try {
      const res = await fetch("/api/mobile/status");
      if (res.ok) {
        const data = (await res.json()) as MobileGatewayStatus;
        setStatus(data);
        syncSshForm(data.sshRelayConfig);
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

  const postAction = async (
    endpoint: string,
    actionKey: string,
    successMsg?: string,
    body?: Record<string, unknown>,
  ) => {
    setBusyAction(actionKey);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = (await res.json()) as MobileGatewayStatus & { error?: string };
      if (!res.ok) {
        toast.error(data.error || "操作失败");
        return;
      }
      setStatus(data);
      if (data.sshRelayConfig) {
        syncSshForm(data.sshRelayConfig);
      }
      if (data.tunnelError && (actionKey === "tunnel_start" || actionKey === "ssh_start")) {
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
      <div className="flex flex-1 items-center justify-center bg-[var(--dc-surface)] text-[13px] text-[var(--dc-subtle)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在加载手机连接网关状态...
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--dc-surface)] px-10 py-8">
      <div className="mx-auto max-w-3xl space-y-6">
        {/* Header + Master Toggle */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2">
              <h1 className="text-[20px] font-semibold text-[var(--dc-text)]">手机连接</h1>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  status.enabled
                    ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                    : "bg-[var(--dc-surface-2)] text-[var(--dc-muted)] ring-1 ring-zinc-200"
                }`}
              >
                {status.enabled ? "运行中" : "未开启"}
              </span>
            </div>
            <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
              在手机浏览器中远程查看实时对话流、审批工具权限并发送指令（支持局域网直连与 Cloudflare 公网穿透）
            </p>
          </div>

          <button
            disabled={busyAction !== null}
            onClick={() =>
              void postAction(
                status.enabled ? "/api/mobile/stop" : "/api/mobile/start",
                "toggle",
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
          <div className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-8 text-center space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--dc-surface)] border border-[var(--dc-border)] text-[var(--dc-muted)]">
              <Smartphone className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <div className="text-[14.5px] font-semibold text-[var(--dc-text)]">远程手机控制尚未开启</div>
              <p className="mx-auto max-w-md text-[12.5px] text-[var(--dc-muted)]">
                开启后将启动独立的局域网安全代理（强制 256-bit 随机配对码与 HttpOnly Cookie 鉴权），扫码即可在手机上实时掌控当前桌面端会话。
              </p>
            </div>
            <button
              disabled={busyAction !== null}
              onClick={() => void postAction("/api/mobile/start", "toggle", "已开启手机连接网关")}
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--dc-accent)] px-5 py-2.5 text-[13px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 cursor-pointer disabled:opacity-60"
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
            <section className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-6">
              <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
                <div className="flex shrink-0 flex-col items-center">
                  <div className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-3 shadow-2xs">
                    {status.qrDataUrl ? (
                      <img
                        src={status.qrDataUrl}
                        alt="DanCoder Mobile QR Code"
                        className="h-44 w-44 rounded-lg"
                      />
                    ) : (
                      <div className="flex h-44 w-44 items-center justify-center text-[12px] text-[var(--dc-subtle)]">
                        二维码生成中
                      </div>
                    )}
                  </div>
                  <span className="mt-2 inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--dc-muted)]">
                    {status.tunnelRunning && status.tunnelMode === "ssh" ? (
                      <>
                        <Server className="h-3.5 w-3.5 text-emerald-600" />
                        <span>当前扫码地址：自有服务器公网</span>
                      </>
                    ) : status.tunnelRunning ? (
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
                    <div className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--dc-text)]">
                      <Wifi className="h-4 w-4 text-emerald-600" /> 局域网访问地址 (LAN)
                    </div>
                    <p className="mt-0.5 text-[12px] text-[var(--dc-muted)]">
                      手机与电脑处于同一 Wi-Fi 下时，直接扫码或复制下方链接打开
                    </p>
                    {status.lanUrl && (
                      <div className="mt-2 flex items-center gap-2">
                        <input
                          readOnly
                          value={status.lanUrl}
                          className="min-w-0 flex-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text-2)] outline-none"
                        />
                        <button
                          onClick={() => copyText(status.lanUrl!, "lan", "局域网链接")}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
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

                  <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2.5 text-[12px] text-[var(--dc-text-2)] flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <KeyRound className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />
                      <span>配对码：</span>
                      <span className="font-mono font-medium text-[var(--dc-text)]">{status.tokenPreview}</span>
                    </span>
                    <button
                      disabled={busyAction !== null}
                      onClick={() =>
                        void postAction("/api/mobile/rotate-token", "rotate", "已重置配对码，旧手机会话已失效")
                      }
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer disabled:opacity-60"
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

            <SshRelayConfigCard
              status={status}
              busyAction={busyAction}
              copiedField={copiedField}
              sshHost={sshHost}
              setSshHost={setSshHost}
              sshPort={sshPort}
              setSshPort={setSshPort}
              sshUser={sshUser}
              setSshUser={setSshUser}
              sshKeyPath={sshKeyPath}
              setSshKeyPath={setSshKeyPath}
              sshRemotePort={sshRemotePort}
              setSshRemotePort={setSshRemotePort}
              sshPublicBaseUrl={sshPublicBaseUrl}
              setSshPublicBaseUrl={setSshPublicBaseUrl}
              sshAutoStart={sshAutoStart}
              sshPreventSleep={sshPreventSleep}
              showCfFallback={showCfFallback}
              copyText={copyText}
              postAction={postAction}
            >
              {/* Persistence & Keep-Awake Toggles */}
              <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2.5">
                  <div>
                    <div className="text-[12px] font-medium text-[var(--dc-text)]">随应用启动自动重连</div>
                    <div className="text-[11px] text-[var(--dc-subtle)]">打开桌面端自动拉起自有服务器隧道</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={sshAutoStart}
                    disabled={!sshHost.trim() || busyAction !== null}
                    onClick={() => {
                      const next = !sshAutoStart;
                      setSshAutoStart(next);
                      void postAction("/api/mobile/ssh-relay/config", "ssh_pref", undefined, {
                        host: sshHost.trim(),
                        sshPort: Number(sshPort) || 22,
                        username: sshUser.trim() || "root",
                        keyPath: sshKeyPath.trim(),
                        remotePort: Number(sshRemotePort) || 18084,
                        publicBaseUrl: sshPublicBaseUrl.trim(),
                        autoStart: next,
                        preventSleep: sshPreventSleep,
                      });
                    }}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-45 ${
                      sshAutoStart ? "bg-[var(--dc-accent)]" : "bg-zinc-300"
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                        sshAutoStart ? "translate-x-5" : "translate-x-0.5"
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2.5">
                  <div>
                    <div className="text-[12px] font-medium text-[var(--dc-text)]">外出时防止电脑休眠</div>
                    <div className="text-[11px] text-[var(--dc-subtle)]">隧道开启期间阻止系统自动休眠断联</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={sshPreventSleep}
                    disabled={!sshHost.trim() || busyAction !== null}
                    onClick={() => {
                      const next = !sshPreventSleep;
                      setSshPreventSleep(next);
                      void postAction("/api/mobile/ssh-relay/config", "ssh_pref", undefined, {
                        host: sshHost.trim(),
                        sshPort: Number(sshPort) || 22,
                        username: sshUser.trim() || "root",
                        keyPath: sshKeyPath.trim(),
                        remotePort: Number(sshRemotePort) || 18084,
                        publicBaseUrl: sshPublicBaseUrl.trim(),
                        autoStart: sshAutoStart,
                        preventSleep: next,
                      });
                    }}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-45 ${
                      sshPreventSleep ? "bg-[var(--dc-accent)]" : "bg-zinc-300"
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                        sshPreventSleep ? "translate-x-5" : "translate-x-0.5"
                      }`}
                    />
                  </button>
                </div>
              </div>
            </SshRelayConfigCard>

            {/* Cloudflare Tunnel Fallback (collapsible when SSH relay is configured) */}
            <section className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] overflow-hidden">
              <div
                onClick={() => setShowCfFallback((v) => !v)}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 cursor-pointer hover:bg-[var(--dc-hover)] transition-colors"
              >
                <div>
                  <div className="inline-flex items-center gap-2 text-[13.5px] font-semibold text-[var(--dc-text)]">
                    <Cloud className="h-4 w-4 text-[var(--dc-muted)]" /> 备用方案：Cloudflare 临时公网
                  </div>
                  <p className="mt-0.5 text-[12px] text-[var(--dc-muted)]">
                    无自有服务器时的免费临时 HTTPS 隧道（公共节点高峰期可能限流）
                  </p>
                </div>
                <span className="text-[12px] text-[var(--dc-subtle)]">
                  {showCfFallback || (status.tunnelRunning && status.tunnelMode === "cloudflare") ? "收起" : "展开"}
                </span>
              </div>

              {(showCfFallback || (status.tunnelRunning && status.tunnelMode === "cloudflare")) && (
                <div className="border-t border-[var(--dc-border)] px-5 py-4 space-y-3.5">
                  <div className="flex justify-end">
                    {status.tunnelRunning && status.tunnelMode === "cloudflare" ? (
                      <button
                        disabled={busyAction !== null}
                        onClick={() => void postAction("/api/mobile/tunnel/stop", "tunnel_stop")}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-1.5 text-[12.5px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer disabled:opacity-60"
                      >
                        {busyAction === "tunnel_stop" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>关闭公网隧道</span>
                      </button>
                    ) : (
                      <button
                        disabled={busyAction !== null || !status.cloudflaredAvailable}
                        onClick={() => void postAction("/api/mobile/tunnel/start", "tunnel_start")}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--dc-text)] hover:bg-[var(--dc-hover)] cursor-pointer disabled:opacity-50"
                      >
                        {busyAction === "tunnel_start" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Cloud className="h-3.5 w-3.5" />
                        )}
                        <span>开启临时公网</span>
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
                        void postAction(
                          "/api/mobile/cloudflared/install",
                          "install-cf",
                          "cloudflared 安装成功，现在可以直接开启公网隧道",
                        )
                      }
                      disabled={busyAction !== null}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--dc-accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      {busyAction === "install-cf" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : null}
                      {busyAction === "install-cf" ? "正在安装..." : "一键安装 cloudflared"}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[11.5px] text-[var(--dc-text-2)]">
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

              {status.publicUrl && status.tunnelMode === "cloudflare" && (
                <div className="flex items-center gap-2">
                  <input
                    readOnly
                    value={status.publicUrl}
                    className="min-w-0 flex-1 rounded-lg border border-blue-200 bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-blue-700 outline-none"
                  />
                  <button
                    onClick={() => copyText(status.publicUrl!, "public", "公网链接")}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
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
                </div>
              )}
            </section>

            {/* Security Note */}
            <div className="flex items-start gap-2.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-4 py-3 text-[12px] text-[var(--dc-muted)]">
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
