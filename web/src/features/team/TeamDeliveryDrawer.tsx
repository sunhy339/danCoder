import React, { useMemo, useState } from "react";
import { GitMerge, Loader2, ShieldCheck, X } from "lucide-react";
import { DeliveryCard, type DeliveryCheckEvidence, type DeliveryStatus } from "../spatial/DeliveryCard";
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

  const runSafeApply = async (key: string, branch: string, worktreePath?: string) => {
    setApplyingKey(key);
    setNotice(null);
    try {
      const res = await fetch("/api/workflow/worktree/safe-apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch, worktreePath }),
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
      setNotice({ ok: true, text: data.message || `已安全合入分支 ${branch} 到主工作区` });
      onRefresh();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    } finally {
      setApplyingKey(null);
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
      <div className="flex h-full w-full max-w-[540px] flex-col border-l border-zinc-200 bg-zinc-50 shadow-2xl">
        <div className={`flex items-center justify-between border-b border-zinc-200 bg-white px-4 pb-3 ${isElectron ? "pt-10" : "pt-3"}`}>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <div>
              <div className="text-[13.5px] font-semibold text-zinc-900">团队成果验收与安全合入</div>
              <div className="text-[11px] text-zinc-500">所有成员改动先在隔离副本验证，确认无误再安全合入主分支</div>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          <div className="rounded-xl border border-zinc-200 bg-white p-3">
            <label className="block text-[11.5px] font-medium text-zinc-700">工程验收命令（可选，留空则标为「未验证」）</label>
            <input
              type="text"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              placeholder="例如：npm run typecheck && npx vitest run"
              className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 font-mono text-[11.5px] text-zinc-800 outline-none focus:border-zinc-400 focus:bg-white"
            />
          </div>

          {notice && (
            <div className={`rounded-xl border px-3 py-2 text-[12px] ${notice.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-rose-200 bg-rose-50 text-rose-800"}`}>
              {notice.text}
            </div>
          )}

          {isolatedMembers.length >= 2 && (
            <div className="flex items-center justify-between rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3 py-2.5">
              <div className="text-[11.5px] text-indigo-900">
                检测到 <strong>{isolatedMembers.length}</strong> 个成员隔离分支，可先在隔离集成副本中联合验证
              </div>
              <button
                type="button"
                disabled={integrating}
                onClick={() => void runIntegrate()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                {integrating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitMerge className="h-3.5 w-3.5" />}
                <span>多成员隔离集成</span>
              </button>
            </div>
          )}

          {integration && (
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
              onConfirmApply={() => void runSafeApply("__integration__", integration.integrationBranch, integration.integrationPath)}
            />
          )}

          {isolatedMembers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-300 bg-white px-4 py-8 text-center text-[12px] text-zinc-500">
              当前团队暂无待合入的隔离工作树分支（所有成员改动可能已合入，或成员直接在主工作区运行）。
            </div>
          ) : (
            isolatedMembers.map((m) => {
              const v = verifyMap[m.agentId];
              return (
                <DeliveryCard
                  key={m.agentId}
                  title={`${m.name}（${m.role}）`}
                  summary={m.lastStep || `分支 ${m.branchName}`}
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
