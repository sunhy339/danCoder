import React, { useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Loader2,
  PanelRight,
  RefreshCw,
  Send,
} from "lucide-react";
import { MarkdownView } from "../../components/MarkdownView";
import { AgentTeamAvatar } from "./AgentTeamPill";
import type {
  TeamMemberSnapshot,
  TeamMemberTranscriptEntry,
  TeamMemberTranscriptResponse,
} from "./types";

const TOOL_LABELS: Record<string, string> = {
  read_file: "读取文件",
  edit_file: "编辑文件",
  write_file: "新建文件",
  list_dir: "查看目录",
  glob: "查找文件",
  grep: "搜索内容",
  search_files: "搜索文件",
  run_command: "运行命令",
  bash: "运行命令",
  powershell: "PowerShell",
  team_task_board: "管理任务",
  team_post_message: "发送消息",
  team_read_messages: "读取消息",
  delegate_subagent: "派发子代理",
};

type GroupedBlock =
  | { kind: "message"; entry: TeamMemberTranscriptEntry; index: number }
  | { kind: "tools"; entries: TeamMemberTranscriptEntry[]; index: number };

function groupTranscriptEntries(entries: TeamMemberTranscriptEntry[]): GroupedBlock[] {
  const blocks: GroupedBlock[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.role === "tool") {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === "tools") {
        prev.entries.push(entry);
      } else {
        blocks.push({ kind: "tools", entries: [entry], index: i });
      }
    } else {
      blocks.push({ kind: "message", entry, index: i });
    }
  }
  return blocks;
}

function summarizeToolGroup(entries: TeamMemberTranscriptEntry[]): string {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const raw = (e.toolName || "tool").toLowerCase();
    const label = TOOL_LABELS[raw] ?? e.toolName ?? "调用工具";
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, n]) => (n > 1 ? `${label} (${n})` : label))
    .join("、");
}

function statusPill(member: TeamMemberSnapshot): { label: string; cls: string } {
  if (member.activity === "active" || member.status === "running") {
    return { label: "执行中", cls: "border-blue-300 bg-blue-50 text-blue-700" };
  }
  if (member.status === "completed") {
    return { label: "已完成", cls: "border-emerald-300 bg-emerald-50 text-emerald-700" };
  }
  if (member.status === "error") {
    return { label: "出错", cls: "border-rose-300 bg-rose-50 text-rose-700" };
  }
  if (member.activity === "stopped") {
    return { label: "已停止", cls: "border-amber-300 bg-amber-50 text-amber-700" };
  }
  return { label: "待命", cls: "border-zinc-200 bg-zinc-50 text-zinc-600" };
}

const ToolSummaryRow: React.FC<{ entries: TeamMemberTranscriptEntry[] }> = ({ entries }) => {
  const [expanded, setExpanded] = useState(false);
  const summary = useMemo(() => summarizeToolGroup(entries), [entries]);

  return (
    <div className="my-2">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="group inline-flex max-w-full items-center gap-1.5 rounded-lg px-1 py-0.5 text-left text-[12px] text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
      >
        <span className="truncate">{summary}</span>
        <span className="shrink-0 text-[11px] text-zinc-400 tabular-nums">
          {entries.length} 步
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        )}
      </button>

      {expanded && (
        <div className="mt-2 space-y-2 border-l-2 border-zinc-200 pl-3">
          {entries.map((entry, idx) => (
            <div
              key={idx}
              className="rounded-lg border border-zinc-200/70 bg-zinc-50/80 px-3 py-2 font-mono text-[11px] text-zinc-600"
            >
              <div className="mb-1 text-[10.5px] font-semibold text-zinc-500">
                {TOOL_LABELS[(entry.toolName || "").toLowerCase()] ?? entry.toolName ?? "tool"}
                {entry.toolName ? ` · ${entry.toolName}` : ""}
              </div>
              <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">
                {entry.content.length > 1400
                  ? `${entry.content.slice(0, 1400)}\n...(已截断，共 ${entry.content.length} 字)`
                  : entry.content}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export interface TeamMemberChatViewProps {
  teamName: string;
  member: TeamMemberSnapshot;
  transcript: TeamMemberTranscriptResponse | null;
  transcriptLoading: boolean;
  isLive: boolean;
  actionBusy: boolean;
  showBackButton?: boolean;
  showDetailToggle?: boolean;
  onBack?: () => void;
  onToggleDetail?: () => void;
  onRefresh: () => void;
  onSendMemberMessage: (agentId: string, text: string) => Promise<{ ok: boolean; message?: string }>;
}

/**
 * Full conversation view for a single Subagent (aligned 1:1 with cc-haha's member chat view):
 * - Header: `← 返回团队总览` | readable name + status pill + model pill + `team / name@team`
 * - Collapsed single-line tool summaries (click to expand details)
 * - Clean Markdown rendering for assistant replies & soft cards for Coordinator/teammate prompts
 */
export const TeamMemberChatView: React.FC<TeamMemberChatViewProps> = ({
  teamName,
  member,
  transcript,
  transcriptLoading,
  isLive,
  actionBusy,
  showBackButton = false,
  showDetailToggle = false,
  onBack,
  onToggleDetail,
  onRefresh,
  onSendMemberMessage,
}) => {
  const [steerInput, setSteerInput] = useState("");
  const [steerFeedback, setSteerFeedback] = useState<string | null>(null);

  const blocks = useMemo(
    () => groupTranscriptEntries(transcript?.messages ?? []),
    [transcript?.messages],
  );
  const pill = statusPill(member);

  const handleSend = async () => {
    if (!steerInput.trim() || actionBusy) return;
    setSteerFeedback(null);
    const res = await onSendMemberMessage(member.agentId, steerInput);
    if (res.ok) {
      setSteerInput("");
      setSteerFeedback("已送达并触发成员继续执行");
    } else {
      setSteerFeedback(res.message || "已写入邮箱（成员当前忙或不可直接追问）");
    }
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-white">
      {/* Subagent Header */}
      <div className="flex items-start justify-between gap-3 border-b border-zinc-200/75 px-5 py-3">
        <div className="flex min-w-0 items-start gap-3">
          {showBackButton && onBack && (
            <button
              type="button"
              onClick={onBack}
              className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>返回团队总览</span>
            </button>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14.5px] font-semibold text-zinc-900">{member.name}</span>
              <span
                className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${pill.cls}`}
              >
                {pill.label}
              </span>
              {member.model && (
                <span className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[11px] text-zinc-600">
                  {member.model}
                </span>
              )}
              {member.branchName && (
                <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/70 px-1.5 py-0.5 font-mono text-[11px] text-emerald-700">
                  <GitBranch className="h-3 w-3" />
                  <span>{member.branchName}</span>
                </span>
              )}
            </div>
            <div className="mt-1 space-y-0.5 text-[11.5px] text-zinc-400">
              <div className="truncate font-mono">
                {teamName} / {member.name}@{teamName}
              </div>
              <div className="truncate">
                Agent: {member.name}@{teamName} · {member.role}
                <span className="ml-2 font-mono text-zinc-300">({member.agentId})</span>
              </div>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {showDetailToggle && onToggleDetail && (
            <button
              type="button"
              onClick={onToggleDetail}
              className="rounded-lg border border-zinc-200 bg-white p-1.5 text-zinc-600 hover:bg-zinc-100 cursor-pointer"
              title="切换成员详情与收发侧栏"
            >
              <PanelRight className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            className="rounded-lg border border-zinc-200 bg-white p-1.5 text-zinc-600 hover:bg-zinc-100 cursor-pointer"
            title="刷新成员对话"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${transcriptLoading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Chat Stream */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-3xl space-y-4">
          {transcriptLoading && blocks.length === 0 ? (
            <div className="flex items-center gap-2 py-8 text-[13px] text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>正在加载 {member.name} 的执行对话...</span>
            </div>
          ) : blocks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-zinc-200 p-8 text-center text-[13px] text-zinc-400">
              {member.lastStep ? `最近步骤：${member.lastStep}` : "暂无对话执行记录"}
            </div>
          ) : (
            blocks.map((block) => {
              if (block.kind === "tools") {
                return <ToolSummaryRow key={`tools-${block.index}`} entries={block.entries} />;
              }
              const { entry } = block;
              if (entry.role === "user") {
                const isTeammateNotice =
                  entry.content.startsWith("[Team") || entry.content.startsWith("[");
                if (isTeammateNotice) {
                  return (
                    <div key={`msg-${block.index}`} className="space-y-1.5">
                      <div className="flex items-center gap-2 text-[11.5px] text-zinc-500">
                        <AgentTeamAvatar
                          member={{
                            name: "team-lead",
                            role: "coordinator",
                            color: "blue",
                            avatarSeed: 0,
                            activity: "idle",
                          }}
                          size="sm"
                        />
                        <span className="font-mono font-medium text-zinc-700">team-lead</span>
                        <span>队友消息</span>
                      </div>
                      <div className="rounded-2xl border border-zinc-200/80 bg-zinc-50/90 px-4 py-3 text-[13px] leading-relaxed text-zinc-800 whitespace-pre-wrap break-words">
                        {entry.content}
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={`msg-${block.index}`} className="flex justify-end">
                    <div className="max-w-[88%] rounded-2xl border border-zinc-200/75 bg-zinc-100/85 px-4 py-3 text-[13px] leading-relaxed text-zinc-800">
                      <MarkdownView content={entry.content} />
                    </div>
                  </div>
                );
              }

              // Assistant reply — clean borderless Markdown like main chat
              return (
                <div
                  key={`msg-${block.index}`}
                  className="text-[13.5px] leading-relaxed text-zinc-900"
                >
                  <MarkdownView content={entry.content} />
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Steer / Follow-up composer */}
      {isLive && (
        <div className="border-t border-zinc-200/80 bg-zinc-50/70 px-6 py-3">
          <div className="mx-auto max-w-3xl">
            {steerFeedback && (
              <div className="mb-1.5 text-[11.5px] text-sky-700">{steerFeedback}</div>
            )}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={steerInput}
                onChange={(e) => setSteerInput(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    e.keyCode !== 229
                  ) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={`向 ${member.name} 发送追问或纠偏指令（Enter 发送）...`}
                className="flex-1 rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[12.5px] text-zinc-800 outline-none focus:border-sky-400"
              />
              <button
                type="button"
                disabled={actionBusy || !steerInput.trim()}
                onClick={() => void handleSend()}
                className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3.5 py-2 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
                <span>发送</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
