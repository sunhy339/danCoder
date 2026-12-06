import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, Check, Folder, X } from "lucide-react";

export interface ConfirmModalProps {
  open: boolean;
  title: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "primary" | "danger";
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children: React.ReactNode;
}

/**
 * Clean centered confirmation dialog rendered into document.body via React Portal.
 * Replaces native window.confirm and noisy corner toasts for high-risk or destructive operations.
 */
export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  title,
  confirmLabel = "确认",
  cancelLabel = "取消",
  variant = "primary",
  busy = false,
  onCancel,
  onConfirm,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-[460px] rounded-2xl border border-zinc-200/80 bg-white p-6 shadow-[0_24px_60px_rgba(0,0,0,0.22)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[17px] font-semibold text-zinc-900">{title}</h2>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 disabled:opacity-40 cursor-pointer"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3">{children}</div>

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="h-9 rounded-xl border border-zinc-200 bg-white px-4 text-[13px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`h-9 rounded-xl px-4 text-[13px] font-medium text-white disabled:opacity-50 cursor-pointer ${
              variant === "danger"
                ? "bg-[#B91C1C] hover:bg-[#991B1B]"
                : "bg-zinc-900 hover:bg-zinc-800"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export const BypassPermissionModal: React.FC<{
  open: boolean;
  workspaceRoot?: string;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ open, workspaceRoot, onCancel, onConfirm }) => (
  <ConfirmModal
    open={open}
    title="启用跳过权限?"
    confirmLabel="启用跳过"
    cancelLabel="取消"
    variant="danger"
    onCancel={onCancel}
    onConfirm={onConfirm}
  >
    <p className="text-[13px] font-medium text-red-700">这将授予对系统的完全访问权限</p>
    <p className="mt-2.5 text-[13px] leading-relaxed text-zinc-600">
      DanCoder 将拥有<strong className="font-semibold text-zinc-900">不受限制</strong>
      的权限来执行 Shell 命令和修改以下目录中的文件：
    </p>
    {workspaceRoot && (
      <div className="mt-3.5 flex items-center gap-2 px-1 text-[13px] font-mono text-zinc-800 break-all">
        <Folder className="h-4 w-4 shrink-0 text-zinc-500" />
        <span>{workspaceRoot}</span>
      </div>
    )}
    <ul className="mt-4 space-y-2 text-[13px] text-zinc-600">
      <li className="flex items-center gap-2.5">
        <Check className="h-4 w-4 shrink-0 text-red-700" />
        <span>读取、写入和删除任何文件</span>
      </li>
      <li className="flex items-center gap-2.5">
        <Check className="h-4 w-4 shrink-0 text-red-700" />
        <span>执行任意 Shell 命令</span>
      </li>
      <li className="flex items-center gap-2.5">
        <Check className="h-4 w-4 shrink-0 text-red-700" />
        <span>安装或移除软件包</span>
      </li>
    </ul>
  </ConfirmModal>
);

export const InlineFeedbackBanner: React.FC<{
  message: string | null;
  tone?: "error" | "success" | "info";
  onDismiss?: () => void;
  className?: string;
}> = ({ message, tone = "error", onDismiss, className = "" }) => {
  if (!message) return null;
  const styles =
    tone === "success"
      ? "border-emerald-200 bg-emerald-50/80 text-emerald-800"
      : tone === "info"
        ? "border-blue-200 bg-blue-50/80 text-blue-800"
        : "border-rose-200 bg-rose-50/80 text-rose-700";

  return (
    <div
      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-[12px] ${styles} ${className}`}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {tone === "success" ? (
          <Check className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        )}
        <span className="break-words">{message}</span>
      </span>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
          aria-label="关闭提示"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
};
