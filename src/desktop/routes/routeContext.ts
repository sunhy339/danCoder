import http from "node:http";
import type { AgentController } from "../../input/agentController.js";
import type { PtyManager } from "../ptyManager.js";
import type { WorkspaceRegistry } from "../workspaceRegistry.js";
import type { ImBotManager } from "../imBotManager.js";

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
  sessionContextTokens: Map<string, number>;
  buildStateSnapshot: () => Record<string, unknown>;
}

export function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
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
    req.on("error", reject);
  });
}

export function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}
