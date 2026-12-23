export type ProviderProtocol = "openai" | "openai-responses" | "anthropic" | "gemini" | "azure-openai";
export type ProxyMode = "system" | "direct" | "custom";

export interface ProviderPreset {
  id: string;
  label: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  defaultModel: string;
  keyUrl?: string;
  badge?: string;
}

export const PROTOCOL_OPTIONS: Array<{ value: ProviderProtocol; label: string; description: string }> = [
  { value: "openai", label: "OpenAI Chat Completions", description: "/v1/chat/completions（DeepSeek / GLM / Kimi / 通用中转）" },
  { value: "openai-responses", label: "OpenAI Responses API", description: "/v1/responses（GPT-5 / GPT-6 / Codex / o3 / o4 原生）" },
  { value: "anthropic", label: "Anthropic Messages", description: "/v1/messages（Claude 3.7 / 4 原生思考与缓存）" },
  { value: "gemini", label: "Google Gemini", description: "streamGenerateContent（Gemini 2.5 / 3 原生思考流）" },
  { value: "azure-openai", label: "Azure OpenAI / Foundry", description: "api-key 鉴权 + api-version 参数" },
];

export const PROVIDER_PRESETS: ProviderPreset[] = [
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

export interface ProviderRow {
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

export interface TestState {
  loading: boolean;
  ok?: boolean;
  latencyMs?: number;
  modelCount?: number;
  error?: string;
}

