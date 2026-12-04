import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownRight,
  FileCode2,
  FileDiff,
  Folder,
  FolderPlus,
  Gavel,
  GitBranch,
  Globe,
  HelpCircle,
  Loader2,
  MessageCircleQuestion,
  MessageSquare,
  Mic,
  MicOff,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import type { AppState, ImageChip, TimelineItem, WorkspaceEntry } from "../types";
import { DiffView, MarkdownView } from "./MarkdownView";
import { Dropdown, type DropdownOption } from "./Dropdown";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { ActivityGroup, type ActivityTimelineItem } from "./ActivityGroup";
import { TraceView } from "./TraceView";

interface ChatAreaProps {
  state: AppState;
  models: string[];
  workspaces?: WorkspaceEntry[];
  timeline: TimelineItem[];
  busy: boolean;
  tokensPerSec?: number;
  agentStatus: { state: string; step: number };
  onSwitchWorkspace?: (path: string) => void;
  onAddWorkspace?: () => void;
  onCreateWorkspace?: (name: string) => void;
  queuedSteers?: Array<{ id: string; text: string }>;
  onEditQueuedSteer?: (id: string, text: string) => void;
  onRemoveQueuedSteer?: (id: string) => void;
  input: string;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  images: ImageChip[];
  setImages: React.Dispatch<React.SetStateAction<ImageChip[]>>;
  onSend: (text?: string) => void;
  onStop: () => void;
  onQuickCommand: (cmd: string) => void;
  onOpenSideChat?: () => void;
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
  onResumeSession?: (id: string) => void;
  onResolveApproval: (callId: string, decision: string, reason?: string) => void;
  onResolveQuestion: (id: string, selected: string[], customText?: string, cancelled?: boolean) => void;
  onResolvePlan: (id: string, decision: string) => void;
}

const SLASH_HINTS = [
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

const PERMISSION_ITEMS: Array<{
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

const PermissionModePopover: React.FC<{
  value: "default" | "auto-edit" | "plan" | "bypass";
  direction?: "up" | "down";
  onChange: (v: "default" | "auto-edit" | "plan" | "bypass") => void;
}> = ({ value, direction = "up", onChange }) => {
  const [open, setOpen] = useState(false);

  const current = PERMISSION_ITEMS.find((p) => p.value === value) ?? PERMISSION_ITEMS[0];
  const renderIcon = (v: string) => {
    if (v === "auto-edit") return <Zap className="h-3.5 w-3.5 text-emerald-600" />;
    if (v === "plan") return <Sparkles className="h-3.5 w-3.5 text-purple-600" />;
    if (v === "bypass") return <Gavel className="h-3.5 w-3.5 text-rose-600" />;
    return <Shield className="h-3.5 w-3.5 text-zinc-500" />;
  };

  return (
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
                  onChange(item.value);
                  setOpen(false);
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
  );
};

const EFFORT_OPTIONS: DropdownOption[] = [
  { value: "none", label: "无推理", description: "关闭显式 reasoning_effort" },
  { value: "low", label: "低", description: "快速响应" },
  { value: "medium", label: "中", description: "速度与深度均衡（推荐）" },
  { value: "high", label: "高", description: "深度思考复杂架构/排错" },
];

function fmtK(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n || 0);
}

const MENTION_RE = /(?:^|(?<=\s))@([a-zA-Z0-9._\-\/\\]+(?:\.[a-zA-Z0-9]+|\/))(?=$|\s|[，。！？,;:)])/g;

function extractMentions(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  const re = new RegExp(MENTION_RE.source, "g");
  while ((m = re.exec(text)) !== null) {
    const p = m[1];
    if (p && !seen.has(p)) {
      seen.add(p);
      found.push(p);
    }
  }
  return found;
}

const UserMessageContent: React.FC<{
  text: string;
  onOpenFileTab?: (relPath: string) => void;
}> = ({ text, onOpenFileTab }) => {
  const withoutXml = text.replace(/<attached_(?:directory|file)\b[\s\S]*$/i, "").trim();
  const mentions = extractMentions(withoutXml);
  if (mentions.length === 0) {
    return <>{withoutXml || text}</>;
  }
  const cleanedText = withoutXml
    .replace(new RegExp(MENTION_RE.source, "g"), "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {mentions.map((m) => {
          const isDir = m.endsWith("/") || m.endsWith("\\");
          const label = m.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || m;
          return (
            <button
              key={m}
              type="button"
              onClick={() => {
                if (!isDir) onOpenFileTab?.(m);
              }}
              title={isDir ? `目录：${m}` : `点击在右侧打开：${m}`}
              className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border border-zinc-200/90 bg-white px-2 py-0.5 font-mono text-[12px] text-zinc-700 shadow-2xs transition-colors ${
                isDir ? "cursor-default" : "hover:border-blue-300 hover:text-blue-600 cursor-pointer"
              }`}
            >
              {isDir ? (
                <Folder className="h-3.5 w-3.5 shrink-0 text-blue-500" />
              ) : (
                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
              )}
              <span className="truncate max-w-[220px]">{m}</span>
              {label !== m && <span className="sr-only">{label}</span>}
            </button>
          );
        })}
      </div>
      {cleanedText && <div className="whitespace-pre-wrap">{cleanedText}</div>}
    </div>
  );
};

const ContextRing: React.FC<{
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

const ApprovalCard: React.FC<{
  item: Extract<TimelineItem, { kind: "approval" }>;
  onResolve: (callId: string, decision: string, reason?: string) => void;
}> = ({ item, onResolve }) => {
  const [reason, setReason] = useState("");
  const done = Boolean(item.resolved);

  if (done) {
    const labelMap: Record<string, string> = {
      allow: "允许一次",
      allow_session: "本会话放行",
      allow_always: "永久放行",
      deny: "已拒绝",
    };
    const isDenied = item.resolved === "deny";
    return (
      <div className="inline-flex max-w-full items-center gap-2 rounded-lg px-2 py-1 text-[12px] text-zinc-400">
        {isDenied ? (
          <X className="h-3.5 w-3.5 shrink-0 text-rose-500" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
        )}
        <span className="shrink-0">{labelMap[item.resolved!] || item.resolved}</span>
        <span className="truncate font-mono text-[11.5px] text-zinc-400">{item.request.summary}</span>
      </div>
    );
  }

  return (
    <div className="dc-card overflow-hidden rounded-2xl">
      <div className="flex items-center justify-between border-b border-[var(--dc-border)] bg-amber-50/55 px-4 py-2.5">
        <div className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-amber-800">
          <ShieldAlert className="h-4 w-4 text-amber-600" />
          <span>需要权限确认</span>
        </div>
        <span className="rounded-md bg-amber-100/80 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-800">
          {item.request.riskLevel}
        </span>
      </div>
      <div className="p-4 space-y-3">
        <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2 font-mono text-[12px] text-zinc-800 break-all">
          {item.request.summary}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onResolve(item.request.callId, "allow")}
            className="rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
          >
            允许一次
          </button>
          <button
            onClick={() => onResolve(item.request.callId, "allow_session")}
            className="rounded-xl border border-[var(--dc-border)] bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-800 hover:bg-[var(--dc-hover)] cursor-pointer"
          >
            本会话放行 ({item.request.scopeRule})
          </button>
          <button
            onClick={() => onResolve(item.request.callId, "allow_always")}
            className="rounded-xl border border-amber-300/80 bg-white px-3 py-1.5 text-[12px] font-medium text-amber-700 hover:bg-amber-50 cursor-pointer"
          >
            永久保存规则
          </button>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="拒绝理由（可选，会反馈给模型）"
            className="min-w-[160px] flex-1 rounded-xl border border-[var(--dc-border)] bg-white px-2.5 py-1.5 text-[12px] text-zinc-800 outline-none focus:border-[var(--dc-border-strong)]"
          />
          <button
            onClick={() => onResolve(item.request.callId, "deny", reason.trim() || undefined)}
            className="rounded-xl border border-rose-200 bg-white px-3 py-1.5 text-[12px] font-medium text-rose-600 hover:bg-rose-50 cursor-pointer"
          >
            拒绝
          </button>
        </div>
      </div>
    </div>
  );
};

const QuestionCard: React.FC<{
  item: Extract<TimelineItem, { kind: "question" }>;
  onResolve: (id: string, selected: string[], customText?: string, cancelled?: boolean) => void;
}> = ({ item, onResolve }) => {
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const done = Boolean(item.resolved);

  if (done) {
    return (
      <div className="inline-flex max-w-full items-center gap-2 rounded-lg px-2 py-1 text-[12px] text-zinc-400">
        <Check className="h-3.5 w-3.5 shrink-0 text-blue-600" />
        <span className="truncate">{item.request.question}</span>
        <span className="shrink-0 font-mono text-[11px]">[{item.resolved}]</span>
      </div>
    );
  }

  const toggle = (label: string) => {
    if (!item.request.multiSelect) {
      onResolve(item.questionId, [label]);
      return;
    }
    setSelected((prev) => (prev.includes(label) ? prev.filter((x) => x !== label) : [...prev, label]));
  };

  return (
    <div className="rounded-2xl border border-blue-200 bg-blue-50/50 p-4 space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="inline-flex items-center gap-2 text-[13.5px] font-semibold text-zinc-900">
          <HelpCircle className="h-4 w-4 text-blue-600" />
          {item.request.question}
        </div>
      </div>
      <div className="grid gap-1.5">
        {item.request.options.map((o, idx) => {
          const active = selected.includes(o.label);
          return (
            <button
              key={o.label}
              onClick={() => toggle(o.label)}
              className={`rounded-xl border px-3.5 py-2 text-left transition-colors cursor-pointer ${
                active
                  ? "border-blue-500 bg-blue-50 text-zinc-900"
                  : "border-zinc-200 bg-white text-zinc-800 hover:border-zinc-300"
              }`}
            >
              <div className="text-[13px] font-medium">
                {idx + 1}. {o.label}
              </div>
              {o.description && <div className="text-[12px] text-zinc-500">{o.description}</div>}
            </button>
          );
        })}
      </div>
      <div className="flex gap-2">
        <input
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          placeholder="或输入自定义回复..."
          className="flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-blue-500"
        />
        <button
          onClick={() => onResolve(item.questionId, selected, custom.trim() || undefined, false)}
          className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
        >
          提交
        </button>
        <button
          onClick={() => onResolve(item.questionId, [], undefined, true)}
          className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
        >
          取消
        </button>
      </div>
    </div>
  );
};

interface ChangedFileSummary {
  path: string;
  added: number;
  removed: number;
}

const TurnChangedFilesCard: React.FC<{
  files: ChangedFileSummary[];
  rewindCheckpointId?: string;
  onRewind?: (cpId: string) => void;
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
}> = ({ files, rewindCheckpointId, onRewind, onOpenDiffTab, onOpenFileTab }) => {
  const [open, setOpen] = useState(true);
  const [menuPath, setMenuPath] = useState<string | null>(null);
  if (files.length === 0) return null;

  const totalAdd = files.reduce((s, f) => s + f.added, 0);
  const totalRem = files.reduce((s, f) => s + f.removed, 0);

  return (
    <div className="rounded-2xl border border-zinc-200/90 bg-white shadow-2xs">
      <div
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between px-4 py-2.5 text-left text-[13px] hover:bg-[#FAFAFA] rounded-2xl cursor-pointer"
      >
        <div className="flex items-center gap-2.5">
          <FileDiff className="h-4 w-4 text-zinc-500" />
          <span className="font-medium text-zinc-800">{files.length} 个文件已更改</span>
          {(totalAdd > 0 || totalRem > 0) && (
            <span className="inline-flex items-center gap-1.5 font-mono text-[12px] tabular-nums">
              <span className="text-emerald-600">+{totalAdd}</span>
              <span className="text-rose-600">-{totalRem}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5">
          {rewindCheckpointId && onRewind && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onRewind(rewindCheckpointId);
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium text-zinc-500 hover:bg-amber-50 hover:text-amber-700 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" /> 撤销本轮
            </button>
          )}
          {open ? <ChevronDown className="h-4 w-4 text-zinc-400" /> : <ChevronRight className="h-4 w-4 text-zinc-400" />}
        </div>
      </div>

      {open && (
        <div className="border-t border-zinc-100 px-2 py-1.5 space-y-0.5">
          {files.map((f) => {
            const ext = (f.path.split(".").pop() || "FILE").toUpperCase();
            return (
              <div
                key={f.path}
                onClick={() => onOpenDiffTab?.(f.path)}
                className="relative group flex items-center justify-between gap-3 rounded-xl px-2.5 py-1.5 text-[12.5px] hover:bg-[#F5F5F5] cursor-pointer"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <FileCode2 className="h-4 w-4 shrink-0 text-indigo-500" />
                  <span className="truncate font-mono text-zinc-700">{f.path}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-zinc-400">
                  <span className="font-mono font-medium text-zinc-500">{ext}</span>
                  <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setMenuPath((cur) => (cur === f.path ? null : f.path));
                    }}
                    className="rounded p-1 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>
                </div>

                {menuPath === f.path && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute right-2 top-9 z-20 w-36 rounded-xl border border-zinc-200 bg-white p-1 shadow-lg text-[12px]"
                  >
                    <button
                      onClick={() => {
                        setMenuPath(null);
                        onOpenDiffTab?.(f.path);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                    >
                      查看 Diff
                    </button>
                    <button
                      onClick={() => {
                        setMenuPath(null);
                        onOpenFileTab?.(f.path);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                    >
                      打开源码
                    </button>
                    <button
                      onClick={() => {
                        setMenuPath(null);
                        navigator.clipboard?.writeText(f.path);
                        toast.success(`已复制 ${f.path}`);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                    >
                      复制路径
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const ChatArea: React.FC<ChatAreaProps> = ({
  state,
  models,
  workspaces = [],
  timeline,
  busy,
  tokensPerSec = 0,
  agentStatus,
  onSwitchWorkspace,
  onAddWorkspace,
  onCreateWorkspace,
  queuedSteers = [],
  onEditQueuedSteer,
  onRemoveQueuedSteer,
  input,
  setInput,
  images,
  setImages,
  onSend,
  onStop,
  onQuickCommand,
  onOpenSideChat,
  onOpenDiffTab,
  onOpenFileTab,
  onResumeSession,
  onResolveApproval,
  onResolveQuestion,
  onResolvePlan,
}) => {
  const [viewMode, setViewMode] = useState<"chat" | "trace">("chat");
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [popoverIdx, setPopoverIdx] = useState(0);
  const [atFiles, setAtFiles] = useState<Array<{ path: string; isDir: boolean }>>([]);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [showHelpPopover, setShowHelpPopover] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [worktrees, setWorktrees] = useState<Array<{ path: string; head: string; branch: string; isMain: boolean }>>([]);
  const [newWorktreeName, setNewWorktreeName] = useState("");
  const [creatingWorktree, setCreatingWorktree] = useState(false);
  const [showBranchMenu, setShowBranchMenu] = useState(false);
  const [showWsMenu, setShowWsMenu] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const wsMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showWsMenu) return;
    const onDown = (e: MouseEvent) => {
      if (wsMenuRef.current && !wsMenuRef.current.contains(e.target as Node)) setShowWsMenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowWsMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showWsMenu]);
  const [showPlusMenu, setShowPlusMenu] = useState(false);
  const [plusSearch, setPlusSearch] = useState("");
  const [plusFileHits, setPlusFileHits] = useState<Array<{ path: string; isDir: boolean }>>([]);
  const [dragOver, setDragOver] = useState(false);
  const [browserEnabled, setBrowserEnabled] = useState(false);
  const [browserToggling, setBrowserToggling] = useState(false);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const userMsgRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    fetch("/api/browser/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => {
        if (d && typeof d.enabled === "boolean") setBrowserEnabled(d.enabled);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!showPlusMenu) return;
    fetch("/api/browser/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => {
        if (d && typeof d.enabled === "boolean") setBrowserEnabled(d.enabled);
      })
      .catch(() => {});
    const onDown = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setShowPlusMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowPlusMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showPlusMenu]);

  useEffect(() => {
    if (!showPlusMenu) return;
    const q = plusSearch.trim();
    if (!q) {
      setPlusFileHits([]);
      return;
    }
    const timer = setTimeout(() => {
      fetch(`/api/files-search?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : { items: [] }))
        .then((d: { items?: Array<{ path: string; isDir: boolean }> }) => setPlusFileHits((d.items ?? []).slice(0, 6)))
        .catch(() => setPlusFileHits([]));
    }, 120);
    return () => clearTimeout(timer);
  }, [showPlusMenu, plusSearch]);

  const toggleBrowserControl = async () => {
    if (browserToggling) return;
    const next = !browserEnabled;
    setBrowserToggling(true);
    try {
      const res = await fetch("/api/browser/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (res.ok) {
        const d = (await res.json()) as { enabled?: boolean };
        setBrowserEnabled(Boolean(d.enabled));
      } else {
        toast.error("切换浏览器操控失败");
      }
    } catch {
      toast.error("无法连接到后端服务");
    } finally {
      setBrowserToggling(false);
    }
  };

  const openBranchPicker = async () => {
    const next = !showBranchMenu;
    setShowBranchMenu(next);
    if (next) {
      try {
        const [brRes, wtRes] = await Promise.all([
          fetch("/api/git-branches"),
          fetch("/api/git-worktrees"),
        ]);
        const brData = (await brRes.json()) as { branches?: string[] };
        setBranches(brData.branches ?? []);
        const wtData = (await wtRes.json()) as {
          worktrees?: Array<{ path: string; head: string; branch: string; isMain: boolean }>;
        };
        setWorktrees(wtData.worktrees ?? []);
      } catch {
        setBranches([]);
        setWorktrees([]);
      }
    }
  };

  const createWorktree = async () => {
    if (creatingWorktree) return;
    setCreatingWorktree(true);
    try {
      const res = await fetch("/api/git-worktrees/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newWorktreeName.trim() }),
      });
      const data = (await res.json()) as { ok?: boolean; path?: string; branch?: string; error?: string };
      if (!res.ok || !data.path) {
        toast.error(data.error || "创建 Worktree 失败");
        return;
      }
      setNewWorktreeName("");
      setShowBranchMenu(false);
      toast.success(`已创建隔离工作树: ${data.branch}`);
      onSwitchWorkspace?.(data.path);
    } catch (err) {
      toast.error(`创建 Worktree 失败: ${(err as Error).message}`);
    } finally {
      setCreatingWorktree(false);
    }
  };

  const removeWorktree = async (wtPath: string) => {
    try {
      const res = await fetch("/api/git-worktrees/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: wtPath }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        toast.error(data.error || "移除 Worktree 失败");
        return;
      }
      setWorktrees((prev) => prev.filter((w) => w.path !== wtPath));
    } catch (err) {
      toast.error(`移除失败: ${(err as Error).message}`);
    }
  };

  const checkoutBranch = async (branch: string) => {
    setShowBranchMenu(false);
    if (branch === state.gitBranch) return;
    try {
      const res = await fetch("/api/git-checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch }),
      });
      if (res.ok) {
        onQuickCommand("/status");
      } else {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(d.error || "切换分支失败");
      }
    } catch (err) {
      toast.error(`切换分支失败: ${(err as Error).message}`);
    }
  };

  const userTurns = useMemo(
    () => timeline.filter((it): it is Extract<TimelineItem, { kind: "user" }> => it.kind === "user"),
    [timeline],
  );

  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<any>(null);

  const toggleVoiceInput = () => {
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
      return;
    }
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: any }).webkitSpeechRecognition;
    if (!SpeechRec) {
      toast.error("当前环境不支持 Web Speech 语音输入（建议使用 Chrome / Edge）");
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = "zh-CN";
      rec.continuous = true;
      rec.interimResults = false;
      rec.onresult = (event: any) => {
        let transcript = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            transcript += event.results[i][0]?.transcript || "";
          }
        }
        if (transcript.trim()) {
          setInput((prev) => (prev ? `${prev} ${transcript.trim()}` : transcript.trim()));
        }
      };
      rec.onerror = (event: any) => {
        setListening(false);
        if (event?.error && event.error !== "aborted" && event.error !== "no-speech") {
          toast.error(`语音识别出错: ${event.error}`);
        }
      };
      rec.onend = () => {
        setListening(false);
      };
      recognitionRef.current = rec;
      rec.start();
      setListening(true);
    } catch (err) {
      setListening(false);
      toast.error(`无法启动语音输入: ${(err as Error).message}`);
    }
  };

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const handlePolishPrompt = async () => {
    const raw = input.trim();
    if (!raw || polishing) return;
    setPolishing(true);
    try {
      const res = await fetch("/api/side-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "polish",
          messages: [{ role: "user", content: raw }],
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (data.reply) {
        setInput(data.reply);
        toast.success("已优化提示词");
      } else {
        toast.error(data.error || "优化提示词失败");
      }
    } catch (err) {
      toast.error(`优化失败: ${(err as Error).message}`);
    } finally {
      setPolishing(false);
    }
  };

  useEffect(() => {
    if (!busy) {
      setElapsedSec(0);
      return;
    }
    const start = Date.now();
    const timer = setInterval(() => {
      setElapsedSec((Date.now() - start) / 1000);
    }, 100);
    return () => clearInterval(timer);
  }, [busy]);

  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Smart auto-scroll: only follow new tokens if user hasn't scrolled up to read history!
  useEffect(() => {
    const el = scrollBoxRef.current;
    if (!el || !isNearBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [timeline, isNearBottom]);

  // Auto-grow textarea height smoothly
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(200, Math.max(44, ta.scrollHeight))}px`;
  }, [input]);

  // Detect @file mention token at end of input & query backend
  const atMatch = /(?:^|\s)@([^\s]*)$/.exec(input);
  const atQuery = atMatch ? atMatch[1] : null;

  useEffect(() => {
    if (atQuery === null) {
      setAtFiles([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/search-files?q=${encodeURIComponent(atQuery)}`)
      .then((r) => r.json())
      .then((d: { items?: Array<{ path: string; isDir: boolean }> }) => {
        if (!cancelled) {
          setAtFiles(d.items ?? []);
          setPopoverIdx(0);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [atQuery]);

  const slashMatches =
    input.startsWith("/") && !input.includes(" ")
      ? SLASH_HINTS.filter((h) => h.cmd.startsWith(input.toLowerCase()))
      : [];

  useEffect(() => {
    setPopoverIdx(0);
  }, [input]);

  const activePopoverMode: "at" | "slash" | null =
    atQuery !== null && atFiles.length > 0
      ? "at"
      : slashMatches.length > 0
        ? "slash"
        : null;

  const acceptPopoverItem = (idx: number) => {
    if (activePopoverMode === "at" && atFiles[idx]) {
      const chosen = atFiles[idx].path;
      setInput((prev) => prev.replace(/@[^\s]*$/, `@${chosen} `));
      setAtFiles([]);
    } else if (activePopoverMode === "slash" && slashMatches[idx]) {
      setInput(slashMatches[idx].cmd + " ");
    }
  };

  const handleImageFiles = (files: FileList | null) => {
    if (!files) return;
    Array.from(files).forEach((file) => {
      if (!file.type.startsWith("image/")) return;
      const reader = new FileReader();
      reader.onload = () => {
        setImages((prev) => [
          ...prev,
          { path: file.name || `clip-${Date.now()}.png`, mimeType: file.type, dataUrl: String(reader.result) },
        ]);
      };
      reader.readAsDataURL(file);
    });
  };

  const wsName = state.workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || state.workspaceRoot;
  const currentSess = state.sessions.find((s) => s.sessionId === state.sessionId);
  const sessionTitle =
    currentSess?.preview?.replace(/<attached_(?:directory|file)\b[\s\S]*$/i, "").trim() || "新对话 · DanCoder 工作台";
  const ctxPct = Math.min(100, Math.round((state.contextTokens / Math.max(1, state.maxContextTokens)) * 100));

  const latestCp = state.checkpoints[state.checkpoints.length - 1];
  const editedFilesCount = latestCp ? Object.keys(latestCp.files || {}).length : 0;

  type GroupedEntry =
    | { kind: "activity_group"; id: string; items: ActivityTimelineItem[] }
    | { kind: "single"; item: TimelineItem };

  const groupedTimeline = useMemo<GroupedEntry[]>(() => {
    const out: GroupedEntry[] = [];
    let buf: ActivityTimelineItem[] = [];
    const flush = () => {
      if (buf.length === 0) return;
      out.push({ kind: "activity_group", id: `grp-${buf[0].id}`, items: buf });
      buf = [];
    };
    for (const item of timeline) {
      if (item.kind === "thinking" || item.kind === "tool") {
        buf.push(item);
      } else {
        flush();
        out.push({ kind: "single", item });
      }
    }
    flush();
    return out;
  }, [timeline]);

  const latestTurnFiles = useMemo<ChangedFileSummary[]>(() => {
    let lastUserIdx = -1;
    for (let i = timeline.length - 1; i >= 0; i--) {
      if (timeline[i].kind === "user") {
        lastUserIdx = i;
        break;
      }
    }
    const slice = lastUserIdx >= 0 ? timeline.slice(lastUserIdx + 1) : timeline;
    const map = new Map<string, { added: number; removed: number }>();
    for (const item of slice) {
      if (item.kind !== "tool") continue;
      const n = item.toolName.toLowerCase();
      if (!n.includes("edit") && !n.includes("write") && !n.includes("patch") && !n.includes("create_file")) {
        continue;
      }
      const args = item.args || {};
      const rawPath =
        (typeof args.path === "string" && args.path) ||
        (typeof args.file_path === "string" && args.file_path) ||
        (typeof args.filePath === "string" && args.filePath) ||
        "";
      if (!rawPath) continue;
      let added = 0;
      let removed = 0;
      if (item.diff) {
        for (const ln of item.diff.split(/\r?\n/)) {
          if (ln.startsWith("+") && !ln.startsWith("+++")) added++;
          else if (ln.startsWith("-") && !ln.startsWith("---")) removed++;
        }
      }
      const prev = map.get(rawPath) || { added: 0, removed: 0 };
      map.set(rawPath, { added: prev.added + added, removed: prev.removed + removed });
    }
    return Array.from(map.entries()).map(([path, stats]) => ({ path, ...stats }));
  }, [timeline]);

  const modelOptions: DropdownOption[] = (
    models.includes(state.model) ? models : [state.model, ...models]
  ).map((m) => ({ value: m, label: m }));

  return (
    <main
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          if (!dragOver) setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const files = e.dataTransfer?.files;
        if (files && files.length > 0) {
          handleImageFiles(files);
        }
      }}
      className="relative flex flex-1 flex-col overflow-hidden bg-white"
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-3 z-50 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-blue-400 bg-blue-50/75 backdrop-blur-[2px]">
          <Paperclip className="mb-2 h-7 w-7 text-blue-600" />
          <div className="text-[14px] font-medium text-blue-700">松开即可附加图片到当前对话</div>
        </div>
      )}
      {/* CC-Haha Conversation Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[#EFEFEF] px-8 py-3">
        <div className="min-w-0 pr-4">
          <div className="truncate text-[14.5px] font-semibold text-zinc-900">{sessionTitle}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-zinc-500">
            <span className="inline-flex items-center gap-1">
              <Folder className="h-3.5 w-3.5 text-zinc-400" /> {wsName}
            </span>
            <span>·</span>
            <span className={busy ? "font-medium text-blue-600" : "text-emerald-600"}>
              {busy ? "会话活跃中" : "就绪"}
            </span>
            <span>·</span>
            <span className="font-mono text-[11.5px]">
              {fmtK(state.usage.totalTokens)} tokens (缓存 {state.cacheHitRate}%)
            </span>
            <span>·</span>
            <span className="font-mono text-[11.5px]">${state.estimatedCostUsd.toFixed(4)}</span>
          </div>
        </div>

        {/* 对话 | 轨迹 Segmented Pill (shown once conversation has content) + Quick Side Chat Trigger */}
        <div className="relative flex shrink-0 items-center gap-1.5">
          {timeline.length > 0 && (
            <div className="inline-flex rounded-lg border border-zinc-200/80 bg-[#F4F4F5] p-0.5 text-[12px]">
              <button
                onClick={() => setViewMode("chat")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-all cursor-pointer ${
                  viewMode === "chat"
                    ? "bg-white font-medium text-zinc-900 shadow-2xs"
                    : "text-zinc-500 hover:text-zinc-800"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" /> 对话
              </button>
              <button
                onClick={() => setViewMode("trace")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-all cursor-pointer ${
                  viewMode === "trace"
                    ? "bg-white font-medium text-zinc-900 shadow-2xs"
                    : "text-zinc-500 hover:text-zinc-800"
                }`}
              >
                <Activity className="h-3.5 w-3.5" /> 轨迹
              </button>
            </div>
          )}
          <button
            onClick={() => (onOpenSideChat ? onOpenSideChat() : setShowHelpPopover((v) => !v))}
            title="打开右侧临时侧边聊天（不污染主会话）"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
          >
            <MessageCircleQuestion className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Trace View Mode vs Chat Stream */}
      {viewMode === "trace" && timeline.length > 0 ? (
        <TraceView timeline={timeline} />
      ) : (
      <div
        ref={scrollBoxRef}
        onScroll={() => {
          const el = scrollBoxRef.current;
          if (!el) return;
          const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
          setIsNearBottom(dist < 90);
          // Update active turn indicator for right-edge scrubber
          let current: string | null = null;
          for (const u of userTurns) {
            const node = userMsgRefs.current[u.id];
            if (node && node.offsetTop <= el.scrollTop + 140) {
              current = u.id;
            }
          }
          if (current !== activeTurnId) setActiveTurnId(current);
        }}
        className={
          timeline.length === 0
            ? "flex-1 flex flex-col justify-end px-8 pb-4"
            : "flex-1 overflow-y-auto px-8 py-6"
        }
      >
        <div className="mx-auto max-w-[780px] space-y-5">
          {timeline.length === 0 ? (
            <div className="text-center">
              <div className="mx-auto mb-3.5 flex h-11 w-11 items-center justify-center rounded-2xl border border-zinc-200 bg-[#F7F7F8]">
                <Sparkles className="h-5 w-5 text-blue-600" />
              </div>
              <h1 className="text-[22px] font-semibold tracking-tight text-zinc-900">
                今天想在 {wsName} 里做点什么？
              </h1>
              <p className="mt-1.5 text-[13px] text-zinc-500">
                DanCoder 可以读取项目、修改代码并运行命令。
              </p>
            </div>
          ) : (
            groupedTimeline.map((entry) => {
              if (entry.kind === "activity_group") {
                return (
                  <ActivityGroup
                    key={entry.id}
                    items={entry.items}
                    defaultExpanded={viewMode === "trace"}
                    onOpenDiffTab={onOpenDiffTab}
                    onOpenFileTab={onOpenFileTab}
                  />
                );
              }
              const item = entry.item;
              if (item.kind === "user") {
                return (
                  <div
                    key={item.id}
                    ref={(el) => {
                      userMsgRefs.current[item.id] = el;
                    }}
                    className="group flex flex-col items-end gap-1"
                  >
                    <div className="max-w-[82%] rounded-2xl rounded-br-md bg-[var(--dc-bubble)] px-4 py-2.5 text-[14.5px] leading-relaxed text-zinc-900 whitespace-pre-wrap">
                      {item.images && item.images.length > 0 ? (
                        <div className="mb-2 flex flex-wrap gap-2">
                          {item.images.map((src, idx) => (
                            <img
                              key={idx}
                              src={src}
                              alt={`attachment-${idx}`}
                              className="max-h-48 max-w-[240px] rounded-xl border border-zinc-200 object-contain bg-white"
                            />
                          ))}
                        </div>
                      ) : item.imagesCount ? (
                        <div className="mb-1 font-mono text-[11px] text-zinc-500">
                          [已附加 {item.imagesCount} 张图片]
                        </div>
                      ) : null}
                      <UserMessageContent text={item.text} onOpenFileTab={onOpenFileTab} />
                    </div>
                    <div className="flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                      <button
                        onClick={() => {
                          navigator.clipboard?.writeText(item.text);
                          toast.success("已复制消息");
                        }}
                        className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
                      >
                        复制
                      </button>
                      <button
                        onClick={() => {
                          setInput(item.text);
                          setTimeout(() => textareaRef.current?.focus(), 0);
                        }}
                        className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer"
                      >
                        重新编辑
                      </button>
                      {!busy && (
                        <button
                          onClick={() => onSend(item.text)}
                          className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer"
                        >
                          重新发送
                        </button>
                      )}
                    </div>
                  </div>
                );
              }
              if (item.kind === "assistant") {
                const prevUserMsg = (() => {
                  const idxInTl = timeline.findIndex((t) => t.id === item.id);
                  for (let k = idxInTl - 1; k >= 0; k--) {
                    const prev = timeline[k];
                    if (prev.kind === "user" && prev.text.trim()) return prev.text;
                  }
                  return "";
                })();
                return (
                  <div key={item.id} className="group">
                    <MarkdownView content={item.text} />
                    <div className="mt-1 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                      <button
                        onClick={() => {
                          navigator.clipboard?.writeText(item.text);
                          toast.success("已复制回复全文");
                        }}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer"
                      >
                        <Copy className="h-3 w-3" /> 复制全文
                      </button>
                      {prevUserMsg && !busy && (
                        <button
                          onClick={() => onSend(prevUserMsg)}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" /> 重新生成
                        </button>
                      )}
                    </div>
                  </div>
                );
              }
              if (item.kind === "approval") {
                return <ApprovalCard key={item.id} item={item} onResolve={onResolveApproval} />;
              }
              if (item.kind === "question") {
                return <QuestionCard key={item.id} item={item} onResolve={onResolveQuestion} />;
              }
              if (item.kind === "plan_approval") {
                const done = Boolean(item.resolved);
                if (done) {
                  return (
                    <div
                      key={item.id}
                      className="inline-flex max-w-full items-center gap-2 rounded-lg px-2 py-1 text-[12px] text-zinc-400"
                    >
                      <Check className="h-3.5 w-3.5 shrink-0 text-purple-600" />
                      <span className="truncate">计划已处理 · {item.plan.goal}</span>
                      <span className="shrink-0 font-mono text-[11px]">[{item.resolved}]</span>
                    </div>
                  );
                }
                return (
                  <div
                    key={item.id}
                    className="rounded-2xl border border-purple-200 bg-purple-50/60 p-4 space-y-2.5"
                  >
                    <div className="text-[13.5px] font-semibold text-purple-900">
                      计划已就绪：{item.plan.goal}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => onResolvePlan(item.planId, "approve_auto_edit")}
                        className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                      >
                        批准并自动编辑执行
                      </button>
                      <button
                        onClick={() => onResolvePlan(item.planId, "approve_default")}
                        className="rounded-lg border border-zinc-300 bg-white px-3.5 py-1.5 text-[12px] text-zinc-800 hover:bg-zinc-50 cursor-pointer"
                      >
                        批准（逐步审批）
                      </button>
                      <button
                        onClick={() => onResolvePlan(item.planId, "keep_planning")}
                        className="rounded-lg border border-zinc-200 bg-white px-3.5 py-1.5 text-[12px] text-zinc-500 cursor-pointer"
                      >
                        继续完善计划
                      </button>
                    </div>
                  </div>
                );
              }
              const isDiff = item.text.includes("diff --git ") || item.text.includes("\n@@ ");
              return (
                <div
                  key={item.id}
                  className={`rounded-xl border px-3.5 py-2.5 text-[12.5px] ${
                    item.isError
                      ? "border-rose-200 bg-rose-50 text-rose-700"
                      : "border-zinc-200 bg-[#FAFAFA] text-zinc-600"
                  }`}
                >
                  {isDiff ? (
                    <DiffView diff={item.text} />
                  ) : (
                    <pre className="whitespace-pre-wrap break-words font-mono leading-relaxed">{item.text}</pre>
                  )}
                </div>
              );
            })
          )}

          {!busy && latestTurnFiles.length > 0 && (
            <TurnChangedFilesCard
              files={latestTurnFiles}
              rewindCheckpointId={latestCp?.id}
              onRewind={(cpId) => onQuickCommand(`/rewind ${cpId}`)}
              onOpenDiffTab={onOpenDiffTab}
              onOpenFileTab={onOpenFileTab}
            />
          )}

          {/* Live Thinking / Working Indicator so the user ALWAYS sees immediate feedback */}
          {busy && (
            <div className="flex items-center gap-2.5 py-1 text-[13px] text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
              <span className="font-medium text-zinc-700">
                {agentStatus.state === "tool_running"
                  ? "正在执行工具..."
                  : agentStatus.state === "waiting_approval"
                    ? "等待你的权限确认..."
                    : agentStatus.state === "compacting"
                      ? "正在压缩上下文..."
                      : "DanCoder 正在思考与生成..."}
              </span>
              <span className="font-mono text-[11.5px] text-zinc-400">
                {elapsedSec.toFixed(1)}s{agentStatus.step > 0 ? ` · step ${agentStatus.step}` : ""}
              </span>
            </div>
          )}
        </div>
      </div>
      )}

      {/* Right-Edge Conversation Turn Scrubber (- - - -) */}
      {userTurns.length >= 2 && (
        <div className="pointer-events-auto absolute right-2.5 top-1/2 z-20 -translate-y-1/2 flex flex-col items-end gap-1.5 py-2">
          {userTurns.map((u, idx) => {
            const isCur = activeTurnId ? activeTurnId === u.id : idx === userTurns.length - 1;
            const preview = u.text.replace(/\s+/g, " ").slice(0, 28);
            return (
              <button
                key={u.id}
                onClick={() => {
                  const node = userMsgRefs.current[u.id];
                  node?.scrollIntoView({ behavior: "smooth", block: "start" });
                  setActiveTurnId(u.id);
                }}
                title={`#${idx + 1} ${preview}`}
                className="group relative flex h-2.5 items-center justify-end pl-3 cursor-pointer"
              >
                <span className="pointer-events-none absolute right-5 hidden whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] text-zinc-700 shadow-md group-hover:block">
                  {preview}
                  {u.text.length > 28 ? "…" : ""}
                </span>
                <span
                  className={`block h-[2px] rounded-full transition-all ${
                    isCur
                      ? "w-3.5 bg-zinc-800"
                      : "w-2 bg-zinc-300 group-hover:w-3.5 group-hover:bg-zinc-600"
                  }`}
                />
              </button>
            );
          })}
        </div>
      )}

      {/* Floating Jump-to-Bottom Pill when scrolled up */}
      {!isNearBottom && (
        <button
          onClick={() => {
            const el = scrollBoxRef.current;
            if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            setIsNearBottom(true);
          }}
          className="absolute bottom-36 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 py-1 text-[12px] font-medium text-zinc-700 shadow-md hover:bg-zinc-50 cursor-pointer"
        >
          <ArrowDown className="h-3.5 w-3.5" /> 回到底部
        </button>
      )}

      {/* CC-Haha Floating Rounded Composer */}
      <div className={timeline.length === 0 ? "flex-1 px-8 pt-2 pb-10" : "px-8 pb-5 pt-2"}>
        <div className="relative mx-auto max-w-[780px]">
          {/* CC-Haha Style Dashed Queued Steering Pills */}
          {queuedSteers.length > 0 && (
            <div className="mb-2 space-y-1.5">
              {queuedSteers.map((q) => (
                <div
                  key={q.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-zinc-300 bg-[#FAFAFA] px-3.5 py-2 text-[13px]"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="shrink-0 text-[12px] text-zinc-400">已排队</span>
                    <span className="truncate text-zinc-700">{q.text}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-zinc-400">
                    <span className="inline-flex items-center gap-1 text-[12px] text-zinc-500">
                      <CornerDownRight className="h-3.5 w-3.5" /> 引导
                    </span>
                    <button
                      onClick={() => onEditQueuedSteer?.(q.id, q.text)}
                      title="重新编辑"
                      className="rounded p-1 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => onRemoveQueuedSteer?.(q.id)}
                      title="隐藏提示"
                      className="rounded p-1 hover:bg-zinc-200/70 hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Keyboard-First Popover for @files or /commands */}
          {activePopoverMode && (
            <div className="absolute bottom-full left-0 right-0 z-40 mb-2 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xl">
              <div className="max-h-60 overflow-y-auto p-1">
                {activePopoverMode === "at"
                  ? atFiles.map((f, idx) => (
                      <button
                        key={f.path}
                        onClick={() => acceptPopoverItem(idx)}
                        className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-[12.5px] cursor-pointer ${
                          idx === popoverIdx ? "bg-zinc-100 text-zinc-900 font-medium" : "text-zinc-600 hover:bg-zinc-50"
                        }`}
                      >
                        <span className="inline-flex items-center gap-2 truncate font-mono">
                          {f.isDir ? (
                            <Folder className="h-3.5 w-3.5 text-blue-500" />
                          ) : (
                            <FileCode2 className="h-3.5 w-3.5 text-zinc-400" />
                          )}
                          {f.path}
                        </span>
                        <span className="text-[11px] text-zinc-400">{f.isDir ? "folder" : "file"}</span>
                      </button>
                    ))
                  : slashMatches.map((h, idx) => (
                      <button
                        key={h.cmd}
                        onClick={() => acceptPopoverItem(idx)}
                        className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-[12.5px] cursor-pointer ${
                          idx === popoverIdx ? "bg-zinc-100 text-zinc-900 font-medium" : "text-zinc-600 hover:bg-zinc-50"
                        }`}
                      >
                        <span className="font-mono font-semibold text-blue-600">{h.cmd}</span>
                        <span className="text-zinc-500">{h.desc}</span>
                      </button>
                    ))}
              </div>
              <div className="border-t border-zinc-200 bg-[#FAFAFA] px-3 py-1 text-[11px] text-zinc-400">
                ↑/↓ 选择 · Tab / Enter 确认 · Esc 关闭
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-zinc-200/90 bg-white px-4 py-3 shadow-[0_2px_16px_rgba(0,0,0,0.04)] focus-within:border-zinc-300 focus-within:shadow-[0_4px_20px_rgba(0,0,0,0.06)] transition-all">
            {(() => {
              const composerMentions = extractMentions(input);
              if (images.length === 0 && composerMentions.length === 0) return null;
              return (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {composerMentions.map((m) => {
                    const isDir = m.endsWith("/") || m.endsWith("\\");
                    return (
                      <div
                        key={m}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200/90 bg-[#FAFAFA] px-2 py-1 font-mono text-[11.5px] text-zinc-700"
                      >
                        {isDir ? (
                          <Folder className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                        ) : (
                          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                        )}
                        <span className="max-w-[200px] truncate">{m}</span>
                        <button
                          type="button"
                          title="移除引用"
                          onClick={() => {
                            const escaped = m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                            setInput((prev) =>
                              prev
                                .replace(new RegExp(`(?:^|(?<=\\s))@${escaped}(?=$|\\s|[，。！？,;:)])`, "g"), "")
                                .replace(/[ \t]{2,}/g, " ")
                                .trimStart(),
                            );
                          }}
                          className="text-zinc-400 hover:text-rose-500 cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                  {images.map((img, i) => (
                    <div
                      key={i}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2 py-1 text-[11.5px] font-mono text-zinc-600"
                    >
                      <img src={img.dataUrl} alt="" className="h-5 w-5 rounded object-cover" />
                      <span className="max-w-[140px] truncate">{img.path}</span>
                      <button
                        onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                        className="text-zinc-400 hover:text-rose-500 cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              );
            })()}

            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (activePopoverMode) {
                  const len = activePopoverMode === "at" ? atFiles.length : slashMatches.length;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setPopoverIdx((i) => (i + 1) % len);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setPopoverIdx((i) => (i - 1 + len) % len);
                    return;
                  }
                  if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                    e.preventDefault();
                    acceptPopoverItem(popoverIdx);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setAtFiles([]);
                    return;
                  }
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  onSend();
                }
              }}
              onPaste={(e) => {
                const items = e.clipboardData?.items;
                if (!items) return;
                for (const item of Array.from(items)) {
                  if (item.type.startsWith("image/")) {
                    const f = item.getAsFile();
                    if (!f) continue;
                    const reader = new FileReader();
                    reader.onload = () => {
                      setImages((prev) => [
                        ...prev,
                        { path: `clipboard-${Date.now()}.png`, mimeType: f.type, dataUrl: String(reader.result) },
                      ]);
                    };
                    reader.readAsDataURL(f);
                  }
                }
              }}
              rows={1}
              placeholder="让 DanCoder 编辑、调试或解释代码...（支持 @文件、/命令、Ctrl+V 贴图）"
              className="w-full resize-none bg-transparent text-[14px] leading-relaxed text-zinc-900 placeholder-zinc-400 outline-none"
            />

            {/* Bottom Controls — 100% Custom Popovers (Zero native <select>!) */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div ref={plusMenuRef} className="relative flex items-center gap-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => handleImageFiles(e.target.files)}
                />
                <button
                  onClick={() => {
                    setPlusSearch("");
                    setShowPlusMenu((v) => !v);
                  }}
                  title="添加文件、运行方式与斜杠命令"
                  className={`relative flex h-7 w-7 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                    showPlusMenu
                      ? "border-zinc-300 bg-zinc-100 text-zinc-900"
                      : "border-zinc-200/80 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                  }`}
                >
                  <Plus className="h-4 w-4" />
                  {browserEnabled && (
                    <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-blue-500 ring-2 ring-white" />
                  )}
                </button>

                {showPlusMenu && (() => {
                  const q = plusSearch.trim().toLowerCase();
                  const filteredCmds = q
                    ? SLASH_HINTS.filter(
                        (h) => h.cmd.toLowerCase().includes(q) || h.desc.toLowerCase().includes(q),
                      )
                    : [];
                  const pluginCmds = q
                    ? (state.plugins || [])
                        .flatMap((p) => (p.commandNames || []).map((c) => ({ cmd: `/${c}`, desc: `插件: ${p.name}` })))
                        .filter((h) => h.cmd.toLowerCase().includes(q) || h.desc.toLowerCase().includes(q))
                    : [];
                  const allCmds = [...filteredCmds, ...pluginCmds];
                  return (
                    <div
                      className={`absolute left-0 z-50 w-[290px] overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-[0_12px_36px_rgba(0,0,0,0.12)] ${
                        timeline.length === 0 ? "top-full mt-2" : "bottom-full mb-2"
                      }`}
                    >
                      {/* Search bar */}
                      <div className="flex items-center gap-2 border-b border-zinc-100 px-3 py-2.5">
                        <Search className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        <input
                          autoFocus
                          value={plusSearch}
                          onChange={(e) => setPlusSearch(e.target.value)}
                          placeholder="搜索技能、文件、斜杠命令..."
                          className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-800 placeholder-zinc-400 outline-none"
                        />
                        <kbd className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                          Esc
                        </kbd>
                      </div>

                      {q ? (
                        <div className="max-h-64 overflow-y-auto p-1.5 space-y-1">
                          {allCmds.length === 0 && plusFileHits.length === 0 ? (
                            <div className="px-2.5 py-3 text-center text-[12px] text-zinc-400">无匹配项</div>
                          ) : (
                            <>
                              {plusFileHits.length > 0 && (
                                <div>
                                  <div className="px-2 py-0.5 text-[10.5px] font-medium text-zinc-400">工作区文件</div>
                                  {plusFileHits.map((f) => (
                                    <button
                                      key={f.path}
                                      onClick={() => {
                                        setInput((prev) => `${prev ? `${prev} ` : ""}@${f.path} `);
                                        setShowPlusMenu(false);
                                        textareaRef.current?.focus();
                                      }}
                                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                                    >
                                      {f.isDir ? (
                                        <Folder className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                                      ) : (
                                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                                      )}
                                      <span className="truncate font-mono">{f.path}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                              {allCmds.length > 0 && (
                                <div>
                                  <div className="px-2 py-0.5 text-[10.5px] font-medium text-zinc-400">命令与技能</div>
                                  {allCmds.map((h) => (
                                    <button
                                      key={h.cmd}
                                      onClick={() => {
                                        setInput(`${h.cmd} `);
                                        setShowPlusMenu(false);
                                        textareaRef.current?.focus();
                                      }}
                                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] hover:bg-zinc-100 cursor-pointer"
                                    >
                                      <span className="font-mono font-medium text-blue-600">{h.cmd}</span>
                                      <span className="truncate text-[11.5px] text-zinc-500">{h.desc}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      ) : (
                        <>
                          {/* 给这次任务用 */}
                          <div className="p-2">
                            <div className="px-2 pb-1 text-[11px] font-medium text-zinc-400">给这次任务用</div>
                            <button
                              onClick={() => {
                                setShowPlusMenu(false);
                                fileInputRef.current?.click();
                              }}
                              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] text-zinc-800 hover:bg-zinc-100 transition-colors cursor-pointer"
                            >
                              <Paperclip className="h-4 w-4 text-zinc-500" />
                              <span>添加文件或图片</span>
                            </button>
                          </div>

                          {/* 运行方式 */}
                          <div className="border-t border-zinc-100 p-2">
                            <div className="px-2 pb-1 text-[11px] font-medium text-zinc-400">运行方式</div>
                            <button
                              onClick={() => void toggleBrowserControl()}
                              disabled={browserToggling}
                              className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-zinc-800 hover:bg-zinc-100 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <Globe className="h-4 w-4 text-zinc-500" />
                                <span>浏览器操控</span>
                              </span>
                              <span
                                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                                  browserEnabled ? "bg-blue-600" : "bg-zinc-200"
                                }`}
                              >
                                <span
                                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                                    browserEnabled ? "translate-x-4.5" : "translate-x-0.5"
                                  }`}
                                />
                              </span>
                            </button>
                            <button
                              onClick={() => {
                                const next = state.permissionMode === "auto-edit" ? "default" : "auto-edit";
                                onQuickCommand(`/mode ${next}`);
                              }}
                              className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-zinc-800 hover:bg-zinc-100 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <Pencil className="h-4 w-4 text-zinc-500" />
                                <span>自动编辑代码</span>
                              </span>
                              <span
                                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                                  state.permissionMode === "auto-edit" ? "bg-blue-600" : "bg-zinc-200"
                                }`}
                              >
                                <span
                                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                                    state.permissionMode === "auto-edit" ? "translate-x-4.5" : "translate-x-0.5"
                                  }`}
                                />
                              </span>
                            </button>
                            <button
                              onClick={() => {
                                const next = state.permissionMode === "plan" ? "default" : "plan";
                                onQuickCommand(`/mode ${next}`);
                              }}
                              className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-zinc-800 hover:bg-zinc-100 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <Sparkles className="h-4 w-4 text-zinc-500" />
                                <span>Plan 只读规划</span>
                              </span>
                              <span
                                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                                  state.permissionMode === "plan" ? "bg-blue-600" : "bg-zinc-200"
                                }`}
                              >
                                <span
                                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                                    state.permissionMode === "plan" ? "translate-x-4.5" : "translate-x-0.5"
                                  }`}
                                />
                              </span>
                            </button>
                          </div>

                          {/* Footer: / 斜杠命令 */}
                          <div className="border-t border-zinc-100 p-1.5">
                            <button
                              onClick={() => {
                                setShowPlusMenu(false);
                                setInput("/");
                                setTimeout(() => textareaRef.current?.focus(), 0);
                              }}
                              className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-zinc-700 hover:bg-zinc-100 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <span className="inline-flex h-4 w-4 items-center justify-center font-mono text-[13px] text-zinc-500">
                                  /
                                </span>
                                <span>斜杠命令</span>
                              </span>
                              <kbd className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11px] text-zinc-400">
                                /
                              </kbd>
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <PermissionModePopover
                  value={state.permissionMode}
                  direction={timeline.length === 0 ? "down" : "up"}
                  onChange={(v) => onQuickCommand(`/mode ${v}`)}
                />

                <ContextRing
                  state={state}
                  pct={ctxPct}
                  tokensPerSec={tokensPerSec}
                  direction={timeline.length === 0 ? "down" : "up"}
                  onCompact={() => onQuickCommand("/compact")}
                />

                <Dropdown
                  ghost
                  direction={timeline.length === 0 ? "down" : "up"}
                  align="right"
                  searchable
                  maxWidthClass="max-w-[180px]"
                  value={state.model}
                  options={modelOptions}
                  onChange={(v) => onQuickCommand(`/model ${v}`)}
                />

                <Dropdown
                  ghost
                  direction={timeline.length === 0 ? "down" : "up"}
                  align="right"
                  value={state.reasoningEffort}
                  options={EFFORT_OPTIONS}
                  onChange={(v) => onQuickCommand(`/effort ${v}`)}
                />

                <button
                  type="button"
                  onClick={toggleVoiceInput}
                  disabled={busy}
                  title={listening ? "点击停止语音输入" : "语音输入 (Web Speech)"}
                  className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer disabled:opacity-35 ${
                    listening
                      ? "bg-rose-50 text-rose-600 ring-1 ring-rose-300 animate-pulse"
                      : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800"
                  }`}
                >
                  {listening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                </button>

                <button
                  onClick={() => void handlePolishPrompt()}
                  disabled={!input.trim() || polishing || busy}
                  title="AI 润色当前输入提示词"
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-35 cursor-pointer"
                >
                  {polishing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                </button>

                {busy ? (
                  <button
                    onClick={onStop}
                    title="停止生成"
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-900 text-white hover:bg-zinc-800 cursor-pointer"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                ) : (
                  <button
                    onClick={() => onSend()}
                    disabled={!input.trim() && images.length === 0}
                    title="发送 (Enter)"
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-900 text-white hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 cursor-pointer"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Interactive Workspace / New-Folder & Git Branch Bar under Composer */}
          <div className="relative mt-2 flex items-center justify-between px-1.5 text-[11.5px] text-zinc-400">
            <div className="flex items-center gap-2 min-w-0">
              <div ref={wsMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setShowWsMenu((v) => !v)}
                  title="选择项目目录或新建文件夹"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
                >
                  <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span className="max-w-[160px] truncate font-medium">{wsName}</span>
                  <ChevronDown className="h-3 w-3 text-zinc-400" />
                </button>

                {showWsMenu && (
                  <div
                    className={`dc-pop absolute left-0 z-50 w-[300px] rounded-2xl border border-zinc-200/90 bg-white p-2.5 shadow-[0_14px_40px_rgba(0,0,0,0.12)] ${
                      timeline.length === 0 ? "top-full mt-1.5" : "bottom-full mb-1.5"
                    }`}
                  >
                    <div className="px-2 pb-1.5 text-[11.5px] font-medium text-zinc-400">运行位置</div>
                    <div className="max-h-44 overflow-y-auto space-y-0.5">
                      {workspaces.map((ws) => {
                        const isCur = ws.path.toLowerCase() === state.workspaceRoot.toLowerCase();
                        return (
                          <button
                            key={ws.path}
                            type="button"
                            onClick={() => {
                              setShowWsMenu(false);
                              if (!isCur) onSwitchWorkspace?.(ws.path);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] cursor-pointer ${
                              isCur ? "bg-zinc-100 font-medium text-zinc-900" : "text-zinc-700 hover:bg-zinc-50"
                            }`}
                          >
                            <span className="inline-flex min-w-0 items-center gap-2">
                              <Folder className={`h-3.5 w-3.5 shrink-0 ${isCur ? "text-blue-600" : "text-zinc-400"}`} />
                              <span className="truncate">{ws.name}</span>
                            </span>
                            {isCur && <Check className="h-3.5 w-3.5 shrink-0 text-blue-600" />}
                          </button>
                        );
                      })}
                    </div>

                    <div className="my-2 border-t border-zinc-100 pt-2 space-y-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShowWsMenu(false);
                          onAddWorkspace?.();
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                      >
                        <FolderPlus className="h-3.5 w-3.5 text-zinc-500" />
                        <span>选择本地文件夹...</span>
                      </button>

                      <div className="flex items-center gap-1.5 px-1">
                        <input
                          value={newFolderName}
                          onChange={(e) => setNewFolderName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && newFolderName.trim()) {
                              e.preventDefault();
                              onCreateWorkspace?.(newFolderName.trim());
                              setNewFolderName("");
                              setShowWsMenu(false);
                            }
                          }}
                          placeholder="新建文件夹名称并选中..."
                          className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-[#FAFAFA] px-2.5 py-1 text-[12px] text-zinc-800 outline-none focus:border-blue-500 focus:bg-white"
                        />
                        <button
                          type="button"
                          disabled={!newFolderName.trim()}
                          onClick={() => {
                            if (!newFolderName.trim()) return;
                            onCreateWorkspace?.(newFolderName.trim());
                            setNewFolderName("");
                            setShowWsMenu(false);
                          }}
                          className="shrink-0 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 cursor-pointer"
                        >
                          新建
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
              {state.gitBranch && (
                <>
                  <span>/</span>
                  <div className="relative">
                    <button
                      onClick={() => void openBranchPicker()}
                      title="点击切换本地 Git 分支"
                      className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-mono text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
                    >
                      <GitBranch className="h-3 w-3 shrink-0" />
                      <span>{state.gitBranch}</span>
                      <ChevronDown className="h-3 w-3 text-zinc-400" />
                    </button>
                    {showBranchMenu && (
                      <div className="absolute bottom-7 left-0 z-40 w-64 rounded-2xl border border-[var(--dc-border)] bg-white p-2 shadow-[var(--dc-shadow-lg)] text-[12px]">
                        <div className="px-2 pb-1 text-[10.5px] font-medium text-zinc-400">本地分支</div>
                        <div className="max-h-36 overflow-y-auto space-y-0.5">
                          {branches.length === 0 ? (
                            <div className="px-2 py-1 text-zinc-400">暂无其他分支</div>
                          ) : (
                            branches.map((b) => (
                              <button
                                key={b}
                                onClick={() => void checkoutBranch(b)}
                                className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left font-mono cursor-pointer ${
                                  b === state.gitBranch
                                    ? "bg-zinc-100 font-semibold text-zinc-900"
                                    : "text-zinc-600 hover:bg-zinc-50"
                                }`}
                              >
                                <span className="truncate">{b}</span>
                                {b === state.gitBranch && <Check className="h-3 w-3 shrink-0 text-blue-600" />}
                              </button>
                            ))
                          )}
                        </div>

                        <div className="my-2 border-t border-zinc-100 pt-2">
                          <div className="px-2 pb-1 text-[10.5px] font-medium text-zinc-400">
                            独立 Worktree 工作树
                          </div>
                          {worktrees.length > 0 && (
                            <div className="mb-2 max-h-28 overflow-y-auto space-y-0.5">
                              {worktrees.map((wt) => {
                                const isCur = wt.path.toLowerCase() === state.workspaceRoot.toLowerCase();
                                return (
                                  <div
                                    key={wt.path}
                                    className={`group flex items-center justify-between gap-1 rounded-lg px-2 py-1 ${
                                      isCur ? "bg-blue-50/70 text-blue-900" : "hover:bg-zinc-50 text-zinc-700"
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setShowBranchMenu(false);
                                        if (!isCur) onSwitchWorkspace?.(wt.path);
                                      }}
                                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                                      title={wt.path}
                                    >
                                      <span className="truncate font-mono text-[11.5px]">{wt.branch}</span>
                                      {wt.isMain && (
                                        <span className="shrink-0 rounded bg-zinc-100 px-1 py-0.2 text-[9.5px] text-zinc-500">
                                          主树
                                        </span>
                                      )}
                                    </button>
                                    {!wt.isMain && !isCur && (
                                      <button
                                        type="button"
                                        onClick={() => void removeWorktree(wt.path)}
                                        title="清理此 Worktree"
                                        className="rounded p-0.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          <div className="flex items-center gap-1 px-1">
                            <input
                              value={newWorktreeName}
                              onChange={(e) => setNewWorktreeName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  void createWorktree();
                                }
                              }}
                              placeholder="隔离分支名（可选）..."
                              className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-[#FAFAFA] px-2 py-1 text-[11.5px] text-zinc-800 outline-none focus:border-blue-500 focus:bg-white"
                            />
                            <button
                              type="button"
                              disabled={creatingWorktree}
                              onClick={() => void createWorktree()}
                              className="shrink-0 rounded-lg bg-zinc-900 px-2 py-1 text-[11px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                            >
                              {creatingWorktree ? "..." : "新建"}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="rounded-md border border-zinc-200/80 bg-[#FAFAFA] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-500">
                {state.sandboxMode}
              </span>
              <span className="rounded-md border border-zinc-200/80 bg-[#FAFAFA] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-500">
                {state.protocol || "openai"}
              </span>
            </div>
          </div>

          {/* Empty-state Quick Pills & Recent Sessions directly below Centered Composer */}
          {timeline.length === 0 && (
            <div className="mt-6">
              <div className="flex flex-wrap items-center justify-center gap-2">
                {[
                  { label: "解释这个仓库的结构", prompt: "用 repo_map 梳理当前项目的核心模块与架构关系" },
                  { label: "修复失败的测试", prompt: "运行当前项目的测试套件，如果失败请定位原因并修复" },
                  {
                    label: state.gitBranch ? "审查未提交的改动" : "梳理工作区文件",
                    prompt: state.gitBranch ? "/diff" : "列出当前工作区的所有文件并简要说明各自用途",
                  },
                  { label: "写一个新功能", prompt: "帮我设计并实现一个新功能，请先询问需求细节" },
                ].map((pill) => (
                  <button
                    key={pill.label}
                    onClick={() => onSend(pill.prompt)}
                    className="rounded-full border border-zinc-200 bg-white px-3.5 py-1.5 text-[12.5px] text-zinc-600 hover:border-zinc-300 hover:bg-[#FAFAFA] hover:text-zinc-900 transition-colors cursor-pointer"
                  >
                    {pill.label}
                  </button>
                ))}
              </div>

              {state.sessions.length > 0 && onResumeSession && (
                <div className="mx-auto mt-8 max-w-[580px] text-left">
                  <div className="mb-2 flex items-center gap-2 px-1 text-[12px] text-zinc-400">
                    <span className="font-medium text-zinc-500">最近会话</span>
                    <span>{wsName}</span>
                  </div>
                  <div className="space-y-1">
                    {state.sessions.slice(0, 5).map((s) => (
                      <button
                        key={s.sessionId}
                        onClick={() => onResumeSession(s.sessionId)}
                        className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] text-zinc-700 hover:bg-[#F5F5F5] transition-colors cursor-pointer"
                      >
                        <span className="inline-flex min-w-0 items-center gap-2">
                          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                          <span className="truncate">{s.preview}</span>
                        </span>
                        <span className="shrink-0 text-[11.5px] text-zinc-400">
                          {new Date(s.createdAt).toLocaleDateString()}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </main>
  );
};
