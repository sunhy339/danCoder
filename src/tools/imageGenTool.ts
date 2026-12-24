import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { DanCoderConfig, ImageGenProtocol, ToolDefinition } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";
import { isBlockedWebFetchUrl } from "./webTools.js";
import { resolveSafePath } from "./sandbox.js";

function combineAbortAndTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
}

export function sanitizeImageOutputPath(workspaceRoot: string, rawPath?: string): { abs: string; rel: string } {
  const defaultRel = `assets/generated-${Date.now()}.png`;
  const targetRel = (rawPath && rawPath.trim() ? rawPath.trim() : defaultRel).replace(/\\/g, "/");
  let abs: string;
  try {
    abs = resolveSafePath(workspaceRoot, targetRel);
  } catch {
    throw new Error(`Refusing to write image outside workspace: ${targetRel}`);
  }
  const rootResolved = path.resolve(workspaceRoot);
  const rel = path.relative(rootResolved, abs).replace(/\\/g, "/");
  if (!rel || rel === ".") {
    throw new Error(`Refusing to write image outside workspace: ${targetRel}`);
  }
  return { abs, rel };
}

function mapSizeToGeminiAspectRatio(size?: string): string | undefined {
  const s = (size ?? "").trim();
  if (!s) return undefined;
  if (/^\d+:\d+$/.test(s)) return s;
  const m = /^(\d+)\s*[xX×*]\s*(\d+)$/.exec(s);
  if (!m) return undefined;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!w || !h) return undefined;
  const r = w / h;
  const candidates: Array<{ label: string; ratio: number }> = [
    { label: "1:1", ratio: 1 },
    { label: "3:2", ratio: 3 / 2 },
    { label: "2:3", ratio: 2 / 3 },
    { label: "4:3", ratio: 4 / 3 },
    { label: "3:4", ratio: 3 / 4 },
    { label: "16:9", ratio: 16 / 9 },
    { label: "9:16", ratio: 9 / 16 },
    { label: "21:9", ratio: 21 / 9 },
  ];
  let best = candidates[0]!;
  let bestDiff = Math.abs(r - best.ratio);
  for (const c of candidates.slice(1)) {
    const diff = Math.abs(r - c.ratio);
    if (diff < bestDiff) {
      best = c;
      bestDiff = diff;
    }
  }
  return best.label;
}

/**
 * Native image generation tool.
 * Reuses the active provider's baseUrl + apiKey (never leaks credentials into skills)
 * and supports both OpenAI-compatible /images/generations and Google Gemini native image output.
 */
export function createImageGenTool(getConfig: () => DanCoderConfig): ToolDefinition<{
  prompt: string;
  output_path?: string;
  size?: string;
  model?: string;
}> {
  return {
    name: "generate_image",
    description:
      "Generate an image from a text prompt using the configured provider's image generation endpoint, save it to the workspace, and return a Markdown image link to display inline. Only works when image generation is enabled in Model Settings.",
    readOnly: false,
    riskLevel: "moderate",
    schema: z.object({
      prompt: z.string().min(1),
      output_path: z.string().optional(),
      size: z.string().optional(),
      model: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Detailed visual description of the image to generate" },
        output_path: {
          type: "string",
          description: "Optional workspace-relative path to save the PNG/WebP image (default: assets/generated-<ts>.png)",
        },
        size: {
          type: "string",
          description: "Optional image dimensions (e.g. 1024x1024, 1536x1024, 1024x1536)",
        },
        model: {
          type: "string",
          description: "Optional image generation model ID override for this call (e.g. gpt-image-1, dall-e-3, gemini-2.5-flash-image-preview)",
        },
      },
      required: ["prompt"],
    },
    async execute(args, ctx) {
      const cfg = getConfig();
      const sameEndpointProfiles = cfg.providers.filter(
        (p) => p.baseUrl === cfg.baseUrl && (p.protocol ?? "openai") === (cfg.protocol ?? "openai"),
      );
      const activeProfile =
        sameEndpointProfiles.find((p) => p.imageGenEnabled && p.defaultModel === cfg.model) ??
        sameEndpointProfiles.find((p) => p.imageGenEnabled) ??
        cfg.providers.find((p) => p.imageGenEnabled && Boolean((p.imageGenApiKey || p.apiKey || "").trim())) ??
        sameEndpointProfiles[0];
      const enabled = cfg.imageGenEnabled || activeProfile?.imageGenEnabled || false;
      if (!enabled) {
        return {
          output:
            "图片生成功能未在当前模型服务商中启用。请前往「设置 → 模型配置 → 编辑当前模型」开启「启用图片生成」并填写生图模型名称。",
          isError: true,
        };
      }
      const effectiveApiKey = (
        cfg.imageGenApiKey ||
        activeProfile?.imageGenApiKey ||
        activeProfile?.apiKey ||
        cfg.apiKey ||
        ""
      ).trim();
      const effectiveBaseUrl = (
        cfg.imageGenBaseUrl ||
        activeProfile?.imageGenBaseUrl ||
        activeProfile?.baseUrl ||
        cfg.baseUrl ||
        ""
      ).trim();
      const effectiveProtocol = activeProfile?.protocol ?? cfg.protocol;
      if (!effectiveApiKey) {
        return { output: "当前服务商未配置 API Key，无法调用图片生成接口。", isError: true };
      }

      const imageModel =
        (args.model || "").trim() ||
        (cfg.imageGenModel || activeProfile?.imageGenModel || "").trim() ||
        (effectiveProtocol === "gemini" ? "gemini-2.5-flash-image-preview" : "gpt-image-1");

      const imageProtocol: ImageGenProtocol =
        (args.model && /^gemini-/i.test(args.model.trim()) ? "gemini" : undefined) ||
        cfg.imageGenProtocol ||
        activeProfile?.imageGenProtocol ||
        (effectiveProtocol === "gemini" || /^gemini-/i.test(imageModel) ? "gemini" : "openai-images");

      const { abs, rel } = sanitizeImageOutputPath(ctx.workspaceRoot, args.output_path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const proxyOpts = { proxyMode: cfg.proxyMode, proxyUrl: cfg.proxyUrl };
      const reqSignal = combineAbortAndTimeout(ctx.abortSignal, 90_000);

      try {
        let imgBuf: Buffer | null = null;

        if (imageProtocol === "gemini") {
          // Gemini native image generation
          const base = (effectiveBaseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
          const modelPath = imageModel.startsWith("models/") ? imageModel : `models/${imageModel}`;
          const endpoint = `${base}/${modelPath}:generateContent`;
          const res = await proxyFetch(
            endpoint,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": effectiveApiKey,
              },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: args.prompt }] }],
                generationConfig: {
                  responseModalities: ["TEXT", "IMAGE"],
                  ...(mapSizeToGeminiAspectRatio(args.size)
                    ? { imageConfig: { aspectRatio: mapSizeToGeminiAspectRatio(args.size) } }
                    : {}),
                },
              }),
              signal: reqSignal,
            },
            proxyOpts,
          );
          if (!res.ok) {
            const errText = await res.text().catch(() => "");
            return { output: `Gemini 生图失败 (HTTP ${res.status}): ${errText.slice(0, 400)}`, isError: true };
          }
          const json = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>;
          };
          const parts = json.candidates?.[0]?.content?.parts ?? [];
          const inline = parts.find((p) => p.inlineData?.data)?.inlineData?.data;
          if (inline) {
            imgBuf = Buffer.from(inline, "base64");
          }
        } else if (imageProtocol === "openai-chat") {
          // OpenAI Chat Completions multimodal image relay (/chat/completions)
          const base = effectiveBaseUrl.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
          const endpoint = `${base}/chat/completions`;
          const res = await proxyFetch(
            endpoint,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${effectiveApiKey}`,
              },
              body: JSON.stringify({
                model: imageModel,
                messages: [{ role: "user", content: args.prompt }],
                stream: false,
              }),
              signal: reqSignal,
            },
            proxyOpts,
          );
          if (!res.ok) {
            const errText = await res.text().catch(() => "");
            return { output: `Chat 生图接口返回错误 (HTTP ${res.status}): ${errText.slice(0, 400)}`, isError: true };
          }
          const json = (await res.json()) as {
            choices?: Array<{ message?: { content?: string | Array<{ type?: string; image_url?: { url?: string } }> } }>;
          };
          const content = json.choices?.[0]?.message?.content;
          let imgUrl = "";
          let b64 = "";
          if (typeof content === "string") {
            const b64Match = /data:image\/[a-zA-Z0-9+.-]+;base64,([A-Za-z0-9+/=]+)/.exec(content);
            if (b64Match) b64 = b64Match[1];
            else {
              const mdUrl = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/.exec(content) || /(https?:\/\/\S+\.(?:png|jpg|jpeg|webp))/i.exec(content);
              if (mdUrl) imgUrl = mdUrl[1];
            }
          } else if (Array.isArray(content)) {
            const urlPart = content.find((p) => p.image_url?.url)?.image_url?.url ?? "";
            const b64Match = /data:image\/[a-zA-Z0-9+.-]+;base64,([A-Za-z0-9+/=]+)/.exec(urlPart);
            if (b64Match) b64 = b64Match[1];
            else if (/^https?:\/\//i.test(urlPart)) imgUrl = urlPart;
          }
          if (b64) {
            imgBuf = Buffer.from(b64, "base64");
          } else if (imgUrl && !isBlockedWebFetchUrl(imgUrl)) {
            const dl = await proxyFetch(imgUrl, { signal: reqSignal }, proxyOpts);
            if (dl.ok) imgBuf = Buffer.from(await dl.arrayBuffer());
          }
        } else {
          // OpenAI-compatible /images/generations
          const base = effectiveBaseUrl.replace(/\/+$/, "").replace(/\/responses$/, "");
          const endpoint = `${base}/images/generations`;
          const headers: Record<string, string> = {
            "Content-Type": "application/json",
            ...(effectiveProtocol === "azure-openai"
              ? { "api-key": effectiveApiKey }
              : { Authorization: `Bearer ${effectiveApiKey}` }),
          };
          const res = await proxyFetch(
            endpoint,
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                model: imageModel,
                prompt: args.prompt,
                size: args.size || "1024x1024",
                n: 1,
              }),
              signal: reqSignal,
            },
            proxyOpts,
          );
          if (!res.ok) {
            const errText = await res.text().catch(() => "");
            return { output: `生图接口返回错误 (HTTP ${res.status}): ${errText.slice(0, 400)}`, isError: true };
          }
          const json = (await res.json()) as {
            data?: Array<{ b64_json?: string; url?: string }>;
          };
          const first = json.data?.[0];
          if (first?.b64_json) {
            imgBuf = Buffer.from(first.b64_json, "base64");
          } else if (first?.url && !isBlockedWebFetchUrl(first.url)) {
            const dl = await proxyFetch(first.url, { signal: reqSignal }, proxyOpts);
            if (dl.ok) {
              imgBuf = Buffer.from(await dl.arrayBuffer());
            }
          }
        }

        if (!imgBuf || imgBuf.length === 0) {
          return { output: "生图接口未返回有效图片数据，请检查服务商与生图模型名称。", isError: true };
        }

        fs.writeFileSync(abs, imgBuf);
        const kb = Math.max(1, Math.round(imgBuf.length / 1024));
        return {
          output: `Image generated successfully (${kb} KB) and saved to \`${rel}\`.\n\nInclude this Markdown in your reply to display it inline:\n![${args.prompt.slice(0, 60).replace(/[\[\]\r\n]/g, "")}](${rel})`,
        };
      } catch (err) {
        return {
          output: `图片生成异常: ${(err as Error).message}`,
          isError: true,
        };
      }
    },
  };
}
