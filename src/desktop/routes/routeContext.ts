import http from "node:http";
import type { AgentController } from "../../input/agentController.js";
import { getMediaMaxBytes, isAllowedMediaMime } from "../../core/mediaHelper.js";
import type { PtyManager } from "../ptyManager.js";
import type { WorkspaceRegistry } from "../workspaceRegistry.js";
import type { ImBotManager } from "../imBotManager.js";
import type { SchedulerEngine } from "../schedulerEngine.js";
import type { MobileGateway } from "../mobileGateway.js";

export interface RouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  pathname: string;
  parsedUrl: URL;
  controller: AgentController;
  workspaceRegistry: WorkspaceRegistry;
  ptyManager: PtyManager;
  imBotManager: ImBotManager;
  schedulerEngine?: SchedulerEngine;
  mobileGateway?: MobileGateway;
  sessionContextTokens: Map<string, number>;
  buildStateSnapshot: () => Record<string, unknown>;
  broadcast?: (ev: Record<string, unknown>) => void;
  clearPendingPrompts?: (sessionId?: string) => void;
  trackSseResponse?: (res: http.ServerResponse) => void;
  previewToken?: string;
}

const MAX_JSON_BODY_BYTES = 28 * 1024 * 1024; // 28 MB hard cap for multimodal uploads
const MAX_MEDIA_PER_TURN = 6;

export class PayloadTooLargeError extends Error {
  readonly statusCode = 413;
  constructor(limitBytes = MAX_JSON_BODY_BYTES) {
    super(`请求体超过上限 (${Math.round(limitBytes / (1024 * 1024))}MB)`);
    this.name = "PayloadTooLargeError";
  }
}

export function validateImageAttachments(
  raw: unknown,
): Array<{ path: string; mimeType: string; dataUrl: string }> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: Array<{ path: string; mimeType: string; dataUrl: string }> = [];
  for (const item of raw) {
    if (out.length >= MAX_MEDIA_PER_TURN) break;
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const mime = String(rec.mimeType ?? "").toLowerCase().trim();
    const dataUrl = String(rec.dataUrl ?? "").trim();
    if (!isAllowedMediaMime(mime)) continue;
    const maxChars = Math.ceil((getMediaMaxBytes(mime) * 4) / 3) + 256;
    if (!dataUrl.startsWith("data:") || !dataUrl.includes(";base64,") || dataUrl.length > maxChars) continue;
    out.push({
      path: String(rec.path ?? "attached-media"),
      mimeType: mime,
      dataUrl,
    });
  }
  return out.length > 0 ? out : undefined;
}

export function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on("data", (c: Buffer) => {
      if (settled) return;
      total += c.length;
      if (total > maxBytes) {
        settled = true;
        req.destroy();
        reject(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}
