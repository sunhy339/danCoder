import React from "react";
import { Cpu } from "lucide-react";
import type { AppState } from "../../types";
import { Dropdown } from "../Dropdown";

export interface ActiveRuntimeModelCardProps {
  state: AppState;
  modelOpts: Array<{ value: string; label: string }>;
  onQuickCommand: (cmd: string) => void;
}

export const ActiveRuntimeModelCard: React.FC<ActiveRuntimeModelCardProps> = ({
  state,
  modelOpts,
  onQuickCommand,
}) => (
  <div className="pt-2">
    <div className="mb-2.5">
      <h2 className="text-[14px] font-semibold text-zinc-900">当前会话默认模型</h2>
      <p className="mt-0.5 text-[12px] text-zinc-500">
        控制当前工作区使用的默认模型与推理思考深度，实时生效无需重启。
      </p>
    </div>
    <div className="divide-y divide-zinc-100 rounded-2xl border border-[var(--dc-border)] bg-white shadow-[var(--dc-shadow-sm)]">
      <div className="flex items-center justify-between gap-4 px-4 py-3.5">
        <div>
          <div className="text-[13.5px] font-medium text-zinc-900">当前活动模型</div>
          <div className="mt-0.5 text-[12px] text-zinc-400">
            可从当前供应商拉取的模型列表中快速切换。
          </div>
        </div>
        <div className="w-56 shrink-0">
          <Dropdown
            searchable
            value={state.model}
            options={modelOpts}
            onChange={(v) => onQuickCommand(`/config set model ${v}`)}
            maxWidthClass="max-w-none"
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-4 px-4 py-3.5">
        <div>
          <div className="text-[13.5px] font-medium text-zinc-900">推理思考强度</div>
          <div className="mt-0.5 text-[12px] text-zinc-400">
            支持深度思考的模型将按此档位分配推理预算。
          </div>
        </div>
        <div className="w-56 shrink-0">
          <Dropdown
            value={state.reasoningEffort}
            options={[
              { value: "none", label: "无 (关闭思考)" },
              { value: "low", label: "低 (快速响应)" },
              { value: "medium", label: "中 (均衡推荐)" },
              { value: "high", label: "高 (深度推理)" },
              { value: "xhigh", label: "超高 (xhigh)" },
              { value: "max", label: "极限 (max)" },
            ]}
            onChange={(v) => onQuickCommand(`/config set effort ${v}`)}
            maxWidthClass="max-w-none"
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-4 px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <Cpu className="h-4 w-4 text-zinc-400" />
          <div>
            <div className="text-[13.5px] font-medium text-zinc-900">当前通信协议与窗口</div>
            <div className="mt-0.5 font-mono text-[11.5px] text-zinc-400">
              {state.protocol || "openai"} · 最大上下文 {(state.maxContextTokens / 1000).toFixed(0)}k tokens
            </div>
          </div>
        </div>
        <span className="rounded-lg bg-zinc-100 px-2.5 py-1 font-mono text-[11.5px] text-zinc-600">
          已就绪
        </span>
      </div>
    </div>
  </div>
);
