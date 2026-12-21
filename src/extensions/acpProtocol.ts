import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { AcpAgentConfig, ImageAttachment } from "../contracts/types.js";
import { attachBoundedStderr, buildSafeSpawnSpec } from "./winSpawnHelper.js";
import {
  buildAcpPromptBlocks,
  parseAcpPermissionParams,
  selectAcpPermissionOption,
  type AcpPermissionHandler,
} from "./acpClientHelpers.js";
import {
  ACP_PROTOCOL_VERSION,
  AcpTimeoutError,
  type AcpPromptResult,
  type AcpSessionUpdateEvent,
  type AcpUpdateKind,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./acpProtocolTypes.js";

import {
  applyAcpSessionPreferences,
  parseAcpSessionMeta,
  type AcpSessionMeta,
} from "./acpSessionOptions.js";
export type { AcpAvailableModel, AcpConfigOption, AcpSessionMeta } from "./acpSessionOptions.js";
export {
  ACP_PROTOCOL_VERSION,
  AcpTimeoutError,
  type AcpPromptResult,
  type AcpSessionUpdateEvent,
  type AcpUpdateKind,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
};

function killAcpProcessTree(proc: ChildProcessWithoutNullStreams | null): void {
  if (!proc) return;
  const pid = proc.pid;
  if (pid && process.platform === "win32") {
    try {
      const killer = execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {
        // best-effort tree termination
      });
      killer.unref();
      return;
    } catch {
      // fall through
    }
  }
  try {
    proc.kill();
  } catch {
    // ignore
  }
}

function extractTextFromUpdate(update: Record<string, unknown>): string {
  const content = update.content;
  if (typeof content === "string") return content;
  if (content && typeof content === "object") {
    const obj = content as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (Array.isArray(content)) {
      return content
        .map((c) => (c && typeof c === "object" && typeof (c as Record<string, unknown>).text === "string" ? String((c as Record<string, unknown>).text) : ""))
        .join("");
    }
  }
  if (typeof update.text === "string") return update.text;
  return "";
}

/**
 * Standard ACP JSON-RPC 2.0 Client (NDJSON over stdio).
 * Spawns and communicates with external ACP-compliant coding agents
 * (e.g. Claude Code ACP, Codex CLI ACP, Gemini CLI `--experimental-acp`, Antigravity ACP).
 */
export class AcpClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readBuf = "";
  private getStderr: () => string = () => "";
  private initialized = false;
  private connectingPromise: Promise<void> | null = null;
  private pending = new Map<
    string | number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; resetTimer?: () => void; pauseTimer?: (paused: boolean) => void }
  >();
  private updateListeners = new Set<(ev: AcpSessionUpdateEvent) => void>();
  private sessionMetas = new Map<string, AcpSessionMeta>();
  private sessionPermHandlers = new Map<string, AcpPermissionHandler>();
  private sessionPromptTimers = new Map<string, { reset: () => void; pause: (paused: boolean) => void }>();
  private supportsImage = true;
  private agentInfo: { name?: string; version?: string } = {};

  constructor(
    readonly config: AcpAgentConfig,
    private readonly workspaceRoot: string,
  ) {}

  isAlive(): boolean {
    return this.initialized && this.proc !== null && !this.proc.killed;
  }

  getAgentInfo(): { name?: string; version?: string } {
    return { ...this.agentInfo };
  }

  onUpdate(listener: (ev: AcpSessionUpdateEvent) => void): () => void {
    this.updateListeners.add(listener);
    return () => this.updateListeners.delete(listener);
  }

  async connect(timeoutMs = 60_000): Promise<void> {
    if (this.isAlive()) return;
    if (this.connectingPromise) return this.connectingPromise;
    if (!this.config.command) {
      throw new Error(`ACP agent "${this.config.id}" has no command configured.`);
    }

    const doConnect = async (): Promise<void> => {
      if (this.proc) {
        killAcpProcessTree(this.proc);
        this.proc = null;
      }

      const spec = buildSafeSpawnSpec(this.config.command!, this.config.args ?? []);
      const child = spawn(spec.file, spec.args, {
        cwd: this.workspaceRoot,
        env: { ...process.env, ...(this.config.env ?? {}) },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
      });
      this.proc = child;
      this.readBuf = "";
      this.getStderr = attachBoundedStderr(child.stderr, 4096);

      child.stdin.on("error", () => {});
      child.stdout.on("data", (chunk: Buffer) => this.onStdoutData(chunk.toString("utf8")));
      child.on("error", (err) => {
        this.initialized = false;
        this.rejectAll(new Error(`ACP agent "${this.config.id}" failed to start: ${err.message}`));
      });
      child.on("exit", (code) => {
        this.initialized = false;
        if (this.proc === child) this.proc = null;
        const tail = this.getStderr()
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-6)
          .join(" | ")
          .slice(-400);
        const detail = tail ? ` — ${tail}` : "";
        this.rejectAll(new Error(`ACP agent "${this.config.id}" exited (code=${code ?? "null"})${detail}`));
      });

      try {
        const initRes = (await this.request(
          "initialize",
          {
            protocolVersion: ACP_PROTOCOL_VERSION,
            clientInfo: { name: "dancoder", version: "0.1.0" },
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: true },
              terminal: true,
            },
          },
          timeoutMs,
        )) as { agentInfo?: { name?: string; version?: string }; agentCapabilities?: { promptCapabilities?: { image?: boolean } } } | null;

        this.agentInfo = initRes?.agentInfo ?? {};
        this.supportsImage = initRes?.agentCapabilities?.promptCapabilities?.image !== false;
        this.initialized = true;
      } catch (err) {
        this.dispose();
        throw err;
      }
    };

    this.connectingPromise = doConnect().finally(() => {
      this.connectingPromise = null;
    });
    return this.connectingPromise;
  }

  async createSession(cwd = this.workspaceRoot, mcpServers: unknown[] = []): Promise<string> {
    await this.connect();
    let res: Record<string, unknown> | null;
    try {
      res = (await this.request("session/new", { cwd, mcpServers }, 15_000)) as Record<string, unknown> | null;
    } catch (err) {
      if (mcpServers.length === 0) throw err;
      res = (await this.request("session/new", { cwd, mcpServers: [] }, 15_000)) as Record<string, unknown> | null;
    }
    if (!res?.sessionId) throw new Error(`ACP agent "${this.config.id}" did not return a sessionId from session/new.`);
    const sid = String(res.sessionId);
    this.sessionMetas.set(sid, parseAcpSessionMeta(sid, res));
    return sid;
  }
  getSessionMeta(sessionId: string): AcpSessionMeta | undefined { return this.sessionMetas.get(sessionId); }
  applySessionPreferences(sessionId: string, opts: { model?: string; effort?: string; permissionMode?: string }) {
    return applyAcpSessionPreferences((m, p, t) => this.request(m, p, t ?? 10_000), sessionId, this.sessionMetas.get(sessionId), opts);
  }

  async prompt(
    sessionId: string,
    text: string,
    opts?: {
      timeoutMs?: number;
      idleTimeoutMs?: number;
      images?: ImageAttachment[];
      abortSignal?: AbortSignal;
      onUpdate?: (ev: AcpSessionUpdateEvent) => void;
      permissionHandler?: AcpPermissionHandler;
    },
  ): Promise<AcpPromptResult> {
    await this.connect();
    const startMs = Date.now();
    const idleTimeoutMs = opts?.idleTimeoutMs ?? opts?.timeoutMs ?? this.config.timeoutMs ?? 180_000;
    const maxWallClockMs = Math.max(idleTimeoutMs * 6, 30 * 60_000);
    let accText = "";
    let accThoughts = "";
    const toolEvents: Array<{ toolName: string; status: string }> = [];

    if (opts?.permissionHandler) this.sessionPermHandlers.set(sessionId, opts.permissionHandler);

    const off = this.onUpdate((ev) => {
      if (ev.sessionId !== sessionId) return;
      this.sessionPromptTimers.get(sessionId)?.reset();
      if (ev.kind === "agent_message_chunk" && ev.text) accText += ev.text;
      if (ev.kind === "agent_thought_chunk" && ev.text) accThoughts += ev.text;
      if ((ev.kind === "tool_call" || ev.kind === "tool_call_update") && ev.toolName) {
        toolEvents.push({ toolName: ev.toolName, status: ev.status ?? "running" });
      }
      opts?.onUpdate?.(ev);
    });

    let abortGraceTimer: ReturnType<typeof setTimeout> | undefined;
    let resolveAbortGrace: ((v: { stopReason: string }) => void) | null = null;
    const abortGracePromise = new Promise<{ stopReason: string }>((resolve) => {
      resolveAbortGrace = resolve;
    });
    const onAbort = () => {
      this.notify("session/cancel", { sessionId });
      abortGraceTimer = setTimeout(() => {
        resolveAbortGrace?.({ stopReason: "cancelled" });
      }, 3000);
      abortGraceTimer.unref?.();
    };
    if (opts?.abortSignal) {
      if (opts.abortSignal.aborted) {
        off();
        if (opts.permissionHandler) this.sessionPermHandlers.delete(sessionId);
        return {
          sessionId,
          stopReason: "cancelled",
          text: "",
          thoughts: "",
          toolEvents: [],
          durationMs: 0,
        };
      }
      opts.abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    let cancelPendingPrompt: (() => void) | undefined;
    try {
      const promptBlocks = buildAcpPromptBlocks(text, opts?.images, this.supportsImage);
      const { promise: reqPromise, cancel } = this.requestWithIdleTimeout(
        "session/prompt",
        { sessionId, prompt: promptBlocks },
        idleTimeoutMs,
        maxWallClockMs,
        sessionId,
      );
      cancelPendingPrompt = cancel;
      reqPromise.catch(() => {});
      const res = (await (opts?.abortSignal ? Promise.race([reqPromise, abortGracePromise]) : reqPromise)) as {
        stopReason?: string;
        output?: string;
        text?: string;
      } | null;

      if (!accText && typeof res?.text === "string") accText = res.text;
      if (!accText && typeof res?.output === "string") accText = res.output;

      return {
        sessionId,
        stopReason: String(res?.stopReason ?? (opts?.abortSignal?.aborted ? "cancelled" : "end_turn")),
        text: accText.trim(),
        thoughts: accThoughts.trim(),
        toolEvents,
        durationMs: Date.now() - startMs,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/timed out/i.test(msg)) {
        try {
          this.notify("session/cancel", { sessionId });
        } catch {
          // ignore best-effort cancel failure
        }
        throw new AcpTimeoutError(msg, {
          partialText: accText.trim(),
          toolEvents: [...toolEvents],
          timeoutMs: idleTimeoutMs,
        });
      }
      throw err;
    } finally {
      if (abortGraceTimer) clearTimeout(abortGraceTimer);
      cancelPendingPrompt?.();
      this.sessionPromptTimers.delete(sessionId);
      if (opts?.permissionHandler) this.sessionPermHandlers.delete(sessionId);
      off();
      opts?.abortSignal?.removeEventListener("abort", onAbort);
    }
  }

  private onStdoutData(chunk: string): void {
    this.readBuf += chunk;
    let nl = this.readBuf.indexOf("\n");
    while (nl !== -1) {
      const line = this.readBuf.slice(0, nl).trim();
      this.readBuf = this.readBuf.slice(nl + 1);
      nl = this.readBuf.indexOf("\n");
      if (!line) continue;
      this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return; // ignore non-JSON diagnostic lines on stdout
    }

    // Response to our request
    if (
      (typeof msg.id === "number" || typeof msg.id === "string") &&
      !("method" in msg) &&
      this.pending.has(msg.id)
    ) {
      const entry = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === "object") {
        const errMsg = String((msg.error as Record<string, unknown>).message ?? "ACP JSON-RPC error");
        entry.reject(new Error(errMsg));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Incoming notification from agent
    if (msg.method === "session/update" && msg.params && typeof msg.params === "object") {
      const params = msg.params as Record<string, unknown>;
      const sessionId = String(params.sessionId ?? "");
      const update = (params.update && typeof params.update === "object"
        ? params.update
        : {}) as Record<string, unknown>;
      const rawKind = String(update.sessionUpdate ?? "other");
      const kind: AcpUpdateKind =
        rawKind === "agent_message_chunk" ||
        rawKind === "agent_thought_chunk" ||
        rawKind === "tool_call" ||
        rawKind === "tool_call_update" ||
        rawKind === "plan"
          ? rawKind
          : "other";
      const ev: AcpSessionUpdateEvent = {
        sessionId,
        kind,
        text: extractTextFromUpdate(update),
        toolName: typeof update.title === "string" ? update.title : typeof update.toolCallId === "string" ? update.toolCallId : undefined,
        status: typeof update.status === "string" ? update.status : undefined,
        raw: update,
      };
      for (const listener of this.updateListeners) {
        try {
          listener(ev);
        } catch {
          // ignore listener errors
        }
      }
      return;
    }

    // Incoming request from agent -> client (e.g. session/request_permission)
    if (typeof msg.method === "string" && (typeof msg.id === "number" || typeof msg.id === "string")) {
      this.handleAgentRequest(msg.id, msg.method, (msg.params as Record<string, unknown>) ?? {});
    }
  }

  private handleAgentRequest(id: string | number, method: string, params: Record<string, unknown>): void {
    if (method === "session/request_permission") {
      const parsed = parseAcpPermissionParams(params);
      const handler = this.sessionPermHandlers.get(parsed.sessionId);
      if (handler) {
        const timerCtl = this.sessionPromptTimers.get(parsed.sessionId);
        timerCtl?.pause(true);
        void handler(parsed)
          .then((outcome) => {
            this.sendRaw({ jsonrpc: "2.0", id, result: { outcome } });
          })
          .catch(() => {
            this.sendRaw({ jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } });
          })
          .finally(() => {
            timerCtl?.pause(false);
          });
        return;
      }
      const policy = this.config.permissionPolicy ?? "auto-allow";
      const outcome = selectAcpPermissionOption(parsed.options, policy === "deny" ? "reject" : "allow_once");
      this.sendRaw({ jsonrpc: "2.0", id, result: { outcome } });
      return;
    }

    this.sendRaw({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not implemented by DanCoder ACP client: ${method}` },
    });
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.proc || !this.proc.stdin.writable) return;
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`, "utf8");
  }

  private notify(method: string, params: Record<string, unknown>): void {
    this.sendRaw({ jsonrpc: "2.0", method, params });
  }

  private requestWithIdleTimeout(
    method: string,
    params: Record<string, unknown>,
    idleTimeoutMs: number,
    maxWallClockMs: number,
    sessionId: string,
  ): { promise: Promise<unknown>; cancel: () => void } {
    const id = this.nextId++;
    let cancelFn = () => {};
    const promise = new Promise((resolve, reject) => {
      let paused = false;
      const fail = (msg: string) => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        clearTimeout(wallTimer);
        reject(new Error(msg));
      };
      const armIdle = () =>
        setTimeout(() => fail(`ACP request "${method}" to "${this.config.id || this.config.command}" timed out after ${idleTimeoutMs}ms idle`), idleTimeoutMs);
      const idleTimer = armIdle();
      const wallTimer = setTimeout(() => fail(`ACP request "${method}" exceeded max duration ${maxWallClockMs}ms`), maxWallClockMs);
      wallTimer.unref?.();
      const entry = {
        resolve: (v: unknown) => { clearTimeout(wallTimer); resolve(v); },
        reject: (e: Error) => { clearTimeout(wallTimer); reject(e); },
        timer: idleTimer,
      };
      cancelFn = () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        clearTimeout(wallTimer);
      };
      this.sessionPromptTimers.set(sessionId, {
        reset: () => {
          if (paused || !this.pending.has(id)) return;
          clearTimeout(entry.timer);
          entry.timer = armIdle();
        },
        pause: (p: boolean) => {
          paused = p;
          clearTimeout(entry.timer);
          if (!p && this.pending.has(id)) entry.timer = armIdle();
        },
      });
      this.pending.set(id, entry);
      this.sendRaw({ jsonrpc: "2.0", id, method, params });
    });
    return { promise, cancel: cancelFn };
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(`ACP request "${method}" to "${this.config.id || this.config.command}" timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.sendRaw({ jsonrpc: "2.0", id, method, params });
    });
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  dispose(): void {
    const proc = this.proc;
    this.proc = null;
    this.initialized = false;
    killAcpProcessTree(proc);
    this.rejectAll(new Error(`ACP client "${this.config.id}" disposed.`));
  }
}

export { AcpServer, type AcpServerTurnHandler } from "./acpServer.js";
