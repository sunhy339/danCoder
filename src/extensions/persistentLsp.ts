import fs from "node:fs";
import path from "node:path";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import type { LspServerConfig, ToolDefinition } from "../contracts/types.js";
import { resolveSafePath } from "../tools/sandbox.js";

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

export interface LspLocation {
  file: string;
  line: number; // 1-based
  column: number; // 1-based
  preview?: string;
}

export interface LspDiagnosticItem {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "info";
  message: string;
}

const DEFAULT_LSP_SERVERS: LspServerConfig[] = [
  {
    languageId: "typescript",
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    command: "typescript-language-server",
    args: ["--stdio"],
  },
  {
    languageId: "python",
    extensions: [".py"],
    command: "pyright-langserver",
    args: ["--stdio"],
  },
  {
    languageId: "go",
    extensions: [".go"],
    command: "gopls",
    args: [],
  },
  {
    languageId: "rust",
    extensions: [".rs"],
    command: "rust-analyzer",
    args: [],
  },
];

function readLinePreview(absPath: string, line1Based: number): string {
  try {
    const lines = fs.readFileSync(absPath, "utf8").split(/\r?\n/);
    return (lines[line1Based - 1] ?? "").trim().slice(0, 140);
  } catch {
    return "";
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
  private openedDocs = new Map<string, number>(); // uri -> version
  private diagnosticsByUri = new Map<string, LspDiagnosticItem[]>();
  private initialized = false;
  private failed = false;
  private startingPromise: Promise<boolean> | null = null;

  constructor(
    readonly config: LspServerConfig,
    private readonly workspaceRoot: string,
  ) {}

  isAlive(): boolean {
    return this.initialized && !this.failed && this.proc !== null && !this.proc.killed;
  }

  async ensureStarted(): Promise<boolean> {
    if (this.initialized && this.proc && !this.proc.killed) return true;
    if (this.failed) return false;
    if (this.startingPromise) return this.startingPromise;

    this.startingPromise = (async () => {
      try {
        const useCmdShim =
          process.platform === "win32" &&
          (!path.isAbsolute(this.config.command) || /\.(?:cmd|bat)$/i.test(this.config.command));
        const rawArgs = this.config.args ?? [];
        const child = spawn(
          useCmdShim ? "cmd.exe" : this.config.command,
          useCmdShim ? ["/d", "/s", "/c", this.config.command, ...rawArgs] : rawArgs,
          {
            cwd: this.workspaceRoot,
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          },
        );
        this.proc = child;

        child.stdin.on("error", () => {
          // Prevent unhandled EPIPE if LSP server closes early
        });
        child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
        child.on("error", () => {
          this.failed = true;
          this.rejectAll(new Error(`LSP server "${this.config.command}" failed to start.`));
        });
        child.on("exit", () => {
          this.initialized = false;
          this.proc = null;
          this.rejectAll(new Error(`LSP server "${this.config.command}" exited.`));
        });

        const rootUri = pathToFileURL(this.workspaceRoot).href;
        await this.request(
          "initialize",
          {
            processId: process.pid,
            rootUri,
            workspaceFolders: [{ uri: rootUri, name: path.basename(this.workspaceRoot) }],
            capabilities: {
              textDocument: {
                hover: { contentFormat: ["markdown", "plaintext"] },
                definition: {},
                references: {},
                publishDiagnostics: {},
              },
            },
          },
          5000,
        );
        this.notify("initialized", {});
        this.initialized = true;
        return true;
      } catch {
        this.failed = true;
        this.dispose();
        return false;
      } finally {
        this.startingPromise = null;
      }
    })();

    return this.startingPromise;
  }

  private onData(chunk: Buffer): void {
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
    let relFile = uri;
    try {
      relFile = path.relative(this.workspaceRoot, fileURLToPath(uri)).replace(/\\/g, "/");
    } catch {
      // keep uri
    }
    const items: LspDiagnosticItem[] = rawDiags.map((d: any) => ({
      file: relFile,
      line: (d?.range?.start?.line ?? 0) + 1,
      column: (d?.range?.start?.character ?? 0) + 1,
      severity: d?.severity === 1 ? "error" : d?.severity === 2 ? "warning" : "info",
      message: String(d?.message ?? ""),
    }));
    this.diagnosticsByUri.set(uri, items);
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

  dispose(): void {
    const proc = this.proc;
    this.proc = null;
    this.initialized = false;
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

/**
 * In-process persistent TypeScript LanguageService fallback (zero external installation needed).
 * Gives millisecond semantic definition, references, hover & diagnostics for TS/JS workspaces.
 */
export class InProcessTsLspEngine {
  private tsMod: typeof import("typescript") | null = null;
  private service: import("typescript").LanguageService | null = null;
  private fileVersions = new Map<string, number>();
  private unavailable = false;
  private initPromise: Promise<boolean> | null = null;

  constructor(private readonly workspaceRoot: string) {}

  isReady(): boolean {
    return this.service !== null && !this.unavailable;
  }

  private normalize(p: string): string {
    return path.resolve(p).replace(/\\/g, "/");
  }

  private collectWorkspaceTsFiles(): string[] {
    const out: string[] = [];
    const ignored = new Set(["node_modules", ".git", "dist", ".arch", ".dancoder", "build"]);
    const walk = (dir: string) => {
      if (out.length >= 600) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (out.length >= 600) break;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ignored.has(ent.name)) continue;
          walk(full);
        } else if (ent.isFile() && /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(ent.name)) {
          out.push(this.normalize(full));
        }
      }
    };
    walk(this.workspaceRoot);
    return out;
  }

  async ensureInitialized(): Promise<boolean> {
    if (this.service) return true;
    if (this.unavailable) return false;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const ts = await import("typescript");
        this.tsMod = ts;
        const files = this.collectWorkspaceTsFiles();
        for (const f of files) this.fileVersions.set(f, 1);

        let compilerOptions: import("typescript").CompilerOptions = {
          allowJs: true,
          checkJs: false,
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.NodeNext,
          moduleResolution: ts.ModuleResolutionKind.NodeNext,
          jsx: ts.JsxEmit.ReactJSX,
          strict: true,
          noEmit: true,
        };

        const tsconfigPath = path.join(this.workspaceRoot, "tsconfig.json");
        if (fs.existsSync(tsconfigPath)) {
          const read = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
          if (!read.error && read.config) {
            const parsed = ts.parseJsonConfigFileContent(
              read.config,
              ts.sys,
              this.workspaceRoot,
            );
            compilerOptions = parsed.options;
            for (const f of parsed.fileNames) {
              this.fileVersions.set(this.normalize(f), 1);
            }
          }
        }

        const host: import("typescript").LanguageServiceHost = {
          getScriptFileNames: () => [...this.fileVersions.keys()],
          getScriptVersion: (fileName) => String(this.fileVersions.get(this.normalize(fileName)) ?? 1),
          getScriptSnapshot: (fileName) => {
            if (!fs.existsSync(fileName)) return undefined;
            return ts.ScriptSnapshot.fromString(fs.readFileSync(fileName, "utf8"));
          },
          getCurrentDirectory: () => this.workspaceRoot,
          getCompilationSettings: () => compilerOptions,
          getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
          fileExists: ts.sys.fileExists,
          readFile: ts.sys.readFile,
          readDirectory: ts.sys.readDirectory,
          directoryExists: ts.sys.directoryExists,
          getDirectories: ts.sys.getDirectories,
        };

        this.service = ts.createLanguageService(host, ts.createDocumentRegistry());
        return true;
      } catch {
        this.unavailable = true;
        return false;
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  notifyFileChanged(absPath: string): void {
    const norm = this.normalize(absPath);
    this.fileVersions.set(norm, (this.fileVersions.get(norm) ?? 0) + 1);
  }

  private getOffset(absPath: string, line1Based: number, col1Based: number): number | null {
    if (!fs.existsSync(absPath)) return null;
    const content = fs.readFileSync(absPath, "utf8");
    const lines = content.split("\n");
    const targetLine = Math.max(0, Math.min(lines.length - 1, line1Based - 1));
    let offset = 0;
    for (let i = 0; i < targetLine; i++) {
      offset += lines[i].length + 1;
    }
    const lineTextLen = lines[targetLine].replace(/\r$/, "").length;
    return offset + Math.max(0, Math.min(lineTextLen, col1Based - 1));
  }

  private offsetToLineCol(fileName: string, pos: number): { line: number; column: number } {
    const program = this.service?.getProgram();
    const sf = program?.getSourceFile(fileName);
    if (sf) {
      const lc = sf.getLineAndCharacterOfPosition(pos);
      return { line: lc.line + 1, column: lc.character + 1 };
    }
    return { line: 1, column: 1 };
  }

  async definition(absPath: string, line1Based: number, col1Based: number): Promise<LspLocation[]> {
    if (!(await this.ensureInitialized()) || !this.service) return [];
    const norm = this.normalize(absPath);
    this.notifyFileChanged(norm);
    const offset = this.getOffset(absPath, line1Based, col1Based);
    if (offset === null) return [];
    const defs = this.service.getDefinitionAtPosition(norm, offset) ?? [];
    return defs.map((d) => {
      const lc = this.offsetToLineCol(d.fileName, d.textSpan.start);
      const rel = path.relative(this.workspaceRoot, d.fileName).replace(/\\/g, "/");
      return { file: rel, line: lc.line, column: lc.column, preview: readLinePreview(d.fileName, lc.line) };
    });
  }

  async references(absPath: string, line1Based: number, col1Based: number): Promise<LspLocation[]> {
    if (!(await this.ensureInitialized()) || !this.service) return [];
    const norm = this.normalize(absPath);
    this.notifyFileChanged(norm);
    const offset = this.getOffset(absPath, line1Based, col1Based);
    if (offset === null) return [];
    const refs = this.service.getReferencesAtPosition(norm, offset) ?? [];
    return refs.map((r) => {
      const lc = this.offsetToLineCol(r.fileName, r.textSpan.start);
      const rel = path.relative(this.workspaceRoot, r.fileName).replace(/\\/g, "/");
      return { file: rel, line: lc.line, column: lc.column, preview: readLinePreview(r.fileName, lc.line) };
    });
  }

  async hover(absPath: string, line1Based: number, col1Based: number): Promise<string | null> {
    if (!(await this.ensureInitialized()) || !this.service || !this.tsMod) return null;
    const norm = this.normalize(absPath);
    this.notifyFileChanged(norm);
    const offset = this.getOffset(absPath, line1Based, col1Based);
    if (offset === null) return null;
    const info = this.service.getQuickInfoAtPosition(norm, offset);
    if (!info) return null;
    const display = this.tsMod.displayPartsToString(info.displayParts);
    const docs = this.tsMod.displayPartsToString(info.documentation);
    return docs ? `${display}\n${docs}` : display;
  }

  async diagnostics(absPath: string): Promise<LspDiagnosticItem[]> {
    if (!(await this.ensureInitialized()) || !this.service || !this.tsMod) return [];
    const norm = this.normalize(absPath);
    this.notifyFileChanged(norm);
    const all = [
      ...this.service.getSyntacticDiagnostics(norm),
      ...this.service.getSemanticDiagnostics(norm),
    ];
    const rel = path.relative(this.workspaceRoot, absPath).replace(/\\/g, "/");
    return all.slice(0, 15).map((d) => {
      const lc =
        d.file && typeof d.start === "number"
          ? d.file.getLineAndCharacterOfPosition(d.start)
          : { line: 0, character: 0 };
      return {
        file: rel,
        line: lc.line + 1,
        column: lc.character + 1,
        severity: d.category === this.tsMod!.DiagnosticCategory.Error ? "error" : "warning",
        message: this.tsMod!.flattenDiagnosticMessageText(d.messageText, " "),
      };
    });
  }

  dispose(): void {
    this.service?.dispose();
    this.service = null;
    this.fileVersions.clear();
  }
}

/**
 * Node: persistent_lsp_client
 * Hybrid Dual-Engine Persistent LSP Manager:
 *   1. Tries configured/standard external LSP 2.0 servers over stdio.
 *   2. Automatically falls back to in-process TypeScript LanguageService for TS/JS files.
 */
export class PersistentLspManager {
  private readonly configs: LspServerConfig[];
  private readonly clients = new Map<string, StdioLspClient>();
  private readonly tsEngine: InProcessTsLspEngine;

  constructor(
    private readonly workspaceRoot: string,
    customServers: LspServerConfig[] = [],
  ) {
    // Custom servers override defaults for the same languageId
    const map = new Map<string, LspServerConfig>();
    for (const def of DEFAULT_LSP_SERVERS) map.set(def.languageId, def);
    for (const custom of customServers) map.set(custom.languageId, custom);
    this.configs = [...map.values()];
    this.tsEngine = new InProcessTsLspEngine(workspaceRoot);
  }

  private findConfigForFile(absPath: string): LspServerConfig | undefined {
    const ext = path.extname(absPath).toLowerCase();
    return this.configs.find((c) => c.extensions.includes(ext));
  }

  private isTsJsFile(absPath: string): boolean {
    return /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(absPath);
  }

  private async getClientForFile(absPath: string): Promise<StdioLspClient | null> {
    const cfg = this.findConfigForFile(absPath);
    if (!cfg) return null;
    let client = this.clients.get(cfg.languageId);
    if (!client) {
      client = new StdioLspClient(cfg, this.workspaceRoot);
      this.clients.set(cfg.languageId, client);
    }
    const ok = await client.ensureStarted();
    return ok ? client : null;
  }

  async definition(relPath: string, line: number, column: number): Promise<{ engine: string; locations: LspLocation[] }> {
    const abs = resolveSafePath(this.workspaceRoot, relPath);
    const client = await this.getClientForFile(abs);
    if (client) {
      return { engine: `lsp:${client.config.languageId}`, locations: await client.definition(abs, line, column) };
    }
    if (this.isTsJsFile(abs)) {
      return { engine: "ts-language-service", locations: await this.tsEngine.definition(abs, line, column) };
    }
    return { engine: "none", locations: [] };
  }

  async references(relPath: string, line: number, column: number): Promise<{ engine: string; locations: LspLocation[] }> {
    const abs = resolveSafePath(this.workspaceRoot, relPath);
    const client = await this.getClientForFile(abs);
    if (client) {
      return { engine: `lsp:${client.config.languageId}`, locations: await client.references(abs, line, column) };
    }
    if (this.isTsJsFile(abs)) {
      return { engine: "ts-language-service", locations: await this.tsEngine.references(abs, line, column) };
    }
    return { engine: "none", locations: [] };
  }

  async hover(relPath: string, line: number, column: number): Promise<{ engine: string; info: string | null }> {
    const abs = resolveSafePath(this.workspaceRoot, relPath);
    const client = await this.getClientForFile(abs);
    if (client) {
      return { engine: `lsp:${client.config.languageId}`, info: await client.hover(abs, line, column) };
    }
    if (this.isTsJsFile(abs)) {
      return { engine: "ts-language-service", info: await this.tsEngine.hover(abs, line, column) };
    }
    return { engine: "none", info: null };
  }

  async diagnoseFile(relPath: string): Promise<string[]> {
    try {
      const abs = resolveSafePath(this.workspaceRoot, relPath);
      if (!fs.existsSync(abs)) return [];
      const client = await this.getClientForFile(abs);
      if (client) {
        client.syncDocument(abs);
        await new Promise((r) => setTimeout(r, 150));
        const diags = client.getDiagnostics(abs);
        return diags
          .filter((d) => d.severity === "error")
          .slice(0, 8)
          .map((d) => `[LSP:${client.config.languageId}] ${d.file}:${d.line}:${d.column} ${d.message}`);
      }
      if (this.isTsJsFile(abs)) {
        const diags = await this.tsEngine.diagnostics(abs);
        return diags
          .filter((d) => d.severity === "error")
          .slice(0, 8)
          .map((d) => `[LSP:TS] ${d.file}:${d.line}:${d.column} ${d.message}`);
      }
    } catch {
      // Never propagate LSP diagnostic errors to the main agent loop
    }
    return [];
  }

  getStatusSummary(): string {
    const activeExternal = [...this.clients.values()]
      .filter((c) => c.isAlive())
      .map((c) => `${c.config.languageId} (${c.config.command})`);
    const lines = [
      "Persistent LSP Status:",
      `  Active External LSPs : ${activeExternal.length > 0 ? activeExternal.join(", ") : "(none started yet — lazy start on demand)"}`,
      `  In-Process TS Engine : ${this.tsEngine.isReady() ? "warm & ready" : "standby (auto-activates for TS/JS if external LSP unavailable)"}`,
      `  Configured Languages : ${this.configs.map((c) => `${c.languageId} -> ${c.command}`).join(" | ")}`,
    ];
    return lines.join("\n");
  }

  createTools(): ToolDefinition<any>[] {
    const posSchema = z.object({
      path: z.string().min(1),
      line: z.number().int().positive(),
      column: z.number().int().positive(),
    });
    const posJsonSchema = {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path" },
        line: { type: "integer", description: "1-based line number" },
        column: { type: "integer", description: "1-based column number" },
      },
      required: ["path", "line", "column"],
    };

    const defTool: ToolDefinition<{ path: string; line: number; column: number }> = {
      name: "lsp_definition",
      description: "Jump to exact semantic definition(s) of a symbol at file:line:column via Persistent LSP or TS LanguageService.",
      readOnly: true,
      riskLevel: "safe",
      schema: posSchema,
      jsonSchema: posJsonSchema,
      execute: async (args) => {
        const res = await this.definition(args.path, args.line, args.column);
        if (res.locations.length === 0) {
          return { output: `[${res.engine}] No definition found at ${args.path}:${args.line}:${args.column}.` };
        }
        const lines = res.locations.map((l) => `  ${l.file}:${l.line}:${l.column}${l.preview ? `  ${l.preview}` : ""}`);
        return { output: `[${res.engine}] Definitions (${res.locations.length}):\n${lines.join("\n")}` };
      },
    };

    const refTool: ToolDefinition<{ path: string; line: number; column: number }> = {
      name: "lsp_references",
      description: "Find all exact cross-file semantic references to a symbol at file:line:column via Persistent LSP or TS LanguageService.",
      readOnly: true,
      riskLevel: "safe",
      schema: posSchema,
      jsonSchema: posJsonSchema,
      execute: async (args) => {
        const res = await this.references(args.path, args.line, args.column);
        if (res.locations.length === 0) {
          return { output: `[${res.engine}] No references found at ${args.path}:${args.line}:${args.column}.` };
        }
        const lines = res.locations
          .slice(0, 30)
          .map((l) => `  ${l.file}:${l.line}:${l.column}${l.preview ? `  ${l.preview}` : ""}`);
        return { output: `[${res.engine}] References (${res.locations.length}):\n${lines.join("\n")}` };
      },
    };

    const hoverTool: ToolDefinition<{ path: string; line: number; column: number }> = {
      name: "lsp_hover",
      description: "Get exact type signature and documentation (hover info) for a symbol at file:line:column via Persistent LSP or TS LanguageService.",
      readOnly: true,
      riskLevel: "safe",
      schema: posSchema,
      jsonSchema: posJsonSchema,
      execute: async (args) => {
        const res = await this.hover(args.path, args.line, args.column);
        return {
          output: res.info
            ? `[${res.engine}] Hover ${args.path}:${args.line}:${args.column}:\n${res.info}`
            : `[${res.engine}] No hover info at ${args.path}:${args.line}:${args.column}.`,
        };
      },
    };

    return [defTool, refTool, hoverTool];
  }

  dispose(): void {
    for (const client of this.clients.values()) {
      client.dispose();
    }
    this.clients.clear();
    this.tsEngine.dispose();
  }
}
