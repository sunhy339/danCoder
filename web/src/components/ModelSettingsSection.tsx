import React, { useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  XCircle,
} from "lucide-react";
import type { AppState } from "../types";
import { Dropdown } from "./Dropdown";
import { SettingsPageHeader } from "./settings/SettingsPrimitives";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { InlineFeedbackBanner } from "./ui/ConfirmModal";

type ProviderProtocol = "openai" | "openai-responses" | "anthropic" | "gemini" | "azure-openai";
type ProxyMode = "system" | "direct" | "custom";

interface ProviderPreset {
  id: string;
  label: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  defaultModel: string;
  keyUrl?: string;
  badge?: string;
}

const PROTOCOL_OPTIONS: Array<{ value: ProviderProtocol; label: string; description: string }> = [
  { value: "openai", label: "OpenAI Chat Completions", description: "/v1/chat/completions（DeepSeek / GLM / Kimi / 通用中转）" },
  { value: "openai-responses", label: "OpenAI Responses API", description: "/v1/responses（GPT-5 / GPT-6 / Codex / o3 / o4 原生）" },
  { value: "anthropic", label: "Anthropic Messages", description: "/v1/messages（Claude 3.7 / 4 原生思考与缓存）" },
  { value: "gemini", label: "Google Gemini", description: "streamGenerateContent（Gemini 2.5 / 3 原生思考流）" },
  { value: "azure-openai", label: "Azure OpenAI / Foundry", description: "api-key 鉴权 + api-version 参数" },
];

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    name: "DeepSeek",
    protocol: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    keyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    name: "智谱 GLM",
    protocol: "openai",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4.5",
    keyUrl: "https://open.bigmodel.cn/usercenter/apikeys",
  },
  {
    id: "kimi",
    label: "Kimi",
    name: "Kimi",
    protocol: "openai",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "kimi-k2-0711-preview",
    keyUrl: "https://platform.moonshot.cn/console/api-keys",
  },
  {
    id: "minimax",
    label: "MiniMax",
    name: "MiniMax",
    protocol: "anthropic",
    baseUrl: "https://api.minimax.chat/anthropic",
    defaultModel: "MiniMax-M1",
    keyUrl: "https://platform.minimaxi.com/user-center/basic-information/interface-key",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    name: "OpenRouter",
    protocol: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4",
    keyUrl: "https://openrouter.ai/keys",
    badge: "聚合",
  },
  {
    id: "openai",
    label: "OpenAI",
    name: "OpenAI",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    name: "Anthropic",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-20250514",
    keyUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    name: "Google Gemini",
    protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-pro",
    keyUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "lmstudio",
    label: "LM Studio",
    name: "LM Studio",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:1234/v1",
    defaultModel: "local-model",
  },
  {
    id: "ollama",
    label: "Ollama",
    name: "Ollama",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5-coder:14b",
  },
  {
    id: "custom",
    label: "自定义模型 API",
    name: "自定义模型 API",
    protocol: "openai",
    baseUrl: "",
    defaultModel: "",
  },
];

interface ProviderRow {
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  defaultModel?: string;
  apiVersion?: string;
  imageGenEnabled?: boolean;
  imageGenProtocol?: "openai-images" | "gemini" | "openai-chat";
  imageGenModel?: string;
  imageGenBaseUrl?: string;
  hasImageGenApiKey?: boolean;
  proxyMode?: ProxyMode;
  proxyUrl?: string;
}

interface TestState {
  loading: boolean;
  ok?: boolean;
  latencyMs?: number;
  modelCount?: number;
  error?: string;
}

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
      <div className="pt-2">
        <div className="mb-2.5">
          <h2 className="text-[14px] font-semibold text-zinc-900">当前会话默认模型</h2>
          <p className="mt-0.5 text-[12px] text-zinc-500">
            控制当前工作区使用的默认模型与推理思考深度，实时生效无需重启。
          </p>
        </div>
        <div className="divide-y divide-zinc-100 rounded-2xl border border-[var(--dc-border)] bg-white shadow-[var(--dc-shadow-sm)]">
          <div className="flex items-center justify-between gap-4 px-4 py-3.5">
            <div>
              <div className="text-[13.5px] font-medium text-zinc-900">当前活动模型</div>
              <div className="mt-0.5 text-[12px] text-zinc-400">
                可从当前供应商拉取的模型列表中快速切换。
              </div>
            </div>
            <div className="w-56 shrink-0">
              <Dropdown
                searchable
                value={state.model}
                options={modelOpts}
                onChange={(v) => onQuickCommand(`/config set model ${v}`)}
                maxWidthClass="max-w-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 px-4 py-3.5">
            <div>
              <div className="text-[13.5px] font-medium text-zinc-900">推理思考强度</div>
              <div className="mt-0.5 text-[12px] text-zinc-400">
                支持深度思考的模型将按此档位分配推理预算。
              </div>
            </div>
            <div className="w-56 shrink-0">
              <Dropdown
                value={state.reasoningEffort}
                options={[
                  { value: "none", label: "无 (关闭思考)" },
                  { value: "low", label: "低 (快速响应)" },
                  { value: "medium", label: "中 (均衡推荐)" },
                  { value: "high", label: "高 (深度推理)" },
                  { value: "xhigh", label: "超高 (xhigh)" },
                  { value: "max", label: "极限 (max)" },
                ]}
                onChange={(v) => onQuickCommand(`/config set effort ${v}`)}
                maxWidthClass="max-w-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 px-4 py-3.5">
            <div className="flex items-center gap-2.5">
              <Cpu className="h-4 w-4 text-zinc-400" />
              <div>
                <div className="text-[13.5px] font-medium text-zinc-900">当前通信协议与窗口</div>
                <div className="mt-0.5 font-mono text-[11.5px] text-zinc-400">
                  {state.protocol || "openai"} · 最大上下文 {(state.maxContextTokens / 1000).toFixed(0)}k tokens
                </div>
              </div>
            </div>
            <span className="rounded-lg bg-zinc-100 px-2.5 py-1 font-mono text-[11.5px] text-zinc-600">
              已就绪
            </span>
          </div>
        </div>
      </div>

      {/* Add / Edit Model Provider Dialog */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-[560px] p-0 overflow-hidden">
          <div className="border-b border-zinc-100 px-6 py-4">
            <DialogTitle className="text-[16px] font-semibold text-zinc-900">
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
              <div className="mb-2 text-[12px] font-medium text-zinc-600">预设</div>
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
                          : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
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
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">
                配置名称 <span className="text-rose-500">*</span>
              </label>
              <input
                value={provName}
                onChange={(e) => setProvName(e.target.value)}
                placeholder="输入服务商名称"
                className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[13px] text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>

            {/* API Protocol Dropdown */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">API 协议格式</label>
              <Dropdown
                value={provProtocol}
                options={PROTOCOL_OPTIONS}
                onChange={(v) => setProvProtocol(v as ProviderProtocol)}
                maxWidthClass="max-w-none"
              />
            </div>

            {/* Base URL */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">
                接口地址 <span className="text-rose-500">*</span>
              </label>
              <input
                value={provUrl}
                onChange={(e) => setProvUrl(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 font-mono text-[12.5px] text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>

            {/* API Key */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-[12.5px] font-medium text-zinc-700">
                  API 密钥 {editingOriginalName ? <span className="font-normal text-zinc-400">(留空保持当前)</span> : <span className="text-rose-500">*</span>}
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
                  className="w-full rounded-xl border border-zinc-200 bg-white py-2 pl-3.5 pr-18 font-mono text-[12.5px] text-zinc-900 outline-none focus:border-blue-500"
                />
                <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                  <button
                    type="button"
                    disabled={loadingKey}
                    onClick={() => void handleCopyKey()}
                    title={copiedKey ? "已复制 API 密钥" : "复制当前 API 密钥"}
                    className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-40 cursor-pointer"
                  >
                    {copiedKey ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    disabled={loadingKey}
                    onClick={() => void handleToggleShowKey()}
                    title={showKey ? "隐藏密钥" : "显示密钥"}
                    className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-40 cursor-pointer"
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
                <label className="text-[12.5px] font-medium text-zinc-700">
                  主模型 <span className="text-rose-500">*</span>
                </label>
                <button
                  type="button"
                  disabled={fetchingModels || !provUrl.trim()}
                  onClick={() => void handleFetchModels()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-45 cursor-pointer"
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
                className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 font-mono text-[12.5px] text-zinc-900 outline-none focus:border-blue-500"
              />
              {fetchedModels.length > 0 && (
                <div className="mt-2 max-h-28 overflow-y-auto rounded-xl border border-zinc-200/80 bg-[#FAFAFA] p-2">
                  <div className="mb-1 text-[11px] text-zinc-400">点击选择接口返回的模型：</div>
                  <div className="flex flex-wrap gap-1">
                    {fetchedModels.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setProvModel(m)}
                        className={`rounded-md border px-2 py-0.5 font-mono text-[11px] cursor-pointer ${
                          provModel === m
                            ? "border-blue-500 bg-blue-50 text-blue-700 font-medium"
                            : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300"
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
            <div className="rounded-xl border border-zinc-200/90 bg-[#FAFAFA] px-3.5 py-3 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[12.5px] font-medium text-zinc-900">网络代理</div>
                  <div className="text-[11.5px] text-zinc-500">
                    按服务商单独指定直连或代理（适合国内直连 + 海外代理混用）
                  </div>
                </div>
                <div className="inline-flex shrink-0 rounded-lg border border-zinc-200 bg-white p-0.5 text-[11.5px]">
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
                          ? "bg-zinc-900 text-white"
                          : "text-zinc-600 hover:bg-zinc-100"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              {provProxyMode === "custom" && (
                <div>
                  <label className="mb-1 block text-[11.5px] font-medium text-zinc-600">
                    HTTP / HTTPS 代理地址
                  </label>
                  <input
                    value={provProxyUrl}
                    onChange={(e) => setProvProxyUrl(e.target.value)}
                    placeholder="http://127.0.0.1:7890"
                    className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                  />
                </div>
              )}
            </div>

            {/* Image Generation Toggle */}
            <div className="rounded-xl border border-zinc-200/90 bg-[#FAFAFA] px-3.5 py-3 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[12.5px] font-medium text-zinc-900">启用图片生成</div>
                  <div className="text-[11.5px] text-zinc-500">
                    允许对话通过该服务商生成图片（复用上方 API 密钥，不写进 Skill）
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={provImageGen}
                  onClick={() => setProvImageGen((v) => !v)}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    provImageGen ? "bg-zinc-900" : "bg-zinc-300"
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
                <div className="space-y-3 border-t border-zinc-200/80 pt-3">
                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-zinc-700">图片 API 协议</label>
                    <Dropdown
                      value={provImageProto}
                      onChange={(v) =>
                        setProvImageProto(v as "openai-images" | "gemini" | "openai-chat")
                      }
                      maxWidthClass="max-w-none"
                      triggerClassName="rounded-lg border-zinc-200 bg-white px-3 py-1.5 text-[12px] text-zinc-800 font-normal"
                      menuClassName="w-[340px]"
                      options={[
                        { value: "openai-images", label: "OpenAI 兼容 Images (/images/generations)" },
                        { value: "gemini", label: "Google Gemini 原生生图 (:generateContent)" },
                        { value: "openai-chat", label: "Chat Completions 多模态中转 (/chat/completions)" },
                      ]}
                    />
                    <p className="mt-1 text-[11px] text-zinc-400">
                      选择服务商支持的图片 API 格式；使用中转站时以中转站对外提供的格式为准。
                    </p>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-zinc-700">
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
                      className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                    />
                    <p className="mt-1 text-[11px] text-zinc-400">
                      必填，请填写该上游暴露的生图模型 ID。
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11.5px] font-medium text-zinc-700">生图 API 地址</label>
                      <input
                        value={provImageBaseUrl}
                        onChange={(e) => setProvImageBaseUrl(e.target.value)}
                        placeholder="https://api.example.com/v1"
                        className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                      />
                      <p className="mt-1 text-[11px] text-zinc-400">可选，留空则复用聊天服务商的接口地址。</p>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] font-medium text-zinc-700">生图 API Key</label>
                      <input
                        type="password"
                        value={provImageApiKey}
                        onChange={(e) => setProvImageApiKey(e.target.value)}
                        placeholder={provHasImageApiKey ? "已保存（留空保持不变）" : "sk-..."}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
                      />
                      <p className="mt-1 text-[11px] text-zinc-400">可选，留空则复用聊天服务商的 API Key。</p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-zinc-100 bg-[#FAFAFA] px-6 py-3.5">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-xl border border-zinc-200 bg-white px-4 py-1.5 text-[13px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving || !provUrl.trim()}
              onClick={() => void handleSaveProvider()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-1.5 text-[13px] font-medium text-white hover:bg-zinc-800 disabled:opacity-45 cursor-pointer"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{editingOriginalName ? "保存并启用" : "添加"}</span>
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};
