import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type LocalRuntimeId = "antigravity" | "codex" | "gemini";

export interface LocalRuntimeDescriptor {
  id: LocalRuntimeId;
  name: string;
  binary: string;
  description: string;
  loginCommand: string[];
  logoutCommand?: string[];
  versionArgs: string[];
  installHint: string;
  defaultModels: string[];
}

export interface LocalRuntimeModelGroup {
  id: string;
  name: string;
  efforts: string[];
  variantIds?: Record<string, string>;
}

export interface LocalRuntimeStatus {
  id: LocalRuntimeId;
  name: string;
  binary: string;
  description: string;
  installed: boolean;
  loggedIn: boolean;
  version?: string;
  accountHint?: string;
  models: string[];
  modelGroups?: LocalRuntimeModelGroup[];
  installHint: string;
  acpConnected?: boolean;
}

export interface LocalRuntimePreferences {
  showEngineSwitcherInChat: boolean;
  activeChatEngine: "dancoder" | LocalRuntimeId;
  bridgeMcpToRuntimes: boolean;
}

const DEFAULT_PREFS: LocalRuntimePreferences = {
  showEngineSwitcherInChat: true,
  activeChatEngine: "dancoder",
  bridgeMcpToRuntimes: true,
};

export const LOCAL_RUNTIMES: LocalRuntimeDescriptor[] = [
  {
    id: "antigravity",
    name: "Antigravity",
    binary: "agy",
    description: "通过 ACP 连接本地 Antigravity CLI（agy），直接复用当前 Antigravity 登录态，无需额外配置 API Key。",
    loginCommand: ["agy", "login"],
    logoutCommand: ["agy", "logout"],
    versionArgs: ["--version"],
    installHint: "安装 Antigravity CLI (agy) 并运行 agy login",
    defaultModels: [
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-helium",
      "gemini-4-hydrogen",
      "gemini-pro-orchestrator-neon",
      "gemini-pro-orchestrator",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
    ],
  },
  {
    id: "codex",
    name: "Codex CLI",
    binary: "codex",
    description: "通过 ACP 连接本地 OpenAI Codex CLI（codex），直接复用 ChatGPT / Codex 本地登录态。",
    loginCommand: ["codex", "login"],
    logoutCommand: ["codex", "logout"],
    versionArgs: ["--version"],
    installHint: "npm i -g @openai/codex && codex login",
    defaultModels: ["gpt-5.3-codex", "gpt-5.2-codex", "gpt-5.1-codex", "o4-mini"],
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    binary: "gemini",
    description: "通过 ACP 连接本地 Google Gemini CLI（gemini），直接复用 Google 账号本地登录态。",
    loginCommand: ["gemini"],
    versionArgs: ["--version"],
    installHint: "npm i -g @google/gemini-cli && gemini",
    defaultModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
];

export function getRuntimePrefsPath(): string {
  const customDir = process.env.DANCODER_HOME?.trim();
  const baseDir = customDir ? path.resolve(customDir) : path.join(os.homedir(), ".dancoder");
  return path.join(baseDir, "runtime-prefs.json");
}

export function loadLocalRuntimePrefs(filePath = getRuntimePrefsPath()): LocalRuntimePreferences {
  if (!fs.existsSync(filePath)) return { ...DEFAULT_PREFS };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<LocalRuntimePreferences>;
    const engine = parsed.activeChatEngine;
    const validEngine: LocalRuntimePreferences["activeChatEngine"] =
      engine === "antigravity" || engine === "codex" || engine === "gemini" ? engine : "dancoder";
    return {
      showEngineSwitcherInChat:
        typeof parsed.showEngineSwitcherInChat === "boolean"
          ? parsed.showEngineSwitcherInChat
          : DEFAULT_PREFS.showEngineSwitcherInChat,
      activeChatEngine: validEngine,
      bridgeMcpToRuntimes:
        typeof parsed.bridgeMcpToRuntimes === "boolean"
          ? parsed.bridgeMcpToRuntimes
          : DEFAULT_PREFS.bridgeMcpToRuntimes,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveLocalRuntimePrefs(
  patch: Partial<LocalRuntimePreferences>,
  filePath = getRuntimePrefsPath(),
): LocalRuntimePreferences {
  const next: LocalRuntimePreferences = {
    ...loadLocalRuntimePrefs(filePath),
    ...patch,
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
  return next;
}

async function probeBinaryVersion(binary: string, args: string[]): Promise<{ installed: boolean; version?: string }> {
  const isWin = process.platform === "win32";
  try {
    const { stdout, stderr } = await execFileAsync(binary, args, {
      timeout: 3500,
      shell: isWin,
      windowsHide: true,
    });
    const combined = `${stdout ?? ""}\n${stderr ?? ""}`.trim();
    const match = combined.match(/\d+\.\d+\.\d+(?:-[\w.]+)?/);
    return { installed: true, version: match?.[0] ?? (combined.split(/\r?\n/)[0]?.slice(0, 32) || undefined) };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { installed: false };
    // Check via where/which if --version exited non-zero
    try {
      await execFileAsync(isWin ? "where" : "which", [binary], { timeout: 2500, windowsHide: true });
      return { installed: true };
    } catch {
      return { installed: false };
    }
  }
}

function detectLocalLoginState(id: LocalRuntimeId): { loggedIn: boolean; accountHint?: string } {
  const home = os.homedir();
  if (id === "codex") {
    const authPath = path.join(home, ".codex", "auth.json");
    if (fs.existsSync(authPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(authPath, "utf8")) as Record<string, unknown>;
        const hasTokens = Boolean(raw.tokens || raw.OPENAI_API_KEY || raw.access_token);
        return { loggedIn: hasTokens, accountHint: hasTokens ? "Codex 本地登录态" : undefined };
      } catch {
        return { loggedIn: true, accountHint: "Codex 本地凭证" };
      }
    }
    return { loggedIn: false };
  }
  if (id === "gemini") {
    const creds = [
      path.join(home, ".gemini", "oauth_creds.json"),
      path.join(home, ".gemini", "google_accounts.json"),
    ];
    for (const p of creds) {
      if (fs.existsSync(p)) {
        try {
          const stat = fs.statSync(p);
          if (stat.size > 4) {
            return { loggedIn: true, accountHint: "Google 账号本地登录态" };
          }
        } catch {
          // ignore
        }
      }
    }
    return { loggedIn: false };
  }
  // antigravity
  const agyPaths = [
    path.join(home, ".gemini", "antigravity-cli"),
    path.join(home, ".gemini", "antigravity"),
    path.join(home, ".config", "antigravity"),
  ];
  for (const dir of agyPaths) {
    if (fs.existsSync(dir)) {
      return { loggedIn: true, accountHint: "Antigravity 本地登录态" };
    }
  }
  return { loggedIn: false };
}

let cachedAgyModels: { fetchedAt: number; groups: LocalRuntimeModelGroup[]; models: string[] } | null = null;
const AGY_MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

export function parseAgyModelsOutput(raw: string): { groups: LocalRuntimeModelGroup[]; models: string[] } {
  const groupsMap = new Map<string, LocalRuntimeModelGroup>();
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes("\t")) continue;
    const [rawId, rawLabel] = line.split("\t").map((s) => s.trim());
    if (!rawId || rawId.includes(" ")) continue;
    const label = rawLabel || rawId;
    const effortMatch = rawId.match(/^(.*)-(low|medium|high|xhigh)$/i);
    if (effortMatch) {
      const baseId = effortMatch[1]!;
      const effort = effortMatch[2]!.toLowerCase();
      const baseName = label.replace(/\s*\((?:Low|Medium|High|XHigh|Extra)\)\s*$/i, "").trim() || baseId;
      let grp = groupsMap.get(baseId);
      if (!grp) {
        grp = { id: baseId, name: baseName, efforts: [], variantIds: {} };
        groupsMap.set(baseId, grp);
      }
      if (!grp.efforts.includes(effort)) grp.efforts.push(effort);
      if (grp.variantIds) grp.variantIds[effort] = rawId;
    } else {
      if (!groupsMap.has(rawId)) {
        groupsMap.set(rawId, { id: rawId, name: label, efforts: [] });
      }
    }
  }
  const effortOrder = ["low", "medium", "high", "xhigh"];
  const groups = [...groupsMap.values()].map((g) => ({
    ...g,
    efforts: [...g.efforts].sort((a, b) => effortOrder.indexOf(a) - effortOrder.indexOf(b)),
  }));
  return { groups, models: groups.map((g) => g.id) };
}

async function probeAntigravityModels(): Promise<{ groups: LocalRuntimeModelGroup[]; models: string[] } | null> {
  if (cachedAgyModels && Date.now() - cachedAgyModels.fetchedAt < AGY_MODELS_CACHE_TTL_MS) {
    return { groups: cachedAgyModels.groups, models: cachedAgyModels.models };
  }
  try {
    const { stdout } = await execFileAsync("agy", ["models"], {
      timeout: 7000,
      windowsHide: true,
    });
    const parsed = parseAgyModelsOutput(stdout || "");
    if (parsed.groups.length > 0) {
      cachedAgyModels = { fetchedAt: Date.now(), ...parsed };
      return parsed;
    }
  } catch {
    // Fall back to defaultModels when offline or agy not logged in
  }
  return null;
}

export async function probeAllLocalRuntimes(
  connectedAgentIds?: ReadonlySet<string>,
): Promise<LocalRuntimeStatus[]> {
  return Promise.all(
    LOCAL_RUNTIMES.map(async (desc) => {
      const { installed, version } = await probeBinaryVersion(desc.binary, desc.versionArgs);
      const loginState = installed ? detectLocalLoginState(desc.id) : { loggedIn: false };
      const loggedIn = loginState.loggedIn || Boolean(connectedAgentIds?.has(desc.id));
      let models = [...desc.defaultModels];
      let modelGroups: LocalRuntimeModelGroup[] | undefined;
      if (desc.id === "antigravity" && installed && loggedIn) {
        const live = await probeAntigravityModels();
        if (live && live.groups.length > 0) {
          models = live.models;
          modelGroups = live.groups;
        }
      }
      return {
        id: desc.id,
        name: desc.name,
        binary: desc.binary,
        description: desc.description,
        installed,
        loggedIn,
        version,
        accountHint: loginState.accountHint,
        models,
        modelGroups,
        installHint: desc.installHint,
        acpConnected: Boolean(connectedAgentIds?.has(desc.id)),
      };
    }),
  );
}

/**
 * Launches the native CLI login command in a detached terminal window (or background process)
 * so the user can complete the official CLI browser OAuth flow seamlessly.
 */
export function launchLocalRuntimeLogin(id: LocalRuntimeId): { ok: boolean; command: string; message: string } {
  const desc = LOCAL_RUNTIMES.find((r) => r.id === id);
  if (!desc) return { ok: false, command: "", message: `未知的本地运行时: ${id}` };
  const cmdStr = desc.loginCommand.join(" ");
  try {
    if (process.platform === "win32") {
      // Open a visible PowerShell/cmd window so interactive CLI login prompts / browser redirect work cleanly
      const child = spawn("cmd.exe", ["/c", "start", "", "cmd.exe", "/k", cmdStr], {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
      child.unref();
    } else if (process.platform === "darwin") {
      const child = spawn("open", ["-a", "Terminal"], { detached: true, stdio: "ignore" });
      child.unref();
    } else {
      const child = spawn(desc.loginCommand[0], desc.loginCommand.slice(1), {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
    }
    return {
      ok: true,
      command: cmdStr,
      message: `已启动 ${desc.name} 官方登录终端（${cmdStr}），完成浏览器授权后点「刷新状态」即可。`,
    };
  } catch (err) {
    return {
      ok: false,
      command: cmdStr,
      message: `启动登录失败: ${(err as Error).message}。请手动在终端运行: ${cmdStr}`,
    };
  }
}

export async function logoutLocalRuntime(id: LocalRuntimeId): Promise<{ ok: boolean; message: string }> {
  const desc = LOCAL_RUNTIMES.find((r) => r.id === id);
  if (!desc) return { ok: false, message: `未知的本地运行时: ${id}` };
  if (desc.logoutCommand) {
    try {
      await execFileAsync(desc.logoutCommand[0], desc.logoutCommand.slice(1), {
        timeout: 6000,
        shell: process.platform === "win32",
        windowsHide: true,
      });
      return { ok: true, message: `已退出 ${desc.name} 本地登录态` };
    } catch {
      // Fall through to local credential file cleanup where safe
    }
  }
  const home = os.homedir();
  const removableFiles: Partial<Record<LocalRuntimeId, string[]>> = {
    codex: [path.join(home, ".codex", "auth.json")],
    gemini: [path.join(home, ".gemini", "oauth_creds.json")],
  };
  let removed = false;
  for (const f of removableFiles[id] ?? []) {
    if (fs.existsSync(f)) {
      try {
        fs.unlinkSync(f);
        removed = true;
      } catch {
        // ignore
      }
    }
  }
  return {
    ok: removed,
    message: removed
      ? `已清除 ${desc.name} 本地凭证`
      : `请在终端运行 ${desc.logoutCommand?.join(" ") || desc.binary} 退出登录`,
  };
}
