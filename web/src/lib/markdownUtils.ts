export type ClassifiedHref =
  | { kind: "unsafe"; href: "" }
  | { kind: "anchor"; href: string }
  | { kind: "external"; href: string }
  | { kind: "workspace_file"; href: string };

const UNSAFE_SCHEME_RE = /^\s*(?:javascript|vbscript|data|file):/i;
const EXTERNAL_SCHEME_RE = /^(?:https?:|mailto:|tel:)/i;
const MERMAID_HEADER_RE =
  /^(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|gitGraph|mindmap|timeline|requirementDiagram|quadrantChart|xychart-beta|sankey-beta|block-beta|architecture-beta|kanban)\b/i;

/**
 * Classifies and sanitizes a Markdown link href.
 * Rejects dangerous executable schemes (javascript:, vbscript:, data:).
 */
export function sanitizeMarkdownHref(rawHref?: string): ClassifiedHref {
  const trimmed = (rawHref ?? "").trim();
  if (!trimmed) return { kind: "unsafe", href: "" };
  // Allow file:// workspace links only when normalized safely into workspace_file,
  // while strictly blocking javascript:, vbscript:, and data: URIs.
  if (/^\s*(?:javascript|vbscript|data):/i.test(trimmed)) {
    return { kind: "unsafe", href: "" };
  }
  if (trimmed.startsWith("#")) {
    return { kind: "anchor", href: trimmed };
  }
  if (EXTERNAL_SCHEME_RE.test(trimmed)) {
    return { kind: "external", href: trimmed };
  }
  const normalized = trimmed.replace(/^file:\/\/\/?/i, "");
  if (!normalized || UNSAFE_SCHEME_RE.test(normalized)) {
    return { kind: "unsafe", href: "" };
  }
  return { kind: "workspace_file", href: normalized };
}

/**
 * Resolves a Markdown image source into either a safe direct URL or `/workspace-preview/...`.
 * Returns null for unsafe executable schemes.
 */
export function resolveWorkspaceImageSrc(rawSrc?: string): string | null {
  const trimmed = (rawSrc ?? "").trim();
  if (!trimmed) return null;
  if (/^\s*(?:javascript|vbscript):/i.test(trimmed)) return null;
  if (/^data:(?!image\/)/i.test(trimmed)) return null;

  if (/^(?:https?:|data:image\/|blob:|\/api\/preview\/|\/workspace-preview\/)/i.test(trimmed)) {
    return trimmed;
  }

  const cleaned = trimmed
    .replace(/^file:\/\/\/?/i, "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
  if (!cleaned) return null;

  return `/api/preview/${cleaned
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/")}`;
}

/**
 * Detects whether a fenced plaintext code block actually contains a Mermaid diagram.
 */
export function looksLikeMermaidDiagram(code: string): boolean {
  const firstLine = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith("%%"));
  return firstLine ? MERMAID_HEADER_RE.test(firstLine) : false;
}
