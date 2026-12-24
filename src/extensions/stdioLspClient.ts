import fs from "node:fs";
import path from "node:path";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { LspServerConfig } from "../contracts/types.js";
import { attachBoundedStderr, buildSafeSpawnSpec } from "./winSpawnHelper.js";
import { getLspInitTimeoutMs, LspRestartPolicy, resolveLspServerLaunch } from "./lspDiscovery.js";
import {
  LSP_SYMBOL_KIND_MAP,
  type LspDiagnosticItem,
  type LspFileEdits,
  type LspLocation,
  type LspSymbolItem,
  type LspTextEdit,
} from "./lspTypes.js";

export function readLinePreview(absPath: string, line1Based: number): string {
  try {
    const lines = fs.readFileSync(absPath, "utf8").split(/\r?\n/);
    return (lines[line1Based - 1] ?? "").trim().slice(0, 140);
  } catch {
    return "";
  }
}

function killLspProcessTree(proc: ChildProcessWithoutNullStreams | null): void {
  if (!proc) return;
  const pid = proc.pid;
  if (pid && process.platform === "win32") {
    try {
      const killer = execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {
        // best-effort process tree cleanup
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

/**
 * Standard LSP 2.0 JSON-RPC Client over stdio using Content-Length framing.
 */
export class StdioLspClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  private readBuf = Buffer.alloc(0);
  private openedDocs = new Map<string, number>();
  private diagnosticsByUri = new Map<string, LspDiagnosticItem[]>();
  private diagWaiters = new Map<string, Array<(items: LspDiagnosticItem[]) => void>>();
  private initialized = false;
  private restartPolicy = new LspRestartPolicy(3, 10_000);
  private startingPromise: Promise<boolean> | null = null;

  constructor(
    readonly config: LspServerConfig,
    private readonly workspaceRoot: string,
  ) {}

  isAlive(): boolean {
    return this.initialized && this.proc !== null && !this.proc.killed;
  }

  async ensureStarted(): Promise<boolean> {
    if (this.initialized && this.proc && !this.proc.killed) return true;
    if (!this.restartPolicy.canAttempt()) return false;
    if (this.startingPromise) return this.startingPromise;

    this.startingPromise = (async () => {
      try {
        const launch = resolveLspServerLaunch(this.config, this.workspaceRoot);
        if (!launch.available) { this.restartPolicy.recordFailure(); return false; }
        const spec = buildSafeSpawnSpec(launch.command, launch.args);
        const child = spawn(spec.file, spec.args, { cwd: this.workspaceRoot, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: spec.windowsVerbatimArguments });
        this.proc = child;
        attachBoundedStderr(child.stderr, 4096);
        child.stdin.on("error", () => {});
        child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
        child.on("error", () => {
          this.restartPolicy.recordFailure();
          this.rejectAll(new Error(`LSP server "${launch.command}" failed to start.`));
        });
        child.on("exit", () => {
          if (this.proc === child) { this.initialized = false; this.proc = null; }
          this.openedDocs.clear();
          this.flushDiagWaiters();
          this.rejectAll(new Error(`LSP server "${launch.command}" exited.`));
        });
        const rootUri = pathToFileURL(this.workspaceRoot).href;
        await this.request("initialize", {
          processId: process.pid, rootUri, workspaceFolders: [{ uri: rootUri, name: path.basename(this.workspaceRoot) }],
          capabilities: {
            textDocument: { hover: { contentFormat: ["markdown", "plaintext"] }, definition: {}, references: {}, rename: { prepareSupport: false }, documentSymbol: { hierarchicalDocumentSymbolSupport: true }, publishDiagnostics: {} },
            workspace: { symbol: {} },
          },
        }, getLspInitTimeoutMs(this.config.languageId));
        this.notify("initialized", {});
        this.initialized = true;
        this.restartPolicy.recordSuccess();
        return true;
      } catch {
        this.restartPolicy.recordFailure();
        this.dispose();
        return false;
      } finally {
        this.startingPromise = null;
      }
    })();

    return this.startingPromise;
  }

  private onData(chunk: Buffer): void {
    const MAX_LSP_BUF_BYTES = 16 * 1024 * 1024;
    if (this.readBuf.length + chunk.length > MAX_LSP_BUF_BYTES) {
      this.readBuf = Buffer.alloc(0);
      return;
    }
    this.readBuf = Buffer.concat([this.readBuf, chunk]);
    while (true) {
      const headerEnd = this.readBuf.indexOf("\r\n\r\n");
      if (headerEnd === -1) break;
      const headerStr = this.readBuf.subarray(0, headerEnd).toString("ascii");
      const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!match) {
        this.readBuf = this.readBuf.subarray(headerEnd + 4);
        continue;
      }
      const contentLen = Number(match[1]);
      if (!Number.isFinite(contentLen) || contentLen < 0 || contentLen > MAX_LSP_BUF_BYTES) {
        this.readBuf = Buffer.alloc(0);
        break;
      }
      const msgStart = headerEnd + 4;
      if (this.readBuf.length < msgStart + contentLen) break;

      const bodyStr = this.readBuf.subarray(msgStart, msgStart + contentLen).toString("utf8");
      this.readBuf = this.readBuf.subarray(msgStart + contentLen);

      try {
        const msg = JSON.parse(bodyStr) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: { message?: string };
        };
        if (typeof msg.id === "number" && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(msg.error.message ?? "LSP JSON-RPC error"));
          } else {
            entry.resolve(msg.result);
          }
        } else if (msg.method === "textDocument/publishDiagnostics" && msg.params) {
          this.handlePublishDiagnostics(msg.params);
        }
      } catch {
        // Ignore malformed frame
      }
    }
  }

  private handlePublishDiagnostics(params: Record<string, unknown>): void {
    const uri = typeof params.uri === "string" ? params.uri : "";
    if (!uri) return;
    const rawDiags = Array.isArray(params.diagnostics) ? params.diagnostics : [];
    let absFile = "";
    let relFile = uri;
    try {
      absFile = fileURLToPath(uri);
      relFile = path.relative(this.workspaceRoot, absFile).replace(/\\/g, "/");
    } catch {
      // keep uri
    }
    const items: LspDiagnosticItem[] = rawDiags.map((d: any) => {
      const line = (d?.range?.start?.line ?? 0) + 1;
      const code = d?.code !== undefined && d?.code !== null ? String(d.code) : undefined;
      return {
        file: relFile,
        line,
        column: (d?.range?.start?.character ?? 0) + 1,
        severity: d?.severity === 1 ? "error" : d?.severity === 2 ? "warning" : "info",
        message: String(d?.message ?? ""),
        code,
        preview: absFile ? readLinePreview(absFile, line) : undefined,
      };
    });
    this.diagnosticsByUri.set(uri, items);
    const waiters = this.diagWaiters.get(uri);
    if (waiters && waiters.length > 0) {
      this.diagWaiters.delete(uri);
      for (const resolve of waiters) {
        resolve(items);
      }
    }
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.proc || !this.proc.stdin.writable) return;
    const json = JSON.stringify(payload);
    const bytes = Buffer.byteLength(json, "utf8");
    this.proc.stdin.write(`Content-Length: ${bytes}\r\n\r\n${json}`, "utf8");
  }

  private notify(method: string, params: Record<string, unknown>): void {
    this.sendRaw({ jsonrpc: "2.0", method, params });
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs = 8000): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request "${method}" timed out after ${timeoutMs}ms`));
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

  syncDocument(absPath: string): string {
    const uri = pathToFileURL(absPath).href;
    const text = fs.existsSync(absPath) ? fs.readFileSync(absPath, "utf8") : "";
    const curVer = this.openedDocs.get(uri);
    if (curVer === undefined) {
      this.openedDocs.set(uri, 1);
      this.notify("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: this.config.languageId,
          version: 1,
          text,
        },
      });
    } else {
      const nextVer = curVer + 1;
      this.openedDocs.set(uri, nextVer);
      this.notify("textDocument/didChange", {
        textDocument: { uri, version: nextVer },
        contentChanges: [{ text }],
      });
    }
    return uri;
  }

  async definition(absPath: string, line1Based: number, col1Based: number): Promise<LspLocation[]> {
    const uri = this.syncDocument(absPath);
    const res = await this.request("textDocument/definition", {
      textDocument: { uri },
      position: { line: Math.max(0, line1Based - 1), character: Math.max(0, col1Based - 1) },
    });
    return this.parseLocations(res);
  }

  async references(absPath: string, line1Based: number, col1Based: number): Promise<LspLocation[]> {
    const uri = this.syncDocument(absPath);
    const res = await this.request("textDocument/references", {
      textDocument: { uri },
      position: { line: Math.max(0, line1Based - 1), character: Math.max(0, col1Based - 1) },
      context: { includeDeclaration: true },
    });
    return this.parseLocations(res);
  }

  async hover(absPath: string, line1Based: number, col1Based: number): Promise<string | null> {
    const uri = this.syncDocument(absPath);
    const res = (await this.request("textDocument/hover", {
      textDocument: { uri },
      position: { line: Math.max(0, line1Based - 1), character: Math.max(0, col1Based - 1) },
    })) as { contents?: unknown } | null;
    if (!res || !res.contents) return null;
    if (typeof res.contents === "string") return res.contents;
    if (typeof res.contents === "object" && res.contents !== null && "value" in res.contents) {
      return String((res.contents as { value: unknown }).value);
    }
    if (Array.isArray(res.contents)) {
      return res.contents
        .map((c) => (typeof c === "string" ? c : String((c as { value?: unknown })?.value ?? "")))
        .filter(Boolean)
        .join("\n");
    }
    return null;
  }

  getDiagnostics(absPath: string): LspDiagnosticItem[] {
    const uri = pathToFileURL(absPath).href;
    return this.diagnosticsByUri.get(uri) ?? [];
  }

  async waitForDiagnostics(absPath: string, timeoutMs = 600): Promise<LspDiagnosticItem[]> {
    const uri = pathToFileURL(absPath).href;
    return new Promise<LspDiagnosticItem[]>((resolve) => {
      let settled = false;
      const done = (items: LspDiagnosticItem[]) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(items);
      };
      const timer = setTimeout(() => {
        const list = this.diagWaiters.get(uri);
        if (list) {
          const next = list.filter((fn) => fn !== done);
          if (next.length > 0) this.diagWaiters.set(uri, next);
          else this.diagWaiters.delete(uri);
        }
        done(this.diagnosticsByUri.get(uri) ?? []);
      }, timeoutMs);

      const list = this.diagWaiters.get(uri) ?? [];
      list.push(done);
      this.diagWaiters.set(uri, list);
      this.syncDocument(absPath);
    });
  }

  async rename(
    absPath: string,
    line1Based: number,
    col1Based: number,
    newName: string,
  ): Promise<LspFileEdits[]> {
    const uri = this.syncDocument(absPath);
    const res = (await this.request("textDocument/rename", {
      textDocument: { uri },
      position: { line: Math.max(0, line1Based - 1), character: Math.max(0, col1Based - 1) },
      newName,
    })) as {
      changes?: Record<string, Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>>;
      documentChanges?: Array<{
        textDocument?: { uri: string };
        edits?: Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>;
      }>;
    } | null;

    if (!res) return [];
    const byUri = new Map<string, LspTextEdit[]>();
    const addRawEdits = (
      targetUri: string,
      edits: Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>,
    ) => {
      const list = byUri.get(targetUri) ?? [];
      for (const e of edits) {
        if (!e?.range?.start || !e?.range?.end) continue;
        list.push({
          startLine: Number(e.range.start.line ?? 0) + 1,
          startCol: Number(e.range.start.character ?? 0) + 1,
          endLine: Number(e.range.end.line ?? 0) + 1,
          endCol: Number(e.range.end.character ?? 0) + 1,
          newText: String(e.newText ?? ""),
        });
      }
      byUri.set(targetUri, list);
    };

    if (res.changes && typeof res.changes === "object") {
      for (const [u, edits] of Object.entries(res.changes)) {
        if (Array.isArray(edits)) addRawEdits(u, edits);
      }
    }
    if (Array.isArray(res.documentChanges)) {
      for (const dc of res.documentChanges) {
        if (dc?.textDocument?.uri && Array.isArray(dc.edits)) {
          addRawEdits(dc.textDocument.uri, dc.edits);
        }
      }
    }

    const out: LspFileEdits[] = [];
    for (const [u, edits] of byUri.entries()) {
      if (edits.length === 0) continue;
      let targetAbs = u;
      let rel = u;
      try {
        targetAbs = fileURLToPath(u);
        rel = path.relative(this.workspaceRoot, targetAbs).replace(/\\/g, "/");
      } catch {
        continue;
      }
      out.push({ file: rel, absPath: targetAbs, edits });
    }
    return out;
  }

  async documentSymbols(absPath: string): Promise<LspSymbolItem[]> {
    const uri = this.syncDocument(absPath);
    const res = await this.request("textDocument/documentSymbol", {
      textDocument: { uri },
    });
    if (!Array.isArray(res)) return [];
    const rel = path.relative(this.workspaceRoot, absPath).replace(/\\/g, "/");
    const out: LspSymbolItem[] = [];

    const walk = (items: any[], container?: string) => {
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const name = String(item.name ?? "").trim();
        if (!name) continue;
        const kind = LSP_SYMBOL_KIND_MAP[Number(item.kind)] ?? String(item.kind ?? "symbol");
        const range = item.selectionRange ?? item.range ?? item.location?.range;
        const line = range?.start ? Number(range.start.line ?? 0) + 1 : 1;
        const endLine = item.range?.end ? Number(item.range.end.line ?? 0) + 1 : undefined;
        out.push({
          name,
          kind,
          file: rel,
          line,
          endLine,
          containerName: container ?? (typeof item.containerName === "string" ? item.containerName : undefined),
        });
        if (Array.isArray(item.children) && item.children.length > 0) {
          walk(item.children, name);
        }
      }
    };
    walk(res);
    return out;
  }

  async workspaceSymbols(query: string): Promise<LspSymbolItem[]> {
    const res = await this.request("workspace/symbol", { query });
    if (!Array.isArray(res)) return [];
    const out: LspSymbolItem[] = [];
    for (const item of res.slice(0, 60)) {
      if (!item || typeof item !== "object") continue;
      const name = String((item as any).name ?? "").trim();
      const loc = (item as any).location;
      if (!name || !loc?.uri) continue;
      let rel = String(loc.uri);
      try {
        rel = path.relative(this.workspaceRoot, fileURLToPath(loc.uri)).replace(/\\/g, "/");
      } catch {
        // keep uri
      }
      out.push({
        name,
        kind: LSP_SYMBOL_KIND_MAP[Number((item as any).kind)] ?? String((item as any).kind ?? "symbol"),
        file: rel,
        line: Number(loc.range?.start?.line ?? 0) + 1,
        containerName: typeof (item as any).containerName === "string" ? (item as any).containerName : undefined,
      });
    }
    return out;
  }

  private parseLocations(res: unknown): LspLocation[] {
    if (!res) return [];
    const arr = Array.isArray(res) ? res : [res];
    const out: LspLocation[] = [];
    for (const item of arr) {
      const uri = (item as any)?.uri ?? (item as any)?.targetUri;
      const range = (item as any)?.range ?? (item as any)?.targetSelectionRange ?? (item as any)?.targetRange;
      if (typeof uri !== "string" || !range?.start) continue;
      let abs = uri;
      let rel = uri;
      try {
        abs = fileURLToPath(uri);
        rel = path.relative(this.workspaceRoot, abs).replace(/\\/g, "/");
      } catch {
        // ignore
      }
      const line = Number(range.start.line ?? 0) + 1;
      const column = Number(range.start.character ?? 0) + 1;
      out.push({ file: rel, line, column, preview: readLinePreview(abs, line) });
    }
    return out;
  }

  private flushDiagWaiters(): void {
    for (const [uri, waiters] of this.diagWaiters) {
      const cached = this.diagnosticsByUri.get(uri) ?? [];
      for (const resolve of waiters) resolve(cached);
    }
    this.diagWaiters.clear();
  }

  dispose(): void {
    const proc = this.proc;
    this.proc = null;
    this.initialized = false;
    this.openedDocs.clear();
    this.readBuf = Buffer.alloc(0);
    this.flushDiagWaiters();
    if (proc) {
      try {
        if (proc.stdin.writable) {
          const json = JSON.stringify({ jsonrpc: "2.0", method: "exit", params: {} });
          proc.stdin.write(`Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`, "utf8");
        }
      } catch {
        // ignore
      }
      killLspProcessTree(proc);
    }
    this.rejectAll(new Error("LSP client disposed."));
  }
}
