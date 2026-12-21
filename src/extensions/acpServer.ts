import type { Readable, Writable } from "node:stream";
import { ACP_PROTOCOL_VERSION } from "./acpProtocolTypes.js";

export interface AcpServerTurnHandler {
  createSession(cwd: string): Promise<string> | string;
  runPrompt(
    sessionId: string,
    promptText: string,
    emitUpdate: (update: Record<string, unknown>) => void,
    abortSignal: AbortSignal,
  ): Promise<{ stopReason?: string }>;
}

/**
 * Standard ACP JSON-RPC 2.0 Server over any Readable/Writable NDJSON stream (default stdio).
 * Allows Zed, JetBrains IDEs, VS Code ACP plugins, or external orchestrators to drive DanCoder.
 */
export class AcpServer {
  private readBuf = "";
  private activeAborts = new Map<string, AbortController>();
  private disposed = false;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly handler: AcpServerTurnHandler,
    private readonly agentInfo = { name: "dancoder", version: "0.1.0" },
  ) {}

  start(): void {
    this.input.on("data", (chunk: Buffer | string) => {
      if (this.disposed) return;
      this.readBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let nl = this.readBuf.indexOf("\n");
      while (nl !== -1) {
        const line = this.readBuf.slice(0, nl).trim();
        this.readBuf = this.readBuf.slice(nl + 1);
        nl = this.readBuf.indexOf("\n");
        if (!line) continue;
        void this.handleLine(line);
      }
    });
  }

  private send(payload: Record<string, unknown>): void {
    if (this.disposed || !this.output.writable) return;
    this.output.write(`${JSON.stringify(payload)}\n`, "utf8");
  }

  private async handleLine(line: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const id = msg.id as string | number | undefined;
    const method = typeof msg.method === "string" ? msg.method : "";
    const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;

    if (!method) return;

    if (method === "session/cancel") {
      const sid = String(params.sessionId ?? "");
      this.activeAborts.get(sid)?.abort();
      return;
    }

    if (id === undefined) return;

    try {
      if (method === "initialize") {
        this.send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentInfo: this.agentInfo,
            agentCapabilities: {
              loadSession: false,
              promptCapabilities: { image: false, audio: false, embeddedContext: true },
            },
          },
        });
        return;
      }

      if (method === "session/new") {
        const cwd = typeof params.cwd === "string" && params.cwd.trim() ? params.cwd.trim() : process.cwd();
        const sessionId = await this.handler.createSession(cwd);
        this.send({ jsonrpc: "2.0", id, result: { sessionId } });
        return;
      }

      if (method === "session/prompt") {
        const sessionId = String(params.sessionId ?? "");
        const promptBlocks = Array.isArray(params.prompt) ? (params.prompt as Array<Record<string, unknown>>) : [];
        const promptText = promptBlocks
          .map((b) => (typeof b?.text === "string" ? b.text : typeof b === "string" ? b : ""))
          .filter(Boolean)
          .join("\n");

        const ac = new AbortController();
        this.activeAborts.set(sessionId, ac);
        try {
          const res = await this.handler.runPrompt(
            sessionId,
            promptText,
            (update) => {
              this.send({
                jsonrpc: "2.0",
                method: "session/update",
                params: { sessionId, update },
              });
            },
            ac.signal,
          );
          this.send({
            jsonrpc: "2.0",
            id,
            result: { stopReason: ac.signal.aborted ? "cancelled" : res.stopReason ?? "end_turn" },
          });
        } finally {
          this.activeAborts.delete(sessionId);
        }
        return;
      }

      this.send({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unsupported ACP method: ${method}` },
      });
    } catch (err) {
      this.send({
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: (err as Error).message },
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const ac of this.activeAborts.values()) {
      ac.abort();
    }
    this.activeAborts.clear();
  }
}
