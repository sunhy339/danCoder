import path from "node:path";

export interface StaticQualityFinding {
  code:
    | "XSS_INNER_HTML"
    | "UNAUTH_API_NAV"
    | "PATH_TRAVERSAL_RISK"
    | "LAZY_STUB_PLACEHOLDER"
    | "CRAMMED_MULTI_STATEMENT_LINES";
  message: string;
}

const SOURCE_CODE_EXTS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".py",
  ".java",
  ".kt",
  ".go",
  ".rs",
  ".cs",
  ".cpp",
  ".cc",
  ".c",
  ".h",
  ".hpp",
]);

const WEB_SOURCE_EXTS = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".htm"]);

function isSkippedGeneratedOrMinifiedPath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/").toLowerCase();
  const base = path.posix.basename(norm);
  if (
    base.endsWith(".min.js") ||
    base.endsWith(".min.css") ||
    base.endsWith(".bundle.js") ||
    base.endsWith(".d.ts") ||
    norm.includes("/dist/") ||
    norm.includes("/build/") ||
    norm.includes("/vendor/") ||
    norm.includes("/node_modules/")
  ) {
    return true;
  }
  return false;
}

function isTestPath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/").toLowerCase();
  return (
    norm.includes("/__tests__/") ||
    norm.includes("/test/") ||
    norm.includes("/tests/") ||
    /\.(test|spec)\.[a-z0-9]+$/i.test(norm)
  );
}

/**
 * Layer-3 deterministic write_file guard:
 * Rejects pseudo-minified / single-line-packed human source files (e.g. an entire 1KB app.js or index.html
 * crammed onto 1-2 lines), preventing unreadable code dumps without bloating the system prompt.
 */
export function checkMinifiedSourceGuard(filePath: string, content: string): string | null {
  if (!content || content.length <= 400) return null;
  if (isSkippedGeneratedOrMinifiedPath(filePath)) return null;

  const ext = path.extname(filePath).toLowerCase();
  if (!SOURCE_CODE_EXTS.has(ext)) return null;

  const nonEmptyLines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (nonEmptyLines.length === 0) return null;

  // Strip long base64 / data-URI / SVG path strings so legitimate inline assets don't false-positive
  const strippedLines = nonEmptyLines.map((l) =>
    l
      .replace(/data:[^"'\s)]+;base64,[A-Za-z0-9+/=]{80,}/g, "DATA_URI")
      .replace(/\bd="[^"]{120,}"/g, 'd="SVG_PATH"'),
  );

  const avgLen =
    strippedLines.reduce((sum, l) => sum + l.length, 0) / strippedLines.length;
  const maxLen = strippedLines.reduce((m, l) => Math.max(m, l.length), 0);

  const isHtml = ext === ".html" || ext === ".htm";
  const isCss = ext === ".css" || ext === ".scss";

  let packedMultiStmt = false;
  if (nonEmptyLines.length <= 2 && maxLen > 360) {
    const joined = strippedLines.join(" ");
    if (isHtml) {
      const tagCount = (joined.match(/<[a-z!/][^>]*>/gi) || []).length;
      packedMultiStmt = tagCount >= 6;
    } else if (isCss) {
      const braceCount = (joined.match(/\{/g) || []).length;
      packedMultiStmt = braceCount >= 3;
    } else {
      const semiCount = (joined.match(/;/g) || []).length;
      packedMultiStmt = semiCount >= 3;
    }
  } else if (
    (nonEmptyLines.length <= 40 && ((avgLen > 175 && maxLen > 320) || avgLen > 240)) ||
    (nonEmptyLines.length > 40 && ((avgLen > 180 && maxLen > 260) || avgLen > 220))
  ) {
    const joined = strippedLines.join("\n");
    const semiOrTagCount = isHtml
      ? (joined.match(/<[a-z!/][^>]*>/gi) || []).length
      : (joined.match(/;|\{/g) || []).length;
    const minDensity = nonEmptyLines.length > 40 ? 2.5 : 3;
    packedMultiStmt = semiOrTagCount >= nonEmptyLines.length * minDensity;
  }

  if (!packedMultiStmt) return null;

  return (
    `Guard blocked write_file(${filePath}): file appears minified or packed onto ${nonEmptyLines.length} line(s) ` +
    `(${content.length} chars, avg ${Math.round(avgLen)} chars/line). ` +
    `Rewrite ${filePath} as clean, human-readable, properly indented multi-line source code.`
  );
}

/**
 * Layer-3 zero-latency static quality & security diagnostics (<1ms):
 * Detects high-confidence web/backend footguns right after write_file / edit_file so the agent
 * self-repairs immediately without waiting for manual review.
 */
export function collectStaticQualityDiagnostics(
  filePath: string,
  content: string,
): StaticQualityFinding[] {
  if (!content || isSkippedGeneratedOrMinifiedPath(filePath) || isTestPath(filePath)) {
    return [];
  }
  const ext = path.extname(filePath).toLowerCase();
  if (!SOURCE_CODE_EXTS.has(ext)) return [];

  const findings: StaticQualityFinding[] = [];

  // 0. Polyglot anti-laziness stub / ellipsis omission detection (works across JS/TS/Py/Java/Go/Rust/C#/C++)
  const lazyStubMatch = content.match(
    /(?:(?:\/\/|#|\/\*)\s*(?:\.{3}\s*(?:rest\s+of|remaining|unchanged|existing\s+code|same\s+as\s+before|omitted|implement\s+here)|TODO\s*:?\s*(?:implement|finish|complete|fill\s+in)\b)|\bthrow\s+new\s+(?:Error|UnsupportedOperationException|NotImplementedException)\(\s*['"`](?:not\s+implemented|todo|unimplemented)['"`]\s*\)|\braise\s+NotImplementedError\b|\b(?:todo|unimplemented)!\s*\(|\bpass\s+#\s*TODO\b)/i,
  );
  if (lazyStubMatch) {
    findings.push({
      code: "LAZY_STUB_PLACEHOLDER",
      message:
        `Unfinished stub/placeholder detected in ${filePath} ("${lazyStubMatch[0].trim().slice(0, 60)}"). ` +
        `Write the complete, runnable implementation instead of ellipsis omissions or TODO/NotImplemented stubs.`,
    });
  }

  // 0b. Multi-statement crammed-lines readability guard (catches 50-300 line files where 3+ statements are packed per line)
  const nonEmptyLines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (nonEmptyLines.length >= 20) {
    const isHtml = ext === ".html" || ext === ".htm";
    const isCss = ext === ".css" || ext === ".scss";
    const stripped = nonEmptyLines.map((l) =>
      l
        .replace(/data:[^"'\s)]+;base64,[A-Za-z0-9+/=]{80,}/g, "DATA_URI")
        .replace(/\bd="[^"]{120,}"/g, 'd="SVG_PATH"'),
    );
    const avgLen = stripped.reduce((s, l) => s + l.length, 0) / stripped.length;
    const minLineLen = isCss ? 90 : 105;
    const minAvgLen = isCss ? 95 : 105;
    const denseLines = stripped.filter((l) => {
      if (l.length < minLineLen) return false;
      const count = isHtml
        ? (l.match(/<[a-z!/][^>]*>/gi) || []).length
        : (l.match(/;|\{/g) || []).length;
      return count >= (isHtml ? 5 : 3);
    }).length;
    if (avgLen > minAvgLen && denseLines >= Math.max(isCss ? 6 : 8, Math.ceil(stripped.length * (isCss ? 0.25 : 0.28)))) {
      findings.push({
        code: "CRAMMED_MULTI_STATEMENT_LINES",
        message:
          `Low readability in ${filePath}: ${denseLines}/${stripped.length} lines cram 3+ statements/blocks onto one line (avg ${Math.round(avgLen)} chars/line). ` +
          `Format with standard one-statement-per-line indentation for human maintainability.`,
      });
    }
  }

  if (!WEB_SOURCE_EXTS.has(ext)) return findings;

  // 1. Dynamic innerHTML / outerHTML XSS sink (interpolated template literal, .map(...`...${}...`), or '+' concat)
  const hasUnsafeInnerHtml =
    /\.(?:innerHTML|outerHTML)\s*(?:\+?=)\s*(?:[^;\n]*`[^`]*\$\{[^}]+\}[^`]*`|[^;\n]*\+[^;\n]+)/.test(
      content,
    );
  const hasExplicitSanitizer = /\b(?:escapeHtml|escHtml|DOMPurify\.sanitize|sanitizeHtml)\s*\(/.test(
    content,
  );
  if (hasUnsafeInnerHtml && !hasExplicitSanitizer) {
    findings.push({
      code: "XSS_INNER_HTML",
      message:
        `Potential DOM XSS in ${filePath}: dynamic interpolation/concatenation assigned to innerHTML/outerHTML. ` +
        `Build DOM nodes with textContent or escape dynamic strings explicitly.`,
    });
  }

  // 2. Browser navigation (location.href / window.open) directly to /api/* in a Bearer-auth frontend
  const usesBearerAuth = /\bAuthorization\b/i.test(content) && /\bBearer\b/i.test(content);
  const navigatesToApi =
    /(?:window\.)?location(?:\.href)?\s*=\s*['"`][^'"`]*\/api\/|window\.open\(\s*['"`][^'"`]*\/api\//.test(
      content,
    );
  if (usesBearerAuth && navigatesToApi) {
    findings.push({
      code: "UNAUTH_API_NAV",
      message:
        `Auth mismatch in ${filePath}: navigating via location.href/window.open to /api/* does NOT send Authorization: Bearer headers and will fail with 401 in the browser. ` +
        `Use fetch(..., { headers: { Authorization } }) + Blob download or a short-lived signed download token.`,
    });
  }

  // 3. Unchecked path.join with user/storage key in Node backend files
  const isNodeBackend = /\bfrom\s+['"]node:(?:fs|path)['"]|\brequire\(['"](?:fs|path)['"]\)/.test(
    content,
  );
  const hasDynamicJoin = /\bpath\.join\([^)\n]*(?:key|req\.|params\.|query\.|filename|filePath)[^)\n]*\)/i.test(
    content,
  );
  const hasBoundaryCheck =
    /\bpath\.resolve\(/.test(content) &&
    /\.startsWith\(|\bpath\.relative\(/.test(content);
  if (isNodeBackend && hasDynamicJoin && !hasBoundaryCheck) {
    findings.push({
      code: "PATH_TRAVERSAL_RISK",
      message:
        `Path safety warning in ${filePath}: dynamic path.join(...) detected without a path.resolve(...) + startsWith/relative boundary check.`,
    });
  }

  return findings;
}

export function formatStaticQualityDiagnostics(filePath: string, content: string): string {
  const findings = collectStaticQualityDiagnostics(filePath, content);
  if (findings.length === 0) return "";
  const lines = findings.map((f) => `- [${f.code}] ${f.message}`);
  return `\n\n<quality-diagnostics note="Auto-detected by post-write static guard — fix real defects before finishing">\n${lines.join("\n")}\n</quality-diagnostics>`;
}
