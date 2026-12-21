import { useEffect, useMemo, useState } from "react";
import type { DropdownOption } from "../../components/Dropdown";

export interface RuntimeModelGroup {
  id: string;
  name: string;
  efforts: string[];
  variantIds?: Record<string, string>;
}

interface RuntimeEntry {
  id: string;
  name: string;
  installed: boolean;
  loggedIn: boolean;
  models: string[];
  modelGroups?: RuntimeModelGroup[];
}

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

export function useRuntimeModels(activeRuntimeId?: string | null) {
  const [runtimes, setRuntimes] = useState<RuntimeEntry[]>([]);
  const [selectedModel, setSelectedModelState] = useState("");
  const [selectedEffort, setSelectedEffortState] = useState("high");

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/runtimes");
        const data = (await res.json()) as { ok?: boolean; runtimes?: RuntimeEntry[] };
        if (!cancelled && data.ok && Array.isArray(data.runtimes)) {
          setRuntimes(data.runtimes);
        }
      } catch {
        // ignore
      }
    };
    void load();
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
    if (!activeRuntimeId || groups.length === 0) return;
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

  const modelOptions: DropdownOption[] = useMemo(
    () => groups.map((g) => ({ value: g.id, label: g.name })),
    [groups],
  );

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
    if (!activeGroup) return {};
    const exactVariant = selectedEffort && activeGroup.variantIds?.[selectedEffort];
    return {
      model: exactVariant || activeGroup.id,
      effort: selectedEffort && activeGroup.efforts.includes(selectedEffort) ? selectedEffort : undefined,
    };
  };

  return {
    active: Boolean(activeRuntimeId && groups.length > 0),
    selectedModel: activeGroup?.id ?? "",
    selectedEffort,
    setSelectedModel,
    setSelectedEffort,
    modelOptions,
    effortOptions,
    buildAcpRunArgs,
    getSelection,
  };
}
