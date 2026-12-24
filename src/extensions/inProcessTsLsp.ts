import fs from "node:fs";
import path from "node:path";
import { readLinePreview } from "./stdioLspClient.js";
import type {
  LspDiagnosticItem,
  LspFileEdits,
  LspLocation,
  LspSymbolItem,
  LspTextEdit,
} from "./lspTypes.js";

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
