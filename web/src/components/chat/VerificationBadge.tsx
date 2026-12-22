import React from "react";
import { AlertTriangle, CheckCircle2, Eye, ShieldAlert, Terminal, XCircle } from "lucide-react";
import type { VerificationEvidence, VerificationState } from "../../types";
import { getVerificationBadgeMeta } from "../../lib/verificationUi";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

interface VerificationBadgeProps {
  state?: VerificationState;
  evidence?: VerificationEvidence[];
  editEpoch?: number;
}

const TONE_CLASSES: Record<"emerald" | "sky" | "amber" | "rose" | "zinc", string> = {
  emerald: "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100",
  sky: "border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100",
  amber: "border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100",
  rose: "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100",
  zinc: "border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100",
};

const KIND_LABELS: Record<VerificationEvidence["kind"], string> = {
  command: "命令实测",
  browser_smoke: "浏览器验收",
  static_scan: "静态检查",
  model_review: "模型审查",
  none: "无证据",
};

export const VerificationEvidenceList: React.FC<{ evidence?: VerificationEvidence[]; currentEditEpoch?: number }> = ({
  evidence,
  currentEditEpoch,
}) => {
  const list = Array.isArray(evidence) ? evidence : [];
  if (list.length === 0) {
    return (
      <div className="rounded-lg bg-[var(--dc-surface-2)] px-2.5 py-2 text-[11px] text-[var(--dc-muted)]">
        本回合未记录结构化验证命令或审查证据。
      </div>
    );
  }
  const maxEpoch = Math.max(
    typeof currentEditEpoch === "number" ? currentEditEpoch : 0,
    ...list.map((e) => (typeof e.editEpoch === "number" ? e.editEpoch : 0)),
  );
  return (
    <div className="max-h-[220px] space-y-1.5 overflow-y-auto pr-0.5">
      {list.map((ev, idx) => {
        const isStaleEpoch = maxEpoch > 0 && typeof ev.editEpoch === "number" && ev.editEpoch < maxEpoch;
        return (
          <div
            key={`${ev.kind}_${idx}`}
            className="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-2"
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 font-medium text-[var(--dc-text)]">
                <Terminal className="h-3 w-3 text-[var(--dc-muted)]" />
                {KIND_LABELS[ev.kind] ?? ev.kind}
              </span>
              <div className="flex items-center gap-1.5 font-mono text-[10.5px]">
                {isStaleEpoch ? <span className="text-zinc-500">旧版本 #{ev.editEpoch}</span> : null}
                {ev.timedOut ? <span className="text-amber-600">超时</span> : null}
                {typeof ev.exitCode === "number" ? (
                  <span className={ev.exitCode === 0 ? "text-emerald-600" : "text-rose-600"}>
                    exit={ev.exitCode}
                  </span>
                ) : null}
                {ev.truncated || !ev.complete ? <span className="text-amber-600">部分覆盖</span> : null}
              </div>
            </div>
            {ev.command ? (
              <div className="mt-1 truncate font-mono text-[11px] text-[var(--dc-text-2)]" title={ev.command}>
                $ {ev.command}
              </div>
            ) : null}
            {ev.summary ? (
              <div className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-[11px] text-[var(--dc-muted)]">
                {ev.summary}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

export const VerificationBadge: React.FC<VerificationBadgeProps> = ({ state, evidence, editEpoch }) => {
  const meta = getVerificationBadgeMeta(state);
  if (!meta) return null;

  const list = Array.isArray(evidence) ? evidence : [];
  const Icon =
    meta.tone === "emerald"
      ? CheckCircle2
      : meta.tone === "sky"
        ? Eye
        : meta.tone === "amber"
          ? AlertTriangle
          : meta.tone === "rose"
            ? XCircle
            : ShieldAlert;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={meta.description}
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${TONE_CLASSES[meta.tone]}`}
        >
          <Icon className="h-3 w-3 shrink-0" />
          <span>{meta.label}</span>
          {list.length > 0 ? <span className="opacity-75 tabular-nums">({list.length})</span> : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[340px] p-3 text-[12px]">
        <div className="mb-2 flex items-center justify-between gap-2 border-b border-[var(--dc-border)] pb-1.5">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--dc-text)]">
            <Icon className="h-3.5 w-3.5" />
            <span>{meta.label}</span>
          </div>
          <span className="text-[11px] text-[var(--dc-muted)] font-mono">{state}</span>
        </div>
        <p className="mb-2 text-[11.5px] leading-relaxed text-[var(--dc-text-2)]">{meta.description}</p>
        <VerificationEvidenceList evidence={list} currentEditEpoch={editEpoch} />
      </PopoverContent>
    </Popover>
  );
};
