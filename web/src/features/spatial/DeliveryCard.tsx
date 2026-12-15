import React, { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileDiff,
  FolderGit2,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";

export type DeliveryStatus = "unverified" | "failed" | "verified_unapplied" | "applied";

export interface DeliveryCheckEvidence {
  id: string;
  label: string;
  command: string;
  exitCode: number;
  passed: boolean;
  timedOut: boolean;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
  ranAt: number;
}

export interface DeliveryCardProps {
  title: string;
  summary?: string;
  status: DeliveryStatus;
  branch?: string;
  artifactFingerprint?: string;
  changedFiles: string[];
  checks?: DeliveryCheckEvidence[];
  unverifiedItems?: string[];
  ranAt?: number;
  canApplyToProject?: boolean;
  verifying?: boolean;
  applying?: boolean;
  onRunVerification?: () => void;
  onViewDiff?: () => void;
  onContinueEdit?: () => void;
  onKeepCopy?: () => void;
  onConfirmApply?: () => void;
}

const STATUS_BADGE: Record<DeliveryStatus, { label: string; cls: string; icon: React.ComponentType<{ className?: string }> }> = {
  unverified: {
    label: "已生成，未验证",
    cls: "border-zinc-200 bg-zinc-100 text-zinc-700",
    icon: Clock,
  },
  failed: {
    label: "验收失败",
    cls: "border-rose-200 bg-rose-50 text-rose-700",
    icon: ShieldAlert,
  },
  verified_unapplied: {
    label: "验收通过，尚未应用",
    cls: "border-emerald-200 bg-emerald-50 text-emerald-700",
    icon: ShieldCheck,
  },
  applied: {
    label: "已应用",
    cls: "border-indigo-200 bg-indigo-50 text-indigo-700",
    icon: CheckCircle2,
  },
};

export const DeliveryCard: React.FC<DeliveryCardProps> = ({
  title,
  summary,
  status,
  branch,
  artifactFingerprint,
  changedFiles,
  checks = [],
  unverifiedItems = [],
  ranAt,
  canApplyToProject = false,
  verifying = false,
  applying = false,
  onRunVerification,
  onViewDiff,
  onContinueEdit,
  onKeepCopy,
  onConfirmApply,
}) => {
  const [showReport, setShowReport] = useState(status === "failed");
  const badge = STATUS_BADGE[status];
  const BadgeIcon = badge.icon;

  return (
    <div
      data-testid="delivery-card"
      data-delivery-status={status}
      className="rounded-2xl border border-zinc-200 bg-white p-3.5 shadow-2xs"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[13px] font-semibold text-zinc-900">{title}</span>
            <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${badge.cls}`}>
              <BadgeIcon className="h-3 w-3" />
              {badge.label}
            </span>
          </div>
          {summary && <p className="mt-1 text-[11.5px] text-zinc-600">{summary}</p>}
        </div>

        {(branch || artifactFingerprint) && (
          <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] text-zinc-400">
            {branch && (
              <span className="inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-600">
                <FolderGit2 className="h-3 w-3" />
                {branch}
              </span>
            )}
            {artifactFingerprint && <span title="成果指纹">#{artifactFingerprint}</span>}
          </div>
        )}
      </div>

      {/* Changed files preview */}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-600">
        <span className="font-medium text-zinc-500">变更文件 ({changedFiles.length})：</span>
        {changedFiles.length === 0 ? (
          <span className="text-zinc-400">暂无文件改动</span>
        ) : (
          changedFiles.slice(0, 6).map((f) => (
            <span key={f} className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-700">
              {f}
            </span>
          ))
        )}
        {changedFiles.length > 6 && (
          <span className="text-[10.5px] text-zinc-400">+{changedFiles.length - 6} 个</span>
        )}
      </div>

      {/* Unverified warnings */}
      {unverifiedItems.length > 0 && (
        <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-amber-200/80 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-900">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <div>
            <span className="font-semibold">未验证项：</span>
            {unverifiedItems.join("；")}
          </div>
        </div>
      )}

      {/* Verification report accordion */}
      {checks.length > 0 && (
        <div className="mt-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50/70">
          <button
            type="button"
            onClick={() => setShowReport((v) => !v)}
            className="flex w-full items-center justify-between px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-700 hover:text-zinc-900 cursor-pointer"
          >
            <span>
              验收报告（通过 {checks.filter((c) => c.passed).length}/{checks.length}
              {ranAt ? ` · ${new Date(ranAt).toLocaleTimeString()}` : ""}）
            </span>
            {showReport ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
          {showReport && (
            <div className="space-y-1.5 border-t border-zinc-200/70 p-2">
              {checks.map((c) => (
                <div key={c.id} className="rounded-lg border border-zinc-200/70 bg-white p-2 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-800">{c.label}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                        c.passed ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                      }`}
                    >
                      {c.timedOut ? "超时 (124)" : `退出码 ${c.exitCode}`} · {c.durationMs}ms
                    </span>
                  </div>
                  {(c.stderrTail || c.stdoutTail) && (
                    <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded bg-zinc-900 p-2 font-mono text-[10.5px] text-zinc-100">
                      {c.stderrTail || c.stdoutTail}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Action footer */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {onRunVerification && status !== "applied" && (
            <button
              type="button"
              disabled={verifying}
              onClick={onRunVerification}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
            >
              {verifying ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
              {checks.length > 0 ? "重新验收" : "运行验收"}
            </button>
          )}
          {onViewDiff && (
            <button
              type="button"
              onClick={onViewDiff}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              <FileDiff className="h-3 w-3" />
              查看差异
            </button>
          )}
          {onContinueEdit && status !== "applied" && (
            <button
              type="button"
              onClick={onContinueEdit}
              className="inline-flex h-7 items-center rounded-lg border border-zinc-200 bg-white px-2.5 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              继续修改
            </button>
          )}
          {onKeepCopy && status !== "applied" && (
            <button
              type="button"
              onClick={onKeepCopy}
              className="inline-flex h-7 items-center rounded-lg px-2 text-[11.5px] text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
            >
              保留副本
            </button>
          )}
        </div>

        {canApplyToProject && onConfirmApply && status === "verified_unapplied" && (
          <button
            type="button"
            disabled={applying}
            onClick={onConfirmApply}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-[11.5px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
          >
            {applying && <Loader2 className="h-3 w-3 animate-spin" />}
            确认应用到项目
          </button>
        )}
      </div>
    </div>
  );
};
