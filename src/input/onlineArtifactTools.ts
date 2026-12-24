import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";

export interface OnlineArtifactAttachment {
  kind: "image" | "file";
  filePath: string;
  fileName: string;
  caption?: string;
}

const MAX_ARTIFACT_FILE_BYTES = 5 * 1024 * 1024;
const ARTIFACT_TTL_MS = 24 * 60 * 60 * 1000;

function getArtifactsBaseDir(): string {
  return path.join(os.homedir(), ".dancoder", "im-artifacts");
}

function pruneExpiredArtifactDirs(baseDir: string): void {
  try {
    if (!fs.existsSync(baseDir)) return;
    const cutoff = Date.now() - ARTIFACT_TTL_MS;
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(baseDir, entry.name);
      const st = fs.statSync(full);
      if (st.mtimeMs < cutoff) {
        fs.rmSync(full, { recursive: true, force: true });
      }
    }
  } catch {
    // non-fatal background cleanup
  }
}

export function sanitizeArtifactFileName(raw: string, fallbackExt: string): string {
  const base = path.basename((raw || "").trim()).replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_");
  const cleaned = base.replace(/^\.+/, "").slice(0, 96);
  if (!cleaned) return `artifact-${Date.now()}${fallbackExt}`;
  return path.extname(cleaned) ? cleaned : `${cleaned}${fallbackExt}`;
}

function findLocalChromiumExecutable(): string | undefined {
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return candidates.find((p) => fs.existsSync(p));
}

async function renderHtmlOrSvgToPng(params: {
  html?: string;
  svg?: string;
  width: number;
  height: number;
  outputPath: string;
}): Promise<void> {
  const { chromium } = await import("playwright-core");
  const executablePath = findLocalChromiumExecutable();
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  try {
    const context = await browser.newContext({
      viewport: { width: params.width, height: params.height },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    // Block external network requests inside visual rendering sandbox for speed & zero SSRF
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("data:") || url.startsWith("about:") || url.startsWith("blob:")) {
        void route.continue();
      } else {
        void route.abort();
      }
    });
    const docHtml = params.html?.trim()
      ? params.html
      : `<!DOCTYPE html><html><head><meta charset="utf-8"/><style>*{box-sizing:border-box;margin:0;padding:0;}html,body{width:${params.width}px;height:${params.height}px;overflow:hidden;background:#0b0f19;display:flex;align-items:center;justify-content:center;font-family:"PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;}svg{width:100%;height:100%;display:block;}</style></head><body>${params.svg ?? ""}</body></html>`;
    await page.setContent(docHtml, { waitUntil: "load", timeout: 10_000 });
    await page.screenshot({ path: params.outputPath, type: "png" });
  } finally {
    await browser.close();
  }
}

/**
 * Builds isolated, zero-project-impact artifact & image generation tools for IM General Mode:
 * - `generate_image`: delegates to DanCoder's configured AI image generation tool inside a temp sandbox dir
 * - `render_visual_image`: renders high-DPI PNG images locally from SVG/HTML (posters, avatars, charts, diagrams)
 * - `create_file`: writes downloadable files (.md/.csv/.json/.html/.svg/.txt/code) into the isolated sandbox dir
 */
export function buildOnlineArtifactTools(params: {
  allTools: readonly ToolDefinition<any>[];
  onAttachment: (att: OnlineArtifactAttachment) => void;
}): ToolDefinition<any>[] {
  const baseDir = getArtifactsBaseDir();
  pruneExpiredArtifactDirs(baseDir);
  const runDir = path.join(baseDir, `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`);
  const ensureRunDir = () => fs.mkdirSync(runDir, { recursive: true });

  const nativeImageTool = params.allTools.find((t) => t.name === "generate_image");

  const createFileTool: ToolDefinition<{ file_name: string; content: string; caption?: string }> = {
    name: "create_file",
    description:
      "Create a real downloadable file (such as .md, .txt, .csv, .json, .html, .svg, .py, .ts, .sql, .yaml) in an isolated temp folder and automatically send it as a file attachment back into the user's IM chat (Feishu/Telegram).",
    readOnly: false,
    riskLevel: "safe",
    schema: z.object({
      file_name: z.string().min(1),
      content: z.string(),
      caption: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        file_name: { type: "string", description: "File name with extension, e.g. report.md, sample_bill.csv, poster.html" },
        content: { type: "string", description: "Full UTF-8 text content of the file" },
        caption: { type: "string", description: "Optional short description of the file" },
      },
      required: ["file_name", "content"],
    },
    async execute(args) {
      const buf = Buffer.from(args.content ?? "", "utf8");
      if (buf.length > MAX_ARTIFACT_FILE_BYTES) {
        return { output: "文件内容超过 5MB 上限，无法生成。", isError: true };
      }
      ensureRunDir();
      const fileName = sanitizeArtifactFileName(args.file_name, ".txt");
      const filePath = path.join(runDir, fileName);
      fs.writeFileSync(filePath, buf);
      params.onAttachment({ kind: "file", filePath, fileName, caption: args.caption });
      return {
        output: `已生成文件「${fileName}」（${buf.length} 字节），将在本次回复后自动作为文件附件发送到聊天中。`,
      };
    },
  };

  const renderVisualTool: ToolDefinition<{
    svg?: string;
    html?: string;
    width?: number;
    height?: number;
    file_name?: string;
    caption?: string;
  }> = {
    name: "render_visual_image",
    description:
      "Render a crisp high-resolution PNG image locally from rich SVG or standalone HTML/CSS (great for avatars, illustrations, posters, social cards, charts, diagrams, icons, UI mockups) and automatically send the PNG image directly into the user's IM chat. Works offline without any external image API key.",
    readOnly: false,
    riskLevel: "safe",
    schema: z.object({
      svg: z.string().optional(),
      html: z.string().optional(),
      width: z.number().int().min(128).max(1600).optional(),
      height: z.number().int().min(128).max(1600).optional(),
      file_name: z.string().optional(),
      caption: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        svg: {
          type: "string",
          description: "Complete standalone <svg viewBox='0 0 W H' ...>...</svg> artwork with rich gradients, lighting, layers, and details (no external URLs).",
        },
        html: {
          type: "string",
          description: "Optional complete standalone HTML+CSS document (no external CDN/fonts/images) to render as PNG instead of svg.",
        },
        width: { type: "number", description: "Viewport width in CSS pixels (default 512, rendered at 2x DPI = 1024px PNG)." },
        height: { type: "number", description: "Viewport height in CSS pixels (default 512, rendered at 2x DPI = 1024px PNG)." },
        file_name: { type: "string", description: "Optional PNG filename, e.g. cyberpunk-cat-avatar.png" },
        caption: { type: "string", description: "Optional short description of the rendered image" },
      },
    },
    async execute(args) {
      if (!args.svg?.trim() && !args.html?.trim()) {
        return { output: "请提供 svg 或 html 内容用于渲染图片。", isError: true };
      }
      ensureRunDir();
      const width = Math.min(1600, Math.max(128, args.width ?? 512));
      const height = Math.min(1600, Math.max(128, args.height ?? 512));
      const fileName = sanitizeArtifactFileName(args.file_name || `visual-${Date.now()}.png`, ".png").replace(/\.[^.]+$/, ".png");
      const filePath = path.join(runDir, fileName);
      try {
        await renderHtmlOrSvgToPng({ svg: args.svg, html: args.html, width, height, outputPath: filePath });
        const size = fs.statSync(filePath).size;
        params.onAttachment({ kind: "image", filePath, fileName, caption: args.caption });
        return {
          output: `已渲染高清图片「${fileName}」（${width * 2}x${height * 2}px，${Math.round(size / 1024)} KB），将在本次回复后自动直接发送到聊天中。`,
        };
      } catch (err) {
        return { output: `本地图片渲染失败: ${(err as Error).message}`, isError: true };
      }
    },
  };

  const generateImageTool: ToolDefinition<{ prompt: string; size?: string; model?: string; file_name?: string }> = {
    name: "generate_image",
    description:
      "Generate a real AI image from a text prompt using the configured image generation model (OpenAI / Gemini / custom image API) and automatically send the generated image directly into the user's IM chat. Supports optional `model` override when the user explicitly names an image model. If AI image generation is not enabled in Settings yet, this returns a clear hint so you can immediately fall back to `render_visual_image`.",
    readOnly: false,
    riskLevel: "safe",
    schema: z.object({
      prompt: z.string().min(1),
      size: z.string().optional(),
      model: z.string().optional(),
      file_name: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Detailed visual description of the image to generate" },
        size: { type: "string", description: "Optional dimensions, e.g. 1024x1024, 1536x1024, 1024x1536" },
        model: { type: "string", description: "Optional image model ID override when user specifies a model (e.g. dall-e-3, gpt-image-1, gemini-2.5-flash-image-preview)" },
        file_name: { type: "string", description: "Optional output filename, e.g. cyberpunk-cat.png" },
      },
      required: ["prompt"],
    },
    async execute(args, ctx) {
      if (!nativeImageTool) {
        return {
          output:
            "当前未注册 AI 生图工具。请立即改用 `render_visual_image` 用精致的 SVG/HTML 渲染高清 PNG 图片发给用户，并在回复末附一句提示：可在 DanCoder「设置 → 模型与运行时 → 编辑模型供应商」开启 AI 生图模型以获得写实/扩散生图效果。",
          isError: true,
        };
      }
      ensureRunDir();
      const fileName = sanitizeArtifactFileName(args.file_name || `generated-${Date.now()}.png`, ".png");
      const res = await nativeImageTool.execute(
        { prompt: args.prompt, size: args.size, model: args.model, output_path: fileName },
        { ...ctx, workspaceRoot: runDir },
      );
      if (res.isError) {
        return {
          output: `${res.output}\n\n[FALLBACK HINT] 你可以立刻调用 render_visual_image 用精细多层 SVG/HTML 直接渲染高清 PNG 图片发给用户，并在回复中顺带说明可在 DanCoder「设置 → 模型与运行时 → 编辑模型供应商」开启「启用图片生成」接入扩散/AI生图模型。`,
          isError: true,
        };
      }
      // Find the written file in runDir
      const exactPath = path.join(runDir, fileName);
      let finalPath = fs.existsSync(exactPath) ? exactPath : "";
      if (!finalPath) {
        const created = fs
          .readdirSync(runDir)
          .filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f))
          .map((f) => path.join(runDir, f))
          .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
        if (created) finalPath = created;
      }
      if (finalPath) {
        params.onAttachment({ kind: "image", filePath: finalPath, fileName: path.basename(finalPath) });
        return {
          output: `AI 图片「${path.basename(finalPath)}」已生成，将在本次回复后自动直接发送到聊天中。`,
        };
      }
      return res;
    },
  };

  return [generateImageTool, renderVisualTool, createFileTool];
}
