import React, { useState } from "react";
import { Bot, Box, Check, ChevronDown, ChevronRight, CornerDownRight, FileCode2, FileDiff, FilePen, FilePlus, Folder, Globe, HelpCircle, MessageSquare, MoreHorizontal, Plug, RotateCcw, Shield, Terminal, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import type { TimelineItem } from "../../types";
import { DiffView } from "../MarkdownView";
import { Badge } from "../ui/Badge";

export const MENTION_RE =
  /(?:^|(?<=\s))@((?:skill|mcp):[a-zA-Z0-9._-]+|[a-zA-Z0-9._\-\/\\]+(?:\.[a-zA-Z0-9]+|\/))(?=$|\s|[，。！？,;:)])/g;

export function extractMentions(text: string): string[] {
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

export const UserMessageContent: React.FC<{
  text: string;
  onOpenFileTab?: (relPath: string) => void;
}> = ({ text, onOpenFileTab }) => {
  const withoutXml = text.replace(/<attached_(?:directory|file)\b[\s\S]*$/i, "").trim();
  const source = withoutXml || text;

  const nodes: React.ReactNode[] = [];
  let cursor = 0;

  // Optional leading /skill or /mcp:server command token
  const leadingMatch = /^\/(mcp:[a-zA-Z0-9._-]+|[a-zA-Z0-9._-]+)(?=$|\s)/.exec(source);
  if (leadingMatch) {
    const full = leadingMatch[0];
    const body = leadingMatch[1];
    const isMcp = body.startsWith("mcp:");
    nodes.push(
      <span
        key="leading-cmd"
        className="inline-flex items-center gap-1 align-baseline rounded-[5px] bg-[var(--dc-brand-soft)] px-1.5 py-[1px] mx-[1px] text-[13px] font-medium text-[var(--dc-brand-ink)]"
      >
        {isMcp ? (
          <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
        ) : (
          <Box className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
        )}
        <span>{full}</span>
      </span>,
    );
    cursor = full.length;
  }

  const rest = source.slice(cursor);
  const re = new RegExp(MENTION_RE.source, "g");
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  let keyIdx = 0;

  while ((m = re.exec(rest)) !== null) {
    const raw = m[1];
    const token = `@${raw}`;
    const start = m.index + (m[0].length - token.length);
    if (start > lastIdx) {
      nodes.push(<React.Fragment key={`t-${keyIdx++}`}>{rest.slice(lastIdx, start)}</React.Fragment>);
    }

    const isSkill = raw.startsWith("skill:");
    const isMcp = raw.startsWith("mcp:");
    const isDir = !isSkill && !isMcp && (raw.endsWith("/") || raw.endsWith("\\"));

    if (isSkill || isMcp) {
      const displayName = raw.replace(/^(?:skill|mcp):/, "");
      nodes.push(
        <span
          key={`m-${keyIdx++}`}
          title={token}
          className="inline-flex items-center gap-1 align-baseline rounded-[5px] bg-[var(--dc-brand-soft)] px-1.5 py-[1px] mx-[1px] text-[13px] font-medium text-[var(--dc-brand-ink)]"
        >
          {isMcp ? (
            <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
          ) : (
            <Box className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
          )}
          <span>@{displayName}</span>
        </span>,
      );
    } else {
      nodes.push(
        <button
          key={`m-${keyIdx++}`}
          type="button"
          onClick={() => {
            if (!isDir) onOpenFileTab?.(raw);
          }}
          title={isDir ? `目录：${raw}` : `点击在右侧打开：${raw}`}
          className={`inline-flex max-w-full items-center gap-1 align-baseline rounded-[5px] bg-[var(--dc-surface-2)] px-1.5 py-[1px] mx-[1px] text-[12px] font-medium text-[var(--dc-text-2)] transition-colors ${
            isDir ? "cursor-default" : "hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer"
          }`}
        >
          {isDir ? (
            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
          ) : (
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
          )}
          <span className="truncate max-w-[220px]">@{raw}</span>
        </button>,
      );
    }
    lastIdx = start + token.length;
  }

  if (lastIdx < rest.length) {
    nodes.push(<React.Fragment key={`t-${keyIdx++}`}>{rest.slice(lastIdx)}</React.Fragment>);
  }

  if (nodes.length === 0) {
    return <>{source}</>;
  }

  return <div className="whitespace-pre-wrap leading-relaxed">{nodes}</div>;
};


type ApprovalIconKind = "terminal" | "edit" | "write" | "delete" | "agent" | "web" | "mcp" | "shield";

function describeApprovalRequest(toolName: string, rawSummary: string): {
  title: string;
  isCommand: boolean;
  iconKind: ApprovalIconKind;
  displayBody: string;
} {
  const cleaned = rawSummary.trim();
  if (toolName === "run_shell" || toolName === "start_background_task") {
    const cmd = cleaned
      .replace(/^Run command:\s*/i, "")
      .replace(/^Start background task:\s*/i, "")
      .trim();
    return {
      title: toolName === "start_background_task" ? "请求启动后台命令" : "请求执行命令",
      isCommand: true,
      iconKind: "terminal",
      displayBody: cmd || cleaned,
    };
  }
  if (toolName === "write_file") {
    return {
      title: "请求写入文件",
      isCommand: false,
      iconKind: "write",
      displayBody: cleaned.replace(/^Write file:\s*/i, "").trim() || cleaned,
    };
  }
  if (toolName === "edit_file") {
    return {
      title: "请求编辑文件",
      isCommand: false,
      iconKind: "edit",
      displayBody: cleaned.replace(/^Edit file:\s*/i, "").trim() || cleaned,
    };
  }
  if (toolName === "delete_file" || toolName === "remove_file") {
    return {
      title: "请求删除文件",
      isCommand: false,
      iconKind: "delete",
      displayBody: cleaned.replace(/^(?:Delete|Remove) file:\s*/i, "").trim() || cleaned,
    };
  }
  if (toolName === "delegate_subagent") {
    return {
      title: "请求委派子代理",
      isCommand: false,
      iconKind: "agent",
      displayBody: cleaned,
    };
  }
  if (toolName.startsWith("browser_") || toolName === "web_fetch" || toolName === "web_search") {
    return {
      title: `请求网络/浏览器操作 · ${toolName}`,
      isCommand: false,
      iconKind: "web",
      displayBody: cleaned,
    };
  }
  if (toolName.startsWith("mcp__")) {
    return {
      title: `请求调用 MCP 工具 · ${toolName.replace(/^mcp__/, "")}`,
      isCommand: false,
      iconKind: "mcp",
      displayBody: cleaned,
    };
  }
  return {
    title: `请求调用工具 · ${toolName}`,
    isCommand: false,
    iconKind: "shield",
    displayBody: cleaned,
  };
}

function renderApprovalToolIcon(kind: ApprovalIconKind): React.ReactNode {
  switch (kind) {
    case "terminal":
      return <Terminal className="h-3.5 w-3.5" />;
    case "edit":
      return <FilePen className="h-3.5 w-3.5" />;
    case "write":
      return <FilePlus className="h-3.5 w-3.5" />;
    case "delete":
      return <Trash2 className="h-3.5 w-3.5" />;
    case "agent":
      return <Bot className="h-3.5 w-3.5" />;
    case "web":
      return <Globe className="h-3.5 w-3.5" />;
    case "mcp":
      return <Plug className="h-3.5 w-3.5" />;
    default:
      return <Shield className="h-3.5 w-3.5" />;
  }
}

export const ApprovalCard: React.FC<{
  item: Extract<TimelineItem, { kind: "approval" }>;
  onResolve: (callId: string, decision: string, reason?: string) => void;
}> = ({ item, onResolve }) => {
  const [reason, setReason] = useState("");
  const [showReasonInput, setShowReasonInput] = useState(false);
  const done = Boolean(item.resolved);

  if (done) {
    const labelMap: Record<string, string> = {
      allow: "已允许",
      allow_session: "本会话已放行",
      allow_always: "已永久放行",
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

  const meta = describeApprovalRequest(item.request.toolName, item.request.summary);
  const isHighRisk = item.request.riskLevel === "high";

  return (
    <div className="overflow-hidden rounded-2xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] shadow-[var(--dc-shadow-overlay)]">
      {/* Semantic header with tool icon tile & scope rule */}
      <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border ${
              isHighRisk
                ? "border-[var(--dc-er-border)] bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)]"
                : "border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] text-[var(--dc-wn-ink)]"
            }`}
          >
            {renderApprovalToolIcon(meta.iconKind)}
          </span>
          <span className="truncate text-[13px] font-semibold text-[var(--dc-text)]">{meta.title}</span>
          {item.request.scopeRule && (
            <Badge tone="neutral" mono className="hidden max-w-[190px] truncate sm:inline-flex" title={`规则作用域：${item.request.scopeRule}`}>
              {item.request.scopeRule}
            </Badge>
          )}
        </div>
        {isHighRisk ? (
          <Badge tone="danger" pill>
            高风险操作
          </Badge>
        ) : (
          <Badge tone="warning" pill>
            等待确认
          </Badge>
        )}
      </div>

      {/* Clean command / payload preview */}
      <div className="px-4 pb-3 space-y-3">
        <div className="max-h-32 overflow-y-auto rounded-xl border border-zinc-200/80 bg-[#F7F7F8] px-3 py-2 font-mono text-[12px] leading-[1.6] text-zinc-800 break-all">
          {meta.isCommand && <span className="mr-1.5 select-none text-zinc-400">$</span>}
          <span className="whitespace-pre-wrap">{meta.displayBody}</span>
        </div>

        {/* Optional rejection reason input (hidden until toggled) */}
        {showReasonInput && (
          <div className="flex items-center gap-2">
            <input
              autoFocus
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  onResolve(item.request.callId, "deny", reason.trim() || undefined);
                } else if (e.key === "Escape") {
                  setShowReasonInput(false);
                }
              }}
              placeholder="告诉模型拒绝原因或修改方向，回车发送..."
              className="min-w-0 flex-1 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12px] text-zinc-800 outline-none focus:border-zinc-400"
            />
            <button
              type="button"
              onClick={() => onResolve(item.request.callId, "deny", reason.trim() || undefined)}
              className="shrink-0 rounded-xl bg-rose-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-rose-700 cursor-pointer"
            >
              发送并拒绝
            </button>
          </div>
        )}

        {/* Restrained 3-tier action bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onResolve(item.request.callId, "deny", reason.trim() || undefined)}
              className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-zinc-500 hover:bg-zinc-100 hover:text-rose-600 transition-colors cursor-pointer"
            >
              拒绝
            </button>
            <button
              type="button"
              onClick={() => setShowReasonInput((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[12px] transition-colors cursor-pointer ${
                showReasonInput
                  ? "bg-zinc-100 text-zinc-800"
                  : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600"
              }`}
              title="附带拒绝原因反馈给模型"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>说明</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onResolve(item.request.callId, "allow_always")}
              title={`永久保存放行规则：${item.request.scopeRule}`}
              className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 transition-colors cursor-pointer"
            >
              永久放行
            </button>
            <button
              type="button"
              onClick={() => onResolve(item.request.callId, "allow_session")}
              title={`本会话自动放行：${item.request.scopeRule}`}
              className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 transition-colors cursor-pointer"
            >
              本会话放行
            </button>
            <button
              type="button"
              onClick={() => onResolve(item.request.callId, "allow")}
              className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              允许
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const QuestionCard: React.FC<{
  item: Extract<TimelineItem, { kind: "question" }>;
  onResolve: (id: string, selected: string[], customText?: string, cancelled?: boolean) => void;
}> = ({ item, onResolve }) => {
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const done = Boolean(item.resolved);

  if (done) {
    return (
      <div className="inline-flex max-w-full items-center gap-2 rounded-lg px-2 py-1 text-[12px] text-zinc-400">
        <Check className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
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
    <div className="overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-[0_6px_24px_rgba(0,0,0,0.06)] p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="inline-flex items-center gap-2 text-[13.5px] font-semibold text-zinc-900">
          <HelpCircle className="h-4 w-4 shrink-0 text-zinc-500" />
          <span>{item.request.question}</span>
        </div>
        {item.request.multiSelect && (
          <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-500">
            可多选
          </span>
        )}
      </div>
      <div className="grid gap-1.5">
        {item.request.options.map((o, idx) => {
          const active = selected.includes(o.label);
          return (
            <button
              key={o.label}
              type="button"
              onClick={() => toggle(o.label)}
              className={`flex items-start gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
                active
                  ? "border-zinc-900 bg-zinc-50 text-zinc-900"
                  : "border-zinc-200/90 bg-white text-zinc-800 hover:border-zinc-300 hover:bg-zinc-50/60"
              }`}
            >
              <span
                className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10.5px] font-semibold ${
                  active ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-500"
                }`}
              >
                {idx + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-zinc-900">{o.label}</div>
                {o.description && <div className="mt-0.5 text-[12px] text-zinc-500">{o.description}</div>}
              </div>
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-2 pt-0.5">
        <input
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
            if (e.key === "Enter" && (selected.length > 0 || custom.trim())) {
              e.preventDefault();
              onResolve(item.questionId, selected, custom.trim() || undefined, false);
            }
          }}
          placeholder="或输入自定义回复..."
          className="min-w-0 flex-1 rounded-xl border border-zinc-200 bg-[#F7F7F8] px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-zinc-400 focus:bg-white"
        />
        <button
          type="button"
          onClick={() => onResolve(item.questionId, [], undefined, true)}
          className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-zinc-500 hover:bg-zinc-100 cursor-pointer"
        >
          跳过
        </button>
        <button
          type="button"
          onClick={() => onResolve(item.questionId, selected, custom.trim() || undefined, false)}
          className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
        >
          提交
        </button>
      </div>
    </div>
  );
};

export interface ChangedFileSummary {
  path: string;
  added: number;
  removed: number;
}

export const TurnChangedFilesCard: React.FC<{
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

