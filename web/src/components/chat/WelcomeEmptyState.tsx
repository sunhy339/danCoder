import React from "react";
import { MessageSquare, Sparkles } from "lucide-react";
import type { SessionSummary } from "../../types";

export const WelcomeHero: React.FC<{ wsName: string; engineName?: string }> = ({ wsName, engineName }) => (
  <div className="text-center">
    <div className="mx-auto mb-3.5 flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)]">
      <Sparkles className="h-5 w-5 text-[var(--dc-brand)]" />
    </div>
    <h1 className="text-[22px] font-semibold tracking-tight text-[var(--dc-text)]">
      今天想在 {wsName} 里做点什么？
    </h1>
    <p className="mt-1.5 text-[13px] text-[var(--dc-muted)]">
      {engineName || "DanCoder"} 可以读取项目、修改代码并运行命令。
    </p>
  </div>
);

interface WelcomeFooterPillsProps {
  wsName: string;
  gitBranch?: string;
  sessions: SessionSummary[];
  onSend: (text: string) => void;
  onResumeSession?: (id: string) => void;
}

export const WelcomeFooterPills: React.FC<WelcomeFooterPillsProps> = ({
  wsName,
  gitBranch,
  sessions,
  onSend,
  onResumeSession,
}) => {
  const pills = [
    { label: "解释这个仓库的结构", prompt: "用 repo_map 梳理当前项目的核心模块与架构关系" },
    { label: "修复失败的测试", prompt: "运行当前项目的测试套件，如果失败请定位原因并修复" },
    {
      label: gitBranch ? "审查未提交的改动" : "梳理工作区文件",
      prompt: gitBranch ? "/diff" : "列出当前工作区的所有文件并简要说明各自用途",
    },
    { label: "写一个新功能", prompt: "帮我设计并实现一个新功能，请先询问需求细节" },
  ];

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center justify-center gap-2">
        {pills.map((pill) => (
          <button
            key={pill.label}
            onClick={() => onSend(pill.prompt)}
            className="rounded-full border border-zinc-200 bg-white px-3.5 py-1.5 text-[12.5px] text-zinc-600 hover:border-zinc-300 hover:bg-[#FAFAFA] hover:text-zinc-900 transition-colors cursor-pointer"
          >
            {pill.label}
          </button>
        ))}
      </div>

      {sessions.length > 0 && onResumeSession && (
        <div className="mx-auto mt-8 max-w-[580px] text-left">
          <div className="mb-2 flex items-center gap-2 px-1 text-[12px] text-zinc-400">
            <span className="font-medium text-zinc-500">最近会话</span>
            <span>{wsName}</span>
          </div>
          <div className="space-y-1">
            {sessions.slice(0, 5).map((s) => (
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
  );
};
