import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { resolveSafePath } from "./sandbox.js";

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".arch", ".dancoder"]);

function walkFiles(dir: string, root: string, results: string[] = [], limit = 2000): string[] {
  if (results.length >= limit) return results;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const ent of entries) {
    if (results.length >= limit) break;
    if (ent.isDirectory()) {
      if (IGNORED_DIRS.has(ent.name)) continue;
      walkFiles(path.join(dir, ent.name), root, results, limit);
    } else if (ent.isFile()) {
      results.push(path.relative(root, path.join(dir, ent.name)).replace(/\\/g, "/"));
    }
  }
  return results;
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/");
  let re = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        i += 1;
        if (normalized[i + 1] === "/") {
          i += 1;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  re += "$";
  return new RegExp(re, "i");
}

function buildSimpleDiff(filePath: string, oldStr: string, newStr: string): string {
  const oldLines = oldStr.split(/\r?\n/).map((l) => `- ${l}`);
  const newLines = newStr.split(/\r?\n/).map((l) => `+ ${l}`);
  return [`--- ${filePath}`, `+++ ${filePath}`, ...oldLines, ...newLines].join("\n");
}

/**
 * Node: tool_pipeline_core
 * 6 atomic cross-platform coding tools with strict workspace path guards.
 */
export function createBuiltinTools(): ToolDefinition<any>[] {
  const readFileTool: ToolDefinition<{
    path: string;
    start_line?: number;
    end_line?: number;
  }> = {
    name: "read_file",
    description:
      "Read a text file inside the workspace with optional 1-based line range (start_line, end_line).",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      path: z.string().min(1),
      start_line: z.number().int().positive().optional(),
      end_line: z.number().int().positive().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative or workspace file path" },
        start_line: { type: "integer", description: "Optional 1-based start line" },
        end_line: { type: "integer", description: "Optional 1-based end line (inclusive)" },
      },
      required: ["path"],
    },
    async execute(args, ctx) {
      const abs = resolveSafePath(ctx.workspaceRoot, args.path);
      if (!fs.existsSync(abs)) {
        return { output: `File not found: ${args.path}`, isError: true };
      }
      const stat = fs.statSync(abs);
      if (stat.isDirectory()) {
        return { output: `Path is a directory, not a file: ${args.path}`, isError: true };
      }
      const lines = fs.readFileSync(abs, "utf8").split(/\r?\n/);
      const start = Math.max(1, args.start_line ?? 1);
      const end = Math.min(lines.length, args.end_line ?? Math.min(lines.length, start + 299));
      const slice = lines.slice(start - 1, end).map((line, i) => `${start + i}: ${line}`);
      const header = `File: ${args.path} (lines ${start}-${end} of ${lines.length})`;
      return { output: `${header}\n${slice.join("\n")}` };
    },
  };

  const globTool: ToolDefinition<{ pattern: string; dir?: string }> = {
    name: "glob",
    description:
      "Find files in the workspace matching a glob pattern (e.g. '**/*.ts', 'src/*.json').",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      pattern: z.string().min(1),
      dir: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern like '**/*.ts'" },
        dir: { type: "string", description: "Optional subdirectory to search within" },
      },
      required: ["pattern"],
    },
    async execute(args, ctx) {
      const searchRoot = args.dir
        ? resolveSafePath(ctx.workspaceRoot, args.dir)
        : path.resolve(ctx.workspaceRoot);
      const files = walkFiles(searchRoot, searchRoot);
      const regex = globToRegExp(args.pattern);
      const matched = files.filter((f) => regex.test(f));
      if (matched.length === 0) {
        return { output: `No files matched pattern "${args.pattern}".` };
      }
      return { output: matched.slice(0, 200).join("\n") };
    },
  };

  const grepTool: ToolDefinition<{ pattern: string; dir?: string; file_pattern?: string }> = {
    name: "grep",
    description: "Search workspace files for a regular expression pattern and return matching lines.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      pattern: z.string().min(1),
      dir: z.string().optional(),
      file_pattern: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression to search for" },
        dir: { type: "string", description: "Optional subdirectory" },
        file_pattern: { type: "string", description: "Optional glob filter like '*.ts'" },
      },
      required: ["pattern"],
    },
    async execute(args, ctx) {
      let regex: RegExp;
      try {
        regex = new RegExp(args.pattern, "i");
      } catch (e) {
        return { output: `Invalid regex "${args.pattern}": ${(e as Error).message}`, isError: true };
      }
      const searchRoot = args.dir
        ? resolveSafePath(ctx.workspaceRoot, args.dir)
        : path.resolve(ctx.workspaceRoot);
      const files = walkFiles(searchRoot, searchRoot);
      const fileRegex = args.file_pattern ? globToRegExp(args.file_pattern) : null;
      const hits: string[] = [];

      for (const rel of files) {
        if (fileRegex && !fileRegex.test(rel)) continue;
        const abs = path.join(searchRoot, rel);
        try {
          const stat = fs.statSync(abs);
          if (stat.size > 512 * 1024) continue; // skip huge/binary files
          const lines = fs.readFileSync(abs, "utf8").split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (regex.test(lines[i])) {
              hits.push(`${rel}:${i + 1}: ${lines[i].trim()}`);
              if (hits.length >= 100) break;
            }
          }
        } catch {
          // ignore unreadable files
        }
        if (hits.length >= 100) break;
      }

      if (hits.length === 0) return { output: `No matches for /${args.pattern}/.` };
      return { output: hits.join("\n") };
    },
  };

  const writeFileTool: ToolDefinition<{ path: string; content: string }> = {
    name: "write_file",
    description: "Create or overwrite a file inside the workspace.",
    readOnly: false,
    riskLevel: "moderate",
    schema: z.object({
      path: z.string().min(1),
      content: z.string(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path inside workspace" },
        content: { type: "string", description: "Full file content" },
      },
      required: ["path", "content"],
    },
    async execute(args, ctx) {
      const abs = resolveSafePath(ctx.workspaceRoot, args.path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, args.content, "utf8");
      const lines = args.content.split(/\r?\n/).length;
      return { output: `Wrote ${args.path} (${lines} lines, ${Buffer.byteLength(args.content)} bytes).` };
    },
  };

  const editFileTool: ToolDefinition<{ path: string; old_str: string; new_str: string }> = {
    name: "edit_file",
    description:
      "Replace an exact unique substring (old_str) with new_str in a workspace file and return a diff.",
    readOnly: false,
    riskLevel: "moderate",
    schema: z.object({
      path: z.string().min(1),
      old_str: z.string().min(1),
      new_str: z.string(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to edit" },
        old_str: { type: "string", description: "Exact existing text to replace" },
        new_str: { type: "string", description: "Replacement text" },
      },
      required: ["path", "old_str", "new_str"],
    },
    async execute(args, ctx) {
      const abs = resolveSafePath(ctx.workspaceRoot, args.path);
      if (!fs.existsSync(abs)) {
        return { output: `File not found: ${args.path}`, isError: true };
      }
      const original = fs.readFileSync(abs, "utf8");
      const firstIdx = original.indexOf(args.old_str);
      if (firstIdx === -1) {
        return {
          output: `old_str not found in ${args.path}. Read the file first to verify exact text.`,
          isError: true,
        };
      }
      if (original.indexOf(args.old_str, firstIdx + 1) !== -1) {
        return {
          output: `old_str matched multiple locations in ${args.path}. Provide more surrounding context to make it unique.`,
          isError: true,
        };
      }
      const updated =
        original.slice(0, firstIdx) + args.new_str + original.slice(firstIdx + args.old_str.length);
      fs.writeFileSync(abs, updated, "utf8");
      const diff = buildSimpleDiff(args.path, args.old_str, args.new_str);
      return { output: `Edited ${args.path} successfully.\n${diff}`, diff };
    },
  };

  const runShellTool: ToolDefinition<{ command: string; timeout_ms?: number }> = {
    name: "run_shell",
    description:
      "Execute a shell command inside the configured SandboxBackend (PowerShell on Windows local mode, sh in Docker mode).",
    readOnly: false,
    riskLevel: "high",
    schema: z.object({
      command: z.string().min(1),
      timeout_ms: z.number().int().positive().max(120000).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run" },
        timeout_ms: { type: "integer", description: "Optional timeout in ms (max 120000)" },
      },
      required: ["command"],
    },
    async execute(args, ctx) {
      const res = await ctx.sandbox.exec(args.command, {
        cwd: ctx.workspaceRoot,
        timeoutMs: args.timeout_ms ?? 30000,
        abortSignal: ctx.abortSignal,
        onOutput: ctx.onOutput,
      });
      const combined = [
        res.stdout ? `STDOUT:\n${res.stdout.trimEnd()}` : "",
        res.stderr ? `STDERR:\n${res.stderr.trimEnd()}` : "",
        `EXIT_CODE: ${res.exitCode}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      return {
        output: combined,
        exitCode: res.exitCode,
        isError: res.exitCode !== 0 || res.timedOut,
      };
    },
  };

  return [readFileTool, globTool, grepTool, writeFileTool, editFileTool, runShellTool];
}
