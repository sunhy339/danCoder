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
  code?: string;
  preview?: string;
}

export interface LspTextEdit {
  startLine: number; // 1-based
  startCol: number; // 1-based
  endLine: number; // 1-based
  endCol: number; // 1-based
  newText: string;
}

export interface LspFileEdits {
  file: string; // workspace-relative
  absPath: string;
  edits: LspTextEdit[];
}

export interface LspRenameResult {
  engine: string;
  applied: boolean;
  dryRun: boolean;
  totalEdits: number;
  files: Array<{ file: string; editCount: number; previewLines: string[] }>;
  error?: string;
}

export interface LspSymbolItem {
  name: string;
  kind: string;
  file: string;
  line: number; // 1-based
  endLine?: number; // 1-based
  containerName?: string;
}

const LSP_SYMBOL_KIND_MAP: Record<number, string> = {
  1: "file",
  2: "module",
  3: "namespace",
  4: "package",
  5: "class",
  6: "method",
  7: "property",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  15: "string",
  16: "number",
  17: "boolean",
  18: "array",
  19: "object",
  20: "key",
  21: "null",
  22: "enumMember",
  23: "struct",
  24: "event",
  25: "operator",
  26: "typeParameter",
};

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
  {
    languageId: "cpp",
    extensions: [".c", ".h", ".cpp", ".hpp", ".cc", ".cxx"],
    command: "clangd",
    args: [],
  },
  {
    languageId: "java",
    extensions: [".java"],
    command: "jdtls",
    args: [],
  },
  {
    languageId: "csharp",
    extensions: [".cs"],
    command: "csharp-ls",
    args: [],
  },
  {
    languageId: "lua",
    extensions: [".lua"],
    command: "lua-language-server",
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
  private diagWaiters = new Map<string, Array<(items: LspDiagnosticItem[]) => void>>();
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
                rename: { prepareSupport: false },
                documentSymbol: { hierarchicalDocumentSymbolSupport: true },
                publishDiagnostics: {},
              },
              workspace: {
                symbol: {},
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

  /**
   * Syncs the document and awaits the next `textDocument/publishDiagnostics` push for that URI
   * (event-driven, resolving immediately on arrival instead of a fixed sleep).
   */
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
    return all.slice(0, 30).map((d) => {
      const lc =
        d.file && typeof d.start === "number"
          ? d.file.getLineAndCharacterOfPosition(d.start)
          : { line: 0, character: 0 };
      const line = lc.line + 1;
      return {
        file: rel,
        line,
        column: lc.character + 1,
        severity: d.category === this.tsMod!.DiagnosticCategory.Error ? "error" : "warning",
        message: this.tsMod!.flattenDiagnosticMessageText(d.messageText, " "),
        code: typeof d.code === "number" ? `TS${d.code}` : undefined,
        preview: readLinePreview(absPath, line),
      };
    });
  }

  async rename(
    absPath: string,
    line1Based: number,
    col1Based: number,
    newName: string,
  ): Promise<{ edits: LspFileEdits[]; error?: string }> {
    if (!(await this.ensureInitialized()) || !this.service) {
      return { edits: [], error: "TypeScript LanguageService is unavailable." };
    }
    const norm = this.normalize(absPath);
    this.notifyFileChanged(norm);
    const offset = this.getOffset(absPath, line1Based, col1Based);
    if (offset === null) {
      return { edits: [], error: `File or position not found: ${absPath}:${line1Based}:${col1Based}` };
    }
    const info = this.service.getRenameInfo(norm, offset);
    if (!info.canRename) {
      return { edits: [], error: info.localizedErrorMessage || "Symbol at position cannot be renamed." };
    }
    const locations = this.service.findRenameLocations(norm, offset, false, false) ?? [];
    const byFile = new Map<string, LspTextEdit[]>();
    for (const loc of locations) {
      const startLc = this.offsetToLineCol(loc.fileName, loc.textSpan.start);
      const endLc = this.offsetToLineCol(loc.fileName, loc.textSpan.start + loc.textSpan.length);
      const absTarget = path.resolve(loc.fileName);
      const list = byFile.get(absTarget) ?? [];
      list.push({
        startLine: startLc.line,
        startCol: startLc.column,
        endLine: endLc.line,
        endCol: endLc.column,
        newText: newName,
      });
      byFile.set(absTarget, list);
    }
    const out: LspFileEdits[] = [];
    for (const [targetAbs, edits] of byFile.entries()) {
      const rel = path.relative(this.workspaceRoot, targetAbs).replace(/\\/g, "/");
      out.push({ file: rel, absPath: targetAbs, edits });
    }
    return { edits: out };
  }

  async documentSymbols(absPath: string): Promise<LspSymbolItem[]> {
    if (!(await this.ensureInitialized()) || !this.service) return [];
    const norm = this.normalize(absPath);
    this.notifyFileChanged(norm);
    const tree = this.service.getNavigationTree(norm);
    if (!tree) return [];
    const rel = path.relative(this.workspaceRoot, absPath).replace(/\\/g, "/");
    const out: LspSymbolItem[] = [];

    const walk = (node: import("typescript").NavigationTree, container?: string, isRoot = false) => {
      const name = node.text;
      if (!isRoot && name && name !== "<global>" && name !== "<function>") {
        const span = node.nameSpan ?? node.spans[0];
        const fullSpan = node.spans[0] ?? span;
        const startLc = span ? this.offsetToLineCol(norm, span.start) : { line: 1, column: 1 };
        const endLc = fullSpan ? this.offsetToLineCol(norm, fullSpan.start + fullSpan.length) : undefined;
        out.push({
          name,
          kind: node.kind,
          file: rel,
          line: startLc.line,
          endLine: endLc?.line,
          containerName: container,
        });
      }
      const nextContainer = !isRoot && name && name !== "<global>" ? name : container;
      for (const child of node.childItems ?? []) {
        walk(child, nextContainer, false);
      }
    };
    walk(tree, undefined, true);
    return out;
  }

  async workspaceSymbols(query: string): Promise<LspSymbolItem[]> {
    if (!(await this.ensureInitialized()) || !this.service) return [];
    const items = this.service.getNavigateToItems(query, 50) ?? [];
    const out: LspSymbolItem[] = [];
    for (const item of items) {
      const absTarget = path.resolve(item.fileName);
      const rel = path.relative(this.workspaceRoot, absTarget).replace(/\\/g, "/");
      if (rel.startsWith("..") || rel.includes("node_modules/")) continue;
      const lc = this.offsetToLineCol(item.fileName, item.textSpan.start);
      out.push({
        name: item.name,
        kind: item.kind,
        file: rel,
        line: lc.line,
        containerName: item.containerName || undefined,
      });
    }
    return out;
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
    const res = await this.diagnoseFiles([relPath], false);
    const tag =
      res.engine === "ts-language-service"
        ? "LSP:TS"
        : res.engine.startsWith("lsp:")
          ? `LSP:${res.engine.slice(4)}`
          : res.engine;
    return res.diagnostics
      .slice(0, 8)
      .map((d) => `[${tag}] ${d.file}:${d.line}:${d.column}${d.code ? ` [${d.code}]` : ""} ${d.message}`);
  }

  async diagnoseFiles(
    relPaths: string[],
    includeWarnings = false,
  ): Promise<{ engine: string; diagnostics: LspDiagnosticItem[] }> {
    const all: LspDiagnosticItem[] = [];
    const engines = new Set<string>();

    for (const relPath of relPaths.slice(0, 20)) {
      try {
        const abs = resolveSafePath(this.workspaceRoot, relPath);
        if (!fs.existsSync(abs)) continue;
        const client = await this.getClientForFile(abs);
        if (client) {
          engines.add(`lsp:${client.config.languageId}`);
          const diags = await client.waitForDiagnostics(abs, 600);
          for (const d of diags) {
            if (d.severity === "error" || (includeWarnings && d.severity === "warning")) {
              all.push(d);
            }
          }
          continue;
        }
        if (this.isTsJsFile(abs)) {
          engines.add("ts-language-service");
          const diags = await this.tsEngine.diagnostics(abs);
          for (const d of diags) {
            if (d.severity === "error" || (includeWarnings && d.severity === "warning")) {
              all.push(d);
            }
          }
        }
      } catch {
        // Never propagate LSP diagnostic errors
      }
    }

    return {
      engine: engines.size > 0 ? [...engines].join(",") : "none",
      diagnostics: all.slice(0, 50),
    };
  }

  private computeLineStartOffsets(content: string): number[] {
    const starts = [0];
    for (let i = 0; i < content.length; i++) {
      if (content.charCodeAt(i) === 10) {
        starts.push(i + 1);
      }
    }
    return starts;
  }

  private lineColToOffset(starts: number[], contentLen: number, line1Based: number, col1Based: number): number {
    const lineIdx = Math.max(0, Math.min(starts.length - 1, line1Based - 1));
    const lineStart = starts[lineIdx];
    const nextLineStart = lineIdx + 1 < starts.length ? starts[lineIdx + 1] : contentLen;
    return Math.max(lineStart, Math.min(nextLineStart, lineStart + Math.max(0, col1Based - 1)));
  }

  /**
   * Validates all workspace edits in-memory first (workspace boundary + no node_modules/.git +
   * non-overlapping spans), then writes atomically unless `dryRun` is true.
   */
  private applyWorkspaceEdits(
    fileEdits: LspFileEdits[],
    engine: string,
    dryRun: boolean,
  ): LspRenameResult {
    if (fileEdits.length === 0) {
      return { engine, applied: false, dryRun, totalEdits: 0, files: [], error: "No rename edits returned." };
    }

    const prepared: Array<{
      absPath: string;
      relFile: string;
      nextContent: string;
      editCount: number;
      previewLines: string[];
    }> = [];
    let totalEdits = 0;

    for (const fe of fileEdits) {
      let safeAbs: string;
      try {
        safeAbs = resolveSafePath(this.workspaceRoot, fe.absPath);
      } catch {
        return {
          engine,
          applied: false,
          dryRun,
          totalEdits: 0,
          files: [],
          error: `Refused rename: target path "${fe.file}" is outside workspace boundary.`,
        };
      }
      const relNorm = path.relative(this.workspaceRoot, safeAbs).replace(/\\/g, "/");
      if (relNorm.startsWith("node_modules/") || relNorm.includes("/node_modules/") || relNorm.startsWith(".git/")) {
        return {
          engine,
          applied: false,
          dryRun,
          totalEdits: 0,
          files: [],
          error: `Refused rename: target path "${relNorm}" is inside protected directory (node_modules/.git).`,
        };
      }
      if (!fs.existsSync(safeAbs)) {
        return {
          engine,
          applied: false,
          dryRun,
          totalEdits: 0,
          files: [],
          error: `Refused rename: target file does not exist (${relNorm}).`,
        };
      }

      const content = fs.readFileSync(safeAbs, "utf8");
      const starts = this.computeLineStartOffsets(content);
      const ranges = fe.edits.map((e) => ({
        start: this.lineColToOffset(starts, content.length, e.startLine, e.startCol),
        end: this.lineColToOffset(starts, content.length, e.endLine, e.endCol),
        line: e.startLine,
        newText: e.newText,
      }));
      // Sort descending so applying edits never invalidates earlier offsets
      ranges.sort((a, b) => b.start - a.start || b.end - a.end);

      for (let i = 1; i < ranges.length; i++) {
        if (ranges[i].end > ranges[i - 1].start) {
          return {
            engine,
            applied: false,
            dryRun,
            totalEdits: 0,
            files: [],
            error: `Refused rename: overlapping edits detected in ${relNorm}.`,
          };
        }
      }

      let nextContent = content;
      for (const r of ranges) {
        nextContent = nextContent.slice(0, r.start) + r.newText + nextContent.slice(r.end);
      }
      const uniqueLines = [...new Set(ranges.map((r) => r.line))].sort((a, b) => a - b);
      const nextLines = nextContent.split(/\r?\n/);
      const previewLines = uniqueLines
        .slice(0, 8)
        .map((ln) => `L${ln}: ${(nextLines[ln - 1] ?? "").trim().slice(0, 120)}`);

      totalEdits += ranges.length;
      prepared.push({
        absPath: safeAbs,
        relFile: relNorm,
        nextContent,
        editCount: ranges.length,
        previewLines,
      });
    }

    if (!dryRun) {
      for (const p of prepared) {
        fs.writeFileSync(p.absPath, p.nextContent, "utf8");
        if (this.isTsJsFile(p.absPath)) {
          this.tsEngine.notifyFileChanged(p.absPath);
        }
        const cfg = this.findConfigForFile(p.absPath);
        const client = cfg ? this.clients.get(cfg.languageId) : undefined;
        if (client?.isAlive()) {
          client.syncDocument(p.absPath);
        }
      }
    }

    return {
      engine,
      applied: !dryRun,
      dryRun,
      totalEdits,
      files: prepared.map((p) => ({
        file: p.relFile,
        editCount: p.editCount,
        previewLines: p.previewLines,
      })),
    };
  }

  async rename(
    relPath: string,
    line: number,
    column: number,
    newName: string,
    dryRun = false,
  ): Promise<LspRenameResult> {
    const cleanName = newName.trim();
    if (!cleanName || /\s/.test(cleanName)) {
      return {
        engine: "none",
        applied: false,
        dryRun,
        totalEdits: 0,
        files: [],
        error: `Invalid identifier for new_name: "${newName}".`,
      };
    }
    const abs = resolveSafePath(this.workspaceRoot, relPath);
    const client = await this.getClientForFile(abs);
    if (client) {
      try {
        const edits = await client.rename(abs, line, column, cleanName);
        return this.applyWorkspaceEdits(edits, `lsp:${client.config.languageId}`, dryRun);
      } catch (err) {
        return {
          engine: `lsp:${client.config.languageId}`,
          applied: false,
          dryRun,
          totalEdits: 0,
          files: [],
          error: (err as Error).message,
        };
      }
    }
    if (this.isTsJsFile(abs)) {
      const res = await this.tsEngine.rename(abs, line, column, cleanName);
      if (res.error) {
        return {
          engine: "ts-language-service",
          applied: false,
          dryRun,
          totalEdits: 0,
          files: [],
          error: res.error,
        };
      }
      return this.applyWorkspaceEdits(res.edits, "ts-language-service", dryRun);
    }
    return {
      engine: "none",
      applied: false,
      dryRun,
      totalEdits: 0,
      files: [],
      error: `No active LSP server available for ${relPath}.`,
    };
  }

  async documentSymbols(relPath: string): Promise<{ engine: string; symbols: LspSymbolItem[] }> {
    const abs = resolveSafePath(this.workspaceRoot, relPath);
    const client = await this.getClientForFile(abs);
    if (client) {
      return { engine: `lsp:${client.config.languageId}`, symbols: await client.documentSymbols(abs) };
    }
    if (this.isTsJsFile(abs)) {
      return { engine: "ts-language-service", symbols: await this.tsEngine.documentSymbols(abs) };
    }
    return { engine: "none", symbols: [] };
  }

  async workspaceSymbols(query: string): Promise<{ engine: string; symbols: LspSymbolItem[] }> {
    for (const client of this.clients.values()) {
      if (!client.isAlive()) continue;
      try {
        const syms = await client.workspaceSymbols(query);
        if (syms.length > 0) {
          return { engine: `lsp:${client.config.languageId}`, symbols: syms };
        }
      } catch {
        // try next engine
      }
    }
    const tsSyms = await this.tsEngine.workspaceSymbols(query);
    if (tsSyms.length > 0) {
      return { engine: "ts-language-service", symbols: tsSyms };
    }
    return { engine: this.tsEngine.isReady() ? "ts-language-service" : "none", symbols: [] };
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

    const diagnosticsTool: ToolDefinition<{ paths: string[]; include_warnings?: boolean }> = {
      name: "lsp_diagnostics",
      description:
        "Fetch real-time compiler syntax & type diagnostics for one or more files via Persistent LSP or TS LanguageService (much faster than running a full build).",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        paths: z.array(z.string().min(1)).min(1).max(20),
        include_warnings: z.boolean().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          paths: {
            type: "array",
            items: { type: "string" },
            description: "Workspace-relative file paths to diagnose (1-20 files)",
          },
          include_warnings: {
            type: "boolean",
            description: "Include warnings in addition to errors (default false)",
          },
        },
        required: ["paths"],
      },
      execute: async (args) => {
        const res = await this.diagnoseFiles(args.paths, Boolean(args.include_warnings));
        if (res.diagnostics.length === 0) {
          return {
            output: `[${res.engine}] No ${args.include_warnings ? "errors or warnings" : "errors"} found in ${args.paths.length} file(s).`,
          };
        }
        const lines = res.diagnostics.map(
          (d) =>
            `  [${d.severity.toUpperCase()}${d.code ? ` ${d.code}` : ""}] ${d.file}:${d.line}:${d.column} ${d.message}${d.preview ? `\n    > ${d.preview}` : ""}`,
        );
        return {
          output: `[${res.engine}] Diagnostics (${res.diagnostics.length}):\n${lines.join("\n")}`,
        };
      },
    };

    const renameTool: ToolDefinition<{
      path: string;
      line: number;
      column: number;
      new_name: string;
      dry_run?: boolean;
    }> = {
      name: "lsp_rename",
      description:
        "Compiler-accurate cross-file semantic rename of a symbol at file:line:column via Persistent LSP or TS LanguageService. Supports dry_run preview and atomic workspace-safe writes.",
      readOnly: false,
      riskLevel: "moderate",
      schema: z.object({
        path: z.string().min(1),
        line: z.number().int().positive(),
        column: z.number().int().positive(),
        new_name: z.string().min(1),
        dry_run: z.boolean().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative file path containing the symbol" },
          line: { type: "integer", description: "1-based line number" },
          column: { type: "integer", description: "1-based column number" },
          new_name: { type: "string", description: "New identifier name" },
          dry_run: { type: "boolean", description: "Preview affected files/lines without writing (default false)" },
        },
        required: ["path", "line", "column", "new_name"],
      },
      execute: async (args) => {
        const res = await this.rename(args.path, args.line, args.column, args.new_name, Boolean(args.dry_run));
        if (res.error) {
          return { output: `[${res.engine}] Rename failed: ${res.error}`, isError: true };
        }
        const header = res.dryRun
          ? `[${res.engine}] Dry-run rename preview: ${res.totalEdits} edit(s) across ${res.files.length} file(s):`
          : `[${res.engine}] Renamed symbol (${res.totalEdits} edit(s) applied across ${res.files.length} file(s)):`;
        const body = res.files.map((f) => {
          const previews = f.previewLines.map((ln) => `    ${ln}`).join("\n");
          return `  - ${f.file} (${f.editCount} edit(s))\n${previews}`;
        });
        return { output: `${header}\n${body.join("\n")}` };
      },
    };

    const symbolsTool: ToolDefinition<{ path?: string; query?: string }> = {
      name: "lsp_symbols",
      description:
        "Extract compiler-accurate document symbol hierarchy (pass `path`) or search symbols across the workspace (pass `query`) via Persistent LSP or TS LanguageService.",
      readOnly: true,
      riskLevel: "safe",
      schema: z
        .object({
          path: z.string().min(1).optional(),
          query: z.string().min(1).optional(),
        })
        .refine((v) => Boolean(v.path || v.query), {
          message: "Either `path` or `query` must be provided.",
        }),
      jsonSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative file path to list document symbols" },
          query: { type: "string", description: "Symbol name query to search across the workspace" },
        },
      },
      execute: async (args) => {
        const res = args.path
          ? await this.documentSymbols(args.path)
          : await this.workspaceSymbols(args.query ?? "");
        if (res.symbols.length === 0) {
          return {
            output: `[${res.engine}] No symbols found for ${args.path ? `file "${args.path}"` : `query "${args.query}"`}.`,
          };
        }
        const lines = res.symbols.slice(0, 60).map((s) => {
          const range = s.endLine && s.endLine > s.line ? `L${s.line}-${s.endLine}` : `L${s.line}`;
          const parent = s.containerName ? ` (in ${s.containerName})` : "";
          return `  [${s.kind}] ${s.name}${parent} — ${s.file}:${range}`;
        });
        return {
          output: `[${res.engine}] Symbols (${res.symbols.length}):\n${lines.join("\n")}`,
        };
      },
    };

    return [defTool, refTool, hoverTool, diagnosticsTool, renameTool, symbolsTool];
  }

  dispose(): void {
    for (const client of this.clients.values()) {
      client.dispose();
    }
    this.clients.clear();
    this.tsEngine.dispose();
  }
}
