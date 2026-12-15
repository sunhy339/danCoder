import React, { useState } from "react";
import { ChevronLeft, ChevronRight, Send } from "lucide-react";
import { TeamMemberProfilePanel } from "./TeamMemberProfilePanel";
import type {
  TeamMemberSnapshot,
  TeamWorkbenchMessage,
  TeamWorkbenchTask,
} from "./types";

export interface TeamRightDrawerProps {
  open: boolean;
  onToggleOpen: () => void;
  selectedMember: TeamMemberSnapshot | null;
  onClearMember: () => void;
  tasks: TeamWorkbenchTask[];
  messages: TeamWorkbenchMessage[];
  isLive: boolean;
  actionBusy: boolean;
  onOpenExecutionView: () => void;
  onCloseWorkbench?: () => void;
  onBroadcastMessage: (text: string) => Promise<boolean>;
}

/**
 * Right-hand collapsible communication & member inspector drawer (aligned 1:1 with cc-haha):
 * - Collapsed: ultra-slim vertical rail `< 通讯 N` preserving canvas space
 * - Expanded (no member selected): full team Mailbox feed + Coordinator broadcast box
 * - Expanded (member selected): `< 返回通讯流` + TeamMemberProfilePanel + `查看 <name> 的执行过程`
 */
export const TeamRightDrawer: React.FC<TeamRightDrawerProps> = ({
  open,
  onToggleOpen,
  selectedMember,
  onClearMember,
  tasks,
  messages,
  isLive,
  actionBusy,
  onOpenExecutionView,
  onCloseWorkbench,
  onBroadcastMessage,
}) => {
  const [broadcastInput, setBroadcastInput] = useState("");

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

  const ordered = [...messages].reverse();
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

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        {ordered.length === 0 ? (
          <div className="py-10 text-center text-[12px] text-zinc-400">
            暂无团队 Mailbox 通信记录
          </div>
        ) : (
          ordered.map((msg) => {
            const isFromLead = msg.from === "team-lead" || msg.from === "coordinator";
            return (
              <div
                key={msg.id}
                className={`border-l-2 pl-2.5 text-[12px] ${
                  isFromLead ? "border-emerald-600" : "border-blue-500"
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span
                    className={`truncate font-medium ${
                      isFromLead ? "text-emerald-700" : "text-blue-600"
                    }`}
                  >
                    {msg.from} → {msg.to === "*" ? "全队" : msg.to}
                  </span>
                  <span className="shrink-0 font-mono text-[10.5px] text-zinc-400 tabular-nums">
                    {new Date(msg.timestamp).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
                {msg.topic && (
                  <span className="mt-0.5 inline-block rounded bg-violet-50 px-1.5 py-0.2 text-[10px] text-violet-700">
                    #{msg.topic}
                  </span>
                )}
                <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-zinc-700">
                  {msg.text.length > 360 ? `${msg.text.slice(0, 360)}...` : msg.text}
                </p>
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
