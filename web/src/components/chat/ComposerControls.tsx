import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, ChevronRight, Folder, Gavel, Shield, ShieldAlert, Sparkles, X, Zap } from "lucide-react";
import type { AppState } from "../../types";
import type { DropdownOption } from "../Dropdown";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

export const SLASH_HINTS = [
  { cmd: "/plan", desc: "进入只读规划模式并拆解任务" },
  { cmd: "/diff", desc: "查看工作区彩色 Git Diff" },
  { cmd: "/commit", desc: "根据 Diff 生成规范提交信息并提交" },
  { cmd: "/repomap", desc: "生成按中心度排序的代码结构图" },
  { cmd: "/compact", desc: "立即压缩上下文生成摘要锚点" },
  { cmd: "/cost", desc: "查看 Token 预算、缓存命中率与美元费用" },
  { cmd: "/plugins reload", desc: "热重载全部 Mini-Cordis 插件" },
  { cmd: "/lsp", desc: "查看常驻 LSP 与 TS 引擎状态" },
  { cmd: "/permissions", desc: "查看或撤销已放行的工具权限规则" },
];

export const PERMISSION_ITEMS: Array<{
  value: "default" | "auto-edit" | "plan" | "bypass";
  label: string;
  shortLabel: string;
  desc: string;
  riskTag?: string;
}> = [
  {
    value: "default",
    label: "询问权限",
    shortLabel: "询问权限",
    desc: "请求时确认文件编辑和高风险命令",
  },
  {
    value: "auto-edit",
    label: "自动接受编辑",
    shortLabel: "自动编辑",
    desc: "无需询问即可写入磁盘，Shell 仍需确认",
  },
  {
    value: "plan",
    label: "计划模式",
    shortLabel: "计划模式",
    desc: "仅架构和推理，不操作文件",
  },
  {
    value: "bypass",
    label: "跳过权限",
    shortLabel: "跳过权限",
    desc: "对 Shell 和文件系统的完整工具访问",
    riskTag: "高风险",
  },
];

export const PermissionModePopover: React.FC<{
  value: "default" | "auto-edit" | "plan" | "bypass";
  direction?: "up" | "down";
  workspaceRoot?: string;
  onChange: (v: "default" | "auto-edit" | "plan" | "bypass") => void;
}> = ({ value, direction = "up", workspaceRoot, onChange }) => {
  const [open, setOpen] = useState(false);
  const [confirmBypassOpen, setConfirmBypassOpen] = useState(false);

  useEffect(() => {
    if (!confirmBypassOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirmBypassOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmBypassOpen]);

  const current = PERMISSION_ITEMS.find((p) => p.value === value) ?? PERMISSION_ITEMS[0];
  const renderIcon = (v: string) => {
    if (v === "auto-edit") return <Zap className="h-3.5 w-3.5 text-emerald-600" />;
    if (v === "plan") return <Sparkles className="h-3.5 w-3.5 text-purple-600" />;
    if (v === "bypass") return <Gavel className="h-3.5 w-3.5 text-rose-600" />;
    return <Shield className="h-3.5 w-3.5 text-zinc-500" />;
  };

  return (
    <>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium cursor-pointer outline-none ${
            value === "bypass"
              ? "border-rose-200/90 bg-rose-50/70 text-rose-700 hover:bg-rose-50"
              : "border-[var(--dc-border)] bg-white text-zinc-700 hover:bg-[var(--dc-hover)]"
          }`}
        >
          {renderIcon(value)}
          <span>{current.shortLabel}</span>
          <ChevronDown className="h-3 w-3 text-zinc-400" />
        </button>
      </PopoverTrigger>

      <PopoverContent side={direction === "down" ? "bottom" : "top"} align="end" className="w-[310px] p-2">
        <div className="px-2.5 pt-1 pb-1.5 text-[11.5px] font-medium text-zinc-400">执行权限</div>
        <div className="space-y-0.5">
          {PERMISSION_ITEMS.map((item) => {
            const active = item.value === value;
            return (
              <button
                key={item.value}
                type="button"
                onClick={() => {
                  setOpen(false);
                  if (item.value === "bypass" && value !== "bypass") {
                    setConfirmBypassOpen(true);
                    return;
                  }
                  onChange(item.value);
                }}
                className={`flex w-full items-start justify-between gap-2 rounded-xl px-2.5 py-2 text-left cursor-pointer ${
                  active ? "bg-[var(--dc-active)]" : "hover:bg-[var(--dc-hover)]"
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <span className="mt-0.5 shrink-0">{renderIcon(item.value)}</span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[13px] font-medium text-zinc-900">{item.label}</span>
                      {item.riskTag && (
                        <span className="rounded bg-rose-50 px-1.5 py-0.2 text-[10.5px] font-medium text-rose-600">
                          {item.riskTag}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-zinc-500">{item.desc}</div>
                  </div>
                </div>
                {active && <Check className="mt-1 h-4 w-4 shrink-0 text-blue-600" />}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>

    {confirmBypassOpen &&
      createPortal(
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4"
          onClick={() => setConfirmBypassOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="bypass-confirm-title"
            className="w-full max-w-[460px] rounded-2xl border border-zinc-200/80 bg-white p-6 shadow-[0_24px_60px_rgba(0,0,0,0.22)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="bypass-confirm-title" className="text-[17px] font-semibold text-zinc-900">
                启用跳过权限?
              </h2>
              <button
                type="button"
                onClick={() => setConfirmBypassOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 cursor-pointer"
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-3 text-[13px] font-medium text-red-700">
              这将授予对系统的完全访问权限
            </p>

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

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmBypassOpen(false)}
                className="h-9 rounded-xl border border-zinc-200 bg-white px-4 text-[13px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmBypassOpen(false);
                  onChange("bypass");
                }}
                className="h-9 rounded-xl bg-[#B91C1C] px-4 text-[13px] font-medium text-white hover:bg-[#991B1B] cursor-pointer"
              >
                启用跳过
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
};

export const EFFORT_OPTIONS: DropdownOption[] = [
  { value: "none", label: "无推理", description: "关闭显式 reasoning_effort" },
  { value: "low", label: "低", description: "快速响应" },
  { value: "medium", label: "中", description: "速度与深度均衡（推荐）" },
  { value: "high", label: "高", description: "深度思考复杂架构/排错" },
];

export function fmtK(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n || 0);
}


export const ContextRing: React.FC<{
  state: AppState;
  pct: number;
  tokensPerSec?: number;
  direction?: "up" | "down";
  onCompact: () => void;
}> = ({ state, pct, tokensPerSec = 0, direction = "up", onCompact }) => {
  const [open, setOpen] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(true);

  const r = 6.5;
  const c = 2 * Math.PI * r;
  const clamped = Math.min(100, Math.max(0, pct));
  const remainPct = Math.max(0, 100 - clamped);
  const offset = c - (clamped / 100) * c;
  const stroke = clamped >= 80 ? "#e11d48" : clamped >= 65 ? "#d97706" : "#2563eb";
  const barColor = clamped >= 80 ? "bg-rose-500" : clamped >= 65 ? "bg-amber-500" : "bg-blue-600";

  const maxTokens = Math.max(1, state.maxContextTokens || 128000);
  const usedTokens = Math.max(0, state.contextTokens || 0);
  const bd = state.contextBreakdown;

  const breakdownRows: Array<{ label: string; value: number; color: string }> = bd
    ? [
        { label: "Messages", value: bd.messages, color: "bg-violet-500" },
        { label: "System & tools", value: bd.systemAndTools, color: "bg-blue-500" },
        ...(bd.skillsAndMemory > 0
          ? [{ label: "Skills & Memory", value: bd.skillsAndMemory, color: "bg-amber-500" }]
          : []),
        ...bd.mcpTools.map((m) => ({
          label: `MCP tools (${m.name})`,
          value: m.tokens,
          color: "bg-sky-500",
        })),
      ]
    : [{ label: "Messages", value: usedTokens, color: "bg-violet-500" }];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-[12px] cursor-pointer outline-none ${
            open ? "bg-[var(--dc-active)] text-zinc-900" : "text-zinc-600 hover:bg-[var(--dc-hover)]"
          }`}
        >
          <svg className="h-4 w-4 -rotate-90" viewBox="0 0 18 18">
            <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
            <circle
              cx="9"
              cy="9"
              r={r}
              fill="none"
              stroke={stroke}
              strokeWidth="2"
              strokeDasharray={c}
              strokeDashoffset={offset}
              strokeLinecap="round"
            />
          </svg>
          <span className="font-mono text-[11.5px] tabular-nums">{clamped}%</span>
        </button>
      </PopoverTrigger>

      <PopoverContent side={direction === "down" ? "bottom" : "top"} align="end" className="w-[330px] p-4">
          {/* Header */}
          <div className="space-y-0.5">
            <div className="text-[12px] text-zinc-400">上下文</div>
            <div className="truncate font-mono text-[13.5px] font-medium text-zinc-900">{state.model}</div>
          </div>

          {/* Remaining hero metric + progress bar */}
          <div className="mt-3.5">
            <div className="flex items-baseline justify-between">
              <span className="text-[12.5px] text-zinc-500">剩余</span>
              <span className="font-mono text-[26px] font-semibold leading-none tracking-tight text-zinc-900 tabular-nums">
                {remainPct}%
              </span>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
              <div
                className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                style={{ width: `${Math.max(clamped > 0 ? 3 : 0, clamped)}%` }}
              />
            </div>
            <div className="mt-2 font-mono text-[11.5px] text-zinc-400">
              已使用 {usedTokens.toLocaleString()} · 窗口 {maxTokens.toLocaleString()}
            </div>
          </div>

          {/* 3-Column Metrics */}
          <div className="mt-3.5 grid grid-cols-3 gap-2 border-t border-zinc-100 pt-3">
            <div>
              <div className="text-[11.5px] text-zinc-400">生成速度</div>
              <div className="mt-0.5 font-mono text-[13.5px] font-medium text-zinc-900">
                {tokensPerSec > 0 ? (
                  <>
                    {tokensPerSec} <span className="text-[11px] font-normal text-zinc-400">tok/s</span>
                  </>
                ) : (
                  <span className="text-zinc-400">--</span>
                )}
              </div>
            </div>
            <div>
              <div className="text-[11.5px] text-zinc-400">缓存命中</div>
              <div className="mt-0.5 font-mono text-[13.5px] font-medium text-zinc-900">
                {state.cacheHitRate.toFixed(1)}%
              </div>
            </div>
            <div>
              <div className="text-[11.5px] text-zinc-400">会话费用</div>
              <div className="mt-0.5 font-mono text-[13.5px] font-medium text-zinc-900">
                ${state.estimatedCostUsd.toFixed(state.estimatedCostUsd > 0 && state.estimatedCostUsd < 0.01 ? 4 : 2)}
              </div>
            </div>
          </div>

          {/* Collapsible Breakdown */}
          <div className="mt-3 border-t border-zinc-100 pt-2.5">
            <button
              onClick={() => setShowBreakdown((v) => !v)}
              className="flex w-full items-center justify-between text-[12px] text-zinc-500 hover:text-zinc-800 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1">
                {showBreakdown ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                <span>构成明细</span>
              </span>
              <span className="font-mono text-[11.5px] text-zinc-400">{fmtK(usedTokens).toUpperCase()}</span>
            </button>

            {showBreakdown && (
              <div className="mt-2.5 space-y-2.5">
                {breakdownRows.map((row) => {
                  const ratio = Math.min(100, Math.round((row.value / maxTokens) * 100));
                  return (
                    <div key={row.label} className="space-y-1">
                      <div className="flex items-center justify-between text-[12.5px]">
                        <span className="text-zinc-800">{row.label}</span>
                        <span className="font-mono text-[12px] text-zinc-500 tabular-nums">
                          {row.value.toLocaleString()}
                        </span>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-100">
                        <div
                          className={`h-full rounded-full ${row.color}`}
                          style={{ width: `${row.value > 0 ? Math.max(2, ratio) : 0}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Footer Quick Actions */}
          <div className="mt-3.5 flex items-center justify-end gap-2 border-t border-zinc-100 pt-2.5">
            <button
              onClick={() => {
                setOpen(false);
                onCompact();
              }}
              className="rounded-lg border border-[var(--dc-border)] bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 cursor-pointer"
            >
              压缩上下文
            </button>
          </div>
      </PopoverContent>
    </Popover>
  );
};

