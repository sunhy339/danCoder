import React from "react";
import { Check, Copy, ExternalLink, Eye, EyeOff, Loader2, RefreshCw } from "lucide-react";
import { Dropdown } from "../Dropdown";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { InlineFeedbackBanner } from "../ui/ConfirmModal";
import {
  PROTOCOL_OPTIONS,
  PROVIDER_PRESETS,
  type ProviderPreset,
  type ProviderProtocol,
  type ProxyMode,
} from "./modelProviderPresets";

export interface ModelProviderEditModalProps {
  modalOpen: boolean;
  setModalOpen: (open: boolean) => void;
  editingOriginalName: string | null;
  modalFeedback: { tone: "error" | "success"; text: string } | null;
  setModalFeedback: (fb: { tone: "error" | "success"; text: string } | null) => void;
  selectedPresetId: string;
  activePreset: ProviderPreset | undefined;
  applyPreset: (preset: ProviderPreset) => void;
  provName: string;
  setProvName: (v: string) => void;
  provProtocol: ProviderProtocol;
  setProvProtocol: (v: ProviderProtocol) => void;
  provUrl: string;
  setProvUrl: (v: string) => void;
  provKey: string;
  setProvKey: (v: string) => void;
  showKey: boolean;
  copiedKey: boolean;
  loadingKey: boolean;
  handleToggleShowKey: () => Promise<void>;
  handleCopyKey: () => Promise<void>;
  provModel: string;
  setProvModel: (v: string) => void;
  fetchingModels: boolean;
  fetchedModels: string[];
  handleFetchModels: () => Promise<void>;
  provProxyMode: ProxyMode;
  setProvProxyMode: (v: ProxyMode) => void;
  provProxyUrl: string;
  setProvProxyUrl: (v: string) => void;
  provImageGen: boolean;
  setProvImageGen: React.Dispatch<React.SetStateAction<boolean>>;
  provImageProto: "openai-images" | "gemini" | "openai-chat";
  setProvImageProto: (v: "openai-images" | "gemini" | "openai-chat") => void;
  provImageModel: string;
  setProvImageModel: (v: string) => void;
  provImageBaseUrl: string;
  setProvImageBaseUrl: (v: string) => void;
  provImageApiKey: string;
  setProvImageApiKey: (v: string) => void;
  provHasImageApiKey: boolean;
  saving: boolean;
  handleSaveProvider: () => Promise<void>;
}

export const ModelProviderEditModal: React.FC<ModelProviderEditModalProps> = ({
  modalOpen, setModalOpen, editingOriginalName, modalFeedback, setModalFeedback,
  selectedPresetId, activePreset, applyPreset,
  provName, setProvName, provProtocol, setProvProtocol, provUrl, setProvUrl,
  provKey, setProvKey, showKey, copiedKey, loadingKey, handleToggleShowKey, handleCopyKey,
  provModel, setProvModel, fetchingModels, fetchedModels, handleFetchModels,
  provProxyMode, setProvProxyMode, provProxyUrl, setProvProxyUrl,
  provImageGen, setProvImageGen, provImageProto, setProvImageProto,
  provImageModel, setProvImageModel, provImageBaseUrl, setProvImageBaseUrl,
  provImageApiKey, setProvImageApiKey, provHasImageApiKey, saving, handleSaveProvider,
}) => (
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-[560px] p-0 overflow-hidden">
          <div className="border-b border-[var(--dc-border)] px-6 py-4">
            <DialogTitle className="text-[16px] font-semibold text-[var(--dc-text)]">
              {editingOriginalName ? "编辑模型配置" : "添加模型"}
            </DialogTitle>
          </div>

          <div className="max-h-[75vh] overflow-y-auto px-6 py-4 space-y-4">
            {modalFeedback && (
              <InlineFeedbackBanner
                message={modalFeedback.text}
                tone={modalFeedback.tone}
                onDismiss={() => setModalFeedback(null)}
              />
            )}
            {/* Presets */}
            <div>
              <div className="mb-2 text-[12px] font-medium text-[var(--dc-text-2)]">预设</div>
              <div className="flex flex-wrap gap-1.5">
                {PROVIDER_PRESETS.map((preset) => {
                  const active = selectedPresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] transition-all cursor-pointer ${
                        active
                          ? "border-blue-500 bg-blue-50/70 font-medium text-blue-700"
                          : "border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:border-[var(--dc-border-strong)] hover:bg-[var(--dc-hover)]"
                      }`}
                    >
                      <span>{preset.label}</span>
                      {preset.badge && (
                        <span className="rounded bg-amber-100 px-1 text-[9.5px] font-medium text-amber-700">
                          {preset.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Config Name */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--dc-text-2)]">
                配置名称 <span className="text-rose-500">*</span>
              </label>
              <input
                value={provName}
                onChange={(e) => setProvName(e.target.value)}
                placeholder="输入服务商名称"
                className="w-full rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2 text-[13px] text-[var(--dc-text)] outline-none focus:border-blue-500"
              />
            </div>

            {/* API Protocol Dropdown */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--dc-text-2)]">API 协议格式</label>
              <Dropdown
                value={provProtocol}
                options={PROTOCOL_OPTIONS}
                onChange={(v) => setProvProtocol(v as ProviderProtocol)}
                maxWidthClass="max-w-none"
              />
            </div>

            {/* Base URL */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--dc-text-2)]">
                接口地址 <span className="text-rose-500">*</span>
              </label>
              <input
                value={provUrl}
                onChange={(e) => setProvUrl(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                className="w-full rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2 font-mono text-[12.5px] text-[var(--dc-text)] outline-none focus:border-blue-500"
              />
            </div>

            {/* API Key */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-[12.5px] font-medium text-[var(--dc-text-2)]">
                  API 密钥 {editingOriginalName ? <span className="font-normal text-[var(--dc-subtle)]">(留空保持当前)</span> : <span className="text-rose-500">*</span>}
                </label>
                {activePreset?.keyUrl && (
                  <a
                    href={activePreset.keyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[12px] text-blue-600 hover:underline"
                  >
                    <span>获取 API Key</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
              <div className="relative">
                <input
                  type={showKey ? "text" : "password"}
                  value={provKey}
                  onChange={(e) => setProvKey(e.target.value)}
                  placeholder={editingOriginalName ? "留空保持当前，或点击右侧复制/查看" : "sk-..."}
                  className="w-full rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] py-2 pl-3.5 pr-18 font-mono text-[12.5px] text-[var(--dc-text)] outline-none focus:border-blue-500"
                />
                <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                  <button
                    type="button"
                    disabled={loadingKey}
                    onClick={() => void handleCopyKey()}
                    title={copiedKey ? "已复制 API 密钥" : "复制当前 API 密钥"}
                    className="rounded-md p-1 text-[var(--dc-subtle)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-40 cursor-pointer"
                  >
                    {copiedKey ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    disabled={loadingKey}
                    onClick={() => void handleToggleShowKey()}
                    title={showKey ? "隐藏密钥" : "显示密钥"}
                    className="rounded-md p-1 text-[var(--dc-subtle)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-40 cursor-pointer"
                  >
                    {loadingKey ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : showKey ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Default Model + Fetch Models */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-[12.5px] font-medium text-[var(--dc-text-2)]">
                  主模型 <span className="text-rose-500">*</span>
                </label>
                <button
                  type="button"
                  disabled={fetchingModels || !provUrl.trim()}
                  onClick={() => void handleFetchModels()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] disabled:opacity-45 cursor-pointer"
                >
                  {fetchingModels ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  <span>获取模型</span>
                </button>
              </div>
              <input
                value={provModel}
                onChange={(e) => setProvModel(e.target.value)}
                placeholder="输入模型 ID"
                className="w-full rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2 font-mono text-[12.5px] text-[var(--dc-text)] outline-none focus:border-blue-500"
              />
              {fetchedModels.length > 0 && (
                <div className="mt-2 max-h-28 overflow-y-auto rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-2">
                  <div className="mb-1 text-[11px] text-[var(--dc-subtle)]">点击选择接口返回的模型：</div>
                  <div className="flex flex-wrap gap-1">
                    {fetchedModels.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setProvModel(m)}
                        className={`rounded-md border px-2 py-0.5 font-mono text-[11px] cursor-pointer ${
                          provModel === m
                            ? "border-blue-500 bg-blue-50 text-blue-700 font-medium"
                            : "border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:border-[var(--dc-border-strong)]"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Per-Provider Network Proxy */}
            <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3.5 py-3 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[12.5px] font-medium text-[var(--dc-text)]">网络代理</div>
                  <div className="text-[11.5px] text-[var(--dc-muted)]">
                    按服务商单独指定直连或代理（适合国内直连 + 海外代理混用）
                  </div>
                </div>
                <div className="inline-flex shrink-0 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] p-0.5 text-[11.5px]">
                  {(
                    [
                      { id: "system", label: "跟随全局" },
                      { id: "direct", label: "直连" },
                      { id: "custom", label: "自定义" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setProvProxyMode(opt.id)}
                      className={`rounded-md px-2 py-1 font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        provProxyMode === opt.id
                          ? "bg-[var(--dc-accent)] text-[var(--dc-accent-fg)]"
                          : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              {provProxyMode === "custom" && (
                <div>
                  <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-text-2)]">
                    HTTP / HTTPS 代理地址
                  </label>
                  <input
                    value={provProxyUrl}
                    onChange={(e) => setProvProxyUrl(e.target.value)}
                    placeholder="http://127.0.0.1:7890"
                    className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-text-2)]"
                  />
                </div>
              )}
            </div>

            {/* Image Generation Toggle */}
            <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3.5 py-3 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[12.5px] font-medium text-[var(--dc-text)]">启用图片生成</div>
                  <div className="text-[11.5px] text-[var(--dc-muted)]">
                    允许对话通过该服务商生成图片（复用上方 API 密钥，不写进 Skill）
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={provImageGen}
                  onClick={() => setProvImageGen((v) => !v)}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    provImageGen ? "bg-[var(--dc-accent)]" : "bg-zinc-300"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                      provImageGen ? "translate-x-5" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>
              {provImageGen && (
                <div className="space-y-3 border-t border-[var(--dc-border)] pt-3">
                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-text-2)]">图片 API 协议</label>
                    <Dropdown
                      value={provImageProto}
                      onChange={(v) =>
                        setProvImageProto(v as "openai-images" | "gemini" | "openai-chat")
                      }
                      maxWidthClass="max-w-none"
                      triggerClassName="rounded-lg border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] text-[var(--dc-text)] font-normal"
                      menuClassName="w-[340px]"
                      options={[
                        { value: "openai-images", label: "OpenAI 兼容 Images (/images/generations)" },
                        { value: "gemini", label: "Google Gemini 原生生图 (:generateContent)" },
                        { value: "openai-chat", label: "Chat Completions 多模态中转 (/chat/completions)" },
                      ]}
                    />
                    <p className="mt-1 text-[11px] text-[var(--dc-subtle)]">
                      选择服务商支持的图片 API 格式；使用中转站时以中转站对外提供的格式为准。
                    </p>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-text-2)]">
                      生图模型 <span className="text-rose-500">*</span>
                    </label>
                    <input
                      value={provImageModel}
                      onChange={(e) => setProvImageModel(e.target.value)}
                      placeholder={
                        provImageProto === "gemini"
                          ? "gemini-2.5-flash-image-preview"
                          : "gpt-image-1 / dall-e-3 / flux"
                      }
                      className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-text-2)]"
                    />
                    <p className="mt-1 text-[11px] text-[var(--dc-subtle)]">
                      必填，请填写该上游暴露的生图模型 ID。
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-text-2)]">生图 API 地址</label>
                      <input
                        value={provImageBaseUrl}
                        onChange={(e) => setProvImageBaseUrl(e.target.value)}
                        placeholder="https://api.example.com/v1"
                        className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-text-2)]"
                      />
                      <p className="mt-1 text-[11px] text-[var(--dc-subtle)]">可选，留空则复用聊天服务商的接口地址。</p>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-text-2)]">生图 API Key</label>
                      <input
                        type="password"
                        value={provImageApiKey}
                        onChange={(e) => setProvImageApiKey(e.target.value)}
                        placeholder={provHasImageApiKey ? "已保存（留空保持不变）" : "sk-..."}
                        className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-text-2)]"
                      />
                      <p className="mt-1 text-[11px] text-[var(--dc-subtle)]">可选，留空则复用聊天服务商的 API Key。</p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-6 py-3.5">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-1.5 text-[13px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving || !provUrl.trim()}
              onClick={() => void handleSaveProvider()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--dc-accent)] px-4 py-1.5 text-[13px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-45 cursor-pointer"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{editingOriginalName ? "保存并启用" : "添加"}</span>
            </button>
          </div>
        </DialogContent>
      </Dialog>
);
