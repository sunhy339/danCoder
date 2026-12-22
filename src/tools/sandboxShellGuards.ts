const CATASTROPHIC_PATTERNS: RegExp[] = [
  /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+\/(\s|$)/i,
  /\brm\s+-[a-z]*f[a-z]*r[a-z]*\s+\/(\s|$)/i,
  /\b(?:del|rd|rmdir)\s+\/s\s+\/q\s+[a-z]:\\(?:\s|$|["'])/i,
  /(?:^|[|;&\n({])\s*(?:Remove-Item|rm|ri|del|rd|rmdir)\b[^|;&\n}]*-(?:Recurse|Force)\b[^|;&\n}]*(?:[a-z]:\\(?:\s|$|["'])|\/(?:\s|$))/i,
  /\bformat\s+[a-z]:/i,
  /\bFormat-Volume\b/i,
  /\bClear-Disk\b/i,
  /\bmkfs\./i,
  /\bdd\s+if=.*of=\/dev\//i,
];

const SENSITIVE_MUTATION_TARGETS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /(?:>|>>|\b(?:Set-Content|Add-Content|Out-File|Remove-Item|rm|del|mv|cp|tee|sed\s+-i)\b)[^|;&\n]*(?:(?:~|\$HOME|\$env:USERPROFILE|%USERPROFILE%)[\\\/]\.(?:ssh|aws|gnupg|kube)\b|\/etc\/(?:passwd|shadow|sudoers)\b|[a-z]:\\Windows\\System32\\)/i,
    reason: "Modifying or deleting host credentials or OS system paths is blocked by sandbox policy",
  },
  {
    pattern: /(?:>|>>|\b(?:Set-Content|Add-Content|Out-File|Remove-Item|rm|del)\b)[^|;&\n]*\.dancoder[\\\/](?:settings|trusted-workspaces)\.json\b/i,
    reason: "Mutating DanCoder security/permission configuration via shell is blocked by sandbox policy",
  },
];

/**
 * Normalizes alternative PowerShell parameter-prefix characters (en-dash, em-dash,
 * horizontal bar, and Windows PowerShell `/Param` flags) to ASCII `-` for security matching.
 */
export function normalizePowerShellAltDashes(command: string): string {
  return command
    .replace(/[\u2013\u2014\u2015]/g, "-")
    .replace(/(\s)\/([a-zA-Z][a-zA-Z0-9_-]*)/g, "$1-$2");
}

export function isCatastrophicCommand(command: string): boolean {
  const normalized = normalizePowerShellAltDashes(command);
  return CATASTROPHIC_PATTERNS.some((re) => re.test(command) || re.test(normalized));
}

export function getSensitiveTargetMutationBlockReason(command: string): string | null {
  const normalized = normalizePowerShellAltDashes(command);
  for (const { pattern, reason } of SENSITIVE_MUTATION_TARGETS) {
    if (pattern.test(command) || pattern.test(normalized)) return reason;
  }
  return null;
}

const DESTRUCTIVE_WARNING_PATTERNS: Array<{ pattern: RegExp; warning: string }> = [
  { pattern: /\bgit\s+reset\s+--hard\b/i, warning: "May discard uncommitted changes" },
  { pattern: /\bgit\s+push\b[^|;&\n]*\s+(--force|--force-with-lease|-f)\b/i, warning: "May overwrite remote git history" },
  { pattern: /\bgit\s+clean\b(?![^|;&\n]*(?:-[a-zA-Z]*n|--dry-run))[^|;&\n]*-[a-zA-Z]*f/i, warning: "May permanently delete untracked files" },
  { pattern: /\bgit\s+(?:checkout|restore)\s+(?:--\s+)?\.[ \t]*(?:$|[;&|\n])/i, warning: "May discard all working tree changes" },
  { pattern: /\bgit\s+stash\s+(?:drop|clear)\b/i, warning: "May permanently remove stashed changes" },
  { pattern: /\bgit\s+branch\s+(?:-D\b|--delete\s+--force|--force\s+--delete)/i, warning: "May force-delete a git branch" },
  { pattern: /\bgit\s+(?:commit|push|merge)\b[^;&|\n]*--no-verify\b/i, warning: "May skip git safety hooks" },
  { pattern: /(?:^|[|;&\n({])\s*(?:Remove-Item|rm|del|rd|rmdir|ri)\b[^|;&\n}]*-Recurse\b/i, warning: "May recursively remove files" },
  { pattern: /(?:^|[;&|\n]\s*)rm\s+-[a-zA-Z]*[rR]/, warning: "May recursively remove files" },
  { pattern: /\b(?:DROP|TRUNCATE)\s+(?:TABLE|DATABASE|SCHEMA)\b/i, warning: "May drop or truncate database objects" },
  { pattern: /\b(?:Stop-Computer|Restart-Computer)\b/i, warning: "Will shut down or restart the machine" },
  { pattern: /\bClear-RecycleBin\b/i, warning: "Permanently deletes recycled files" },
  { pattern: /\bkubectl\s+delete\b/i, warning: "May delete Kubernetes resources" },
  { pattern: /\bterraform\s+destroy\b/i, warning: "May destroy Terraform infrastructure" },
];

const DANGEROUS_SHELL_PRIMITIVES: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /(?:^|[|;&\n({])\s*(?:Invoke-Expression|iex)\b/i, reason: "Uses Invoke-Expression (arbitrary code execution)" },
  { pattern: /\b(?:powershell|pwsh)(?:\.exe)?\b[^|;&\n]*\s+[-/\u2013\u2014]e(?:nc(?:odedcommand)?)?\b/i, reason: "Uses encoded PowerShell command" },
  { pattern: /\b(?:Start-Process|saps)\b[^|;&\n]*[-/\u2013\u2014]v(?:erb)?(?:\s+|:)['"`]?runas\b/i, reason: "Requests elevated privileges (RunAs)" },
  { pattern: /\bStart-BitsTransfer\b/i, reason: "Downloads files via BITS transfer" },
  { pattern: /\bcertutil(?:\.exe)?\b[^|;&\n]*[-/]urlcache\b/i, reason: "Downloads from URL via certutil" },
  { pattern: /\bbitsadmin(?:\.exe)?\b[^|;&\n]*\/transfer\b/i, reason: "Downloads files via bitsadmin" },
  { pattern: /\b(?:Register-ScheduledTask|Set-ScheduledTask)\b/i, reason: "Creates or modifies scheduled tasks" },
  { pattern: /\bschtasks(?:\.exe)?\b[^|;&\n]*[-/](?:create|change)\b/i, reason: "Creates or modifies scheduled tasks" },
  { pattern: /\bAdd-Type\b/i, reason: "Compiles and loads .NET code at runtime" },
  { pattern: /\bNew-Object\b[^|;&\n]*[-/\u2013\u2014]com(?:object)?\b/i, reason: "Instantiates a COM object" },
  { pattern: /(?:^|[|;&\n({])\s*(?:Invoke-Item|ii)\b/i, reason: "Invokes default OS file handler (ShellExecute)" },
];

/**
 * Detects high-risk shell execution primitives (download cradles, eval/iex,
 * encoded payloads, privilege escalation, persistence) that must NEVER be
 * silently auto-approved via coarse prefix allow rules.
 */
export function hasDangerousShellPrimitive(command: string): string | null {
  const normalized = normalizePowerShellAltDashes(command);
  for (const { pattern, reason } of DANGEROUS_SHELL_PRIMITIVES) {
    if (pattern.test(command) || pattern.test(normalized)) return reason;
  }
  return null;
}

/**
 * Returns a human-readable warning for potentially destructive commands,
 * or null if no known destructive pattern matches.
 */
export function getDestructiveCommandWarning(command: string): string | null {
  const normalized = normalizePowerShellAltDashes(command);
  for (const { pattern, warning } of DESTRUCTIVE_WARNING_PATTERNS) {
    if (pattern.test(command) || pattern.test(normalized)) return warning;
  }
  const primitive = hasDangerousShellPrimitive(command);
  if (primitive) return primitive;
  return null;
}

/**
 * Interprets command exit codes semantically for common CLI utilities where
 * non-zero exit codes signal informational outcomes rather than failures
 * (e.g. grep/rg/findstr exit 1 = no matches; Windows robocopy 0-7 = success).
 */
export function interpretShellExitCode(
  command: string,
  exitCode: number,
  platform: NodeJS.Platform = process.platform,
): { isError: boolean; note?: string } {
  const segments = command
    .split(/[;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const lastSeg = segments[segments.length - 1] ?? command.trim();
  const stripped = lastSeg.replace(/^[&.]\s+/, "");
  const firstToken = stripped.split(/\s+/)[0] ?? "";
  const unquoted = firstToken.replace(/^["']|["']$/g, "");
  const base = (unquoted.split(/[\\/]/).pop() ?? unquoted).toLowerCase().replace(/\.exe$/, "");

  if (base === "grep" || base === "rg" || base === "findstr") {
    if (exitCode === 1) return { isError: false, note: "No matches found" };
    return { isError: exitCode >= 2 };
  }
  if (base === "robocopy") {
    if (exitCode >= 0 && exitCode < 8) {
      return {
        isError: false,
        note: exitCode === 0 ? "No files copied (already in sync)" : "Robocopy completed without errors",
      };
    }
    return { isError: true };
  }
  if (platform !== "win32" && base === "diff") {
    if (exitCode === 1) return { isError: false, note: "Files differ" };
    return { isError: exitCode >= 2 };
  }
  return { isError: exitCode !== 0 };
}

export function createBoundedStreamCollector(maxBytes: number, onOutput?: (chunk: string) => void) {
  let content = "";
  let bytes = 0;
  let truncated = false;
  return {
    push(buf: Buffer) {
      const text = buf.toString("utf8");
      onOutput?.(text);
      if (truncated) return;
      if (bytes + buf.byteLength <= maxBytes) {
        content += text;
        bytes += buf.byteLength;
      } else {
        const remaining = Math.max(0, maxBytes - bytes);
        if (remaining > 0) content += buf.subarray(0, remaining).toString("utf8");
        truncated = true;
        content += `\n...[output truncated after ${maxBytes} bytes]`;
      }
    },
    appendNote(note: string) {
      content += note;
    },
    value() {
      return content;
    },
  };
}

export function wrapPowerShellCommand(command: string, withChcp: boolean): string {
  const utf8Setup =
    "$__dcUtf8 = New-Object System.Text.UTF8Encoding $false; [Console]::InputEncoding = $__dcUtf8; [Console]::OutputEncoding = $__dcUtf8; $OutputEncoding = $__dcUtf8; $global:LASTEXITCODE = $null; $global:__dcOk = $true; ";
  const prefix = withChcp ? `chcp 65001 >$null; ${utf8Setup}` : utf8Setup;
  return `${prefix}& {\n${command}\n$global:__dcOk = $?\n}; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $global:__dcOk) { exit 1 }`;
}
