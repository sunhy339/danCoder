import fs from "node:fs";
import path from "node:path";
import type { LspServerConfig, ToolDefinition } from "../contracts/types.js";
import { resolveSafePath } from "../tools/sandbox.js";
import { buildLspStatusReport } from "./lspDiscovery.js";
import { InProcessTsLspEngine } from "./inProcessTsLsp.js";
import { buildLspTools } from "./lspTools.js";
import {
  DEFAULT_LSP_SERVERS,
  type LspDiagnosticItem,
  type LspFileEdits,
  type LspLocation,
  type LspRenameResult,
  type LspSymbolItem,
  type LspTextEdit,
} from "./lspTypes.js";
import { StdioLspClient } from "./stdioLspClient.js";

export { InProcessTsLspEngine, StdioLspClient };
export type { LspDiagnosticItem, LspFileEdits, LspLocation, LspRenameResult, LspSymbolItem, LspTextEdit };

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

  async diagnoseFileWithEngine(relPath: string): Promise<{ engine: string; notes: string[] }> {
    const res = await this.diagnoseFiles([relPath], false);
    const tag = res.engine === "ts-language-service" ? "LSP:TS" : res.engine.startsWith("lsp:") ? `LSP:${res.engine.slice(4)}` : res.engine;
    return {
      engine: res.engine,
      notes: res.diagnostics.slice(0, 8).map((d) => `[${tag}] ${d.file}:${d.line}:${d.column}${d.code ? ` [${d.code}]` : ""} ${d.message}`),
    };
  }

  async diagnoseFile(relPath: string): Promise<string[]> {
    return (await this.diagnoseFileWithEngine(relPath)).notes;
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
          const diags = await client.waitForDiagnostics(abs, 1500);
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

  getStatusReport() {
    const active = new Set([...this.clients.values()].filter((c) => c.isAlive()).map((c) => c.config.languageId));
    return buildLspStatusReport(this.configs, this.workspaceRoot, active, this.tsEngine.isReady());
  }

  createReadOnlyTools(): ToolDefinition<any>[] {
    return this.createTools().filter((t) => t.readOnly);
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
    return buildLspTools(this);
  }

  dispose(): void {
    for (const client of this.clients.values()) {
      client.dispose();
    }
    this.clients.clear();
    this.tsEngine.dispose();
  }
}
