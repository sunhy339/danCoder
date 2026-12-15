import React, { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Send } from "lucide-react";
import { MarkdownView } from "../../components/MarkdownView";
import { AgentTeamAvatar } from "./AgentTeamPill";
import { TeamMemberProfilePanel } from "./TeamMemberProfilePanel";
import type {
  TeamMemberSnapshot,
  TeamWorkbenchMessage,
  TeamWorkbenchTask,
} from "./types";

export interface TeamRightDrawerProps {
  open: boolean;
  onToggleOpen: () => void;
  members?: TeamMemberSnapshot[];
  selectedMember: TeamMemberSnapshot | null;
  onClearMember: () => void;
  tasks: TeamWorkbenchTask[];
  messages: TeamWorkbenchMessage[];
  isLive: boolean;
  actionBusy: boolean;
  onOpenExecutionView: () => void;
  onCloseWorkbench?: () => void;
  onRefresh?: () => void;
  onBroadcastMessage: (text: string) => Promise<boolean>;
}

/**
 * Right-hand collapsible communication & member inspector drawer (aligned 1:1 with cc-haha):
 * - Collapsed: ultra-slim vertical rail `< 通讯 N` preserving canvas space
 * - Expanded (no member selected): full team Mailbox feed + Coordinator broadcast box
 * - Expanded (member selected): `< 返回通讯流` + TeamMemberProfilePanel + `查看 <name> 的执行过程`
 */
type MsgFilter = "all" | "assign" | "direct" | "report" | "system";

function classifyMessage(msg: TeamWorkbenchMessage): { kind: Exclude<MsgFilter, "all">; label: string; cls: string } {
  const fromLead = msg.from === "team-lead" || msg.from === "coordinator";
  const toLead = msg.to === "team-lead" || msg.to === "coordinator";
  if (msg.topic === "idle" || msg.topic === "shutdown") {
    return { kind: "system", label: "系统", cls: "bg-zinc-100 text-zinc-600" };
  }
  if (fromLead || msg.topic?.startsWith("assign") || msg.topic === "task-dispatch") {
    return { kind: "assign", label: "指派", cls: "bg-sky-50 text-sky-700" };
  }
  if (toLead) {
    return { kind: "report", label: "汇报", cls: "bg-indigo-50 text-indigo-700" };
  }
  return { kind: "direct", label: "私信", cls: "bg-emerald-50 text-emerald-700" };
}

export const TeamRightDrawer: React.FC<TeamRightDrawerProps> = ({
  open,
  onToggleOpen,
  members = [],
  selectedMember,
  onClearMember,
  tasks,
  messages,
  isLive,
  actionBusy,
  onOpenExecutionView,
  onCloseWorkbench,
  onRefresh,
  onBroadcastMessage,
}) => {
  const [broadcastInput, setBroadcastInput] = useState("");
  const [filter, setFilter] = useState<MsgFilter>("all");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const memberMap = useMemo(() => {
    const map = new Map<string, TeamMemberSnapshot>();
    for (const m of members) {
      map.set(m.agentId, m);
      map.set(m.name, m);
    }
    return map;
  }, [members]);

  // Fold adjacent identical system/idle notices from the same sender (matches cc-haha `visibleRows`)
  const ordered = useMemo(() => {
    const filtered = [...messages].reverse().filter((msg) => {
      if (filter === "all") return true;
      return classifyMessage(msg).kind === filter;
    });
    const folded: Array<{ msg: TeamWorkbenchMessage; repeats: number }> = [];
    for (const msg of filtered) {
      const prev = folded[folded.length - 1];
      if (
        prev &&
        msg.topic === "idle" &&
        prev.msg.topic === "idle" &&
        prev.msg.from === msg.from
      ) {
        prev.repeats += 1;
        continue;
      }
      folded.push({ msg, repeats: 1 });
    }
    return folded;
  }, [messages, filter]);

  if (!open) {
    return (
      <button
        type="button"
        onClick={onToggleOpen}
        className="flex w-9 shrink-0 flex-col items-center gap-2 border-l border-zinc-200/80 bg-white py-3 text-zinc-500 hover:bg-zinc-50 hover:text-zinc-900 cursor-pointer"
        title="展开通讯流与成员详情"
      >
        <ChevronLeft className="h-4 w-4" />
        <span className="text-[11px] font-medium [writing-mode:vertical-rl] tracking-widest">
          通讯
        </span>
        <span className="rounded-full bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-600 tabular-nums">
          {messages.length}
        </span>
      </button>
    );
  }

  if (selectedMember) {
    const isTeamLead = selectedMember.agentId === "team-lead";
    return (
      <div className="flex w-80 shrink-0 flex-col overflow-hidden border-l border-zinc-200/80 bg-white">
        <div className="flex items-center justify-between border-b border-zinc-100 px-3 py-2">
          <button
            type="button"
            onClick={onClearMember}
            className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 text-[11.5px] font-medium text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 cursor-pointer"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>返回通讯流</span>
          </button>
          <button
            type="button"
            onClick={onToggleOpen}
            className="rounded-lg border border-zinc-200 p-1 text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            title="收起侧栏"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <TeamMemberProfilePanel
            member={selectedMember}
            tasks={tasks}
            messages={messages}
            isLive={isLive}
            onRefresh={onRefresh}
            showExecutionButton={!isTeamLead}
            onOpenExecutionView={isTeamLead ? undefined : onOpenExecutionView}
          />
        </div>
        {isTeamLead && onCloseWorkbench && (
          <div className="border-t border-zinc-200/80 p-3">
            <button
              type="button"
              onClick={onCloseWorkbench}
              className="w-full rounded-xl bg-zinc-900 px-3 py-2 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              返回主会话对话
            </button>
          </div>
        )}
      </div>
    );
  }

  const resolveAvatarMember = (id: string) => {
    if (id === "team-lead" || id === "coordinator") {
      return {
        isLead: true,
        member: { name: "team-lead", role: "coordinator", color: "orange" as const, avatarSeed: 0, activity: "idle" as const },
      };
    }
    const found = memberMap.get(id);
    if (found) return { isLead: false, member: found };
    return {
      isLead: false,
      member: { name: id, role: "worker", color: "blue" as const, avatarSeed: id.length % 8, activity: "idle" as const },
    };
  };
  const handleSend = async () => {
    if (!broadcastInput.trim() || actionBusy) return;
    const ok = await onBroadcastMessage(broadcastInput);
    if (ok) setBroadcastInput("");
  };

  return (
    <div className="flex w-80 shrink-0 flex-col overflow-hidden border-l border-zinc-200/80 bg-white">
      <div className="flex items-center justify-between border-b border-zinc-100 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-zinc-800">
          <span>团队通讯流</span>
          <span className="rounded-full bg-zinc-100 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-zinc-500 tabular-nums">
            {messages.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleOpen}
          className="rounded-lg border border-zinc-200 p-1 text-zinc-500 hover:bg-zinc-100 cursor-pointer"
          title="收起侧栏"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex items-center gap-1 border-b border-zinc-100 px-3 py-1.5 text-[11px]">
        {(
          [
            ["all", "全部"],
            ["assign", "指派"],
            ["direct", "私信"],
            ["report", "汇报"],
            ["system", "系统"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
              filter === key
                ? "bg-zinc-900 text-white"
                : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        {ordered.length === 0 ? (
          <div className="py-10 text-center text-[12px] text-zinc-400">
            暂无匹配的团队通讯记录
          </div>
        ) : (
          ordered.map(({ msg, repeats }) => {
            const cat = classifyMessage(msg);
            const isLong = msg.text.length > 260;
            const expanded = Boolean(expandedIds[msg.id]);
            const fromAv = resolveAvatarMember(msg.from);
            const toAv = msg.to === "*" ? null : resolveAvatarMember(msg.to);
            return (
              <div
                key={msg.id}
                className="rounded-xl border border-zinc-100 bg-zinc-50/50 p-2.5 text-[12px]"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${cat.cls}`}>
                      {cat.label}
                    </span>
                    {repeats > 1 && (
                      <span className="rounded bg-zinc-200/80 px-1 py-0.2 font-mono text-[9.5px] text-zinc-600">
                        ×{repeats}
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 font-mono text-[10.5px] text-zinc-400 tabular-nums">
                    {new Date(msg.timestamp).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-700">
                  <AgentTeamAvatar member={fromAv.member} size="sm" isLead={fromAv.isLead} />
                  <span className="truncate">{msg.from}</span>
                  <span className="text-zinc-400">→</span>
                  {toAv ? (
                    <>
                      <AgentTeamAvatar member={toAv.member} size="sm" isLead={toAv.isLead} />
                      <span className="truncate">{msg.to}</span>
                    </>
                  ) : (
                    <span className="truncate text-zinc-500">全体</span>
                  )}
                </div>
                <div className="mt-1.5 text-[12px] leading-relaxed text-zinc-700 [&_p]:my-1 [&_p]:text-[12px] [&_li]:text-[12px] [&_code]:text-[11px] [&_ul]:my-1 [&_ol]:my-1 [&_pre]:my-1">
                  <MarkdownView content={isLong && !expanded ? `${msg.text.slice(0, 260)}…` : msg.text} />
                </div>
                {isLong && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedIds((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                    }
                    className="mt-1 text-[11px] font-medium text-sky-600 hover:text-sky-800 cursor-pointer"
                  >
                    {expanded ? "收起" : "展开"}
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {isLive && (
        <div className="border-t border-zinc-200/80 bg-zinc-50/70 p-3">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={broadcastInput}
              onChange={(e) => setBroadcastInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="全队广播消息..."
              className="flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] outline-none focus:border-sky-400"
            />
            <button
              type="button"
              disabled={actionBusy || !broadcastInput.trim()}
              onClick={() => void handleSend()}
              className="rounded-lg bg-zinc-900 p-1.5 text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              title="发送全队广播"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
