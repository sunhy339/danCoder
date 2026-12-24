import React, { useMemo, useState } from "react";
import { Check, HelpCircle } from "lucide-react";
import type { TimelineItem } from "../../types";

export interface QuestionAnswerPayload {
  question: string;
  selected: string[];
  customText?: string;
}

export type ResolveQuestionFn = (
  id: string,
  selected: string[],
  customText?: string,
  cancelled?: boolean,
  answers?: QuestionAnswerPayload[],
) => void;

export const QuestionCard: React.FC<{
  item: Extract<TimelineItem, { kind: "question" }>;
  onResolve: ResolveQuestionFn;
}> = ({ item, onResolve }) => {
  const questionItems = useMemo(() => {
    const batch = item.request.questions;
    if (Array.isArray(batch) && batch.length > 0) return batch;
    return [
      {
        question: item.request.question,
        options: item.request.options,
        multiSelect: item.request.multiSelect,
      },
    ];
  }, [item.request]);

  const isMultiQuestion = questionItems.length > 1;
  const [selections, setSelections] = useState<Record<number, string[]>>({});
  const [customs, setCustoms] = useState<Record<number, string>>({});
  const done = Boolean(item.resolved);

  if (done) {
    const title = isMultiQuestion
      ? `${questionItems[0]?.question ?? item.request.question}（共 ${questionItems.length} 题）`
      : item.request.question;
    return (
      <div className="inline-flex max-w-full items-center gap-2 rounded-lg px-2 py-1 text-[12px] text-zinc-400">
        <Check className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
        <span className="truncate">{title}</span>
        <span className="shrink-0 font-mono text-[11px]">[{item.resolved}]</span>
      </div>
    );
  }

  const toggleOption = (qIdx: number, label: string, multiSelect?: boolean) => {
    if (!isMultiQuestion && !multiSelect) {
      onResolve(item.questionId, [label]);
      return;
    }
    setSelections((prev) => {
      const cur = prev[qIdx] ?? [];
      if (!multiSelect) {
        return { ...prev, [qIdx]: cur[0] === label ? [] : [label] };
      }
      return {
        ...prev,
        [qIdx]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label],
      };
    });
  };

  const submitAll = () => {
    if (!isMultiQuestion) {
      const sel = selections[0] ?? [];
      const custom = (customs[0] ?? "").trim() || undefined;
      onResolve(item.questionId, sel, custom, false);
      return;
    }
    const answers: QuestionAnswerPayload[] = questionItems.map((q, idx) => {
      const sel = selections[idx] ?? [];
      const custom = (customs[idx] ?? "").trim() || undefined;
      const effectiveSel = sel.length === 0 && !custom && q.options[0] ? [q.options[0].label] : sel;
      return { question: q.question, selected: effectiveSel, customText: custom };
    });
    const flatSelected = answers.flatMap((a) => a.selected);
    const flatCustom = answers
      .map((a, idx) => (a.customText ? `Q${idx + 1}: ${a.customText}` : ""))
      .filter(Boolean)
      .join(" | ");
    onResolve(item.questionId, flatSelected, flatCustom || undefined, false, answers);
  };

  const answeredCount = questionItems.filter(
    (_, idx) => (selections[idx]?.length ?? 0) > 0 || Boolean((customs[idx] ?? "").trim()),
  ).length;

  return (
    <div className="overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-[0_6px_24px_rgba(0,0,0,0.06)] p-4 space-y-3.5">
      {isMultiQuestion && (
        <div className="flex items-center justify-between gap-2 border-b border-zinc-100 pb-2">
          <div className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-zinc-800">
            <HelpCircle className="h-4 w-4 shrink-0 text-zinc-500" />
            <span>请确认以下 {questionItems.length} 项偏好（未选项将默认采用推荐项）</span>
          </div>
          <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-mono text-[11px] font-medium text-zinc-600 tabular-nums">
            {answeredCount}/{questionItems.length}
          </span>
        </div>
      )}

      {questionItems.map((q, qIdx) => {
        const selected = selections[qIdx] ?? [];
        const custom = customs[qIdx] ?? "";
        return (
          <div key={`${qIdx}_${q.question}`} className={qIdx > 0 ? "border-t border-zinc-100 pt-3 space-y-2.5" : "space-y-2.5"}>
            <div className="flex items-start justify-between gap-2">
              <div className="inline-flex items-start gap-2 text-[13.5px] font-semibold text-zinc-900">
                {isMultiQuestion ? (
                  <span className="mt-0.5 inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-md bg-zinc-900 px-1 font-mono text-[10.5px] font-semibold text-white">
                    {qIdx + 1}
                  </span>
                ) : (
                  <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" />
                )}
                <span>{q.question}</span>
              </div>
              {q.multiSelect && (
                <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-500">
                  可多选
                </span>
              )}
            </div>

            <div className="grid gap-1.5">
              {q.options.map((o, idx) => {
                const active = selected.includes(o.label);
                return (
                  <button
                    key={o.label}
                    type="button"
                    onClick={() => toggleOption(qIdx, o.label, q.multiSelect)}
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
                      {active ? <Check className="h-2.5 w-2.5" /> : idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-zinc-900">{o.label}</div>
                      {o.description && <div className="mt-0.5 text-[12px] text-zinc-500">{o.description}</div>}
                    </div>
                  </button>
                );
              })}
            </div>

            <input
              value={custom}
              onChange={(e) => setCustoms((prev) => ({ ...prev, [qIdx]: e.target.value }))}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
                if (e.key === "Enter" && (!isMultiQuestion ? selected.length > 0 || custom.trim() : true)) {
                  e.preventDefault();
                  submitAll();
                }
              }}
              placeholder={isMultiQuestion ? `第 ${qIdx + 1} 题自定义补充（可选）...` : "或输入自定义回复..."}
              className="w-full rounded-xl border border-zinc-200 bg-[#F7F7F8] px-3 py-1.5 text-[12.5px] text-zinc-800 outline-none focus:border-zinc-400 focus:bg-white"
            />
          </div>
        );
      })}

      <div className="flex items-center justify-end gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => onResolve(item.questionId, [], undefined, true)}
          className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-zinc-500 hover:bg-zinc-100 cursor-pointer"
        >
          跳过
        </button>
        <button
          type="button"
          onClick={submitAll}
          className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
        >
          {isMultiQuestion ? `确认提交 (${answeredCount}/${questionItems.length})` : "提交"}
        </button>
      </div>
    </div>
  );
};
