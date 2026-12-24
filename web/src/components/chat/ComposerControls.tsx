import React, { useState } from "react";
import { Check, ChevronDown, ChevronRight, Gavel, Shield, ShieldOff, Sparkles, Zap } from "lucide-react";
import type { AppState } from "../../types";
import type { DropdownOption } from "../Dropdown";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { BypassPermissionModal } from "../ui/ConfirmModal";
import { useChatStore } from "../../stores/chatStore";

export const SLASH_HINTS = [
  { cmd: "/team", desc: "开启或关闭智能体团队并行协作模式（/team on | off）" },
  { cmd: "/goal", desc: "长任务自主闭环：持续推进直到验收通过（/goal 目标 --verify \"npm test\"）" },
  { cmd: "/config", desc: "查看或临时调整会话参数（如 /config set maxContextTokens 50000 --session）" },
  { cmd: "/btw", desc: "顺便问一句：基于当前上下文快问，不写入主会话历史" },
  { cmd: "/init", desc: "自动扫描仓库结构并生成项目级 DANCODER.md 说明书" },
  { cmd: "/branch", desc: "从当前对话节点分叉出一条平行会话分支（保留原会话）" },
  { cmd: "/undo", desc: "一键撤回上一轮的文件修改与对话（快捷版 /rewind）" },
  { cmd: "/loop", desc: "会话级定时轮询（/loop 5m 检查测试 | /loop list | /loop stop）" },
  { cmd: "/grill", desc: "动手前深度追问模式：先读代码再沿决策树逐条拍实方案" },
  { cmd: "/handoff", desc: "将超长会话压缩为结构化交接单并自动开启干净新会话" },
  { cmd: "/learn", desc: "把当前对话中的纠偏或工程规范立即沉淀为持久记忆" },
  { cmd: "/insights", desc: "查看最近 7/30 天的会话数、缓存命中率、费用与高频工具统计" },
  { cmd: "/wf", desc: "查看或直接运行已保存的节点编排工作流（/wf 模板名 目标）" },
  { cmd: "/workflow", desc: "查看或触发多 Harness 节点编排工作流（同 /wf）" },
  { cmd: "/review", desc: "3 视角并行对抗审查当前代码改动（安全/逻辑/测试）" },
  { cmd: "/ultrareview", desc: "跨异构模型背靠背深度对抗审查代码" },
  { cmd: "/acp", desc: "管理与调用 Claude Code / Codex / Gemini 等外部 ACP Harness" },
  { cmd: "/plan", desc: "进入只读规划模式并拆解任务" },
  { cmd: "/diff", desc: "查看工作区彩色 Git Diff" },
  { cmd: "/commit", desc: "根据 Diff 生成规范提交信息并提交" },
  { cmd: "/repomap", desc: "生成按中心度排序的代码结构图" },
  { cmd: "/compact", desc: "立即压缩上下文生成摘要锚点" },
  { cmd: "/cost", desc: "查看 Token 预算、缓存命中率与美元费用" },
  { cmd: "/plugins reload", desc: "热重载全部已安装插件" },
  { cmd: "/lsp", desc: "查看常驻 LSP 与 TS 引擎状态" },
  { cmd: "/agents", desc: "查看内置与自定义 Agent 角色、模型与工具边界" },
  { cmd: "/permissions", desc: "查看或撤销已放行的工具权限规则" },
];

export const PERMISSION_ITEMS: Array<{
  value: "default" | "auto-edit" | "plan" | "dontAsk" | "bypass";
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
    value: "dontAsk",
    label: "免打扰模式",
    shortLabel: "免打扰",
    desc: "非交互安全模式：未预先放行的写入/命令自动拒绝不弹窗",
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
  value: "default" | "auto-edit" | "plan" | "dontAsk" | "bypass";
  direction?: "up" | "down";
  workspaceRoot?: string;
  onChange: (v: "default" | "auto-edit" | "plan" | "dontAsk" | "bypass") => void;
}> = ({ value, direction = "up", workspaceRoot, onChange }) => {
  const [open, setOpen] = useState(false);
  const [confirmBypassOpen, setConfirmBypassOpen] = useState(false);

  const current = PERMISSION_ITEMS.find((p) => p.value === value) ?? PERMISSION_ITEMS[0];
  const renderIcon = (v: string) => {
    if (v === "auto-edit") return <Zap className="h-3.5 w-3.5 text-[var(--dc-ok)]" />;
    if (v === "plan") return <Sparkles className="h-3.5 w-3.5 text-[var(--dc-brand)]" />;
    if (v === "dontAsk") return <ShieldOff className="h-3.5 w-3.5 text-[var(--dc-wn)]" />;
    if (v === "bypass") return <Gavel className="h-3.5 w-3.5 text-[var(--dc-er)]" />;
    return <Shield className="h-3.5 w-3.5 text-[var(--dc-muted)]" />;
  };

  return (
    <>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[12px] font-medium transition-colors cursor-pointer outline-none ${
            value === "bypass"
              ? "border-[var(--dc-er-border)] bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)] hover:opacity-90"
              : value === "dontAsk"
                ? "border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] text-[var(--dc-wn-ink)] hover:opacity-90"
                : value === "plan"
                  ? "border-[var(--dc-brand-border)] bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)] hover:opacity-90"
                  : "border-transparent bg-transparent text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
          }`}
        >
          {renderIcon(value)}
          <span>{current.shortLabel}</span>
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </PopoverTrigger>

      <PopoverContent side={direction === "down" ? "bottom" : "top"} align="start" className="w-[310px] p-2">
        <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-[var(--dc-muted)]">执行权限</div>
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
                className={`flex w-full items-start justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer ${
                  active ? "bg-[var(--dc-active)]" : "hover:bg-[var(--dc-hover)]"
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <span className="mt-0.5 shrink-0">{renderIcon(item.value)}</span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[13px] font-medium text-[var(--dc-text)]">{item.label}</span>
                      {item.riskTag && (
                        <span className="rounded bg-[var(--dc-er-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--dc-er-ink)]">
                          {item.riskTag}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[12px] text-[var(--dc-muted)]">{item.desc}</div>
                  </div>
                </div>
                {active && <Check className="mt-1 h-4 w-4 shrink-0 text-[var(--dc-brand)]" />}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>

    <BypassPermissionModal
      open={confirmBypassOpen}
      workspaceRoot={workspaceRoot}
      onCancel={() => setConfirmBypassOpen(false)}
      onConfirm={() => {
        setConfirmBypassOpen(false);
        onChange("bypass");
      }}
    />
    </>
  );
};

export const EFFORT_OPTIONS: DropdownOption[] = [
  { value: "none", label: "无推理", description: "关闭显式 reasoning_effort" },
  { value: "low", label: "低", description: "快速响应" },
  { value: "medium", label: "中", description: "速度与深度均衡（推荐）" },
  { value: "high", label: "高", description: "深度思考复杂架构/排错" },
  { value: "xhigh", label: "超高 (xhigh)", description: "深度攻坚（GPT-5/6 / Codex / o3）" },
  { value: "max", label: "极限 (max)", description: "最大思考预算（Claude / Gemini / 自动回退 xhigh）" },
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
}> = ({ state, pct, tokensPerSec: tokensPerSecProp, direction = "up", onCompact }) => {
  const [open, setOpen] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(true);
  const liveTokensPerSec = useChatStore((s) => (open ? s.tokensPerSec : 0));
  const tokensPerSec = tokensPerSecProp ?? liveTokensPerSec;

  const r = 6.5;
  const c = 2 * Math.PI * r;
  const clamped = Math.min(100, Math.max(0, pct));
  const remainPct = Math.max(0, 100 - clamped);
  const offset = c - (clamped / 100) * c;
  const stroke = clamped >= 80 ? "var(--dc-er)" : clamped >= 65 ? "var(--dc-wn)" : "var(--dc-brand)";
  const barColor =
    clamped >= 80
      ? "bg-[var(--dc-er)]"
      : clamped >= 65
        ? "bg-[var(--dc-wn)]"
        : "bg-[var(--dc-brand)]";

  const maxTokens = Math.max(1, state.maxContextTokens || 128000);
  const usedTokens = Math.max(0, state.contextTokens || 0);
  const bd = state.contextBreakdown;

  const breakdownRows: Array<{ label: string; value: number; color: string }> = bd
    ? [
        { label: "对话消息", value: bd.messages, color: "bg-violet-500" },
        { label: "系统提示与工具", value: bd.systemAndTools, color: "bg-blue-500" },
        ...(bd.skillsAndMemory > 0
          ? [{ label: "技能与记忆", value: bd.skillsAndMemory, color: "bg-amber-500" }]
          : []),
        ...bd.mcpTools.map((m) => ({
          label: `MCP 工具 (${m.name})`,
          value: m.tokens,
          color: "bg-sky-500",
        })),
      ]
    : [{ label: "对话消息", value: usedTokens, color: "bg-violet-500" }];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] transition-colors cursor-pointer outline-none ${
            open ? "bg-[var(--dc-active)] text-[var(--dc-text)]" : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
          }`}
        >
          <svg className="h-3.5 w-3.5 -rotate-90" viewBox="0 0 18 18">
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
          <span className="font-mono text-[11px] tabular-nums">{clamped}%</span>
        </button>
      </PopoverTrigger>

      <PopoverContent side={direction === "down" ? "bottom" : "top"} align="end" className="w-[330px] p-4">
          {/* Header */}
          <div className="space-y-0.5">
            <div className="text-[11px] text-[var(--dc-muted)]">上下文</div>
            <div className="truncate font-mono text-[13px] font-medium text-[var(--dc-text)]">{state.model}</div>
          </div>

          {/* Remaining hero metric + progress bar */}
          <div className="mt-3.5">
            <div className="flex items-baseline justify-between">
              <span className="text-[12px] text-[var(--dc-muted)]">剩余</span>
              <span className="font-mono text-[24px] font-semibold leading-none tracking-tight text-[var(--dc-text)] tabular-nums">
                {remainPct}%
              </span>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--dc-surface-2)]">
              <div
                className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                style={{ width: `${Math.max(clamped > 0 ? 3 : 0, clamped)}%` }}
              />
            </div>
            <div className="mt-2 font-mono text-[11px] text-[var(--dc-muted)]">
              已使用 {usedTokens.toLocaleString()} · 窗口 {maxTokens.toLocaleString()}
            </div>
          </div>

          {/* 3-Column Metrics */}
          <div className="mt-3.5 grid grid-cols-3 gap-2 border-t border-[var(--dc-border)] pt-3">
            <div>
              <div className="text-[11px] text-[var(--dc-muted)]">生成速度</div>
              <div className="mt-0.5 font-mono text-[13px] font-medium text-[var(--dc-text)]">
                {tokensPerSec > 0 ? (
                  <>
                    {tokensPerSec} <span className="text-[11px] font-normal text-[var(--dc-muted)]">tok/s</span>
                  </>
                ) : (
                  <span className="text-[var(--dc-subtle)]">--</span>
                )}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--dc-muted)]">缓存命中</div>
              <div className="mt-0.5 font-mono text-[13px] font-medium text-[var(--dc-text)]">
                {state.cacheHitRate.toFixed(1)}%
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--dc-muted)]">会话费用</div>
              <div className="mt-0.5 font-mono text-[13px] font-medium text-[var(--dc-text)]">
                ${state.estimatedCostUsd.toFixed(state.estimatedCostUsd > 0 && state.estimatedCostUsd < 0.01 ? 4 : 2)}
              </div>
            </div>
          </div>

          {/* Cost Attribution & Budget Guardrail */}
          {state.costAttribution && (state.costAttribution.budgetUsd > 0 || state.costAttribution.subagentsUsd > 0) && (
            <div className="mt-3 border-t border-[var(--dc-border)] pt-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--dc-muted)]">
                <span>主代理 / 子代理费用</span>
                <span className="font-mono tabular-nums text-[var(--dc-text-2)]">
                  ${state.costAttribution.mainUsd.toFixed(3)} / ${state.costAttribution.subagentsUsd.toFixed(3)}
                </span>
              </div>
              {state.costAttribution.budgetUsd > 0 && (() => {
                const pct = Math.min(100, Math.round((state.costAttribution!.totalUsd / state.costAttribution!.budgetUsd) * 100));
                const barColor = pct >= 100 ? "bg-[var(--dc-er)]" : pct >= 80 ? "bg-[var(--dc-wn)]" : "bg-[var(--dc-ok)]";
                return (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[var(--dc-muted)]">预算上限</span>
                      <span className={`font-mono tabular-nums ${pct >= 100 ? "text-[var(--dc-er-ink)] font-semibold" : "text-[var(--dc-text-2)]"}`}>
                        ${state.costAttribution!.totalUsd.toFixed(3)} / ${state.costAttribution!.budgetUsd.toFixed(2)} ({pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--dc-surface-2)]">
                      <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${Math.max(2, pct)}%` }} />
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* Collapsible Breakdown */}
          <div className="mt-3 border-t border-[var(--dc-border)] pt-2.5">
            <button
              onClick={() => setShowBreakdown((v) => !v)}
              className="flex w-full items-center justify-between text-[12px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1">
                {showBreakdown ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                <span>构成明细</span>
              </span>
              <span className="font-mono text-[11px] text-[var(--dc-muted)]">{fmtK(usedTokens).toUpperCase()}</span>
            </button>

            {showBreakdown && (
              <div className="mt-2.5 space-y-2">
                {breakdownRows.map((row) => {
                  const ratio = Math.min(100, Math.round((row.value / maxTokens) * 100));
                  return (
                    <div key={row.label} className="space-y-1">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="text-[var(--dc-text-2)]">{row.label}</span>
                        <span className="font-mono text-[12px] text-[var(--dc-muted)] tabular-nums">
                          {row.value.toLocaleString()}
                        </span>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--dc-surface-2)]">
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
          <div className="mt-3.5 flex items-center justify-end gap-2 border-t border-[var(--dc-border)] pt-2.5">
            <button
              disabled={usedTokens === 0}
              onClick={() => {
                setOpen(false);
                onCompact();
              }}
              className="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              压缩上下文
            </button>
          </div>
      </PopoverContent>
    </Popover>
  );
};

