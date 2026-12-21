import { useEffect, useMemo, useState } from "react";
import type { DropdownOption } from "../../components/Dropdown";

export interface RuntimeModelGroup {
  id: string;
  name: string;
  efforts: string[];
  variantIds?: Record<string, string>;
}

export interface RuntimeEntry {
  id: string;
  name: string;
  installed: boolean;
  loggedIn: boolean;
  models: string[];
  modelGroups?: RuntimeModelGroup[];
}

export interface RuntimePrefsSnapshot {
  showEngineSwitcherInChat?: boolean;
  activeChatEngine?: string;
}

export interface RuntimesPayload {
  runtimes: RuntimeEntry[];
  prefs: RuntimePrefsSnapshot;
}

const RUNTIMES_LS_KEY = "dc_runtimes_cache_v1";
const SESSION_ENGINES_LS_KEY = "dc_session_engines_v1";

const EFFORT_LABELS: Record<string, string> = {
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
};

function readLs(key: string): string {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeLs(key: string, val: string): void {
  try {
    localStorage.setItem(key, val);
  } catch {
    // ignore
  }
}

let memorySnapshot: RuntimesPayload | null = null;
let inflightFetch: Promise<RuntimesPayload | null> | null = null;

export function readCachedRuntimesSnapshot(): RuntimesPayload | null {
  if (memorySnapshot) return memorySnapshot;
  try {
    const raw = localStorage.getItem(RUNTIMES_LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RuntimesPayload;
    if (parsed && Array.isArray(parsed.runtimes)) {
      memorySnapshot = { runtimes: parsed.runtimes, prefs: parsed.prefs ?? {} };
      return memorySnapshot;
    }
  } catch {
    // ignore
  }
  return null;
}

export function updateCachedActiveChatEngine(engineId: string): void {
  const cur = readCachedRuntimesSnapshot();
  if (!cur) return;
  const next: RuntimesPayload = { ...cur, prefs: { ...cur.prefs, activeChatEngine: engineId } };
  memorySnapshot = next;
  writeLs(RUNTIMES_LS_KEY, JSON.stringify(next));
}

export function updateCachedRuntimePrefs(prefsPatch: Partial<RuntimePrefsSnapshot>): void {
  const cur = readCachedRuntimesSnapshot();
  if (!cur) return;
  const next: RuntimesPayload = { ...cur, prefs: { ...cur.prefs, ...prefsPatch } };
  memorySnapshot = next;
  writeLs(RUNTIMES_LS_KEY, JSON.stringify(next));
}

export function fetchRuntimesShared(): Promise<RuntimesPayload | null> {
  if (inflightFetch) return inflightFetch;
  inflightFetch = fetch("/api/runtimes")
    .then((r) => (r.ok ? r.json() : null))
    .then((data: { ok?: boolean; runtimes?: RuntimeEntry[]; prefs?: RuntimePrefsSnapshot } | null) => {
      if (!data?.ok || !Array.isArray(data.runtimes)) return memorySnapshot;
      const next: RuntimesPayload = { runtimes: data.runtimes, prefs: data.prefs ?? {} };
      memorySnapshot = next;
      writeLs(RUNTIMES_LS_KEY, JSON.stringify(next));
      return next;
    })
    .catch(() => memorySnapshot)
    .finally(() => {
      inflightFetch = null;
    });
  return inflightFetch;
}

type SessionEngineRecord = "dancoder" | { id: string; name: string };

function readSessionEngineMap(): Record<string, SessionEngineRecord> {
  try {
    const raw = localStorage.getItem(SESSION_ENGINES_LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, SessionEngineRecord>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function readSessionEngine(sessionId?: string | null): SessionEngineRecord | undefined {
  if (!sessionId) return undefined;
  return readSessionEngineMap()[sessionId];
}

export function writeSessionEngine(
  sessionId: string | null | undefined,
  agent: { id: string; name: string } | null,
): void {
  if (!sessionId) return;
  const map = readSessionEngineMap();
  map[sessionId] = agent ? { id: agent.id, name: agent.name } : "dancoder";
  const keys = Object.keys(map);
  if (keys.length > 200) {
    for (const k of keys.slice(0, keys.length - 200)) delete map[k];
  }
  writeLs(SESSION_ENGINES_LS_KEY, JSON.stringify(map));
}

export function resolvePreferredNewChatAgent(snapshot: RuntimesPayload | null): { id: string; name: string } | null {
  const saved = String(snapshot?.prefs?.activeChatEngine || "");
  if (!saved || saved === "dancoder") return null;
  const hit = snapshot?.runtimes?.find((r) => r.id === saved && r.installed && r.loggedIn);
  return hit ? { id: hit.id, name: hit.name } : null;
}

const RUNTIME_LABELS: Record<string, string> = {
  antigravity: "Antigravity",
  codex: "Codex",
  gemini: "Gemini CLI",
};

function resolveEngineForSession(
  sessionId: string | null | undefined,
  sessionHasHistory: boolean,
  backendEngine?: string,
): { id: string; name: string } | null {
  if (backendEngine && backendEngine !== "dancoder") {
    const snap = readCachedRuntimesSnapshot();
    const hit = snap?.runtimes?.find((r) => r.id === backendEngine);
    return { id: backendEngine, name: hit?.name || RUNTIME_LABELS[backendEngine] || backendEngine };
  }
  const bound = readSessionEngine(sessionId);
  if (bound === "dancoder") return null;
  if (bound) return bound;
  if (sessionHasHistory) return null;
  return resolvePreferredNewChatAgent(readCachedRuntimesSnapshot());
}

export function useSessionEngine(
  sessionId: string | null | undefined,
  sessionHasHistory: boolean,
  backendEngine?: string,
) {
  const [mountedAcpAgent, setMountedAcpAgent] = useState<{ id: string; name: string } | null>(() =>
    resolveEngineForSession(sessionId, sessionHasHistory, backendEngine),
  );

  useEffect(() => {
    setMountedAcpAgent(resolveEngineForSession(sessionId, sessionHasHistory, backendEngine));
  }, [sessionId, sessionHasHistory, backendEngine]);

  return [mountedAcpAgent, setMountedAcpAgent] as const;
}

export function useRuntimeModels(activeRuntimeId?: string | null) {
  const [runtimes, setRuntimes] = useState<RuntimeEntry[]>(() => readCachedRuntimesSnapshot()?.runtimes ?? []);
  const [selectedModel, setSelectedModelState] = useState(() =>
    activeRuntimeId ? readLs(`dc_rt_model_${activeRuntimeId}`) : "",
  );
  const [selectedEffort, setSelectedEffortState] = useState(() =>
    activeRuntimeId ? readLs(`dc_rt_effort_${activeRuntimeId}`) || "high" : "high",
  );

  useEffect(() => {
    let cancelled = false;
    void fetchRuntimesShared().then((snap) => {
      if (!cancelled && snap) setRuntimes(snap.runtimes);
    });
    return () => {
      cancelled = true;
    };
  }, [activeRuntimeId]);

  const runtime = useMemo(
    () => (activeRuntimeId ? runtimes.find((r) => r.id === activeRuntimeId) ?? null : null),
    [runtimes, activeRuntimeId],
  );

  const groups: RuntimeModelGroup[] = useMemo(() => {
    if (!runtime) return [];
    if (Array.isArray(runtime.modelGroups) && runtime.modelGroups.length > 0) {
      return runtime.modelGroups;
    }
    return (runtime.models ?? []).map((id) => ({ id, name: id, efforts: [] }));
  }, [runtime]);

  useEffect(() => {
    if (!activeRuntimeId) return;
    if (groups.length === 0) {
      const savedModel = readLs(`dc_rt_model_${activeRuntimeId}`);
      if (savedModel) setSelectedModelState(savedModel);
      return;
    }
    const savedModel = readLs(`dc_rt_model_${activeRuntimeId}`);
    const matched = groups.find((g) => g.id === savedModel) ?? groups[0]!;
    setSelectedModelState(matched.id);
    if (matched.efforts.length > 0) {
      const savedEff = readLs(`dc_rt_effort_${activeRuntimeId}`);
      const eff = matched.efforts.includes(savedEff)
        ? savedEff
        : matched.efforts.includes("high")
          ? "high"
          : matched.efforts[0]!;
      setSelectedEffortState(eff);
    } else {
      setSelectedEffortState("");
    }
  }, [activeRuntimeId, groups]);

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === selectedModel) ?? groups[0] ?? null,
    [groups, selectedModel],
  );

  const setSelectedModel = (modelId: string) => {
    setSelectedModelState(modelId);
    if (activeRuntimeId) writeLs(`dc_rt_model_${activeRuntimeId}`, modelId);
    const grp = groups.find((g) => g.id === modelId);
    if (grp && grp.efforts.length > 0) {
      const nextEff = grp.efforts.includes(selectedEffort)
        ? selectedEffort
        : grp.efforts.includes("high")
          ? "high"
          : grp.efforts[0]!;
      setSelectedEffortState(nextEff);
      if (activeRuntimeId) writeLs(`dc_rt_effort_${activeRuntimeId}`, nextEff);
    } else {
      setSelectedEffortState("");
    }
  };

  const setSelectedEffort = (eff: string) => {
    setSelectedEffortState(eff);
    if (activeRuntimeId) writeLs(`dc_rt_effort_${activeRuntimeId}`, eff);
  };

  const modelOptions: DropdownOption[] = useMemo(() => {
    if (groups.length > 0) return groups.map((g) => ({ value: g.id, label: g.name }));
    if (activeRuntimeId) {
      const fallback = selectedModel || readLs(`dc_rt_model_${activeRuntimeId}`) || activeRuntimeId;
      return [{ value: fallback, label: fallback }];
    }
    return [];
  }, [groups, activeRuntimeId, selectedModel]);

  const effortOptions: DropdownOption[] = useMemo(
    () =>
      (activeGroup?.efforts ?? []).map((e) => ({
        value: e,
        label: EFFORT_LABELS[e] ?? e,
      })),
    [activeGroup],
  );

  const buildAcpRunArgs = (): string => {
    if (!activeGroup) return "";
    const parts: string[] = [];
    const exactVariant = selectedEffort && activeGroup.variantIds?.[selectedEffort];
    parts.push("--model", exactVariant || activeGroup.id);
    if (selectedEffort && activeGroup.efforts.includes(selectedEffort)) {
      parts.push("--effort", selectedEffort);
    }
    return parts.join(" ");
  };

  const getSelection = (): { model?: string; effort?: string } => {
    if (!activeGroup) {
      const saved = activeRuntimeId ? readLs(`dc_rt_model_${activeRuntimeId}`) : "";
      return saved ? { model: saved } : {};
    }
    const exactVariant = selectedEffort && activeGroup.variantIds?.[selectedEffort];
    return {
      model: exactVariant || activeGroup.id,
      effort: selectedEffort && activeGroup.efforts.includes(selectedEffort) ? selectedEffort : undefined,
    };
  };

  const resolvedModel = activeGroup?.id ?? (modelOptions[0]?.value ?? "");

  return {
    active: Boolean(activeRuntimeId),
    runtime,
    groups,
    selectedModel: resolvedModel,
    setSelectedModel,
    selectedEffort,
    setSelectedEffort,
    modelOptions,
    effortOptions,
    buildAcpRunArgs,
    getSelection,
  };
}
