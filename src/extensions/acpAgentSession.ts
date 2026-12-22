import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AcpAgentConfig, ImageAttachment, McpServerConfig } from "../contracts/types.js";
import { AcpClient, AcpTimeoutError, type AcpPromptResult, type AcpSessionUpdateEvent } from "./acpProtocol.js";
import { buildBridgedAcpMcpServers, type AcpPermissionHandler } from "./acpClientHelpers.js";
import { loadLocalRuntimePrefs } from "./localRuntimeAuth.js";
import {
  buildExternalAcpByokEnv,
  type AcpHarnessHooks,
  type AcpNodePermissionMode,
  type LocalDanCoderRunner,
} from "../workflow/index.js";

export interface RunAcpAgentOptions {
  sessionId?: string;
  sessionKey?: string;
  reuseSession?: boolean;
  cwd?: string;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  mcpServers?: McpServerConfig[];
  onPermissionRequest?: AcpPermissionHandler;
  provider?: string;
  model?: string;
  effort?: string;
  permissionMode?: AcpNodePermissionMode | string;
  maxSteps?: number;
  images?: ImageAttachment[];
  abortSignal?: AbortSignal;
  onUpdate?: (ev: AcpSessionUpdateEvent) => void;
  onProgress?: (message: string) => void;
}

/**
 * Manages ACP client pooling, isolated BYOK credential directories, session reuse,
 * and execution dispatch for both local in-process DanCoder and external ACP harnesses.
 */
export class AcpAgentSessionPool {
  private readonly clients = new Map<string, AcpClient>();
  private readonly sessions = new Map<string, string>();
  private readonly byokDirs = new Set<string>();

  constructor(
    private readonly workspaceRoot: string,
    private readonly configs: ReadonlyMap<string, AcpAgentConfig>,
    private readonly localRunner?: LocalDanCoderRunner,
    private readonly hooks?: AcpHarnessHooks,
  ) {}

  isAgentActive(agentId: string): boolean {
    return Boolean(this.clients.get(agentId)?.isAlive());
  }

  private prepareByokConfigDir(
    agentId: string,
    credHash: string,
    effectiveModel: string,
    creds: { apiKey: string; baseUrl: string },
    byokEnv: Record<string, string>,
  ): void {
    const byokRoot = path.join(os.homedir(), ".dancoder", "acp-byok");
    if (agentId === "claude-code") {
      try {
        const byokConfigDir = path.join(byokRoot, `claude-${credHash}`);
        fs.mkdirSync(byokConfigDir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(
          path.join(byokConfigDir, "settings.json"),
          JSON.stringify(
            {
              skipAutoPermissionPrompt: true,
              ...(effectiveModel ? { model: effectiveModel } : {}),
              env: byokEnv,
            },
            null,
            2,
          ),
          { encoding: "utf8", mode: 0o600 },
        );
        byokEnv.CLAUDE_CONFIG_DIR = byokConfigDir;
        this.byokDirs.add(byokConfigDir);
      } catch {
        // fallback to env-only injection if dir is not writable
      }
    } else if (agentId === "codex") {
      try {
        const codexHome = path.join(byokRoot, `codex-${credHash}`);
        fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
        fs.writeFileSync(
          path.join(codexHome, "auth.json"),
          JSON.stringify({ OPENAI_API_KEY: creds.apiKey.trim() }, null, 2),
          { encoding: "utf8", mode: 0o600 },
        );
        const cleanBase = creds.baseUrl.trim().replace(/\/+$/, "");
        const tomlLines = [
          `model_provider = "dancoder_byok"`,
          ...(effectiveModel ? [`model = ${JSON.stringify(effectiveModel)}`] : []),
          `sandbox_mode = "workspace-write"`,
          ``,
          `[model_providers.dancoder_byok]`,
          `name = "DanCoder BYOK"`,
          ...(cleanBase ? [`base_url = ${JSON.stringify(cleanBase)}`] : []),
          `env_key = "OPENAI_API_KEY"`,
          `wire_api = "responses"`,
        ];
        fs.writeFileSync(path.join(codexHome, "config.toml"), tomlLines.join("\n") + "\n", {
          encoding: "utf8",
          mode: 0o600,
        });
        byokEnv.CODEX_HOME = codexHome;
        this.byokDirs.add(codexHome);
      } catch {
        // fallback to env-only injection if dir is not writable
      }
    }
  }

  private async getOrCreateClient(
    agentId: string,
    byok?: { provider?: string; model?: string },
  ): Promise<{ client: AcpClient; poolKey: string; usingByok: boolean }> {
    const cfg = this.configs.get(agentId);
    if (!cfg) {
      throw new Error(`Unknown ACP agent "${agentId}". Available: ${[...this.configs.keys()].join(", ")}`);
    }
    if (cfg.disabled) {
      throw new Error(`ACP agent "${agentId}" is disabled.`);
    }

    let effectiveCfg: AcpAgentConfig = cfg;
    let poolKey = agentId;
    let usingByok = false;

    const wantsByok = Boolean((byok?.provider?.trim() || byok?.model?.trim()) && agentId !== "antigravity");
    if (wantsByok) {
      const creds = this.hooks?.resolveProviderCredentials?.(byok?.provider?.trim() || undefined);
      if (creds && creds.apiKey) {
        const effectiveModel = byok?.model?.trim() || creds.defaultModel || "";
        const byokEnv = buildExternalAcpByokEnv(agentId, {
          apiKey: creds.apiKey,
          baseUrl: creds.baseUrl,
          model: effectiveModel,
          protocol: creds.protocol,
        });
        const credHash = crypto
          .createHash("sha256")
          .update(`${creds.apiKey}|${creds.baseUrl}|${effectiveModel}`)
          .digest("hex")
          .slice(0, 10);
        poolKey = `${agentId}::${creds.name}::${effectiveModel}::${credHash}`;
        usingByok = true;
        const existingClient = this.clients.get(poolKey);
        if (existingClient) return { client: existingClient, poolKey, usingByok };

        this.prepareByokConfigDir(agentId, credHash, effectiveModel, creds, byokEnv);
        effectiveCfg = { ...cfg, env: { ...(cfg.env ?? {}), ...byokEnv } };
      }
    }

    let client = this.clients.get(poolKey);
    if (!client) {
      client = new AcpClient(effectiveCfg, this.workspaceRoot);
      this.clients.set(poolKey, client);
    }
    await client.connect();
    return { client, poolKey, usingByok };
  }

  async runAgent(agentId: string, prompt: string, opts?: RunAcpAgentOptions): Promise<AcpPromptResult> {
    const cleanId = agentId.trim();
    const cfg = this.configs.get(cleanId);
    if (!cfg) {
      throw new Error(`Unknown ACP agent "${cleanId}". Available: ${[...this.configs.keys()].join(", ")}`);
    }

    if (cleanId === "dancoder" && !cfg.command) {
      if (!this.localRunner) {
        throw new Error("Local DanCoder runner is not attached to AcpHarnessManager.");
      }
      const startMs = Date.now();
      const effectiveTimeoutMs = opts?.timeoutMs ?? cfg.timeoutMs ?? 300_000;
      const timeoutSignal = AbortSignal.timeout(effectiveTimeoutMs);
      const localSignal = opts?.abortSignal ? AbortSignal.any([opts.abortSignal, timeoutSignal]) : timeoutSignal;
      const res = await this.localRunner(prompt, localSignal, {
        provider: opts?.provider,
        model: opts?.model,
        cwd: opts?.cwd,
        permissionMode: opts?.permissionMode as AcpNodePermissionMode | undefined,
        maxSteps: opts?.maxSteps,
        images: opts?.images,
        onProgress: opts?.onProgress,
      });
      if (timeoutSignal.aborted && !opts?.abortSignal?.aborted) {
        throw new AcpTimeoutError(`DanCoder local node timed out after ${effectiveTimeoutMs}ms`, {
          partialText: res.text,
          toolEvents: [],
          timeoutMs: effectiveTimeoutMs,
        });
      }
      return {
        sessionId: res.sessionId ?? "dancoder-local",
        stopReason: opts?.abortSignal?.aborted ? "cancelled" : "end_turn",
        text: res.text,
        thoughts: "",
        toolEvents: [],
        durationMs: Date.now() - startMs,
        usage: res.usage,
        steps: res.steps,
        toolCalls: res.toolCalls,
        toolErrors: res.toolErrors,
        model: res.model,
        provider: res.provider,
        ttftMs: res.ttftMs,
      };
    }

    const effectiveCwd = opts?.cwd ?? this.workspaceRoot;
    const { client, poolKey, usingByok } = await this.getOrCreateClient(cleanId, {
      provider: opts?.provider,
      model: opts?.model,
    });
    if (usingByok && opts?.model) {
      opts?.onProgress?.(`已注入所选模型 [${opts.provider || "默认"}/${opts.model}] 免登录驱动 ${cleanId}...`);
    }
    const sk = opts?.sessionKey ? `${poolKey}::${opts.sessionKey}` : poolKey;
    let sid = opts?.sessionId || (opts?.reuseSession ? this.sessions.get(sk) : undefined);
    if (!sid) {
      sid = await client.createSession(
        effectiveCwd,
        buildBridgedAcpMcpServers(opts?.mcpServers, loadLocalRuntimePrefs().bridgeMcpToRuntimes),
      );
      this.sessions.set(sk, sid);
    }
    if (!usingByok && (opts?.model || opts?.effort || opts?.permissionMode)) {
      const applied = await client.applySessionPreferences(sid, {
        model: opts.model,
        effort: opts.effort,
        permissionMode: opts.permissionMode,
      });
      if (applied.appliedModel) opts?.onProgress?.(`已切换 ${cleanId} 模型为 ${applied.appliedModel}`);
    }

    const hasCustomCwd =
      Boolean(opts?.cwd) && path.resolve(effectiveCwd).toLowerCase() !== path.resolve(this.workspaceRoot).toLowerCase();
    const finalPrompt = hasCustomCwd
      ? `[当前任务工作目录: ${effectiveCwd} — 请严格在该目录下读取或修改文件]\n\n${prompt}`
      : prompt;
    return client.prompt(sid, finalPrompt, {
      timeoutMs: opts?.timeoutMs ?? cfg.timeoutMs,
      idleTimeoutMs: opts?.idleTimeoutMs,
      images: opts?.images,
      abortSignal: opts?.abortSignal,
      onUpdate: opts?.onUpdate,
      permissionHandler: opts?.onPermissionRequest,
    });
  }

  dispose(): void {
    for (const client of this.clients.values()) {
      client.dispose();
    }
    this.clients.clear();
    this.sessions.clear();
    for (const dir of this.byokDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup of temp BYOK credential dirs
      }
    }
    this.byokDirs.clear();
  }
}
