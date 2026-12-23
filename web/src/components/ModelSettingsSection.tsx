import React, { useMemo, useState } from "react";
import { Check, CheckCircle2, Loader2, Plus, Sparkles, XCircle } from "lucide-react";
import type { AppState } from "../types";
import { SettingsPageHeader } from "./settings/SettingsPrimitives";
import { ActiveRuntimeModelCard } from "./settings/ActiveRuntimeModelCard";
import { InlineFeedbackBanner } from "./ui/ConfirmModal";
import {
  PROTOCOL_OPTIONS,
  PROVIDER_PRESETS,
  type ProviderPreset,
  type ProviderProtocol,
  type ProviderRow,
  type ProxyMode,
  type TestState,
} from "./settings/modelProviderPresets";
import { ModelProviderEditModal } from "./settings/ModelProviderEditModal";

interface ModelSettingsSectionProps {
  state: AppState;
  models: string[];
  onQuickCommand: (cmd: string) => void;
  onRefreshState?: () => void;
}

export const ModelSettingsSection: React.FC<ModelSettingsSectionProps> = ({
  state,
  models,
  onQuickCommand,
  onRefreshState,
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingOriginalName, setEditingOriginalName] = useState<string | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("deepseek");
  const [provName, setProvName] = useState("DeepSeek");
  const [provProtocol, setProvProtocol] = useState<ProviderProtocol>("openai");
  const [provUrl, setProvUrl] = useState("https://api.deepseek.com/v1");
  const [provKey, setProvKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [loadingKey, setLoadingKey] = useState(false);
  const [provModel, setProvModel] = useState("deepseek-chat");
  const [provImageGen, setProvImageGen] = useState(false);
  const [provImageProto, setProvImageProto] = useState<"openai-images" | "gemini" | "openai-chat">("openai-images");
  const [provImageModel, setProvImageModel] = useState("");
  const [provImageBaseUrl, setProvImageBaseUrl] = useState("");
  const [provImageApiKey, setProvImageApiKey] = useState("");
  const [provHasImageApiKey, setProvHasImageApiKey] = useState(false);
  const [provProxyMode, setProvProxyMode] = useState<ProxyMode>("system");
  const [provProxyUrl, setProvProxyUrl] = useState("");
  const [saving, setSaving] = useState(false);

  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [testMap, setTestMap] = useState<Record<string, TestState>>({});

  const providerRows: ProviderRow[] = useMemo(() => {
    const list: ProviderRow[] = [];
    const seen = new Set<string>();
    const activeUrl = (state.baseUrl || "").replace(/\/+$/, "").toLowerCase();
    for (const p of state.providers ?? []) {
      const key = `${p.name.toLowerCase()}::${p.baseUrl.replace(/\/+$/, "").toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(p);
    }
    const hasCurrentUrl = list.some((p) => p.baseUrl.replace(/\/+$/, "").toLowerCase() === activeUrl);
    if (!hasCurrentUrl && state.baseUrl) {
      list.unshift({
        name: "自定义模型 API",
        protocol: state.protocol ?? "openai",
        baseUrl: state.baseUrl,
        defaultModel: state.model,
        imageGenEnabled: state.imageGenEnabled,
        imageGenProtocol: state.imageGenProtocol,
        imageGenModel: state.imageGenModel,
        imageGenBaseUrl: state.imageGenBaseUrl,
        hasImageGenApiKey: state.hasImageGenApiKey,
        proxyMode: state.proxyMode,
        proxyUrl: state.proxyUrl,
      });
    }
    return list;
  }, [state.providers, state.baseUrl, state.protocol, state.model]);

  const modelOpts = useMemo(() => {
    const merged = models.includes(state.model) ? models : [state.model, ...models];
    return merged.map((m) => ({ value: m, label: m }));
  }, [models, state.model]);

  const activePreset = PROVIDER_PRESETS.find((p) => p.id === selectedPresetId);

  const applyPreset = (preset: ProviderPreset) => {
    setSelectedPresetId(preset.id);
    setProvName(preset.name);
    setProvProtocol(preset.protocol);
    setProvUrl(preset.baseUrl);
    setProvModel(preset.defaultModel);
    setFetchedModels([]);
  };

  const openAddModal = () => {
    setEditingOriginalName(null);
    setProvKey("");
    setShowKey(false);
    setProvImageGen(false);
    setProvImageProto("openai-images");
    setProvImageModel("");
    setProvImageBaseUrl("");
    setProvImageApiKey("");
    setProvHasImageApiKey(false);
    setProvProxyMode("system");
    setProvProxyUrl("");
    setFetchedModels([]);
    applyPreset(PROVIDER_PRESETS[0]);
    setModalOpen(true);
  };

  const openEditModal = (row: ProviderRow) => {
    setEditingOriginalName(row.name);
    const matchedPreset = PROVIDER_PRESETS.find(
      (p) =>
        p.name.toLowerCase() === row.name.toLowerCase() ||
        (p.baseUrl && p.baseUrl.replace(/\/+$/, "").toLowerCase() === row.baseUrl.replace(/\/+$/, "").toLowerCase()),
    );
    setSelectedPresetId(matchedPreset?.id ?? "custom");
    setProvName(row.name);
    setProvProtocol(row.protocol);
    setProvUrl(row.baseUrl);
    setProvModel(row.defaultModel || state.model);
    setProvImageGen(Boolean(row.imageGenEnabled));
    setProvImageProto(row.imageGenProtocol ?? (row.protocol === "gemini" ? "gemini" : "openai-images"));
    setProvImageModel(row.imageGenModel || "");
    setProvImageBaseUrl(row.imageGenBaseUrl || "");
    setProvImageApiKey("");
    setProvHasImageApiKey(Boolean(row.hasImageGenApiKey));
    setProvProxyMode(row.proxyMode ?? "system");
    setProvProxyUrl(row.proxyUrl || "");
    setProvKey("");
    setShowKey(false);
    setCopiedKey(false);
    setFetchedModels([]);
    setModalOpen(true);
  };

  const fetchSavedProviderKey = async (): Promise<string> => {
    setLoadingKey(true);
    try {
      const res = await fetch("/api/provider/key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editingOriginalName || provName, baseUrl: provUrl }),
      });
      if (!res.ok) return "";
      const data = (await res.json()) as { apiKey?: string };
      return typeof data.apiKey === "string" ? data.apiKey : "";
    } catch {
      return "";
    } finally {
      setLoadingKey(false);
    }
  };

  const handleToggleShowKey = async () => {
    if (!showKey && !provKey.trim() && editingOriginalName) {
      const saved = await fetchSavedProviderKey();
      if (saved) setProvKey(saved);
    }
    setShowKey((v) => !v);
  };

  const handleCopyKey = async () => {
    let keyToCopy = provKey.trim();
    if (!keyToCopy && editingOriginalName) {
      keyToCopy = await fetchSavedProviderKey();
    }
    if (!keyToCopy) {
      setModalFeedback({ tone: "error", text: "当前未配置可复制的 API 密钥" });
      return;
    }
    try {
      await navigator.clipboard.writeText(keyToCopy);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      setModalFeedback({ tone: "error", text: "复制失败，请点击眼睛图标显示后手动复制" });
    }
  };

  const [modalFeedback, setModalFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [sectionFeedback, setSectionFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  const handleSaveProvider = async () => {
    setModalFeedback(null);
    if (!provUrl.trim()) {
      setModalFeedback({ tone: "error", text: "请填写接口地址" });
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/provider", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: provName.trim() || "自定义模型 API",
          activate: !editingOriginalName,
          protocol: provProtocol,
          baseUrl: provUrl.trim(),
          apiKey: provKey.trim() || undefined,
          model: provModel.trim() || state.model,
          imageGenEnabled: provImageGen,
          imageGenProtocol: provImageProto,
          imageGenModel: provImageModel.trim() || undefined,
          imageGenBaseUrl: provImageBaseUrl.trim() || undefined,
          imageGenApiKey: provImageApiKey.trim() || undefined,
          proxyMode: provProxyMode,
          proxyUrl: provProxyMode === "custom" ? provProxyUrl.trim() : "",
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (res.ok) {
        setModalOpen(false);
        setProvKey("");
        setSectionFeedback({
          tone: "success",
          text: editingOriginalName
            ? `已保存服务商「${provName.trim() || "自定义模型 API"}」`
            : `已保存并启用「${provName.trim() || "自定义模型 API"}」`,
        });
        onRefreshState?.();
      } else {
        setModalFeedback({ tone: "error", text: data.error || "保存失败" });
      }
    } catch (err) {
      setModalFeedback({ tone: "error", text: `保存失败: ${(err as Error).message}` });
    } finally {
      setSaving(false);
    }
  };

  const handleActivateProvider = async (row: ProviderRow) => {
    setSectionFeedback(null);
    try {
      const res = await fetch("/api/provider", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: row.name,
          protocol: row.protocol,
          baseUrl: row.baseUrl,
          model: row.defaultModel || state.model,
          imageGenEnabled: row.imageGenEnabled,
          imageGenProtocol: row.imageGenProtocol,
          imageGenModel: row.imageGenModel,
          imageGenBaseUrl: row.imageGenBaseUrl,
          proxyMode: row.proxyMode ?? "system",
          proxyUrl: row.proxyUrl ?? "",
        }),
      });
      if (res.ok) {
        onRefreshState?.();
      } else {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setSectionFeedback({ tone: "error", text: d.error || "切换失败" });
      }
    } catch (err) {
      setSectionFeedback({ tone: "error", text: `切换失败: ${(err as Error).message}` });
    }
  };

  const handleTestProvider = async (row: ProviderRow) => {
    const key = row.name;
    setSectionFeedback(null);
    setTestMap((prev) => ({ ...prev, [key]: { loading: true } }));
    try {
      const res = await fetch("/api/provider/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: row.baseUrl,
          protocol: row.protocol,
          proxyMode: row.proxyMode ?? "system",
          proxyUrl: row.proxyUrl ?? "",
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        latencyMs?: number;
        modelCount?: number;
        error?: string;
      };
      setTestMap((prev) => ({
        ...prev,
        [key]: {
          loading: false,
          ok: Boolean(data.ok),
          latencyMs: data.latencyMs,
          modelCount: data.modelCount,
          error: data.error,
        },
      }));
      if (!data.ok && data.error) {
        setSectionFeedback({ tone: "error", text: `连通测试失败: ${data.error}` });
      }
    } catch (err) {
      setTestMap((prev) => ({
        ...prev,
        [key]: { loading: false, ok: false, error: (err as Error).message },
      }));
    }
  };

  const handleFetchModels = async () => {
    setModalFeedback(null);
    if (!provUrl.trim()) {
      setModalFeedback({ tone: "error", text: "请先填写接口地址" });
      return;
    }
    setFetchingModels(true);
    try {
      const res = await fetch("/api/provider/fetch-models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: provUrl.trim(),
          protocol: provProtocol,
          apiKey: provKey.trim() || undefined,
          proxyMode: provProxyMode,
          proxyUrl: provProxyMode === "custom" ? provProxyUrl.trim() : "",
        }),
      });
      const data = (await res.json()) as { ok?: boolean; models?: string[]; error?: string };
      if (data.ok && Array.isArray(data.models) && data.models.length > 0) {
        setFetchedModels(data.models);
        if (!provModel.trim()) setProvModel(data.models[0]);
        setModalFeedback({ tone: "success", text: `已获取 ${data.models.length} 个可用模型` });
      } else {
        setModalFeedback({
          tone: "error",
          text: data.error || "未能获取到模型列表，请检查接口地址与 API Key",
        });
      }
    } catch (err) {
      setModalFeedback({ tone: "error", text: `获取模型失败: ${(err as Error).message}` });
    } finally {
      setFetchingModels(false);
    }
  };

  const normalizedActiveUrl = (state.baseUrl || "").replace(/\/+$/, "").toLowerCase();

  return (
    <>
      {sectionFeedback && (
        <InlineFeedbackBanner
          message={sectionFeedback.text}
          tone={sectionFeedback.tone}
          onDismiss={() => setSectionFeedback(null)}
        />
      )}
      <SettingsPageHeader
        title="模型配置"
        description="配置模型供应商、API 接口与访问凭证，自动持久化至 ~/.dancoder/settings.json。"
        action={
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 py-2 text-[13px] font-medium text-white shadow-[var(--dc-shadow-sm)] hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>添加模型</span>
          </button>
        }
      />

      {/* Filter Pill Count */}
      <div className="flex items-center gap-2">
        <div className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-100/90 p-1 text-[12.5px]">
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1 font-medium text-zinc-900 shadow-2xs">
            <span>API Key</span>
            <span className="font-mono text-[11px] text-zinc-400">{providerRows.length}</span>
          </span>
        </div>
      </div>

      {/* Configured Provider Cards */}
      <div className="space-y-2.5">
        {(() => {
          const activeIdx = (() => {
            const exact = providerRows.findIndex(
              (r) =>
                r.baseUrl.replace(/\/+$/, "").toLowerCase() === normalizedActiveUrl &&
                (r.protocol || "openai") === (state.protocol || "openai") &&
                (!r.defaultModel || r.defaultModel === state.model),
            );
            if (exact >= 0) return exact;
            return providerRows.findIndex(
              (r) => r.baseUrl.replace(/\/+$/, "").toLowerCase() === normalizedActiveUrl,
            );
          })();
          return providerRows.map((row, rowIdx) => {
          const isActive = rowIdx === activeIdx;
          const test = testMap[row.name];
          return (
            <div
              key={`${row.name}-${row.baseUrl}`}
              className={`flex items-center justify-between gap-4 rounded-2xl border bg-white px-4 py-3.5 transition-all ${
                isActive
                  ? "border-zinc-300 shadow-[var(--dc-shadow-sm)]"
                  : "border-[var(--dc-border)] hover:border-zinc-300"
              }`}
            >
              <div className="flex min-w-0 items-center gap-3">
                <button
                  type="button"
                  onClick={() => !isActive && void handleActivateProvider(row)}
                  title={isActive ? "当前激活的供应商" : "点击切换为此供应商"}
                  className="flex h-5 w-5 shrink-0 items-center justify-center cursor-pointer"
                >
                  <span
                    className={`h-2.5 w-2.5 rounded-full transition-colors ${
                      isActive ? "bg-emerald-500 ring-4 ring-emerald-50" : "bg-zinc-300 hover:bg-zinc-400"
                    }`}
                  />
                </button>
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-zinc-200/80 bg-[#FAFAFA] text-zinc-700">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-[14px] font-semibold text-zinc-900">{row.name}</span>
                    <span className="rounded-md border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-500">
                      {row.protocol}
                    </span>
                    {isActive && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700">
                        <Check className="h-2.5 w-2.5" /> 当前使用
                      </span>
                    )}
                    {test && !test.loading && test.ok && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" />
                        {test.latencyMs}ms{test.modelCount ? ` · ${test.modelCount} 模型` : ""}
                      </span>
                    )}
                    {row.proxyMode === "direct" && (
                      <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[10.5px] text-zinc-600">直连</span>
                    )}
                    {row.proxyMode === "custom" && row.proxyUrl && (
                      <span
                        title={`代理: ${row.proxyUrl}`}
                        className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10.5px] text-indigo-700"
                      >
                        代理
                      </span>
                    )}
                    {test && !test.loading && test.ok === false && (
                      <span
                        title={test.error}
                        className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-1.5 py-0.5 text-[10.5px] text-rose-600"
                      >
                        <XCircle className="h-3 w-3" /> 连接失败
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[12px] text-zinc-400">
                    {row.baseUrl} · {isActive ? state.model : (row.defaultModel || state.model)}
                    {isActive && row.defaultModel && row.defaultModel !== state.model ? (
                      <span className="ml-1.5 text-amber-600">(默认: {row.defaultModel})</span>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1 text-[12.5px]">
                {isActive && row.defaultModel && row.defaultModel !== state.model && (
                  <button
                    type="button"
                    onClick={() => void handleActivateProvider(row)}
                    className="rounded-lg bg-zinc-900 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer whitespace-nowrap"
                  >
                    应用 {row.defaultModel}
                  </button>
                )}
                {!isActive && (
                  <button
                    type="button"
                    onClick={() => void handleActivateProvider(row)}
                    className="rounded-lg px-2.5 py-1.5 font-medium text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                  >
                    启用
                  </button>
                )}
                <button
                  type="button"
                  disabled={test?.loading}
                  onClick={() => void handleTestProvider(row)}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {test?.loading && <Loader2 className="h-3 w-3 animate-spin" />}
                  <span>测试</span>
                </button>
                <button
                  type="button"
                  onClick={() => openEditModal(row)}
                  className="rounded-lg px-2.5 py-1.5 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
                >
                  编辑
                </button>
              </div>
            </div>
          );
          });
        })()}
      </div>

      {/* Active Runtime Model & Effort Settings Card (macOS Grouped Style) */}
      <ActiveRuntimeModelCard state={state} modelOpts={modelOpts} onQuickCommand={onQuickCommand} />


      <ModelProviderEditModal
        modalOpen={modalOpen}
        setModalOpen={setModalOpen}
        editingOriginalName={editingOriginalName}
        modalFeedback={modalFeedback}
        setModalFeedback={setModalFeedback}
        selectedPresetId={selectedPresetId}
        activePreset={activePreset}
        applyPreset={applyPreset}
        provName={provName}
        setProvName={setProvName}
        provProtocol={provProtocol}
        setProvProtocol={setProvProtocol}
        provUrl={provUrl}
        setProvUrl={setProvUrl}
        provKey={provKey}
        setProvKey={setProvKey}
        showKey={showKey}
        copiedKey={copiedKey}
        loadingKey={loadingKey}
        handleToggleShowKey={handleToggleShowKey}
        handleCopyKey={handleCopyKey}
        provModel={provModel}
        setProvModel={setProvModel}
        fetchingModels={fetchingModels}
        fetchedModels={fetchedModels}
        handleFetchModels={handleFetchModels}
        provProxyMode={provProxyMode}
        setProvProxyMode={setProvProxyMode}
        provProxyUrl={provProxyUrl}
        setProvProxyUrl={setProvProxyUrl}
        provImageGen={provImageGen}
        setProvImageGen={setProvImageGen}
        provImageProto={provImageProto}
        setProvImageProto={setProvImageProto}
        provImageModel={provImageModel}
        setProvImageModel={setProvImageModel}
        provImageBaseUrl={provImageBaseUrl}
        setProvImageBaseUrl={setProvImageBaseUrl}
        provImageApiKey={provImageApiKey}
        setProvImageApiKey={setProvImageApiKey}
        provHasImageApiKey={provHasImageApiKey}
        saving={saving}
        handleSaveProvider={handleSaveProvider}
      />
    </>
  );
};
