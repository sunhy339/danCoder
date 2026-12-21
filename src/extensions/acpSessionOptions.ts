export interface AcpAvailableModel {
  modelId: string;
  name: string;
}

export interface AcpConfigOptionChoice {
  value: string;
  name: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: AcpConfigOptionChoice[];
}

export interface AcpSessionMeta {
  sessionId: string;
  availableModels: AcpAvailableModel[];
  currentModelId?: string;
  configOptions: AcpConfigOption[];
  availableModeIds: string[];
  currentModeId?: string;
}

export type AcpRpcRequestFn = (
  method: string,
  params: Record<string, unknown>,
  timeoutMs?: number,
) => Promise<unknown>;

export function parseAcpSessionMeta(sessionId: string, raw: Record<string, unknown> | null | undefined): AcpSessionMeta {
  const modelsObj = (raw?.models && typeof raw.models === "object" ? raw.models : {}) as Record<string, unknown>;
  const rawAvail = Array.isArray(modelsObj.availableModels) ? modelsObj.availableModels : [];
  const availableModels: AcpAvailableModel[] = [];
  for (const item of rawAvail) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const modelId = String(obj.modelId ?? obj.id ?? "").trim();
    if (!modelId) continue;
    availableModels.push({ modelId, name: String(obj.name ?? modelId).trim() || modelId });
  }

  const rawCfg = Array.isArray(raw?.configOptions) ? raw.configOptions : [];
  const configOptions: AcpConfigOption[] = [];
  for (const item of rawCfg) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id = String(obj.id ?? "").trim();
    if (!id) continue;
    const opts = Array.isArray(obj.options)
      ? obj.options
          .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
          .map((o) => ({
            value: String(o.value ?? "").trim(),
            name: String(o.name ?? o.value ?? "").trim(),
            description: typeof o.description === "string" ? o.description : undefined,
          }))
          .filter((o) => o.value.length > 0)
      : undefined;
    configOptions.push({
      id,
      name: typeof obj.name === "string" ? obj.name : undefined,
      category: typeof obj.category === "string" ? obj.category : undefined,
      type: typeof obj.type === "string" ? obj.type : undefined,
      currentValue: typeof obj.currentValue === "string" ? obj.currentValue : undefined,
      options: opts,
    });
  }

  const modesObj = (raw?.modes && typeof raw.modes === "object" ? raw.modes : {}) as Record<string, unknown>;
  const rawModes = Array.isArray(modesObj.availableModes) ? modesObj.availableModes : [];
  const availableModeIds = rawModes
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
    .map((m) => String(m.id ?? "").trim())
    .filter(Boolean);

  return {
    sessionId,
    availableModels,
    currentModelId: typeof modelsObj.currentModelId === "string" ? modelsObj.currentModelId : undefined,
    configOptions,
    availableModeIds,
    currentModeId: typeof modesObj.currentModeId === "string" ? modesObj.currentModeId : undefined,
  };
}

export function mapPermissionToAcpMode(permissionMode?: string): string | undefined {
  const norm = (permissionMode || "").trim().toLowerCase();
  if (!norm) return undefined;
  if (norm === "plan" || norm === "read-only") return "plan";
  if (
    norm === "accept-edits" ||
    norm === "auto-edit" ||
    norm === "dontask" ||
    norm === "bypass" ||
    norm === "workspace-write" ||
    norm === "full-access"
  ) {
    return "accept-edits";
  }
  if (norm === "default") return "default";
  return undefined;
}

/**
 * Resolves a requested model + optional reasoning effort against an ACP session's
 * advertised `availableModels` and `configOptions` (e.g. Antigravity `agy acp`).
 */
export function resolveAcpModelSelection(
  meta: AcpSessionMeta | undefined,
  requestedModel?: string,
  requestedEffort?: string,
): { modelId?: string; configModel?: string; configEffort?: string; effortConfigId?: string } {
  const reqM = requestedModel?.trim();
  const reqE = requestedEffort?.trim().toLowerCase();
  const effortCfg = meta?.configOptions.find(
    (c) => c.id === "thought_level" || c.id === "reasoning_effort" || c.category === "thought_level",
  );
  const modelCfg = meta?.configOptions.find((c) => c.id === "model" || c.category === "model");

  let normalizedEffort: string | undefined;
  if (reqE && reqE !== "none" && effortCfg?.options?.length) {
    const mapped = reqE === "max" ? "xhigh" : reqE;
    const hit = effortCfg.options.find((o) => o.value.toLowerCase() === mapped);
    if (hit) normalizedEffort = hit.value;
  } else if (reqE && reqE !== "none") {
    normalizedEffort = reqE === "max" ? "xhigh" : reqE;
  }

  if (!reqM) {
    return {
      configEffort: normalizedEffort,
      effortConfigId: effortCfg?.id ?? "thought_level",
    };
  }

  const avail = meta?.availableModels ?? [];
  const lower = reqM.toLowerCase();

  // 1. Exact modelId match (e.g. "gemini-4-neon-high" or "claude-opus-5-5-high")
  const exact = avail.find((m) => m.modelId.toLowerCase() === lower || m.name.toLowerCase() === lower);
  if (exact) {
    // If user also asked for a specific effort on a variant family, try swapping the suffix
    if (normalizedEffort) {
      const stripped = exact.modelId.replace(/-(?:low|medium|high|xhigh)$/i, "");
      const withEffort = avail.find((m) => m.modelId.toLowerCase() === `${stripped}-${normalizedEffort}`.toLowerCase());
      if (withEffort) return { modelId: withEffort.modelId };
    }
    return { modelId: exact.modelId };
  }

  // 2. Family base value (e.g. "gemini-4-neon" or "Gemini Neon") + effort -> variant modelId
  const cfgChoice = modelCfg?.options?.find(
    (o) => o.value.toLowerCase() === lower || o.name.toLowerCase() === lower,
  );
  const baseValue = cfgChoice?.value ?? reqM;
  if (normalizedEffort) {
    const combined = avail.find((m) => m.modelId.toLowerCase() === `${baseValue}-${normalizedEffort}`.toLowerCase());
    if (combined) return { modelId: combined.modelId };
  }
  // Fall back to configOptions model + thought_level or first matching variant
  if (cfgChoice) {
    return {
      configModel: cfgChoice.value,
      configEffort: normalizedEffort,
      effortConfigId: effortCfg?.id ?? "thought_level",
    };
  }
  const prefixHit = avail.find((m) => m.modelId.toLowerCase().startsWith(`${lower}-`));
  if (prefixHit) return { modelId: prefixHit.modelId };

  // 3. Unknown to advertised list: still try session/set_model directly as best effort
  return {
    modelId: reqM,
    configEffort: normalizedEffort,
    effortConfigId: effortCfg?.id ?? "thought_level",
  };
}

export async function applyAcpSessionPreferences(
  rpcRequest: AcpRpcRequestFn,
  sessionId: string,
  meta: AcpSessionMeta | undefined,
  opts: { model?: string; effort?: string; permissionMode?: string },
): Promise<{ appliedModel?: string; appliedMode?: string }> {
  let appliedModel: string | undefined;
  let appliedMode: string | undefined;

  if (opts.model || opts.effort) {
    const sel = resolveAcpModelSelection(meta, opts.model, opts.effort);
    if (sel.modelId && sel.modelId !== meta?.currentModelId) {
      try {
        await rpcRequest("session/set_model", { sessionId, modelId: sel.modelId }, 10_000);
        if (meta) meta.currentModelId = sel.modelId;
        appliedModel = sel.modelId;
      } catch {
        // Fallback to session/set_config_option if server prefers configOptions
        if (sel.configModel) {
          await rpcRequest("session/set_config_option", { sessionId, configId: "model", value: sel.configModel }, 10_000).catch(() => {});
          appliedModel = sel.configModel;
        }
      }
    } else if (sel.configModel) {
      await rpcRequest("session/set_config_option", { sessionId, configId: "model", value: sel.configModel }, 10_000).catch(() => {});
      appliedModel = sel.configModel;
      if (sel.configEffort) {
        await rpcRequest(
          "session/set_config_option",
          { sessionId, configId: sel.effortConfigId ?? "thought_level", value: sel.configEffort },
          10_000,
        ).catch(() => {});
      }
    } else if (sel.configEffort && !opts.model) {
      await rpcRequest(
        "session/set_config_option",
        { sessionId, configId: sel.effortConfigId ?? "thought_level", value: sel.configEffort },
        10_000,
      ).catch(() => {});
    }
  }

  const targetMode = mapPermissionToAcpMode(opts.permissionMode);
  if (targetMode && targetMode !== meta?.currentModeId) {
    const allowed = !meta || meta.availableModeIds.length === 0 || meta.availableModeIds.includes(targetMode);
    if (allowed) {
      try {
        await rpcRequest("session/set_mode", { sessionId, modeId: targetMode }, 10_000);
        if (meta) meta.currentModeId = targetMode;
        appliedMode = targetMode;
      } catch {
        // Ignore on ACP servers without session/set_mode support
      }
    }
  }

  return { appliedModel, appliedMode };
}
