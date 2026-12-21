import fs from "node:fs";
import path from "node:path";
import type { ImageAttachment } from "../contracts/types.js";

export type MediaKind = "image" | "pdf" | "audio" | "video" | "other";

export const EXT_TO_MEDIA_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
};

export const ALLOWED_MEDIA_MIMES = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/mp4",
  "audio/m4a",
  "audio/aac",
  "audio/flac",
  "audio/webm",
  "video/mp4",
  "video/webm",
  "video/quicktime",
]);

export function detectMediaMimeFromPath(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  return EXT_TO_MEDIA_MIME[ext] ?? null;
}

export function classifyMediaKind(mimeType: string): MediaKind {
  const m = (mimeType || "").toLowerCase().trim();
  if (m.startsWith("image/")) return "image";
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  return "other";
}

export function isAllowedMediaMime(mimeType: string): boolean {
  return ALLOWED_MEDIA_MIMES.has((mimeType || "").toLowerCase().trim());
}

export function getMediaMaxBytes(mimeType: string): number {
  const kind = classifyMediaKind(mimeType);
  if (kind === "video") return 14 * 1024 * 1024;
  if (kind === "pdf" || kind === "audio") return 10 * 1024 * 1024;
  return 6 * 1024 * 1024;
}

export function extractBase64Data(dataUrl: string, fallbackMime = "application/octet-stream"): { base64: string; mimeType: string } {
  const raw = String(dataUrl || "").trim();
  const commaIdx = raw.indexOf(",");
  const base64 = commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw;
  const mimeType = /^data:([^;,]+)/i.exec(raw)?.[1]?.toLowerCase() ?? fallbackMime;
  return { base64, mimeType };
}

export function readMediaAttachmentFromFile(
  absPath: string,
  relPath: string,
): { ok: true; attachment: ImageAttachment; kind: MediaKind; sizeBytes: number } | { ok: false; error: string } {
  const mimeType = detectMediaMimeFromPath(absPath);
  if (!mimeType) return { ok: false, error: `Unsupported media extension: ${path.extname(absPath)}` };
  const stat = fs.statSync(absPath);
  const maxBytes = getMediaMaxBytes(mimeType);
  if (stat.size > maxBytes) {
    const mb = (stat.size / (1024 * 1024)).toFixed(1);
    const limitMb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `Media file "${relPath}" is too large (${mb} MB, limit ${limitMb} MB).` };
  }
  const b64 = fs.readFileSync(absPath).toString("base64");
  return {
    ok: true,
    kind: classifyMediaKind(mimeType),
    sizeBytes: stat.size,
    attachment: {
      path: relPath,
      mimeType,
      dataUrl: `data:${mimeType};base64,${b64}`,
    },
  };
}

function openAIAudioFormat(mimeType: string): "mp3" | "wav" | null {
  const m = mimeType.toLowerCase();
  if (m === "audio/mpeg" || m === "audio/mp3") return "mp3";
  if (m === "audio/wav" || m === "audio/x-wav") return "wav";
  return null;
}

export function buildOpenAIChatMediaParts(attachments: readonly ImageAttachment[]): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  for (const item of attachments) {
    const kind = classifyMediaKind(item.mimeType);
    if (kind === "image") {
      parts.push({ type: "image_url", image_url: { url: item.dataUrl } });
    } else if (kind === "pdf") {
      parts.push({
        type: "file",
        file: { filename: path.basename(item.path || "document.pdf"), file_data: item.dataUrl },
      });
    } else if (kind === "audio") {
      const fmt = openAIAudioFormat(item.mimeType);
      if (fmt) {
        const { base64 } = extractBase64Data(item.dataUrl, item.mimeType);
        parts.push({ type: "input_audio", input_audio: { data: base64, format: fmt } });
      } else {
        parts.push({ type: "text", text: `[Attached audio "${item.path}" (${item.mimeType}) — OpenAI Chat Completions supports mp3/wav natively; switch to Gemini for full audio formats.]` });
      }
    } else {
      parts.push({ type: "text", text: `[Attached ${kind} "${item.path}" (${item.mimeType}) — not natively supported by OpenAI Chat Completions; switch to Gemini for video/media.]` });
    }
  }
  return parts;
}

export function buildOpenAIResponsesMediaParts(attachments: readonly ImageAttachment[]): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  for (const item of attachments) {
    const kind = classifyMediaKind(item.mimeType);
    if (kind === "image") {
      parts.push({ type: "input_image", image_url: item.dataUrl });
    } else if (kind === "pdf") {
      parts.push({
        type: "input_file",
        filename: path.basename(item.path || "document.pdf"),
        file_data: item.dataUrl,
      });
    } else {
      parts.push({ type: "input_text", text: `[Attached ${kind} "${item.path}" (${item.mimeType}) — not natively supported by OpenAI Responses API.]` });
    }
  }
  return parts;
}

export function buildAnthropicMediaBlocks(attachments: readonly ImageAttachment[]): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  for (const item of attachments) {
    const kind = classifyMediaKind(item.mimeType);
    const { base64 } = extractBase64Data(item.dataUrl, item.mimeType);
    if (kind === "image") {
      blocks.push({ type: "image", source: { type: "base64", media_type: item.mimeType, data: base64 } });
    } else if (kind === "pdf") {
      blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: base64 } });
    } else {
      blocks.push({ type: "text", text: `[Attached ${kind} "${item.path}" (${item.mimeType}) — not natively supported by Anthropic Messages API.]` });
    }
  }
  return blocks;
}
