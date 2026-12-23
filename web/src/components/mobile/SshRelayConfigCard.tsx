import React from "react";
import { Check, Copy, Loader2, Play, Server, Square } from "lucide-react";

export interface SshRelayConfigCardProps {
  status: {
    tunnelRunning: boolean;
    tunnelMode?: "none" | "cloudflare" | "ssh";
    publicUrl?: string | null;
    tunnelError?: string | null;
  };
  busyAction: string | null;
  copiedField: string | null;
  sshHost: string;
  setSshHost: (v: string) => void;
  sshPort: string;
  setSshPort: (v: string) => void;
  sshUser: string;
  setSshUser: (v: string) => void;
  sshKeyPath: string;
  setSshKeyPath: (v: string) => void;
  sshRemotePort: string;
  setSshRemotePort: (v: string) => void;
  sshPublicBaseUrl: string;
  setSshPublicBaseUrl: (v: string) => void;
  sshAutoStart: boolean;
  sshPreventSleep: boolean;
  showCfFallback: boolean;
  copyText: (val: string, field: string, label: string) => void;
  postAction: (endpoint: string, actionKey: string, successMsg?: string, body?: Record<string, unknown>) => Promise<void>;
  children?: React.ReactNode;
}

export const SshRelayConfigCard: React.FC<SshRelayConfigCardProps> = ({
  status, busyAction, copiedField,
  sshHost, setSshHost, sshPort, setSshPort, sshUser, setSshUser,
  sshKeyPath, setSshKeyPath, sshRemotePort, setSshRemotePort,
  sshPublicBaseUrl, setSshPublicBaseUrl, sshAutoStart, sshPreventSleep, showCfFallback,
  copyText, postAction, children,
}) => (
            <section className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
                    <Server className="h-4 w-4 text-emerald-600" /> 自有服务器公网隧道 (SSH)
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 ring-1 ring-emerald-200">
                      国内直连 · 不限流
                    </span>
                  </div>
                  <p className="mt-0.5 text-[12px] text-zinc-500">
                    通过自有 Linux 服务器建立 SSH 反向隧道并自动保活重连，4G/5G 随时扫码访问
                  </p>
                </div>

                {status.tunnelRunning && status.tunnelMode === "ssh" ? (
                  <button
                    disabled={busyAction !== null}
                    onClick={() => void postAction("/api/mobile/tunnel/stop", "tunnel_stop", "已关闭自有服务器隧道")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-1.5 text-[12.5px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer disabled:opacity-60"
                  >
                    {busyAction === "tunnel_stop" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>关闭公网隧道</span>
                  </button>
                ) : (
                  <button
                    disabled={busyAction !== null || !sshHost.trim()}
                    onClick={() =>
                      void postAction(
                        "/api/mobile/ssh-relay/start",
                        "ssh_start",
                        "自有服务器公网隧道已开启",
                        {
                          host: sshHost.trim(),
                          sshPort: Number(sshPort) || 22,
                          username: sshUser.trim() || "root",
                          keyPath: sshKeyPath.trim(),
                          remotePort: Number(sshRemotePort) || 18084,
                          publicBaseUrl: sshPublicBaseUrl.trim(),
                          autoStart: sshAutoStart,
                          preventSleep: sshPreventSleep,
                        },
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
                  >
                    {busyAction === "ssh_start" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Server className="h-3.5 w-3.5" />
                    )}
                    <span>开启自有服务器隧道</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                <label className="sm:col-span-5 space-y-1">
                  <span className="block text-[11px] font-medium text-zinc-500">服务器 IP / 域名</span>
                  <input
                    value={sshHost}
                    onChange={(e) => setSshHost(e.target.value)}
                    placeholder="输入服务器 IP 或域名"
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                  />
                </label>
                <label className="sm:col-span-3 space-y-1">
                  <span className="block text-[11px] font-medium text-zinc-500">公网访问端口</span>
                  <input
                    value={sshRemotePort}
                    onChange={(e) => setSshRemotePort(e.target.value)}
                    placeholder="18084"
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                  />
                </label>
                <label className="sm:col-span-2 space-y-1">
                  <span className="block text-[11px] font-medium text-zinc-500">SSH 端口</span>
                  <input
                    value={sshPort}
                    onChange={(e) => setSshPort(e.target.value)}
                    placeholder="22"
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                  />
                </label>
                <label className="sm:col-span-2 space-y-1">
                  <span className="block text-[11px] font-medium text-zinc-500">用户名</span>
                  <input
                    value={sshUser}
                    onChange={(e) => setSshUser(e.target.value)}
                    placeholder="root"
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                  />
                </label>
                <label className="sm:col-span-7 space-y-1">
                  <span className="block text-[11px] font-medium text-zinc-500">私钥文件路径 (.pem)</span>
                  <input
                    value={sshKeyPath}
                    onChange={(e) => setSshKeyPath(e.target.value)}
                    placeholder="输入私钥文件路径"
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                  />
                </label>
                <label className="sm:col-span-5 space-y-1">
                  <span className="block text-[11px] font-medium text-zinc-500">自定义域名（可选，HTTPS 反代）</span>
                  <input
                    value={sshPublicBaseUrl}
                    onChange={(e) => setSshPublicBaseUrl(e.target.value)}
                    placeholder="留空则使用 http://IP:端口"
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                  />
                </label>
              </div>

              {status.tunnelError && (!showCfFallback || status.tunnelMode !== "cloudflare") && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] text-rose-700">
                  {status.tunnelError}
                </div>
              )}

              {status.tunnelRunning && status.tunnelMode === "ssh" && status.publicUrl && (
                <div className="flex items-center gap-2">
                  <input
                    readOnly
                    value={status.publicUrl}
                    className="min-w-0 flex-1 rounded-lg border border-emerald-200 bg-white px-3 py-1.5 font-mono text-[12px] text-emerald-700 outline-none"
                  />
                  <button
                    onClick={() => copyText(status.publicUrl!, "public_ssh", "公网链接")}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                  >
                    {copiedField === "public_ssh" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>复制公网链接</span>
                  </button>
                </div>
              )}
              {children}
            </section>
);
