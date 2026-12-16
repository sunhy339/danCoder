import React, { useState } from "react";
import { Plus, Rocket, Trash2, X } from "lucide-react";

export interface PlannedTeamTaskRow {
  id: string;
  title: string;
  description: string;
  owner: string;
  role: string;
  model: string;
  dependsOnIndices: number[];
}

export interface TeamPlanLaunchModalProps {
  open: boolean;
  defaultModel?: string;
  onClose: () => void;
  onLaunched: () => void;
}

function makeRow(idx: number, defaultModel = ""): PlannedTeamTaskRow {
  return {
    id: `plan-${Date.now()}-${idx}`,
    title: "",
    description: "",
    owner: idx === 0 ? "backend" : idx === 1 ? "frontend" : idx === 2 ? "verifier" : `worker-${idx + 1}`,
    role: idx === 2 ? "verifier" : "general-purpose",
    model: defaultModel,
    dependsOnIndices: idx === 2 ? [0, 1] : [],
  };
}

/**
 * Pre-launch Team Plan Confirmation Card (inspired by cc-haha AgentTeamsPlanCard):
 * Lets users review/edit members, readable names, models, and task dependencies
 * before dispatching all unblocked teammates in one click.
 */
export const TeamPlanLaunchModal: React.FC<TeamPlanLaunchModalProps> = ({
  open,
  defaultModel = "",
  onClose,
  onLaunched,
}) => {
  const [rows, setRows] = useState<PlannedTeamTaskRow[]>(() => [
    makeRow(0, defaultModel),
    makeRow(1, defaultModel),
    makeRow(2, defaultModel),
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const validRows = rows.filter((r) => r.title.trim().length > 0);

  const updateRow = (idx: number, patch: Partial<PlannedTeamTaskRow>) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const toggleDep = (rowIdx: number, depIdx: number) => {
    setRows((prev) =>
      prev.map((r, i) => {
        if (i !== rowIdx) return r;
        const exists = r.dependsOnIndices.includes(depIdx);
        return {
          ...r,
          dependsOnIndices: exists
            ? r.dependsOnIndices.filter((d) => d !== depIdx)
            : [...r.dependsOnIndices, depIdx].sort((a, b) => a - b),
        };
      }),
    );
  };

  const removeRow = (idx: number) => {
    setRows((prev) =>
      prev
        .filter((_, i) => i !== idx)
        .map((r) => ({
          ...r,
          dependsOnIndices: r.dependsOnIndices
            .filter((d) => d !== idx)
            .map((d) => (d > idx ? d - 1 : d)),
        })),
    );
  };

  const handleLaunch = async () => {
    if (validRows.length === 0 || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const indexMap = new Map<number, number>();
      const keptRows: PlannedTeamTaskRow[] = [];
      rows.forEach((r, oldIdx) => {
        if (r.title.trim().length > 0) {
          indexMap.set(oldIdx, keptRows.length);
          keptRows.push(r);
        }
      });
      const res = await fetch("/api/teams/current/launch-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tasks: keptRows.map((r) => ({
            title: r.title.trim(),
            description: r.description.trim() || undefined,
            owner: r.owner.trim() || undefined,
            role: r.role.trim() || "general-purpose",
            model: r.model.trim() || undefined,
            dependsOnIndices: r.dependsOnIndices
              .map((d) => indexMap.get(d))
              .filter((d): d is number => d !== undefined),
          })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? `启动失败 (${res.status})`);
        return;
      }
      onLaunched();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/35 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-100 px-5 py-3.5">
          <div>
            <div className="text-[14px] font-semibold text-zinc-900">团队启动前编排确认卡</div>
            <div className="text-[11.5px] text-zinc-500">
              配置成员名称、模型与上下游依赖；确认后自动拉起无依赖起点的全部成员并行执行
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {rows.map((row, idx) => (
            <div
              key={row.id}
              className="rounded-xl border border-zinc-200/90 bg-zinc-50/50 p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-zinc-200/80 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-zinc-700">
                  #{idx + 1}
                </span>
                <input
                  type="text"
                  value={row.owner}
                  onChange={(e) => updateRow(idx, { owner: e.target.value })}
                  placeholder="成员名 (如 backend)"
                  className="w-32 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[12px] outline-none focus:border-sky-400"
                />
                <input
                  type="text"
                  value={row.model}
                  onChange={(e) => updateRow(idx, { model: e.target.value })}
                  placeholder="模型 (留空继承队长)"
                  className="w-40 rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11.5px] outline-none focus:border-sky-400"
                />
                <input
                  type="text"
                  value={row.title}
                  onChange={(e) => updateRow(idx, { title: e.target.value })}
                  placeholder="任务标题（必填）"
                  className="min-w-[180px] flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[12px] outline-none focus:border-sky-400"
                />
                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeRow(idx)}
                    className="rounded-lg p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                    title="移除该项"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <input
                type="text"
                value={row.description}
                onChange={(e) => updateRow(idx, { description: e.target.value })}
                placeholder="详细要求与验收标准（可选）"
                className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] text-zinc-700 outline-none focus:border-sky-400"
              />

              {idx > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
                  <span>依赖上游：</span>
                  {rows.slice(0, idx).map((up, upIdx) => {
                    const checked = row.dependsOnIndices.includes(upIdx);
                    return (
                      <button
                        key={up.id}
                        type="button"
                        onClick={() => toggleDep(idx, upIdx)}
                        className={`rounded-full border px-2 py-0.5 font-mono text-[10.5px] transition-colors cursor-pointer ${
                          checked
                            ? "border-sky-300 bg-sky-50 font-medium text-sky-700"
                            : "border-zinc-200 bg-white text-zinc-500 hover:border-zinc-300"
                        }`}
                      >
                        #{upIdx + 1} {up.owner || `worker-${upIdx + 1}`}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ))}

          <button
            type="button"
            onClick={() => setRows((prev) => [...prev, makeRow(prev.length, defaultModel)])}
            className="inline-flex items-center gap-1 rounded-lg border border-dashed border-zinc-300 px-3 py-1.5 text-[12px] font-medium text-zinc-600 hover:border-sky-400 hover:text-sky-700 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加成员与任务</span>
          </button>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-zinc-100 bg-zinc-50/70 px-5 py-3">
          <span className="text-[11.5px] text-zinc-500">
            已配置 {validRows.length} 个任务，确认后将自动启动所有无依赖起点的成员
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-600 hover:bg-zinc-100 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={validRows.length === 0 || submitting}
              onClick={() => void handleLaunch()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              <Rocket className="h-3.5 w-3.5" />
              <span>{submitting ? "启动中..." : "确认并启动团队"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
