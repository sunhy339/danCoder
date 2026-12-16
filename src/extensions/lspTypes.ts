import type { LspServerConfig } from "../contracts/types.js";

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

export const LSP_SYMBOL_KIND_MAP: Record<number, string> = {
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

export const DEFAULT_LSP_SERVERS: LspServerConfig[] = [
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
