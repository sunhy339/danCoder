import fs from "node:fs";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import type { DanCoderConfig, PermissionMode } from "../contracts/types.js";
import { isWorkspaceTrusted } from "../core/workspaceTrust.js";
import type { LspServerStatusEntry } from "../extensions/lspDiscovery.js";

export interface DoctorReport {
  nodeVersion: string;
  platform: string;
  arch: string;
  binaries: {
    git: string;
    ripgrep: string;
    python: string;
    docker: string;
    browserSmoke: string;
  };
  provider: {
    name: string;
    model: string;
    effort: string;
    fastModel: string | null;
    fallbackModel: string | null;
    verifierModel: string | null;
    verifierProvider: string | null;
    proxyMode: string;
    proxyUrl: string | null;
  };
  security: {
    permissionMode: PermissionMode;
    sandboxMode: string;
    workspaceTrusted: boolean;
    autoVerify: boolean;
    verifyCommands: string[];
  };
  tools: { active: number; deferred: number };
  agentTeamEnabled: boolean;
  lsp: { runningCount: number; servers: LspServerStatusEntry[] };
  mcpSummary: string;
  workspaceRoot: string;
  sessionsDir: string;
  warnings: string[];
}

export interface DoctorSummaryParams {
  config: DanCoderConfig;
  providerName: string;
  activeToolsCount: number;
  deferredToolsCount: number;
  agentTeamEnabled: boolean;
  permissionMode?: PermissionMode;
  lspServers?: LspServerStatusEntry[];
  mcpSummary?: string;
}

function probeBrowserSmokeBinary(): string {
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  const found = candidates.find((p) => fs.existsSync(p));
  if (found) return `OK (${path.basename(found)})`;
  return "NO_SYSTEM_BROWSER (Playwright bundled only)";
}

function assembleDoctorReport(
  params: DoctorSummaryParams,
  binaries: DoctorReport["binaries"],
): DoctorReport {
  const workspaceTrusted = isWorkspaceTrusted(params.config.workspaceRoot);
  const verifyCommands = params.config.verifyCommands ?? [];
  const lspServers = params.lspServers ?? [];
  const runningLsp = lspServers.filter((s) => s.active).length;
  const mcpSummary = params.mcpSummary ?? "(not queried)";
  const warnings: string[] = [];

  if (binaries.git === "MISSING") warnings.push("git is not on PATH; Git review, checkpoints, and worktree isolation are limited.");
  if (binaries.ripgrep === "MISSING") warnings.push("ripgrep (rg) is not installed; glob/grep will use slower JS fallback.");
  if (!workspaceTrusted) warnings.push("Workspace is currently UNTRUSTED; project hooks, plugins, and project verifyCommands are blocked until trusted.");
  if (params.config.verifierProvider) {
    const foundProfile = (params.config.providers ?? []).some(
      (p) => p.name.toLowerCase() === params.config.verifierProvider!.trim().toLowerCase(),
    );
    if (!foundProfile) {
      warnings.push(`verifierProvider "${params.config.verifierProvider}" does not match any configured provider profile.`);
    }
  }
  if (mcpSummary.includes("[error]")) {
    warnings.push("One or more MCP servers failed to connect (see MCP status).");
  }

  return {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    binaries,
    provider: {
      name: params.providerName,
      model: params.config.model,
      effort: params.config.reasoningEffort,
      fastModel: params.config.fastModel ?? null,
      fallbackModel: params.config.fallbackModel ?? null,
      verifierModel: params.config.verifierModel ?? null,
      verifierProvider: params.config.verifierProvider ?? null,
      proxyMode: params.config.proxyMode ?? "system",
      proxyUrl: params.config.proxyUrl ?? null,
    },
    security: {
      permissionMode: params.permissionMode ?? params.config.permissionMode,
      sandboxMode: params.config.sandboxMode,
      workspaceTrusted,
      autoVerify: Boolean(params.config.autoVerify),
      verifyCommands,
    },
    tools: { active: params.activeToolsCount, deferred: params.deferredToolsCount },
    agentTeamEnabled: params.agentTeamEnabled,
    lsp: { runningCount: runningLsp, servers: lspServers },
    mcpSummary,
    workspaceRoot: params.config.workspaceRoot,
    sessionsDir: params.config.sessionsDir,
    warnings,
  };
}

function probeBinaryAsync(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: "utf8", timeout: 2500, windowsHide: true }, (err, stdout) => {
      if (err) {
        resolve("MISSING");
        return;
      }
      resolve(`OK (${(stdout || "").trim().split(/\r?\n/)[0]?.slice(0, 48) || "installed"})`);
    });
  });
}

/**
 * Non-blocking async environment & harness health diagnostics for HTTP `/api/doctor`.
 */
export async function buildDoctorReportAsync(params: DoctorSummaryParams): Promise<DoctorReport> {
  const [git, ripgrep, python, docker] = await Promise.all([
    probeBinaryAsync("git", ["--version"]),
    probeBinaryAsync("rg", ["--version"]),
    probeBinaryAsync("python", ["--version"]),
    probeBinaryAsync("docker", ["--version"]),
  ]);
  return assembleDoctorReport(params, {
    git,
    ripgrep,
    python,
    docker,
    browserSmoke: probeBrowserSmokeBinary(),
  });
}

/**
 * Structured environment & harness health diagnostics for `/doctor`.
 */
export function buildDoctorReport(params: DoctorSummaryParams): DoctorReport {
  const probe = (cmd: string, args: string[]): string => {
    try {
      const out = execFileSync(cmd, args, {
        encoding: "utf8",
        timeout: 2500,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      return `OK (${out.trim().split(/\r?\n/)[0]?.slice(0, 48) || "installed"})`;
    } catch {
      return "MISSING";
    }
  };
  return assembleDoctorReport(params, {
    git: probe("git", ["--version"]),
    ripgrep: probe("rg", ["--version"]),
    python: probe("python", ["--version"]),
    docker: probe("docker", ["--version"]),
    browserSmoke: probeBrowserSmokeBinary(),
  });
}

export function buildDoctorHarnessChecks(r: DoctorReport): Array<{
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  detail: string;
}> {
  const lspDetail =
    r.lsp.servers.length === 0
      ? "未配置外部 LSP（TypeScript 内置引擎可用）"
      : `${r.lsp.runningCount}/${r.lsp.servers.length} 活跃 (${r.lsp.servers.map((s) => `${s.languageId}:${s.active ? "active" : s.available ? s.source : "missing"}`).join(", ")})`;
  const out: Array<{ id: string; label: string; status: "pass" | "warn" | "fail"; detail: string }> = [
    {
      id: "ripgrep",
      label: "高速检索 (ripgrep)",
      status: r.binaries.ripgrep === "MISSING" ? "warn" : "pass",
      detail: r.binaries.ripgrep === "MISSING" ? "未安装 rg（将使用 JS 回退检索）" : r.binaries.ripgrep,
    },
    {
      id: "security",
      label: "安全与信任护栏",
      status: r.security.workspaceTrusted ? "pass" : "warn",
      detail: `模式=${r.security.permissionMode} · 沙箱=${r.security.sandboxMode} · 工作区信任=${r.security.workspaceTrusted ? "已信任" : "未信任"}`,
    },
    {
      id: "verifier",
      label: "独立验收门禁",
      status: r.warnings.some((w) => w.includes("verifierProvider")) ? "warn" : "pass",
      detail: `autoVerify=${r.security.autoVerify ? "ON" : "OFF"} · model=${r.provider.verifierModel ?? "(沿用主模型)"} · provider=${r.provider.verifierProvider ?? "(当前渠道)"}`,
    },
    {
      id: "lsp",
      label: "LSP 语言服务",
      status: "pass",
      detail: lspDetail,
    },
  ];
  if (r.mcpSummary.includes("[error]")) {
    out.push({ id: "mcp", label: "MCP 扩展连接", status: "warn", detail: "存在连接失败的 MCP 服务，请在 MCP 面板查看" });
  }
  return out;
}

export function formatDoctorReport(r: DoctorReport): string {
  const lspSummary =
    r.lsp.servers.length === 0
      ? "none configured"
      : `${r.lsp.runningCount}/${r.lsp.servers.length} active (${r.lsp.servers.map((s) => `${s.languageId}:${s.active ? "active" : s.available ? s.source : "missing"}`).join(", ")})`;
  const lines = [
    "DanCoder Environment Diagnostics (/doctor):",
    `  Node.js       : ${r.nodeVersion} (${r.platform} ${r.arch})`,
    `  Git           : ${r.binaries.git}`,
    `  ripgrep (rg)  : ${r.binaries.ripgrep}`,
    `  Python        : ${r.binaries.python}`,
    `  Docker        : ${r.binaries.docker}`,
    `  Web Smoke     : ${r.binaries.browserSmoke}`,
    `  Provider      : ${r.provider.name} | model=${r.provider.model} | effort=${r.provider.effort}`,
    `  Fast / Fallback: fast=${r.provider.fastModel ?? "(inherit)"} | fallback=${r.provider.fallbackModel ?? "(disabled)"}`,
    `  Verifier Gate : autoVerify=${r.security.autoVerify ? "ON" : "OFF"} | model=${r.provider.verifierModel ?? "(inherit)"} | provider=${r.provider.verifierProvider ?? "(active)"}`,
    `  Security      : mode=${r.security.permissionMode} | sandbox=${r.security.sandboxMode} | trusted=${r.security.workspaceTrusted ? "YES" : "NO"}`,
    `  Verify Cmds   : ${r.security.verifyCommands.length > 0 ? r.security.verifyCommands.join(" ; ") : "(auto-detect)"}`,
    `  Proxy         : ${r.provider.proxyMode}${r.provider.proxyUrl ? ` (${r.provider.proxyUrl})` : ""}`,
    `  Tools         : ${r.tools.active} active, ${r.tools.deferred} deferred`,
    `  LSP Servers   : ${lspSummary}`,
    `  Agent Team    : ${r.agentTeamEnabled ? "ON" : "OFF"}`,
    `  Workspace     : ${r.workspaceRoot}`,
    `  Sessions Dir  : ${r.sessionsDir}`,
  ];
  if (r.warnings.length > 0) {
    lines.push("  Warnings:");
    for (const w of r.warnings) lines.push(`    - ${w}`);
  }
  return lines.join("\n");
}

/**
 * Environment diagnostics summary for `/doctor`.
 */
export function buildDoctorSummary(params: DoctorSummaryParams): string {
  return formatDoctorReport(buildDoctorReport(params));
}
