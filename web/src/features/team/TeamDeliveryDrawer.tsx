import React, { useEffect, useMemo, useState } from "react";
import { GitMerge, Loader2, ShieldCheck, Trash2, X } from "lucide-react";
import { DeliveryCard, type DeliveryCheckEvidence, type DeliveryStatus } from "../spatial/DeliveryCard";
import { formatSubagentStep } from "../../lib/activityModel";
import type { TeamMemberSnapshot } from "./types";

interface VerifyState {
  status: DeliveryStatus;
  checks: DeliveryCheckEvidence[];
  changedFiles: string[];
  artifactFingerprint?: string;
  unverifiedItems?: string[];
  ranAt?: number;
}

interface IntegrationState {
  status: "ready_for_verification" | "conflicted";
  integrationBranch: string;
  integrationPath: string;
  sourceBranches: string[];
  conflictFiles: string[];
  message: string;
}

export interface TeamDeliveryDrawerProps {
  open: boolean;
  members: TeamMemberSnapshot[];
  onClose: () => void;
  onRefresh: () => void;
}

export const TeamDeliveryDrawer: React.FC<TeamDeliveryDrawerProps> = ({
  open,
  members,
  onClose,
  onRefresh,
}) => {
  const [commandInput, setCommandInput] = useState("");
  const [verifyMap, setVerifyMap] = useState<Record<string, VerifyState>>({});
  const [verifyingKey, setVerifyingKey] = useState<string | null>(null);
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [integrating, setIntegrating] = useState(false);
  const [integration, setIntegration] = useState<IntegrationState | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const isolatedMembers = useMemo(
    () => members.filter((m) => Boolean(m.branchName && m.worktreePath && !m.worktreeMerged)),
    [members],
  );

  // Auto-prefill project verifyCommands / resolved manifest verify command when drawer opens
  useEffect(() => {
    if (!open || commandInput.trim()) return;
    let cancelled = false;
    void fetch("/api/teams/current")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { defaultVerifyCommands?: string[] } | null) => {
        if (cancelled || !data?.defaultVerifyCommands?.length) return;
        setCommandInput((prev) => (prev.trim() ? prev : data.defaultVerifyCommands!.join(" && ")));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, commandInput]);

  if (!open) return null;

  const parseCommands = () =>
    commandInput
      .split(/\r?\n|&&|;/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((command, idx) => ({ label: `验收命令 #${idx + 1}`, command }));

  const runVerify = async (key: string, worktreePath: string) => {
    setVerifyingKey(key);
    setNotice(null);
    try {
      const res = await fetch("/api/workflow/worktree/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ worktreePath, commands: parseCommands() }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setNotice({ ok: false, text: data.error || "验收执行失败" });
        return;
      }
      const report = data.report ?? data;
      setVerifyMap((prev) => ({
        ...prev,
        [key]: {
          status: report.status as DeliveryStatus,
          checks: Array.isArray(report.checks) ? report.checks : [],
          changedFiles: Array.isArray(report.changedFiles) ? report.changedFiles : [],
          artifactFingerprint: report.artifactFingerprint,
          unverifiedItems: report.unverifiedItems,
          ranAt: report.ranAt,
        },
      }));
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setVerifyingKey(null);
    }
  };

  const runSafeApply = async (key: string, branch: string, worktreePath?: string, sourceBranches?: string[]) => {
    setApplyingKey(key);
    setNotice(null);
    try {
      const expectedFingerprint = verifyMap[key]?.artifactFingerprint;
      const res = await fetch("/api/workflow/worktree/safe-apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch, worktreePath, expectedFingerprint, sourceBranches, cleanup: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setNotice({ ok: false, text: data.error || "安全合入被阻止" });
        return;
      }
      setVerifyMap((prev) => ({
        ...prev,
        [key]: {
          ...(prev[key] ?? { checks: [], changedFiles: [] }),
          status: "applied",
        },
      }));
      if (key === "__integration__") setIntegration(null);
      setNotice({ ok: true, text: data.message || `已安全合入分支 ${branch} 到主工作区` });
      onRefresh();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setApplyingKey(null);
    }
  };

  const cleanupIntegrationCopy = async () => {
    if (!integration) return;
    setNotice(null);
    try {
      const res = await fetch("/api/workflow/worktree/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ worktreePath: integration.integrationPath, branch: integration.integrationBranch }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setNotice({ ok: false, text: data.error || "清理集成副本失败" });
        return;
      }
      setIntegration(null);
      setNotice({ ok: true, text: `已清理临时集成副本 ${integration.integrationBranch}，各成员独立分支保持完好。` });
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    }
  };

  const runIntegrate = async () => {
    const branches = isolatedMembers.map((m) => m.branchName!).filter(Boolean);
    if (branches.length < 2) return;
    setIntegrating(true);
    setNotice(null);
    try {
      const res = await fetch("/api/workflow/worktree/integrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branches }),
      });
      const data = await res.json();
      if (!data.integrationPath) {
        setNotice({ ok: false, text: data.error || "创建集成副本失败" });
        return;
      }
      setIntegration({
        status: data.status,
        integrationBranch: data.integrationBranch,
        integrationPath: data.integrationPath,
        sourceBranches: branches,
        conflictFiles: Array.isArray(data.conflictFiles) ? data.conflictFiles : [],
        message: data.message || "",
      });
      setNotice({
        ok: data.ok,
        text: data.ok
          ? `已在隔离集成副本 ${data.integrationBranch} 中合并 ${branches.length} 个成员分支，主工作区未受影响。`
          : data.message || "集成存在冲突，已保留冲突文件供处理。",
      });
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setIntegrating(false);
    }
  };

  const isElectron = Boolean(window.dancoderDesktop?.isElectron);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-[540px] flex-col border-l border-[var(--dc-border)] bg-[var(--dc-surface-2)] shadow-[var(--dc-shadow-lg)]">
        <div className={`flex items-center justify-between border-b border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 pb-3 ${isElectron ? "pt-10" : "pt-3"}`}>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--dc-ok)]" />
            <div>
              <div className="text-[14px] font-semibold text-[var(--dc-text)]">团队成果验收与安全合入</div>
              <div className="text-[11px] text-[var(--dc-muted)]">所有成员改动先在隔离副本验证，确认无误再安全合入主分支</div>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-3">
            <label className="block text-[12px] font-medium text-[var(--dc-text-2)]">工程验收命令（已自动探测项目默认命令，可按需修改）</label>
            <input
              type="text"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              placeholder="例如：npm run typecheck && npx vitest run"
              className="mt-1.5 w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-border-strong)] focus:bg-[var(--dc-surface)]"
            />
          </div>

          {notice && (
            <div className={`rounded-xl border px-3 py-2 text-[12px] ${notice.ok ? "border-[var(--dc-ok-border)] bg-[var(--dc-ok-soft)] text-[var(--dc-ok-ink)]" : "border-[var(--dc-er-border)] bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)]"}`}>
              {notice.text}
            </div>
          )}

          {isolatedMembers.length >= 2 && (
            <div className="flex items-center justify-between rounded-xl border border-[var(--dc-brand-border)] bg-[var(--dc-brand-soft)] px-3 py-2.5">
              <div className="text-[12px] text-[var(--dc-brand-ink)]">
                检测到 <strong>{isolatedMembers.length}</strong> 个成员隔离分支，可先在隔离集成副本中联合验证
              </div>
              <button
                type="button"
                disabled={integrating}
                onClick={() => void runIntegrate()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--dc-brand)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {integrating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitMerge className="h-3.5 w-3.5" />}
                <span>多成员隔离集成</span>
              </button>
            </div>
          )}

          {integration && (
            <div className="space-y-1.5">
              <DeliveryCard
                title={`联合集成副本（${integration.integrationBranch}）`}
                summary={integration.conflictFiles.length > 0 ? `冲突文件：${integration.conflictFiles.join(", ")}` : integration.message}
                status={integration.status === "conflicted" ? "failed" : verifyMap["__integration__"]?.status ?? "unverified"}
                branch={integration.integrationBranch}
                changedFiles={verifyMap["__integration__"]?.changedFiles ?? integration.conflictFiles}
                checks={verifyMap["__integration__"]?.checks}
                artifactFingerprint={verifyMap["__integration__"]?.artifactFingerprint}
                unverifiedItems={verifyMap["__integration__"]?.unverifiedItems}
                ranAt={verifyMap["__integration__"]?.ranAt}
                canApplyToProject={integration.status === "ready_for_verification"}
                verifying={verifyingKey === "__integration__"}
                applying={applyingKey === "__integration__"}
                onRunVerification={() => void runVerify("__integration__", integration.integrationPath)}
                onConfirmApply={() =>
                  void runSafeApply(
                    "__integration__",
                    integration.integrationBranch,
                    integration.integrationPath,
                    integration.sourceBranches,
                  )
                }
              />
              {integration.status === "conflicted" && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void cleanupIntegrationCopy()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] text-[var(--dc-muted)] hover:border-[var(--dc-er-border)] hover:text-[var(--dc-er)] cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>清理冲突集成副本</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {isolatedMembers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-4 py-8 text-center text-[12px] text-[var(--dc-muted)]">
              当前团队暂无待合入的隔离工作树分支（所有成员改动可能已合入，或成员直接在主工作区运行）。
            </div>
          ) : (
            isolatedMembers.map((m) => {
              const v = verifyMap[m.agentId];
              return (
                <DeliveryCard
                  key={m.agentId}
                  title={`${m.name}（${m.role}）`}
                  summary={formatSubagentStep(m.lastStep) || `分支 ${m.branchName}`}
                  status={v?.status ?? "unverified"}
                  branch={m.branchName}
                  changedFiles={v?.changedFiles ?? []}
                  checks={v?.checks}
                  artifactFingerprint={v?.artifactFingerprint}
                  unverifiedItems={v?.unverifiedItems}
                  ranAt={v?.ranAt}
                  canApplyToProject
                  verifying={verifyingKey === m.agentId}
                  applying={applyingKey === m.agentId}
                  onRunVerification={() => void runVerify(m.agentId, m.worktreePath!)}
                  onConfirmApply={() => void runSafeApply(m.agentId, m.branchName!, m.worktreePath)}
                />
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
