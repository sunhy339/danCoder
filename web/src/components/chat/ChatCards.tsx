import React, { useState } from "react";
import { Check, ChevronDown, ChevronRight, CornerDownRight, FileCode2, FileDiff, Folder, Gavel, HelpCircle, MessageCircleQuestion, MoreHorizontal, RotateCcw, ShieldAlert, X } from "lucide-react";
import { toast } from "sonner";
import type { TimelineItem } from "../../types";
import { DiffView } from "../MarkdownView";

export const MENTION_RE = /(?:^|(?<=\s))@([a-zA-Z0-9._\-\/\\]+(?:\.[a-zA-Z0-9]+|\/))(?=$|\s|[，。！？,;:)])/g;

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


export const ApprovalCard: React.FC<{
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

