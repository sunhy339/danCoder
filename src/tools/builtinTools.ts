import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { interpretShellExitCode, resolveSafePath } from "./sandbox.js";
import { createCommandExecutionPolicy } from "./commandExecutionPolicy.js";
import type { FileStateTracker } from "./fileStateTracker.js";
import { checkMinifiedSourceGuard, formatStaticQualityDiagnostics } from "./codeQualityGuards.js";
import { createReadSearchBuiltinTools, suggestSimilarFileInDir } from "./builtinReadSearchTools.js";

export interface BuiltinToolsOptions {
  /** Optional session-scoped file state & write-lock guard (read-before-edit, mtime/sha1 staleness, path locks). */
  fileStateTracker?: FileStateTracker;
}

function normalizeCurlyQuotes(str: string): string {
  return str
    .replaceAll("\u2018", "'")
    .replaceAll("\u2019", "'")
    .replaceAll("\u201c", '"')
    .replaceAll("\u201d", '"');
}

function restoreCurlyQuotes(oldStr: string, actualOld: string, newStr: string): string {
  if (oldStr === actualOld) return newStr;
  const hasDouble = actualOld.includes("\u201c") || actualOld.includes("\u201d");
  const hasSingle = actualOld.includes("\u2018") || actualOld.includes("\u2019");
  if (!hasDouble && !hasSingle) return newStr;

  const isOpening = (chars: string[], idx: number): boolean => {
    if (idx === 0) return true;
    const prev = chars[idx - 1];
    return prev === " " || prev === "\t" || prev === "\n" || prev === "\r" || prev === "(" || prev === "[" || prev === "{";
  };

  let out = newStr;
  if (hasDouble) {
    const chars = [...out];
    out = chars
      .map((ch, i) => (ch === '"' ? (isOpening(chars, i) ? "\u201c" : "\u201d") : ch))
      .join("");
  }
  if (hasSingle) {
    const chars = [...out];
    out = chars
      .map((ch, i) => {
        if (ch !== "'") return ch;
        const prev = i > 0 ? chars[i - 1] : "";
        const next = i + 1 < chars.length ? chars[i + 1] : "";
        if (/[A-Za-z]/.test(prev) && /[A-Za-z]/.test(next)) return "\u2019";
        return isOpening(chars, i) ? "\u2018" : "\u2019";
      })
      .join("");
  }
  return out;
}

/**
 * When an indentation-insensitive match succeeded (e.g., spaces in old_str matched tabs on disk),
 * preserve the disk indentation on lines where new_str kept old_str's indentation unchanged.
 */
function preserveMatchedIndentation(oldStr: string, actualOld: string, newStr: string): string {
  if (oldStr === actualOld) return newStr;
  const oldLines = oldStr.replace(/\r\n/g, "\n").split("\n");
  const actualLines = actualOld.replace(/\r\n/g, "\n").split("\n");
  const newLines = newStr.replace(/\r\n/g, "\n").split("\n");
  if (oldLines.length !== actualLines.length || oldLines.length !== newLines.length) {
    return newStr;
  }
  return newLines
    .map((line, i) => {
      const oldIndent = oldLines[i]?.match(/^[ \t]*/)?.[0] ?? "";
      const actualIndent = actualLines[i]?.match(/^[ \t]*/)?.[0] ?? "";
      const newIndent = line.match(/^[ \t]*/)?.[0] ?? "";
      if (oldIndent === newIndent && oldIndent !== actualIndent) {
        return actualIndent + line.slice(newIndent.length);
      }
      return line;
    })
    .join("\n");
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
export function createBuiltinTools(options?: BuiltinToolsOptions): ToolDefinition<any>[] {
  const fileStateTracker = options?.fileStateTracker;
  const readSearchTools = createReadSearchBuiltinTools(fileStateTracker);

function quickSyntaxCheck(absPath: string, content: string): string | null {
  const ext = path.extname(absPath).toLowerCase();
  if (ext === ".json") {
    try {
      JSON.parse(content);
      return null;
    } catch (err) {
      return `JSON syntax error: ${(err as Error).message}`;
    }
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
    for (const pyBin of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
      try {
        execFileSync(pyBin, ["-m", "py_compile", absPath], {
          encoding: "utf8",
          timeout: 3000,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        return null;
      } catch (err: unknown) {
        const e = err as { code?: string; stderr?: string; message?: string };
        if (e.code === "ENOENT") continue;
        const msg = (e.stderr || e.message || "syntax error").trim().split(/\r?\n/).slice(0, 6).join("\n");
        return `Python syntax error:\n${msg}`;
      }
    }
  }
  return null;
}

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
      const run = () => {
        const minifyErr = checkMinifiedSourceGuard(args.path, args.content);
        if (minifyErr) return { output: minifyErr, isError: true };
        if (fileStateTracker) {
          const guard = fileStateTracker.assertSafeToMutate(abs, args.path, "overwrite");
          if (!guard.ok) return { output: guard.reason || `Cannot overwrite ${args.path} before reading it.`, isError: true };
        }
        const existed = fs.existsSync(abs);
        let prevContent = "";
        if (existed) {
          try { const stat = fs.statSync(abs); if (stat.size <= 120_000) prevContent = fs.readFileSync(abs, "utf8"); } catch { prevContent = ""; }
        }
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, args.content, "utf8");
        fileStateTracker?.recordWrite(abs, args.content);
        const lines = args.content.split(/\r?\n/).length;
        const diff = args.content.length <= 120_000 ? buildSimpleDiff(args.path, prevContent, args.content) : undefined;
        const syntaxErr = quickSyntaxCheck(abs, args.content);
        const syntaxNote = syntaxErr ? `\n\n[SYNTAX ERROR detected by post-edit check — fix immediately]:\n${syntaxErr}` : "";
        const qualityNote = formatStaticQualityDiagnostics(args.path, args.content);
        const nestedRules = fileStateTracker?.consumeNestedRuleNotices(ctx.workspaceRoot, abs) ?? "";
        return { output: `Wrote ${args.path} (${lines} lines, ${Buffer.byteLength(args.content)} bytes).${syntaxNote}${qualityNote}${nestedRules}`, diff };
      };
      return fileStateTracker ? fileStateTracker.withPathLock(abs, run) : run();
    },
  };

  const editFileTool: ToolDefinition<{
    path: string;
    old_str?: string;
    new_str?: string;
    replace_all?: boolean;
    edits?: Array<{ old_str: string; new_str: string; replace_all?: boolean }>;
  }> = {
    name: "edit_file",
    description:
      "Replace one or more unique substrings in a workspace file atomically (provide either old_str+new_str OR edits[], with optional replace_all) with CRLF/indentation/quote preservation and transactional syntax rollback. When editing multiple independent files, emit multiple edit_file calls in parallel in the same turn.",
    readOnly: false,
    riskLevel: "moderate",
    schema: z
      .object({
        path: z.string().min(1),
        old_str: z.string().min(1).optional(),
        new_str: z.string().optional(),
        replace_all: z.boolean().optional(),
        edits: z
          .array(
            z.object({
              old_str: z.string().min(1),
              new_str: z.string(),
              replace_all: z.boolean().optional(),
            }),
          )
          .min(1)
          .optional(),
      })
      .refine((v) => Boolean(v.edits?.length) || (v.old_str !== undefined && v.new_str !== undefined), {
        message: "Provide either (old_str and new_str) or edits[]",
      }),
    jsonSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to edit" },
        old_str: { type: "string", description: "Exact existing text to replace (single edit)" },
        new_str: { type: "string", description: "Replacement text (single edit)" },
        replace_all: {
          type: "boolean",
          description: "Replace all occurrences of old_str instead of requiring a unique match",
        },
        edits: {
          type: "array",
          description: "Atomic list of {old_str, new_str, replace_all?} replacements to apply together",
          items: {
            type: "object",
            properties: {
              old_str: { type: "string" },
              new_str: { type: "string" },
              replace_all: { type: "boolean" },
            },
            required: ["old_str", "new_str"],
          },
        },
      },
      required: ["path"],
    },
    async execute(args, ctx) {
      const abs = resolveSafePath(ctx.workspaceRoot, args.path);
      const run = () => {
        if (!fs.existsSync(abs)) {
          const suggestion = suggestSimilarFileInDir(abs, ctx.workspaceRoot);
          const hint = suggestion ? ` Did you mean "${suggestion}"?` : "";
          return { output: `File not found: ${args.path}.${hint}`, isError: true };
        }
        if (fileStateTracker) {
          const guard = fileStateTracker.assertSafeToMutate(abs, args.path, "edit");
          if (!guard.ok) {
            return { output: guard.reason || `Cannot edit ${args.path} before reading it.`, isError: true };
          }
        }
        const original = fs.readFileSync(abs, "utf8");
        const fileUsesCrlf = original.includes("\r\n");
        const rawBatch: Array<{ old_str: string; new_str: string; replace_all?: boolean }> =
          args.edits && args.edits.length > 0
            ? args.edits
            : [{ old_str: args.old_str!, new_str: args.new_str!, replace_all: args.replace_all }];

        const skippedNoOps: number[] = [];
        const batch: Array<{ old_str: string; new_str: string; replace_all?: boolean; origIdx: number }> = [];
        for (let i = 0; i < rawBatch.length; i++) {
          const item = rawBatch[i]!;
          if (item.old_str === item.new_str) {
            skippedNoOps.push(i + 1);
          } else {
            batch.push({ ...item, origIdx: i + 1 });
          }
        }
        if (batch.length === 0) {
          return {
            output: `Atomic edit aborted (file unchanged): Edit #${skippedNoOps[0] ?? 1} has identical old_str and new_str (no changes to make).`,
            isError: true,
          };
        }

        const normalizeLineEndingsForFile = (text: string): string => {
          if (fileUsesCrlf) {
            return text.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
          }
          return text;
        };

        // 1. Validate all edits atomically against the original file (unique or replace_all, non-overlapping)
        //    Supports exact match, curly-quote normalized match, CRLF/trailing-ws line match, and indentation-insensitive match.
        const locateAll = (
          haystack: string,
          needle: string,
          replaceAll: boolean,
        ):
          | { status: "ok"; matches: Array<{ start: number; end: number; actualOld: string; fuzzyIndent: boolean }> }
          | { status: "not_found" }
          | { status: "multiple"; count: number } => {
          // Tier-1: exact substring match
          const exactMatches: Array<{ start: number; end: number; actualOld: string; fuzzyIndent: boolean }> = [];
          let searchFrom = 0;
          while (true) {
            const idx = haystack.indexOf(needle, searchFrom);
            if (idx === -1) break;
            exactMatches.push({ start: idx, end: idx + needle.length, actualOld: needle, fuzzyIndent: false });
            searchFrom = idx + Math.max(1, needle.length);
            if (!replaceAll && exactMatches.length > 1) {
              // Count remaining for clearer message
              while (haystack.indexOf(needle, searchFrom) !== -1) {
                exactMatches.push({ start: 0, end: 0, actualOld: "", fuzzyIndent: false });
                searchFrom = haystack.indexOf(needle, searchFrom) + Math.max(1, needle.length);
              }
              return { status: "multiple", count: exactMatches.length };
            }
          }
          if (exactMatches.length > 0) {
            return { status: "ok", matches: exactMatches };
          }

          // Tier-1b: curly-quote normalized match (e.g., straight quotes from model matching curly quotes in file)
          const normNeedle = normalizeCurlyQuotes(needle);
          const normHay = normalizeCurlyQuotes(haystack);
          if (normNeedle !== needle || normHay !== haystack) {
            const quoteMatches: Array<{ start: number; end: number; actualOld: string; fuzzyIndent: boolean }> = [];
            let qFrom = 0;
            while (true) {
              const idx = normHay.indexOf(normNeedle, qFrom);
              if (idx === -1) break;
              const actualOld = haystack.slice(idx, idx + normNeedle.length);
              quoteMatches.push({ start: idx, end: idx + normNeedle.length, actualOld, fuzzyIndent: false });
              qFrom = idx + Math.max(1, normNeedle.length);
              if (!replaceAll && quoteMatches.length > 1) {
                return { status: "multiple", count: quoteMatches.length };
              }
            }
            if (quoteMatches.length > 0) {
              return { status: "ok", matches: quoteMatches };
            }
          }

          // Tier-2: line-by-line match ignoring CRLF vs LF and trailing horizontal whitespace
          const hayLines: Array<{ start: number; end: number; trimmed: string }> = [];
          let pos = 0;
          const reLine = /[^\n]*(\n|$)/g;
          let m: RegExpExecArray | null;
          while ((m = reLine.exec(haystack)) !== null) {
            if (m[0].length === 0) break;
            const rawLine = m[0];
            const noNl = rawLine.replace(/\r?\n$/, "");
            hayLines.push({
              start: pos,
              end: pos + noNl.length,
              trimmed: noNl.replace(/[ \t]+$/, ""),
            });
            pos += rawLine.length;
          }
          const needleLines = needle.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, ""));
          if (needleLines.length === 0) return { status: "not_found" };

          const hits: Array<{ start: number; end: number; actualOld: string; fuzzyIndent: boolean }> = [];
          for (let i = 0; i <= hayLines.length - needleLines.length; i++) {
            let ok = true;
            for (let j = 0; j < needleLines.length; j++) {
              if (hayLines[i + j]!.trimmed !== needleLines[j]) {
                ok = false;
                break;
              }
            }
            if (ok) {
              const start = hayLines[i]!.start;
              const end = hayLines[i + needleLines.length - 1]!.end;
              hits.push({ start, end, actualOld: haystack.slice(start, end), fuzzyIndent: false });
              if (!replaceAll && hits.length > 1) return { status: "multiple", count: hits.length };
            }
          }
          if (hits.length > 0) {
            return { status: "ok", matches: hits };
          }

          // Tier-3 Fallback: indentation-insensitive unique block match (trims both leading & trailing whitespace)
          // Never used for replace_all to avoid unintended wide mutations across different indent levels.
          const needleBothTrimmed = needleLines.map((l) => normalizeCurlyQuotes(l.trim()));
          if (!replaceAll && needleBothTrimmed.some((l) => l.length > 0)) {
            const fuzzyHits: Array<{ start: number; end: number; actualOld: string; fuzzyIndent: boolean }> = [];
            for (let i = 0; i <= hayLines.length - needleBothTrimmed.length; i++) {
              let ok = true;
              for (let j = 0; j < needleBothTrimmed.length; j++) {
                if (normalizeCurlyQuotes(hayLines[i + j]!.trimmed.trim()) !== needleBothTrimmed[j]) {
                  ok = false;
                  break;
                }
              }
              if (ok) {
                const start = hayLines[i]!.start;
                const end = hayLines[i + needleBothTrimmed.length - 1]!.end;
                fuzzyHits.push({ start, end, actualOld: haystack.slice(start, end), fuzzyIndent: true });
                if (fuzzyHits.length > 1) return { status: "multiple", count: fuzzyHits.length };
              }
            }
            if (fuzzyHits.length === 1) {
              return { status: "ok", matches: fuzzyHits };
            }
          }
          return { status: "not_found" };
        };

      const findNearestSnippet = (haystack: string, needle: string): string => {
        const firstNonEmpty = needle
          .replace(/\r\n/g, "\n")
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l.length >= 4);
        if (!firstNonEmpty) return "";
        const lines = haystack.replace(/\r\n/g, "\n").split("\n");
        const probe = firstNonEmpty.slice(0, 48).toLowerCase();
        const hitIdx = lines.findIndex((l) => l.trim().toLowerCase().includes(probe));
        if (hitIdx === -1) return "";
        const from = Math.max(0, hitIdx - 2);
        const to = Math.min(lines.length - 1, hitIdx + 4);
        const snippet = lines
          .slice(from, to + 1)
          .map((l, i) => `  ${from + i + 1}: ${l}`)
          .join("\n");
        return `\n  Nearest match around line ${hitIdx + 1}:\n${snippet}`;
      };

      const located: Array<{ start: number; end: number; old_str: string; new_str: string }> = [];
      const errors: string[] = [];

      batch.forEach((ed) => {
        const replaceAll = Boolean(ed.replace_all);
        const res = locateAll(original, ed.old_str, replaceAll);
        if (res.status === "not_found") {
          const hint = findNearestSnippet(original, ed.old_str);
          errors.push(
            `Edit #${ed.origIdx}: old_str not found in ${args.path}. Re-read the target lines and match whitespace exactly.${hint}`,
          );
          return;
        }
        if (res.status === "multiple") {
          errors.push(
            `Edit #${ed.origIdx}: old_str matched ${res.count} locations; set replace_all: true to replace all occurrences, or add surrounding context to make it unique.`,
          );
          return;
        }
        for (const hit of res.matches) {
          let adjustedNew = restoreCurlyQuotes(ed.old_str, hit.actualOld, ed.new_str);
          if (hit.fuzzyIndent) {
            adjustedNew = preserveMatchedIndentation(ed.old_str, hit.actualOld, adjustedNew);
          }
          const normalizedReplacement = normalizeLineEndingsForFile(adjustedNew);
          located.push({
            start: hit.start,
            end: hit.end,
            old_str: hit.actualOld,
            new_str: normalizedReplacement,
          });
        }
      });

      if (errors.length > 0) {
        return {
          output: `Atomic edit aborted (file unchanged):\n${errors.join("\n")}`,
          isError: true,
        };
      }

      // Check for overlapping ranges
      located.sort((a, b) => a.start - b.start);
      for (let i = 1; i < located.length; i++) {
        if (located[i].start < located[i - 1].end) {
          return {
            output: `Atomic edit aborted: edits overlap in ${args.path}. Combine neighboring changes into one edit.`,
            isError: true,
          };
        }
      }

      // 2. Apply from end to start so indices remain exact
      let updated = original;
      for (let i = located.length - 1; i >= 0; i--) {
        const h = located[i];
        updated = updated.slice(0, h.start) + h.new_str + updated.slice(h.end);
      }

      const minifyErr = checkMinifiedSourceGuard(args.path, updated);
      if (minifyErr) return { output: minifyErr, isError: true };

      fs.writeFileSync(abs, updated, "utf8");
      const syntaxErr = quickSyntaxCheck(abs, updated);
      if (syntaxErr) {
        // Transactional rollback: never leave broken syntax on disk
        fs.writeFileSync(abs, original, "utf8");
        fileStateTracker?.recordWrite(abs, original);
        return {
          output: `Transactional rollback — ${args.path} restored to previous valid state because the edit introduced a syntax error:\n${syntaxErr}`,
          isError: true,
        };
      }
      fileStateTracker?.recordWrite(abs, updated);
      const diff = located
        .map((h) => buildSimpleDiff(args.path, h.old_str, h.new_str))
        .join("\n");
      const skippedNote =
        skippedNoOps.length > 0
          ? ` (skipped ${skippedNoOps.length} no-op edit${skippedNoOps.length > 1 ? "s" : ""}: #${skippedNoOps.join(", #")})`
          : "";
      const qualityNote = formatStaticQualityDiagnostics(args.path, updated);
      const nestedRules = fileStateTracker?.consumeNestedRuleNotices(ctx.workspaceRoot, abs) ?? "";
      return {
        output: `Edited ${args.path} successfully (${located.length} edit${located.length > 1 ? "s" : ""}, now ${updated.split(/\r?\n/).length} lines)${skippedNote}.\n${diff}${qualityNote}${nestedRules}`,
        diff,
      };
      };
      return fileStateTracker ? fileStateTracker.withPathLock(abs, run) : run();
    },
  };

  const runShellTool: ToolDefinition<{ command: string; cwd?: string; timeout_ms?: number }> = {
    name: "run_shell",
    description:
      "Execute a short-lived shell command inside the configured SandboxBackend (PowerShell on Windows local mode, sh in Docker mode). NEVER run long-running blocking dev servers (e.g. mvn spring-boot:run, npm run dev, vite, uvicorn) directly here—use start_background_task for background daemons.",
    readOnly: false,
    riskLevel: "high",
    schema: z.object({
      command: z.string().min(1),
      cwd: z.string().min(1).optional(),
      timeout_ms: z.number().int().positive().max(600_000).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run" },
        cwd: { type: "string", description: "Optional working directory relative to workspace root" },
        timeout_ms: { type: "integer", description: "Optional timeout in ms (default 120000, max 600000)" },
      },
      required: ["command"],
    },
    async execute(args, ctx) {
      let execCwd = ctx.workspaceRoot;
      if (args.cwd) {
        const resolved = resolveSafePath(ctx.workspaceRoot, args.cwd);
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
          return { output: `Working directory does not exist: "${args.cwd}"`, isError: true };
        }
        execCwd = resolved;
      }
      const policy = createCommandExecutionPolicy({ workspaceRoot: ctx.workspaceRoot, sandbox: ctx.sandbox });
      const res = await policy.execute({
        command: args.command,
        cwd: execCwd,
        timeoutMs: args.timeout_ms ?? 120_000,
        abortSignal: ctx.abortSignal,
        onOutput: ctx.onOutput,
        source: "builtin_tool",
      });
      if (res.decision.decision === "deny") {
        return { output: `Command blocked by execution policy: ${res.decision.reason}`, exitCode: res.exitCode, isError: true };
      }
      const semantic = interpretShellExitCode(args.command, res.exitCode);
      const combined = [
        res.stdout ? `STDOUT:\n${res.stdout.trimEnd()}` : "",
        res.stderr ? `STDERR:\n${res.stderr.trimEnd()}` : "",
        semantic.note ? `NOTE: ${semantic.note}` : "",
        `EXIT_CODE: ${res.exitCode}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      return {
        output: combined,
        exitCode: res.exitCode,
        timedOut: res.timedOut,
        isError: res.timedOut || semantic.isError,
      };
    },
  };

  return [...readSearchTools, writeFileTool, editFileTool, runShellTool];
}
