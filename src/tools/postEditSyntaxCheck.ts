import { execFileSync } from "node:child_process";
import path from "node:path";
import ts from "typescript";

const JSONC_FILENAME_RE = /^(?:tsconfig|jsconfig)(?:\.[^/\\]+)?\.json$/i;

function checkTypeScriptSyntax(absPath: string, content: string): string | null {
  const ext = path.extname(absPath).toLowerCase();
  const scriptKind = ext === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(absPath, content, ts.ScriptTarget.Latest, false, scriptKind);
  const parseDiags = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  if (parseDiags.length === 0) return null;
  const lines = parseDiags.slice(0, 3).map((d) => {
    const msg = ts.flattenDiagnosticMessageText(d.messageText, " ");
    if (typeof d.start === "number") {
      const pos = sf.getLineAndCharacterOfPosition(d.start);
      return `Line ${pos.line + 1}, Col ${pos.character + 1}: ${msg}`;
    }
    return msg;
  });
  return `TypeScript syntax error:\n${lines.join("\n")}`;
}

function checkPythonSyntax(absPath: string): string | null {
  // Use ast.parse instead of py_compile so post-edit syntax validation never
  // leaves __pycache__/*.pyc artifacts behind in clean git workspaces or worktrees.
  const script =
    "import ast, sys; src = open(sys.argv[1], encoding='utf-8').read(); ast.parse(src, filename=sys.argv[1])";
  for (const pyBin of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
    try {
      execFileSync(pyBin, ["-B", "-c", script, absPath], {
        encoding: "utf8",
        timeout: 1500,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      return null;
    } catch (err: unknown) {
      const e = err as { code?: string; killed?: boolean; signal?: string; stderr?: string; message?: string };
      if (e.code === "ENOENT") continue;
      // Never block an edit if python timed out on a slow cold start
      if (e.killed || e.code === "ETIMEDOUT" || e.signal === "SIGTERM") return null;
      const msg = (e.stderr || e.message || "syntax error").trim().split(/\r?\n/).slice(0, 6).join("\n");
      return `Python syntax error:\n${msg}`;
    }
  }
  return null;
}

/**
 * Fast post-edit syntax check used by `edit_file` (transactional rollback) and `write_file`
 * (immediate diagnostic warning). Covers JSON (excluding JSONC tsconfig/jsconfig),
 * JS/MJS/CJS, TS/TSX (in-process via TypeScript parser), and Python (zero-pycache ast.parse).
 */
export function quickSyntaxCheck(absPath: string, content: string): string | null {
  const ext = path.extname(absPath).toLowerCase();
  if (ext === ".json") {
    const base = path.basename(absPath);
    if (JSONC_FILENAME_RE.test(base)) return null;
    try {
      JSON.parse(content);
      return null;
    } catch (err) {
      return `JSON syntax error: ${(err as Error).message}`;
    }
  }
  if (ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts") {
    return checkTypeScriptSyntax(absPath, content);
  }
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    try {
      execFileSync(process.execPath, ["--check", absPath], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        windowsHide: true,
      });
      return null;
    } catch (err: unknown) {
      const e = err as { stderr?: string; message?: string };
      const msg = (e.stderr || e.message || "syntax error").trim().split(/\r?\n/).slice(0, 5).join("\n");
      return `JS syntax error:\n${msg}`;
    }
  }
  if (ext === ".py") {
    return checkPythonSyntax(absPath);
  }
  return null;
}
