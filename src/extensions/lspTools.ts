import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import type {
  LspDiagnosticItem,
  LspLocation,
  LspRenameResult,
  LspSymbolItem,
} from "./lspTypes.js";

export interface LspToolHost {
  definition(relPath: string, line: number, column: number): Promise<{ engine: string; locations: LspLocation[] }>;
  references(relPath: string, line: number, column: number): Promise<{ engine: string; locations: LspLocation[] }>;
  hover(relPath: string, line: number, column: number): Promise<{ engine: string; info: string | null }>;
  diagnoseFiles(relPaths: string[], includeWarnings?: boolean): Promise<{ engine: string; diagnostics: LspDiagnosticItem[] }>;
  rename(relPath: string, line: number, column: number, newName: string, dryRun?: boolean): Promise<LspRenameResult>;
  documentSymbols(relPath: string): Promise<{ engine: string; symbols: LspSymbolItem[] }>;
  workspaceSymbols(query: string): Promise<{ engine: string; symbols: LspSymbolItem[] }>;
}

export function buildLspTools(host: LspToolHost): ToolDefinition<any>[] {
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
      const res = await host.definition(args.path, args.line, args.column);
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
      const res = await host.references(args.path, args.line, args.column);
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
      const res = await host.hover(args.path, args.line, args.column);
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
      const res = await host.diagnoseFiles(args.paths, Boolean(args.include_warnings));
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
      const res = await host.rename(args.path, args.line, args.column, args.new_name, Boolean(args.dry_run));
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
        ? await host.documentSymbols(args.path)
        : await host.workspaceSymbols(args.query ?? "");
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
