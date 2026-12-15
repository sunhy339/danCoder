import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, Circle, Loader2, Plus, Send } from "lucide-react";
import type { TeamTaskStatus, TeamWorkbenchMessage, TeamWorkbenchTask } from "./types";

function taskStatusIcon(status: TeamTaskStatus) {
  switch (status) {
    case "completed":
      return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />;
    case "in_progress":
      return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-500" />;
    case "blocked":
      return <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />;
    default:
      return <Circle className="h-4 w-4 shrink-0 text-zinc-300" />;
  }
}

function nextTaskStatus(status: TeamTaskStatus): TeamTaskStatus {
  if (status === "pending") return "in_progress";
  if (status === "in_progress") return "completed";
  return "pending";
}

export const TeamTasksTab: React.FC<{
  tasks: TeamWorkbenchTask[];
  isLive: boolean;
  actionBusy: boolean;
  onCreateTask: (subject: string, owner?: string) => Promise<boolean>;
  onUpdateTaskStatus: (taskId: string, status: TeamTaskStatus) => Promise<boolean>;
}> = ({ tasks, isLive, actionBusy, onCreateTask, onUpdateTaskStatus }) => {
  const [newTaskSubject, setNewTaskSubject] = useState("");

  const handleCreate = async () => {
    if (!newTaskSubject.trim() || actionBusy) return;
    const ok = await onCreateTask(newTaskSubject);
    if (ok) setNewTaskSubject("");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {isLive && (
        <div className="flex items-center gap-2 border-b border-zinc-200/70 bg-zinc-50/60 px-5 py-3">
          <input
            type="text"
            value={newTaskSubject}
            onChange={(e) => setNewTaskSubject(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void handleCreate();
              }
            }}
            placeholder="向共享任务板添加新任务..."
            className="flex-1 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] outline-none focus:border-sky-400"
          />
          <button
            type="button"
            disabled={actionBusy || !newTaskSubject.trim()}
            onClick={() => void handleCreate()}
            className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新增任务</span>
          </button>
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
        {tasks.length === 0 ? (
          <div className="py-10 text-center text-[12.5px] text-zinc-400">共享任务板为空</div>
        ) : (
          tasks.map((task) => (
            <div
              key={task.id}
              className="flex items-start justify-between gap-3 rounded-xl border border-zinc-200/80 bg-white px-4 py-3"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <button
                  type="button"
                  disabled={!isLive || actionBusy || task.id.startsWith("M")}
                  onClick={() => void onUpdateTaskStatus(task.id, nextTaskStatus(task.status))}
                  className="mt-0.5 cursor-pointer disabled:cursor-default"
                  title={isLive && !task.id.startsWith("M") ? "点击切换任务状态" : undefined}
                >
                  {taskStatusIcon(task.status)}
                </button>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] font-semibold text-zinc-400">
                      {task.id}
                    </span>
                    <span
                      className={`text-[13px] font-medium ${
                        task.status === "completed"
                          ? "text-zinc-400 line-through"
                          : "text-zinc-900"
                      }`}
                    >
                      {task.subject}
                    </span>
                    {task.owner && (
                      <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
                        @{task.owner}
                      </span>
                    )}
                  </div>
                  {task.note && <p className="mt-1 text-[11.5px] text-zinc-500">{task.note}</p>}
                  {task.blockedBy.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px] text-amber-700">
                      <span>等待依赖:</span>
                      {task.blockedBy.map((dep) => (
                        <span key={dep} className="rounded bg-amber-50 px-1.5 py-0.5 font-mono">
                          {dep}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export const TeamMailboxTab: React.FC<{
  messages: TeamWorkbenchMessage[];
  isLive: boolean;
  actionBusy: boolean;
  onBroadcastMessage: (text: string) => Promise<boolean>;
}> = ({ messages, isLive, actionBusy, onBroadcastMessage }) => {
  const [broadcastInput, setBroadcastInput] = useState("");

  const handleBroadcast = async () => {
    if (!broadcastInput.trim() || actionBusy) return;
    const ok = await onBroadcastMessage(broadcastInput);
    if (ok) setBroadcastInput("");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
        {messages.length === 0 ? (
          <div className="py-10 text-center text-[12.5px] text-zinc-400">
            暂无团队 Mailbox 通信记录
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className="rounded-xl border border-zinc-200/80 bg-white px-4 py-3 text-[12.5px]"
            >
              <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1.5 font-medium text-zinc-700">
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono">{msg.from}</span>
                  <span className="text-zinc-400">→</span>
                  <span className="rounded bg-sky-50 px-1.5 py-0.5 font-mono text-sky-700">
                    {msg.to === "*" ? "全队广播" : msg.to}
                  </span>
                  {msg.topic && (
                    <span className="rounded bg-violet-50 px-1.5 py-0.5 text-violet-700">
                      #{msg.topic}
                    </span>
                  )}
                </div>
                <span className="text-zinc-400">
                  {new Date(msg.timestamp).toLocaleTimeString()}
                </span>
              </div>
              <p className="whitespace-pre-wrap break-words text-zinc-800">{msg.text}</p>
            </div>
          ))
        )}
      </div>
      {isLive && (
        <div className="flex items-center gap-2 border-t border-zinc-200/80 bg-zinc-50/70 px-5 py-3">
          <input
            type="text"
            value={broadcastInput}
            onChange={(e) => setBroadcastInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void handleBroadcast();
              }
            }}
            placeholder="以 Coordinator 主管身份向全队广播消息..."
            className="flex-1 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[12.5px] outline-none focus:border-sky-400"
          />
          <button
            type="button"
            disabled={actionBusy || !broadcastInput.trim()}
            onClick={() => void handleBroadcast()}
            className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3.5 py-2 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" />
            <span>全队广播</span>
          </button>
        </div>
      )}
    </div>
  );
};
