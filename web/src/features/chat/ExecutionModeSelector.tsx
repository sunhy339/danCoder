import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bot, Check, ChevronDown, LayoutGrid, Sparkles, Users, Workflow } from "lucide-react";
import { usePortalPopover } from "../../hooks/usePortalPopover";
import { useUIStore } from "../../stores/uiStore";

export type ChatExecutionMode = "auto" | "single" | "team" | "workflow" | "custom";

export interface ChatWorkflowSummary {
  id: string;
  name: string;
  description?: string;
  nodes: Array<{
    kind?: string;
    inputSchema?: Array<{ key: string; label?: string; type?: string; defaultValue?: string; options?: string[] }>;
  }>;
}

export interface ChatAcpAgentSummary {
  id: string;
  name: string;
  available: boolean;
}

export interface ExecutionModeSelectorProps {
  mode: ChatExecutionMode;
  onChangeMode: (mode: ChatExecutionMode) => void;
  direction?: "up" | "down";
  mountedWorkflow: ChatWorkflowSummary | null;
  mountedAcpAgent: { id: string; name: string } | null;
  workflowOptions: ChatWorkflowSummary[];
  acpAgentOptions: ChatAcpAgentSummary[];
  onLoadWorkflows: () => void;
  onSelectWorkflow: (wf: ChatWorkflowSummary) => void;
  onSelectAcpAgent: (ag: { id: string; name: string }) => void;
  onOpenWorkflowStudio?: () => void;
}

const MODE_META: Record<
  ChatExecutionMode,
  { label: string; desc: string; icon: React.ComponentType<{ className?: string }> }
> = {
  auto: { label: "自动选择", desc: "简单问答直接答，复杂任务先出计划", icon: Sparkles },
  single: { label: "单个 AI", desc: "由当前助手直接执行，不拉团队", icon: Bot },
  team: { label: "团队协作", desc: "先生成可修改计划，确认后分角色执行", icon: Users },
  workflow: { label: "已有工作流", desc: "挂载已保存的固定流程运行", icon: Workflow },
  custom: { label: "自定义编排", desc: "打开画布自由编排节点与依赖", icon: LayoutGrid },
};

export const ExecutionModeSelector: React.FC<ExecutionModeSelectorProps> = ({
  mode,
  onChangeMode,
  direction = "up",
  mountedWorkflow,
  mountedAcpAgent,
  workflowOptions,
  acpAgentOptions,
  onLoadWorkflows,
  onSelectWorkflow,
  onSelectAcpAgent,
  onOpenWorkflowStudio,
}) => {
  const [open, setOpen] = useState(false);
  const [showWorkflows, setShowWorkflows] = useState(false);
  const experimentalWorkflows = useUIStore((s) => s.experimentalWorkflows);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const portalPos = usePortalPopover({
    open,
    anchorRef: triggerRef,
    preferredDirection: direction,
    align: "left",
    width: 308,
    estimatedHeight: 320,
    offset: 8,
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activeMeta = MODE_META[mode];
  const ActiveIcon = activeMeta.icon;
  const triggerLabel = mountedAcpAgent
    ? `ACP:${mountedAcpAgent.id}`
    : mountedWorkflow
      ? `流程:${mountedWorkflow.name}`
      : activeMeta.label;
  const highlighted = mode === "team" || Boolean(mountedWorkflow || mountedAcpAgent);
  const visibleModes: ChatExecutionMode[] = experimentalWorkflows
    ? ["single", "team", "auto", "workflow", "custom"]
    : ["single", "team"];

  return (
    <div ref={rootRef} className="relative" data-testid="execution-mode-selector">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next && experimentalWorkflows) onLoadWorkflows();
        }}
        title={experimentalWorkflows ? "选择执行方式：单个 AI / 团队协作 / 工作流" : "切换单个 AI 或团队协作"}
        className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[12px] font-medium transition-colors cursor-pointer ${
          highlighted
            ? "border-[var(--dc-brand-border)] bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)]"
            : "border-transparent text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
        }`}
      >
        <ActiveIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="max-w-[116px] truncate">{triggerLabel}</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
      </button>

      {open &&
        portalPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            style={portalPos.style}
            className="overflow-y-auto rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-1.5 shadow-[var(--dc-shadow-popover)]"
          >
          <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--dc-muted)]">执行方式</div>
          <div className="space-y-0.5">
            {visibleModes.map((m) => {
              const meta = MODE_META[m];
              const Icon = meta.icon;
              const selected = mode === m && !mountedWorkflow && !mountedAcpAgent;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    if (m === "workflow") {
                      onChangeMode("workflow");
                      setShowWorkflows(true);
                      onLoadWorkflows();
                      return;
                    }
                    if (m === "custom") {
                      setOpen(false);
                      onChangeMode("custom");
                      onOpenWorkflowStudio?.();
                      return;
                    }
                    onChangeMode(m);
                    setShowWorkflows(false);
                    setOpen(false);
                  }}
                  className={`flex w-full items-start justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                    selected ? "bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)]" : "hover:bg-[var(--dc-hover)] text-[var(--dc-text)]"
                  }`}
                >
                  <div className="flex min-w-0 items-start gap-2">
                    <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium leading-tight">{meta.label}</div>
                      <div className="mt-0.5 text-[11px] text-[var(--dc-muted)]">{meta.desc}</div>
                    </div>
                  </div>
                  {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />}
                </button>
              );
            })}
          </div>

          {experimentalWorkflows && (showWorkflows || mode === "workflow" || Boolean(mountedWorkflow) || Boolean(mountedAcpAgent)) && (
            <div className="mt-1.5 border-t border-[var(--dc-border)] pt-1.5">
              <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-[var(--dc-muted)]">
                <span>选择已有工作流</span>
                {onOpenWorkflowStudio && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onOpenWorkflowStudio();
                    }}
                    className="font-medium text-[var(--dc-brand)] hover:underline cursor-pointer"
                  >
                    打开画布
                  </button>
                )}
              </div>
              <div className="max-h-44 space-y-1 overflow-y-auto px-0.5">
                {workflowOptions.length === 0 ? (
                  <div className="py-3 text-center text-[11px] text-[var(--dc-muted)]">暂无已保存工作流</div>
                ) : (
                  workflowOptions.map((wf) => (
                    <button
                      key={wf.id}
                      type="button"
                      onClick={() => {
                        onChangeMode("workflow");
                        onSelectWorkflow(wf);
                        setOpen(false);
                      }}
                      className={`block w-full rounded-xl px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                        mountedWorkflow?.id === wf.id ? "bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)]" : "hover:bg-[var(--dc-hover)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12px] font-medium text-[var(--dc-text)]">{wf.name}</span>
                        <span className="shrink-0 font-mono text-[11px] text-[var(--dc-muted)]">{wf.nodes.length} 步</span>
                      </div>
                      {wf.description && (
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--dc-muted)]">{wf.description}</p>
                      )}
                    </button>
                  ))
                )}
              </div>
              {acpAgentOptions.length > 0 && (
                <div className="mt-1.5 border-t border-[var(--dc-border)] pt-1.5">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--dc-muted)]">外部 ACP 助手</div>
                  <div className="grid grid-cols-2 gap-1 px-1">
                    {acpAgentOptions.map((ag) => (
                      <button
                        key={ag.id}
                        type="button"
                        onClick={() => {
                          onSelectAcpAgent({ id: ag.id, name: ag.name });
                          setOpen(false);
                        }}
                        className="flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2 py-1 text-left text-[11px] text-[var(--dc-text-2)] hover:border-[var(--dc-border-strong)] hover:text-[var(--dc-text)] cursor-pointer"
                      >
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${ag.available ? "bg-[var(--dc-ok)]" : "bg-[var(--dc-subtle)]"}`}
                        />
                        <span className="truncate font-medium">{ag.id}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          </div>,
          document.body,
        )}
    </div>
  );
};
