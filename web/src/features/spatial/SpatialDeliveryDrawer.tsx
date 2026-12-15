import React, { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, GitMerge, Loader2, PackageCheck, ShieldCheck, X } from "lucide-react";
import type { SpatialWindowState } from "./types";
import { DeliveryCard, type DeliveryCheckEvidence, type DeliveryStatus } from "./DeliveryCard";

interface VerificationReportState {
  status: DeliveryStatus;
  artifactFingerprint?: string;
  changedFiles: string[];
  checks: DeliveryCheckEvidence[];
  unverifiedItems: string[];
  ranAt?: number;
}

interface IntegrationState {
  status: "ready_for_verification" | "conflicted" | "error";
  integrationBranch: string;
  integrationPath: string;
  baseCommit: string;
  conflictFiles: string[];
  error?: string;
}

export interface SpatialDeliveryDrawerProps {
  open: boolean;
  windows: SpatialWindowState[];
  onClose: () => void;
  onAppliedBranch?: (branch: string) => void;
}

export const SpatialDeliveryDrawer: React.FC<SpatialDeliveryDrawerProps> = ({
  open,
  windows,
  onClose,
  onAppliedBranch,
}) => {
  const [verifyCmd, setVerifyCmd] = useState("npm run typecheck");
  const [reports, setReports] = useState<Record<string, VerificationReportState>>({});
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [selectedBranches, setSelectedBranches] = useState<string[]>([]);
  const [integrating, setIntegrating] = useState(false);
  const [integration, setIntegration] = useState<IntegrationState | null>(null);

  const agentWindows = useMemo(
    () => windows.filter((w) => w.kind === "agent"),
    [windows],
  );
  const isolatedWindows = useMemo(
    () => agentWindows.filter((w) => Boolean(w.worktreeBranch && w.worktreePath)),
    [agentWindows],
  );

  if (!open) return null;

  const runVerifyFor = async (id: string, worktreePath: string) => {
    setVerifyingId(id);
    setNotice(null);
    try {
      const commands = verifyCmd
        .split(";")
        .map((c) => c.trim())
        .filter(Boolean)
        .map((c, idx) => ({ id: `cmd_${idx + 1}`, label: c, command: c }));
      const res = await fetch("/api/workflow/worktree/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ worktreePath, commands }),
      });
      const json = (await res.json()) as { ok?: boolean; report?: VerificationReportState; error?: string };
      if (!res.ok || !json.report) {
        setNotice({ kind: "err", text: json.error || "运行工程验收失败" });
        return;
      }
      setReports((prev) => ({ ...prev, [id]: json.report! }));
    } catch (err) {
      setNotice({ kind: "err", text: `工程验收请求失败：${(err as Error).message}` });
    } finally {
      setVerifyingId(null);
    }
  };

  const safeApplyBranch = async (id: string, branch: string, expectedBaseCommit?: string) => {
    setApplyingId(id);
    setNotice(null);
    try {
      const res = await fetch("/api/workflow/worktree/safe-apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch, expectedBaseCommit }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        reason?: string;
        dirtyFiles?: string[];
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setNotice({
          kind: "err",
          text: json.error || "原项目存在未提交改动或版本已变化，已拒绝覆盖，请先重新审查。",
        });
        return;
      }
      setReports((prev) => ({
        ...prev,
        [id]: {
          ...(prev[id] ?? { changedFiles: [], checks: [], unverifiedItems: [] }),
          status: "applied",
        },
      }));
      setNotice({ kind: "ok", text: `已安全应用分支 ${branch} 到当前项目（未自动推送）。` });
      onAppliedBranch?.(branch);
    } catch (err) {
      setNotice({ kind: "err", text: `应用失败：${(err as Error).message}` });
    } finally {
      setApplyingId(null);
    }
  };

  const handleIntegrateBranches = async () => {
    const branches =
      selectedBranches.length >= 2
        ? selectedBranches
        : isolatedWindows.map((w) => w.worktreeBranch!).slice(0, 4);
    if (branches.length < 2) return;
    setIntegrating(true);
    setNotice(null);
    try {
      const res = await fetch("/api/workflow/worktree/integrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branches }),
      });
      const json = (await res.json()) as IntegrationState;
      setIntegration(json);
      if (json.status === "conflicted") {
        setNotice({
          kind: "err",
          text: `独立集成副本检测到冲突（${json.conflictFiles.join("、")}），已保留双方修改，原项目未受影响。`,
        });
      } else if (json.status === "ready_for_verification") {
        setNotice({ kind: "ok", text: "多成员独立集成副本已创建，请先运行联合验收再决定是否应用。" });
      } else {
        setNotice({ kind: "err", text: json.error || "创建独立集成副本失败" });
      }
    } catch (err) {
      setNotice({ kind: "err", text: `集成失败：${(err as Error).message}` });
    } finally {
      setIntegrating(false);
    }
  };

  return (
    <div
      data-testid="spatial-delivery-drawer"
      className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-[540px] flex-col border-l border-zinc-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3">
          <div className="flex items-center gap-2">
            <PackageCheck className="h-4 w-4 text-emerald-600" />
            <span className="text-[14px] font-semibold text-zinc-900">成果验收与交付</span>
            <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600">
              {isolatedWindows.length} 个独立副本
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Verification command input */}
        <div className="border-b border-zinc-100 bg-zinc-50/70 px-4 py-2.5">
          <div className="text-[11px] font-medium text-zinc-600">工程验收命令（在独立工作副本中真实执行，多条用 ; 分隔）</div>
          <input
            type="text"
            value={verifyCmd}
            onChange={(e) => setVerifyCmd(e.target.value)}
            placeholder="例如：npm run typecheck; npx vitest run"
            className="mt-1 h-8 w-full rounded-lg border border-zinc-200 bg-white px-2.5 font-mono text-[11.5px] text-zinc-800 outline-none focus:border-indigo-400"
          />
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {notice && (
            <div
              className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[12px] ${
                notice.kind === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : "border-rose-200 bg-rose-50 text-rose-800"
              }`}
            >
              {notice.kind === "ok" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              )}
              <span>{notice.text}</span>
            </div>
          )}

          {/* Multi-member Integration Copy section */}
          {isolatedWindows.length >= 2 && (
            <div className="rounded-2xl border border-indigo-200/80 bg-indigo-50/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[12.5px] font-semibold text-indigo-950">多成员独立集成副本</div>
                  <div className="text-[11px] text-indigo-700/80">
                    在隔离副本中合并多个窗口分支，冲突保留双方修改，原项目零污染
                  </div>
                </div>
                <button
                  type="button"
                  disabled={integrating}
                  onClick={() => void handleIntegrateBranches()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-[11.5px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {integrating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitMerge className="h-3.5 w-3.5" />}
                  合并到集成副本
                </button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {isolatedWindows.map((w) => {
                  const br = w.worktreeBranch!;
                  const checked = selectedBranches.length === 0 || selectedBranches.includes(br);
                  return (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() =>
                        setSelectedBranches((prev) =>
                          prev.includes(br) ? prev.filter((b) => b !== br) : [...prev, br],
                        )
                      }
                      className={`rounded-lg border px-2 py-0.5 text-[11px] cursor-pointer ${
                        checked
                          ? "border-indigo-300 bg-white font-medium text-indigo-800"
                          : "border-zinc-200 bg-zinc-50 text-zinc-500"
                      }`}
                    >
                      {w.title} ({br})
                    </button>
                  );
                })}
              </div>
              {integration && (
                <div className="mt-2.5">
                  <DeliveryCard
                    title={`集成副本 · ${integration.integrationBranch}`}
                    summary={
                      integration.status === "conflicted"
                        ? `冲突文件：${integration.conflictFiles.join("、")}（已保留双方标记，原项目未动）`
                        : "已无冲突合并，请运行联合验收后再确认应用"
                    }
                    status={reports["integration"]?.status ?? (integration.status === "conflicted" ? "failed" : "unverified")}
                    branch={integration.integrationBranch}
                    artifactFingerprint={reports["integration"]?.artifactFingerprint}
                    changedFiles={reports["integration"]?.changedFiles ?? integration.conflictFiles}
                    checks={reports["integration"]?.checks}
                    unverifiedItems={
                      reports["integration"]?.unverifiedItems ??
                      (integration.status === "conflicted" ? ["需先解决集成副本中的合并冲突"] : ["尚未运行联合工程验收"])
                    }
                    ranAt={reports["integration"]?.ranAt}
                    canApplyToProject={integration.status === "ready_for_verification"}
                    verifying={verifyingId === "integration"}
                    applying={applyingId === "integration"}
                    onRunVerification={() => void runVerifyFor("integration", integration.integrationPath)}
                    onConfirmApply={() =>
                      void safeApplyBranch("integration", integration.integrationBranch, integration.baseCommit)
                    }
                  />
                </div>
              )}
            </div>
          )}

          {/* Individual window delivery cards */}
          {agentWindows.length === 0 ? (
            <div className="py-12 text-center text-[12.5px] text-zinc-400">
              当前画布暂无 Agent 窗口成果
            </div>
          ) : (
            agentWindows.map((w) => {
              const rep = reports[w.id];
              const hasIso = Boolean(w.worktreeBranch && w.worktreePath);
              const status: DeliveryStatus = rep?.status ?? "unverified";
              return (
                <DeliveryCard
                  key={w.id}
                  title={w.title}
                  summary={hasIso ? "独立工作副本，确认前不会改动原项目" : "共享工作目录（未开启独立工作副本）"}
                  status={status}
                  branch={w.worktreeBranch}
                  artifactFingerprint={rep?.artifactFingerprint}
                  changedFiles={rep?.changedFiles ?? []}
                  checks={rep?.checks}
                  unverifiedItems={rep?.unverifiedItems ?? ["尚未运行工程验收命令"]}
                  ranAt={rep?.ranAt}
                  canApplyToProject={hasIso}
                  verifying={verifyingId === w.id}
                  applying={applyingId === w.id}
                  onRunVerification={
                    w.worktreePath ? () => void runVerifyFor(w.id, w.worktreePath!) : undefined
                  }
                  onKeepCopy={() => setNotice({ kind: "ok", text: `已保留「${w.title}」的独立工作副本，未合并到原项目。` })}
                  onConfirmApply={
                    hasIso ? () => void safeApplyBranch(w.id, w.worktreeBranch!) : undefined
                  }
                />
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-zinc-100 bg-zinc-50/60 px-4 py-2 text-[11px] text-zinc-500">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
            应用前自动复查原项目基础版本与本地修改，绝不自动推送
          </span>
        </div>
      </div>
    </div>
  );
};
