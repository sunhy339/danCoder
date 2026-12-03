import fs from "node:fs";
import path from "node:path";
import type { FileAttachment } from "../contracts/types.js";
import { resolveSafePath } from "../tools/sandbox.js";

const MENTION_REGEX = /(?:^|\s)@([A-Za-z0-9_./\\-]+)/g;
const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".arch", ".dancoder"]);

function listDirectoryTree(dirAbs: string, baseRel: string, limit = 120): string[] {
  const lines: string[] = [];
  const walk = (cur: string, relPrefix: string) => {
    if (lines.length >= limit) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      if (lines.length >= limit) break;
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        const nextRel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        lines.push(`${nextRel}/`);
        walk(path.join(cur, ent.name), nextRel);
      } else if (ent.isFile()) {
        const nextRel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        lines.push(nextRel);
      }
    }
  };
  walk(dirAbs, baseRel.replace(/\/+$/, ""));
  return lines;
}

/**
 * Expands @path/to/file and @path/to/folder references in user input safely.
 */
export function expandFileMentions(
  input: string,
  workspaceRoot: string,
  maxBytesPerFile = 16384,
): { expandedText: string; attachments: FileAttachment[] } {
  const attachments: FileAttachment[] = [];
  const seen = new Set<string>();

  let match: RegExpExecArray | null;
  MENTION_REGEX.lastIndex = 0;

  while ((match = MENTION_REGEX.exec(input)) !== null) {
    const rawRel = match[1];
    if (seen.has(rawRel)) continue;
    seen.add(rawRel);

    try {
      const abs = resolveSafePath(workspaceRoot, rawRel);
      if (!fs.existsSync(abs)) continue;
      const stat = fs.statSync(abs);

      if (stat.isDirectory()) {
        const tree = listDirectoryTree(abs, rawRel);
        const content =
          tree.length > 0 ? tree.join("\n") : "(empty directory)";
        attachments.push({ path: rawRel.endsWith("/") ? rawRel : `${rawRel}/`, content });
      } else if (stat.isFile()) {
        const buf = fs.readFileSync(abs);
        const truncated = buf.byteLength > maxBytesPerFile;
        const content = truncated
          ? buf.subarray(0, maxBytesPerFile).toString("utf8") + "\n...[truncated]"
          : buf.toString("utf8");
        attachments.push({ path: rawRel, content, truncated });
      }
    } catch {
      // Ignore invalid or outside-workspace mentions
    }
  }

  if (attachments.length === 0) {
    return { expandedText: input, attachments };
  }

  const blocks = attachments
    .map((a) => {
      const tag = a.path.endsWith("/") ? "attached_directory" : "attached_file";
      return `<${tag} path="${a.path}">\n${a.content}\n</${tag}>`;
    })
    .join("\n\n");

  return {
    expandedText: `${input}\n\n${blocks}`,
    attachments,
  };
}
