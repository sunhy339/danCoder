import path from "node:path";
import { getDestructiveCommandWarning } from "./sandbox.js";

const PROTECTED_WRITE_BASENAMES = new Set([
  ".env",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
]);

const PROTECTED_WRITE_EXTS = new Set([".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"]);

/**
 * Returns a human-readable protection reason when `edit_file` / `write_file` targets
 * security-sensitive configuration, secrets, or git hook/config files so `auto-edit`
 * and coarse allow-rules can NEVER silently overwrite them without explicit approval.
 */
export function getProtectedWritePathReason(rawPath: string | undefined): string | null {
  if (!rawPath || typeof rawPath !== "string") return null;
  const norm = rawPath.replace(/\\/g, "/").replace(/^\.\//, "").trim();
  if (!norm) return null;
  const lower = norm.toLowerCase();
  const base = path.posix.basename(lower);

  if (PROTECTED_WRITE_BASENAMES.has(base) || base.startsWith(".env.")) {
    if (base === ".env.example" || base === ".env.sample" || base === ".env.template") return null;
    return `Protected secrets/credentials file (${base})`;
  }
  const ext = path.posix.extname(base);
  if (PROTECTED_WRITE_EXTS.has(ext)) {
    return `Protected private key / certificate file (${base})`;
  }
  if (lower === ".git/config" || lower.endsWith("/.git/config")) {
    return "Protected git configuration (.git/config)";
  }
  if (lower.startsWith(".git/hooks/") || lower.includes("/.git/hooks/")) {
    return "Protected git hook script (.git/hooks/*)";
  }
  if (lower.startsWith(".githooks/") || lower.includes("/.githooks/")) {
    return "Protected repository git hook (.githooks/*)";
  }
  if (
    lower === ".dancoder/settings.json" ||
    lower.endsWith("/.dancoder/settings.json") ||
    lower === ".dancoder/trusted-workspaces.json" ||
    lower.endsWith("/.dancoder/trusted-workspaces.json")
  ) {
    return "Protected DanCoder security/permission configuration";
  }
  return null;
}

const BYPASS_HARD_GUARD_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\bgit\s+(?:commit|push|merge)\b[^;&|\n]*--no-verify\b/i,
    reason: "Bypassing git safety hooks (--no-verify) is blocked by security policy",
  },
  {
    pattern: /\bgit\s+push\b[^|;&\n]*\s+(?:--force|-f)\b(?!-with-lease)/i,
    reason: "Force-pushing remote git history (git push --force / -f) requires explicit manual execution",
  },
];

/**
 * High-impact git safety invariants enforced even in `bypass` mode so an autonomous
 * agent can never silently skip git hooks or force-overwrite remote git history.
 */
export function getHardBlockedShellReason(command: string): string | null {
  for (const { pattern, reason } of BYPASS_HARD_GUARD_PATTERNS) {
    if (pattern.test(command)) return reason;
  }
  return null;
}

/**
 * Returns a warning string if the shell command is destructive and therefore MUST NOT
 * be silently auto-approved by coarse prefix allow-rules (e.g. `run_shell:git push`
 * must never auto-allow `git push --force`, `run_shell:git reset` must never auto-allow `--hard`).
 */
export function getNonAutoAllowableShellReason(command: string): string | null {
  return getDestructiveCommandWarning(command);
}

const LOCAL_SECRET_ENV_RE =
  /^(?:DANCODER_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|DEEPSEEK_API_KEY|OPENROUTER_API_KEY|TAVILY_API_KEY|BRAVE_API_KEY|AZURE_OPENAI_API_KEY)$/i;

/**
 * Strips DanCoder's own LLM provider API keys from child shell environments in `local` mode
 * (unless DANCODER_PASS_LLM_KEYS=1 is explicitly set) so untrusted project scripts/tests
 * cannot exfiltrate provider credentials while preserving normal project env vars.
 */
export function buildSafeLocalShellEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  const keepKeys = baseEnv.DANCODER_PASS_LLM_KEYS === "1";
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    if (!keepKeys && LOCAL_SECRET_ENV_RE.test(k)) continue;
    out[k] = v;
  }
  if (!out.PYTHONUTF8) out.PYTHONUTF8 = "1";
  if (!out.PYTHONIOENCODING) out.PYTHONIOENCODING = "utf-8";
  return out;
}
