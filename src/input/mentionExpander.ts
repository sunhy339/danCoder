import fs from "node:fs";
import path from "node:path";
import type { FileAttachment, ImageAttachment } from "../contracts/types.js";
import { resolveSafePath } from "../tools/sandbox.js";

const MENTION_REGEX = /(?:^|\s)@([A-Za-z0-9_./\\-]+)/g;
const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".arch", ".dancoder"]);

const IMAGE_MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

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
 * Expands @path/to/file, @path/to/folder, and @path/to/image.png references safely.
 */
export function expandFileMentions(
  input: string,
  workspaceRoot: string,
  maxBytesPerFile = 16384,
): { expandedText: string; attachments: FileAttachment[]; images: ImageAttachment[] } {
  const attachments: FileAttachment[] = [];
  const images: ImageAttachment[] = [];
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
        const ext = path.extname(abs).toLowerCase();
        const mimeType = IMAGE_MIME_MAP[ext];
        if (mimeType) {
          // Multimodal image attachment (up to 8MB)
          if (stat.size <= 8 * 1024 * 1024) {
            const b64 = fs.readFileSync(abs).toString("base64");
            images.push({
              path: rawRel,
              mimeType,
              dataUrl: `data:${mimeType};base64,${b64}`,
            });
          }
          continue;
        }
        const toRead = Math.min(stat.size, maxBytesPerFile + 1);
        const buf = Buffer.alloc(toRead);
        const fd = fs.openSync(abs, "r");
        let bytesRead = 0;
        try {
          bytesRead = fs.readSync(fd, buf, 0, toRead, 0);
        } finally {
          fs.closeSync(fd);
        }
        const slice = buf.subarray(0, bytesRead);
        // Skip binary files containing NUL bytes so we don't inject garbled binary into prompts
        if (slice.subarray(0, Math.min(bytesRead, 4096)).includes(0)) {
          continue;
        }
        const truncated = stat.size > maxBytesPerFile || bytesRead > maxBytesPerFile;
        const content = truncated
          ? slice.subarray(0, Math.min(bytesRead, maxBytesPerFile)).toString("utf8") + "\n...[truncated]"
          : slice.toString("utf8");
        attachments.push({ path: rawRel, content, truncated });
      }
    } catch {
      // Ignore invalid or outside-workspace mentions
    }
  }

  if (attachments.length === 0) {
    return { expandedText: input, attachments, images };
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
    images,
  };
}
