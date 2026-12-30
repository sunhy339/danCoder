import path from "node:path";
import { getDestructiveCommandWarning } from "./sandboxShellGuards.js";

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
  if (lower.startsWith(".husky/") || lower.includes("/.husky/")) {
    return "Protected repository git hook (.husky/*)";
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

const GIT_GLOBAL_OPTS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
]);

function tokenizeShellSegment(segment: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function checkGitSegmentHardBlock(tokens: string[]): string | null {
  if (tokens.length === 0) return null;
  let idx = 0;
  // Skip leading env assignments (FOO=bar) or wrapper words (env, command, sudo, PowerShell &)
  while (idx < tokens.length) {
    const t = tokens[idx]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) || t === "env" || t === "command" || t === "sudo" || t === "&") {
      idx++;
      continue;
    }
    break;
  }
  const bin = (tokens[idx] ?? "").replace(/\\/g, "/").split("/").pop()?.toLowerCase();
  if (bin !== "git" && bin !== "git.exe") return null;
  idx++;

  // Skip git global flags (-C dir, -c k=v, --no-pager, --git-dir=..., etc.) while blocking core.hooksPath overrides
  while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
    const flag = tokens[idx]!;
    if (flag === "-c" && idx + 1 < tokens.length) {
      if (/^core\.hookspath=/i.test(tokens[idx + 1]!)) {
        return "Overriding git core.hooksPath via -c is blocked by security policy";
      }
      idx += 2;
      continue;
    }
    if (/^-ccore\.hookspath=/i.test(flag)) {
      return "Overriding git core.hooksPath via -c is blocked by security policy";
    }
    if (GIT_GLOBAL_OPTS_WITH_VALUE.has(flag)) {
      idx += 2;
      continue;
    }
    idx += 1;
  }

  const sub = (tokens[idx] ?? "").toLowerCase();
  if (!sub) return null;
  const rest = tokens.slice(idx + 1);

  const isHookSub = sub === "commit" || sub === "push" || sub === "merge" || sub === "cherry-pick" || sub === "am";
  if (isHookSub) {
    let pastDashDash = false;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === "--") {
        pastDashDash = true;
        continue;
      }
      if (pastDashDash) continue;
      if (arg === "--no-verify") {
        return "Bypassing git safety hooks (--no-verify) is blocked by security policy";
      }
      // Only `git commit -n` means `--no-verify` (merge -n is --no-stat, cherry-pick -n is --no-commit).
      // Also skip option values for `-m`/`-F`/`-C`/`-c` so `-m "-n"` or `-mn` never false-positives.
      if (sub === "commit") {
        if (arg === "-m" || arg === "-F" || arg === "-C" || arg === "-c") {
          i += 1;
          continue;
        }
        if (/^-[A-Za-z]+$/.test(arg)) {
          // Stop scanning bundled short flags at `m`/`F`/`C`/`c` since trailing chars are its value
          const beforeValOpt = arg.slice(1).split(/[mFCc]/)[0] ?? "";
          if (beforeValOpt.includes("n")) {
            return "Bypassing git safety hooks (-n / --no-verify) is blocked by security policy";
          }
        }
      }
    }
  }

  if (sub === "config") {
    if (rest.some((arg) => /^core\.hookspath$/i.test(arg.trim()))) {
      return "Modifying git core.hooksPath via git config is blocked by security policy";
    }
  }

  if (sub === "push") {
    let pastDashDash = false;
    const positionals: string[] = [];
    for (const arg of rest) {
      if (arg === "--") {
        pastDashDash = true;
        continue;
      }
      if (!pastDashDash && arg.startsWith("-")) {
        if (arg === "--force" || arg === "-f" || /^-[A-Za-z]*f[A-Za-z]*$/.test(arg)) {
          return "Force-pushing remote git history (git push --force / -f) requires explicit manual execution";
        }
        continue;
      }
      positionals.push(arg);
    }
    // Check refspecs like `git push origin +main` or `git push origin +HEAD:main`
    if (positionals.slice(1).some((p) => p.startsWith("+") && p.length > 1)) {
      return "Force-pushing remote git history via +refspec requires explicit manual execution";
    }
  }

  return null;
}

function splitShellSegmentsQuoteAware(command: string): string[] {
  const segments: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const prev = i > 0 ? command[i - 1] : "";
    if (quote) {
      cur += ch;
      if (ch === quote && prev !== "\\" && prev !== "`") quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "\r") {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      continue;
    }
    if (ch === "|" || ch === "&") {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      if (command[i + 1] === ch) i += 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

/**
 * High-impact git safety invariants enforced even in `bypass` mode so an autonomous
 * agent can never silently skip git hooks or force-overwrite remote git history.
 */
export function getHardBlockedShellReason(command: string): string | null {
  for (const segment of splitShellSegmentsQuoteAware(command)) {
    const tokens = tokenizeShellSegment(segment.trim());
    const reason = checkGitSegmentHardBlock(tokens);
    if (reason) return reason;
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
  /^(?:DANCODER_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|DEEPSEEK_API_KEY|OPENROUTER_API_KEY|TAVILY_API_KEY|BRAVE_API_KEY|AZURE_OPENAI_API_KEY|DASHSCOPE_API_KEY|MOONSHOT_API_KEY|ZHIPU_API_KEY|MINIMAX_API_KEY|SILICONFLOW_API_KEY|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|DATABASE_URL)$|(?:^|_)(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY|AUTH_TOKEN)$/i;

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
