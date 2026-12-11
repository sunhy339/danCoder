import React from "react";
import { ChevronDown, ChevronRight, FolderOpen, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dropdown } from "../../../components/Dropdown";
import { VariableSelector } from "../../../components/ui/VariableSelector";
import type { WorkflowNodeKind, WorkflowVariableItem } from "../../../lib/workflowPresets";
import { PERMISSION_LABEL } from "../nodeCatalog";
import type { AcpAgentStatus, AcpWorkflowNode, WorkspaceHints } from "../types";

export interface NodeAdvancedSettingsProps {
  node: AcpWorkflowNode;
  kind: WorkflowNodeKind;
  allNodes: AcpWorkflowNode[];
  agents: AcpAgentStatus[];
  hints: WorkspaceHints;
  availableVars: WorkflowVariableItem[];
  open: boolean;
  onToggle: () => void;
  onUpdateNode: (nodeId: string, patch: Partial<AcpWorkflowNode>) => void;
  onToggleDep: (node: AcpWorkflowNode, depId: string) => void;
  onDeleteNode: (nodeId: string) => void;
}

export const NodeAdvancedSettings: React.FC<NodeAdvancedSettingsProps> = ({
  node,
  kind,
  allNodes,
  agents,
  hints,
  availableVars,
  open,
  onToggle,
  onUpdateNode,
  onToggleDep,
  onDeleteNode,
}) => {
  return (
    <div className="border-t border-zinc-100 pt-3">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] font-semibold text-zinc-600 hover:text-zinc-900 cursor-pointer"
      >
        <span className="inline-flex items-center gap-1">
          <span>高级设置</span>
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </span>
        <span className="truncate text-[10px] font-normal text-zinc-400">
          {kind === "agent" || kind === "loop"
            ? `${PERMISSION_LABEL[node.permissionMode ?? "workspace-write"]} · `
            : ""}
          {node.continueOnError ? "失败继续" : "失败中止"}
          {(node.retries ?? 0) > 0 ? ` · 重试${node.retries}次` : ""}
        </span>
      </button>

      {open && (
        <div className="mt-3 space-y-3.5 rounded-xl border border-zinc-100 bg-zinc-50/50 p-3">
          {(kind === "agent" || kind === "loop") && (
            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-zinc-600">文件读写权限</label>
              <div className="grid grid-cols-4 gap-1">
                {(
                  [
                    { id: "chat", label: "纯推理", hint: "不读文件" },
                    { id: "readonly", label: "只读", hint: "仅查代码" },
                    { id: "workspace-write", label: "可写", hint: "改代码" },
                    { id: "auto", label: "全自动", hint: "免确认" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onUpdateNode(node.id, { permissionMode: m.id })}
                    className={`rounded-lg border px-1 py-1.5 text-center transition-colors cursor-pointer ${
                      (node.permissionMode ?? "workspace-write") === m.id
                        ? "border-zinc-900 bg-zinc-900 text-white"
                        : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                    }`}
                  >
                    <div className="text-[11px] font-semibold leading-tight">{m.label}</div>
                    <div
                      className={`mt-0.5 text-[9px] leading-tight ${
                        (node.permissionMode ?? "workspace-write") === m.id ? "text-zinc-300" : "text-zinc-400"
                      }`}
                    >
                      {m.hint}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {kind !== "start" && kind !== "end" && (
            <>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-medium text-zinc-700">失败时自动重试</div>
                  <div className="text-[10px] text-zinc-400">超时或出错时重试（0-3 次）</div>
                </div>
                <input
                  type="number"
                  min={0}
                  max={3}
                  value={node.retries ?? 0}
                  onChange={(e) =>
                    onUpdateNode(node.id, {
                      retries: Math.min(3, Math.max(0, Number(e.target.value) || 0)),
                    })
                  }
                  className="w-16 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-center font-mono text-[12px] outline-none"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-medium text-zinc-700">出错后怎么处理</div>
                  <div className="text-[10px] text-zinc-400">
                    {node.continueOnError ? "把报错传给下游继续跑" : "停在这里（可断点续跑）"}
                  </div>
                </div>
                <Dropdown
                  value={node.continueOnError ? "continue" : "stop"}
                  onChange={(v) => onUpdateNode(node.id, { continueOnError: v === "continue" })}
                  align="right"
                  maxWidthClass="max-w-[150px]"
                  triggerClassName="rounded-lg border-zinc-200 bg-white px-2.5 py-1 text-[11px] text-zinc-700 font-normal"
                  menuClassName="w-[180px]"
                  options={[
                    { value: "stop", label: "中止（默认）" },
                    { value: "continue", label: "继续并传报错" },
                  ]}
                />
              </div>
            </>
          )}

          {kind === "agent" && (
            <>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-medium text-zinc-700">视觉读图</div>
                  <div className="text-[10px] text-zinc-400">自动把引用的本地图片发给模型看</div>
                </div>
                <input
                  type="checkbox"
                  checked={node.visionEnabled !== false}
                  onChange={(e) => onUpdateNode(node.id, { visionEnabled: e.target.checked })}
                  className="h-4 w-4 accent-indigo-600 cursor-pointer"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-medium text-zinc-700">备用兜底底座</div>
                  <div className="text-[10px] text-zinc-400">主底座失败时自动切换</div>
                </div>
                <Dropdown
                  value={node.fallbackAgent ?? ""}
                  onChange={(v) => onUpdateNode(node.id, { fallbackAgent: v || undefined })}
                  align="right"
                  maxWidthClass="max-w-[150px]"
                  triggerClassName="rounded-lg border-zinc-200 bg-white px-2.5 py-1 text-[11px] text-zinc-700 font-normal"
                  menuClassName="w-[200px]"
                  options={[
                    { value: "", label: "不启用" },
                    ...agents.filter((a) => a.id !== node.agent).map((a) => ({ value: a.id, label: a.name })),
                  ]}
                />
              </div>
            </>
          )}

          {(kind === "agent" || kind === "loop") && node.contextVariable && (
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-600">额外上下文变量（旧配置兼容）</label>
              <VariableSelector
                value={node.contextVariable}
                onChange={(next) => onUpdateNode(node.id, { contextVariable: next || undefined })}
                variables={availableVars}
                placeholder="清空后直接在上方任务指令中引用即可"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-medium text-zinc-500">执行目录（留空跟随当前工作区）</label>
              {window.dancoderDesktop?.pickFolder && (
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await window.dancoderDesktop?.pickFolder();
                    if (picked) {
                      onUpdateNode(node.id, { cwd: picked });
                      toast.success(`已设置节点执行目录：${picked}`);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                >
                  <FolderOpen className="h-3 w-3 text-zinc-500" />
                  <span>选择文件夹...</span>
                </button>
              )}
            </div>
            <input
              type="text"
              spellCheck={false}
              value={node.cwd ?? ""}
              onChange={(e) => onUpdateNode(node.id, { cwd: e.target.value })}
              placeholder={
                hints.workspaceRoot
                  ? `动态跟随当前项目（当前：${hints.workspaceRoot}）`
                  : "留空动态跟随当前打开的项目根目录"
              }
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[11.5px] text-zinc-800 outline-none focus:border-zinc-400"
            />
            {hints.dirs.length > 1 && (
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => onUpdateNode(node.id, { cwd: "" })}
                  className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                    !(node.cwd ?? "")
                      ? "border-zinc-900 bg-zinc-900 text-white"
                      : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100"
                  }`}
                >
                  根目录
                </button>
                {hints.dirs
                  .filter(Boolean)
                  .slice(0, 8)
                  .map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => onUpdateNode(node.id, { cwd: d })}
                      className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                        node.cwd === d
                          ? "border-zinc-900 bg-zinc-900 text-white"
                          : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100"
                      }`}
                    >
                      ./{d}
                    </button>
                  ))}
              </div>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium text-zinc-500">超时时间（秒）</label>
            <input
              type="number"
              min={5}
              max={1800}
              value={Math.round((node.timeoutMs ?? 180_000) / 1000)}
              onChange={(e) =>
                onUpdateNode(node.id, {
                  timeoutMs: Math.max(5, Number(e.target.value) || 180) * 1000,
                })
              }
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] outline-none"
            />
          </div>

          {kind !== "start" && (
            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-zinc-500">上游依赖节点</label>
              <div className="flex flex-wrap gap-1.5">
                {allNodes
                  .filter((n) => n.id !== node.id)
                  .map((other) => {
                    const checked = (node.dependsOn ?? []).includes(other.id);
                    return (
                      <button
                        key={other.id}
                        type="button"
                        onClick={() => onToggleDep(node, other.id)}
                        className={`rounded-lg border px-2 py-1 text-[11px] cursor-pointer ${
                          checked
                            ? "border-zinc-900 bg-zinc-900 text-white"
                            : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100"
                        }`}
                      >
                        {other.name}
                      </button>
                    );
                  })}
              </div>
            </div>
          )}

          <div className="pt-1">
            <button
              type="button"
              onClick={() => onDeleteNode(node.id)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>删除此节点</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
