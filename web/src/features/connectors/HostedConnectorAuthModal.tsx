import React from "react";
import { AlertCircle, CheckCircle2, ExternalLink, Globe, KeyRound, Loader2, MessageSquarePlus, RefreshCw, ShieldCheck, Sparkles, Unplug, X } from "lucide-react";
import type { HostedConnectorItem } from "../../components/HostedConnectorsView";

export interface HostedConnectorAuthModalProps {
  selected: HostedConnectorItem;
  statusBadge: Record<HostedConnectorItem["status"], { label: string; cls: string }>;
  categoryLabels: Record<string, string>;
  toneForId: (id: string) => string;
  apiKeyInput: string;
  setApiKeyInput: (v: string) => void;
  busyAction: string | null;
  actionMsg: { ok: boolean; text: string } | null;
  confirmDisconnect: boolean;
  setConfirmDisconnect: (v: boolean) => void;
  onClose: () => void;
  onConfigure: (item: HostedConnectorItem) => Promise<void>;
  onStartOAuth: (item: HostedConnectorItem) => Promise<void>;
  onCheck: (item: HostedConnectorItem) => Promise<void>;
  onDisconnect: (item: HostedConnectorItem) => Promise<void>;
  onPrefillInput?: (text: string) => void;
}

export const HostedConnectorAuthModal: React.FC<HostedConnectorAuthModalProps> = ({
  selected, statusBadge: STATUS_BADGE, categoryLabels: CATEGORY_LABELS, toneForId,
  apiKeyInput, setApiKeyInput, busyAction, actionMsg, confirmDisconnect, setConfirmDisconnect,
  onClose, onConfigure: handleConfigure, onStartOAuth: handleStartOAuth,
  onCheck: handleCheck, onDisconnect: handleDisconnect, onPrefillInput,
}) => {
  const setSelectedId = (_: string | null) => onClose();
  return (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-xs p-4"
          onClick={() => setSelectedId(null)}
        >
          <div
            className="dc-pop w-full max-w-[540px] max-h-[86vh] overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border text-[16px] font-semibold ${toneForId(selected.id)}`}
                >
                  {selected.name.slice(0, 1).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[16px] font-semibold text-zinc-900">{selected.name}</h3>
                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE[selected.status].cls}`}
                    >
                      {selected.status === "authorizing" && <Loader2 className="h-3 w-3 animate-spin" />}
                      {STATUS_BADGE[selected.status].label}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-zinc-400">
                    <span>{selected.region === "china" ? "国内服务" : "国际服务"}</span>
                    <span>·</span>
                    <span>{CATEGORY_LABELS[selected.category]}</span>
                    <span>·</span>
                    <a
                      href={selected.docsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 text-blue-600 hover:underline"
                    >
                      官方文档 <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-[13px] leading-relaxed text-zinc-700">{selected.description}</p>

            {/* Requirements & Endpoint */}
            <div className="rounded-xl border border-zinc-200/80 bg-[#FAFAFA] p-3.5 space-y-2 text-[12px]">
              <div className="flex items-start gap-2 text-zinc-600">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <span>{selected.requirements}</span>
              </div>
              <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-400">
                <Globe className="h-3 w-3 shrink-0" />
                <span className="truncate">{selected.endpoint}</span>
              </div>
            </div>

            {/* Auth Section */}
            {selected.auth.type === "api-key" && (
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-700">
                  <KeyRound className="h-3.5 w-3.5 text-zinc-500" />
                  <span>{selected.auth.label}</span>
                  {selected.hasCredential && (
                    <span className="ml-auto text-[11px] font-normal text-emerald-600">已保存密钥（留空沿用）</span>
                  )}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={selected.hasCredential ? "输入新密钥以替换，或直接点击检测" : selected.auth.placeholder || "输入 API Key"}
                    className="flex-1 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[12.5px] text-zinc-800 outline-none focus:border-zinc-400"
                  />
                  <button
                    type="button"
                    disabled={busyAction !== null || (!apiKeyInput.trim() && !selected.hasCredential)}
                    onClick={() => void handleConfigure(selected)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 py-2 text-[12.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                  >
                    {busyAction === "connect" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    <span>{selected.hasCredential ? "更新并连接" : "连接并验证"}</span>
                  </button>
                </div>
              </div>
            )}

            {selected.auth.type === "none" && !selected.enabled && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleConfigure(selected)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2.5 text-[13px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
              >
                {busyAction === "connect" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                <span>一键免密连接并热加载</span>
              </button>
            )}

            {selected.auth.type === "oauth" && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleStartOAuth(selected)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2.5 text-[13px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                >
                  {busyAction === "oauth" || selected.status === "authorizing" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ExternalLink className="h-4 w-4" />
                  )}
                  <span>
                    {selected.status === "authorizing"
                      ? "等待浏览器完成 OAuth 授权..."
                      : selected.hasCredential
                        ? "重新去浏览器授权"
                        : "去浏览器登录授权（OAuth 2.0）"}
                  </span>
                </button>
              </div>
            )}

            {/* Discovered Tools Preview */}
            {selected.toolNames.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-zinc-500">已发现工具（{selected.toolCount}）</div>
                <div className="flex flex-wrap gap-1.5">
                  {selected.toolNames.slice(0, 12).map((tn) => (
                    <span
                      key={tn}
                      className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[11px] text-zinc-600"
                    >
                      {tn}
                    </span>
                  ))}
                  {selected.toolNames.length > 12 && (
                    <span className="text-[11px] text-zinc-400">+{selected.toolNames.length - 12} 更多</span>
                  )}
                </div>
              </div>
            )}

            {/* Error or Action Notice */}
            {(actionMsg || selected.lastError) && (
              <div
                className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[12px] ${
                  actionMsg?.ok
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "border-rose-200 bg-rose-50 text-rose-700"
                }`}
              >
                {!actionMsg?.ok && <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                <span>{actionMsg ? actionMsg.text : selected.lastError}</span>
              </div>
            )}

            {/* Footer Actions: Check / Disconnect / Try Example */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3">
              <div className="flex items-center gap-2">
                {selected.enabled && (
                  <>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleCheck(selected)}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
                    >
                      {busyAction === "check" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                      <span>检测连接</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleDisconnect(selected)}
                      onMouseLeave={() => setConfirmDisconnect(false)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px] disabled:opacity-50 cursor-pointer ${
                        confirmDisconnect
                          ? "border-rose-300 bg-rose-50 font-medium text-rose-700"
                          : "border-zinc-200 bg-white text-zinc-500 hover:border-rose-200 hover:text-rose-600"
                      }`}
                    >
                      {busyAction === "disconnect" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unplug className="h-3.5 w-3.5" />}
                      <span>{confirmDisconnect ? "确认断开？" : "断开"}</span>
                    </button>
                  </>
                )}
              </div>

              {selected.status === "ready" && onPrefillInput && (
                <button
                  type="button"
                  onClick={() => {
                    onPrefillInput(selected.example);
                    setSelectedId(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 text-[12.5px] font-medium text-white hover:bg-blue-700 cursor-pointer"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  <span>用示例开始对话</span>
                </button>
              )}
            </div>
          </div>
        </div>
  );
};
