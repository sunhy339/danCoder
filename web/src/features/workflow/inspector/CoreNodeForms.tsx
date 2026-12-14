import React from "react";
import { GitBranch } from "lucide-react";
import { Dropdown } from "../../../components/Dropdown";
import { VariablePromptEditor } from "../../../components/ui/VariablePromptEditor";
import { VariableSelector } from "../../../components/ui/VariableSelector";
import type { WorkflowNodeKind, WorkflowVariableItem } from "../../../lib/workflowPresets";
import type { AcpAgentStatus, AcpModelOption, AcpWorkflowNode, WorkspaceHints } from "../types";

export interface CoreNodeFormsProps {
  node: AcpWorkflowNode;
  kind: WorkflowNodeKind;
  allNodes: AcpWorkflowNode[];
  agents: AcpAgentStatus[];
  availableModels: AcpModelOption[];
  defaultModel: string;
  hints: WorkspaceHints;
  availableVars: WorkflowVariableItem[];
  onUpdateNode: (nodeId: string, patch: Partial<AcpWorkflowNode>) => void;
}

export const CoreNodeForms: React.FC<CoreNodeFormsProps> = ({
  node,
  kind,
  allNodes,
  agents,
  availableModels,
  defaultModel,
  hints,
  availableVars,
  onUpdateNode,
}) => {
  if (kind === "agent" || kind === "loop") {
    return (
      <>
        <div className="grid grid-cols-1 gap-2.5">
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-zinc-500">执行引擎（Harness）</label>
            <Dropdown
              value={node.agent}
              onChange={(nextAgent) => {
                onUpdateNode(node.id, {
                  agent: nextAgent,
                  ...(nextAgent === "antigravity" ? { provider: undefined, model: undefined } : {}),
                  ...(node.fallbackAgent === nextAgent ? { fallbackAgent: undefined } : {}),
                });
              }}
              maxWidthClass="max-w-none"
              triggerClassName="rounded-xl border-zinc-200 bg-white px-3 py-1.5 text-[12px] text-zinc-800 font-normal"
              menuClassName="w-[290px]"
              options={agents.map((a) => ({
                value: a.id,
                label: a.name,
                description: a.available ? "已就绪" : "未检测到命令",
                dotClass: a.available ? "bg-emerald-500" : "bg-zinc-300",
              }))}
            />
          </div>

          {node.agent !== "antigravity" && (
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-500">
                {node.agent === "dancoder"
                  ? "独立模型选择（可按节点分厂商）"
                  : "绑定模型驱动（留空走本机登录态，选定则免 /login 注入 Key）"}
              </label>
              <Dropdown
                value={node.provider && node.model ? `${node.provider}::${node.model}` : ""}
                searchable={availableModels.length > 6}
                onChange={(raw) => {
                  if (!raw) {
                    onUpdateNode(node.id, { provider: undefined, model: undefined });
                    return;
                  }
                  const sep = raw.indexOf("::");
                  if (sep > 0) {
                    onUpdateNode(node.id, {
                      provider: raw.slice(0, sep),
                      model: raw.slice(sep + 2),
                    });
                  }
                }}
                maxWidthClass="max-w-none"
                triggerClassName="rounded-xl border-zinc-200 bg-white px-3 py-1.5 text-[12px] text-zinc-800 font-normal"
                menuClassName="w-[300px]"
                options={[
                  {
                    value: "",
                    label:
                      node.agent === "dancoder"
                        ? `跟随默认模型${defaultModel ? ` (${defaultModel})` : ""}`
                        : `使用 ${node.agent} 本机登录态（默认）`,
                  },
                  ...availableModels.map((m) => ({
                    value: `${m.providerId}::${m.model}`,
                    label: `[${m.providerName}] ${m.model}`,
                  })),
                ]}
              />
              {node.agent !== "dancoder" && node.provider && node.model && (
                <p className="text-[10px] text-emerald-700">
                  将自动注入 [{node.provider}] 的 API Key 与 BaseURL，使用 {node.model} 驱动 {node.agent}（不修改全局环境）。
                </p>
              )}
            </div>
          )}

          {kind === "agent" && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/90 bg-zinc-50/70 px-2.5 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <GitBranch className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <div className="min-w-0">
                  <div className="text-[11.5px] font-medium text-zinc-800">独立 Git Worktree 隔离</div>
                  <div className="text-[10px] text-zinc-500">并行写代码自动建独立分支，活窗口可直接审阅合并</div>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(node.isolateWorktree)}
                onClick={() => onUpdateNode(node.id, { isolateWorktree: !node.isolateWorktree })}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  node.isolateWorktree ? "bg-emerald-600" : "bg-zinc-300"
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                    node.isolateWorktree ? "translate-x-4.5" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>
          )}
        </div>

        {kind === "loop" && (
          <div className="space-y-2.5 rounded-xl border border-violet-200 bg-violet-50/40 p-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-semibold text-violet-900">最大重试轮数</label>
              <input
                type="number"
                min={1}
                max={10}
                value={node.loopMaxIterations ?? 3}
                onChange={(e) =>
                  onUpdateNode(node.id, {
                    loopMaxIterations: Math.min(10, Math.max(1, Number(e.target.value) || 3)),
                  })
                }
                className="w-16 rounded-lg border border-violet-200 bg-white px-2 py-1 text-center font-mono text-[12px]"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-violet-900">
                每轮验收命令（通过即结束，报错自动交给下一轮修）
              </label>
              <div className="flex flex-wrap gap-1">
                {(() => {
                  const verifyHints = hints.scripts
                    .map((sc) => sc.command)
                    .filter((cmd) => !/^git\s+(status|diff|log)/i.test(cmd));
                  const defaults = ["npm run build", "npm test", "mvn test", "pytest"];
                  const merged = Array.from(new Set([...verifyHints, ...defaults])).slice(0, 5);
                  return merged.map((cmd) => (
                    <button
                      key={cmd}
                      type="button"
                      onClick={() => onUpdateNode(node.id, { loopVerifyCommand: cmd })}
                      className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                        node.loopVerifyCommand === cmd
                          ? "border-violet-600 bg-violet-600 text-white"
                          : "border-violet-200 bg-white text-violet-700 hover:bg-violet-100"
                      }`}
                    >
                      {cmd}
                    </button>
                  ));
                })()}
              </div>
              <input
                type="text"
                value={node.loopVerifyCommand ?? ""}
                onChange={(e) => onUpdateNode(node.id, { loopVerifyCommand: e.target.value })}
                placeholder="留空则不做命令验收；例如 npm test / mvn test"
                className="w-full rounded-lg border border-violet-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
              />
            </div>
          </div>
        )}

        <VariablePromptEditor
          value={node.promptTemplate}
          onChange={(next) => onUpdateNode(node.id, { promptTemplate: next })}
          variables={availableVars}
          minRows={6}
        />
      </>
    );
  }

  if (kind === "shell") {
    return (
      <div className="space-y-2">
        <label className="text-[11px] font-medium text-zinc-500">快捷选择当前项目命令（零手敲）</label>
        <div className="flex flex-wrap gap-1.5">
          {hints.scripts.slice(0, 10).map((sc) => (
            <button
              key={sc.command}
              type="button"
              onClick={() => onUpdateNode(node.id, { shellCommand: sc.command })}
              className={`rounded-lg border px-2 py-1 font-mono text-[11px] cursor-pointer ${
                node.shellCommand === sc.command
                  ? "border-zinc-900 bg-zinc-900 text-white"
                  : "border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100"
              }`}
            >
              {sc.command}
            </button>
          ))}
        </div>
        <textarea
          rows={3}
          spellCheck={false}
          value={node.shellCommand ?? ""}
          onChange={(e) => onUpdateNode(node.id, { shellCommand: e.target.value })}
          placeholder="或手动输入任意终端命令..."
          className="w-full rounded-xl border border-zinc-200 bg-zinc-900 p-2.5 font-mono text-[12px] text-emerald-300 outline-none focus:border-zinc-500"
        />
      </div>
    );
  }

  if (kind === "condition") {
    return (
      <div className="space-y-2.5">
        <div className="rounded-xl border border-cyan-200 bg-cyan-50/50 p-2.5 text-[11px] text-cyan-900">
          右侧 <b>绿色圆点（通过）</b> 连满足条件的下游，<b>红色圆点（未通过）</b> 连兜底/修复下游。
        </div>
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-zinc-600">输入判断变量（留空默认判断上游主输出）</label>
          <VariableSelector
            value={node.conditionVariable}
            onChange={(next) => onUpdateNode(node.id, { conditionVariable: next || undefined })}
            variables={availableVars}
            placeholder="例如选择 Shell / exit_code 或 审查 / issue_count"
          />
        </div>
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-zinc-500">判断条件</label>
          <Dropdown
            value={node.conditionMode ?? "contains"}
            onChange={(v) =>
              onUpdateNode(node.id, {
                conditionMode: v as NonNullable<AcpWorkflowNode["conditionMode"]>,
              })
            }
            maxWidthClass="max-w-none"
            triggerClassName="rounded-xl border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-normal"
            menuClassName="w-[270px]"
            options={[
              { value: "equals", label: "等于（如 exit_code == 0）" },
              { value: "not_equals", label: "不等于" },
              { value: "gt", label: "数值大于 (>)" },
              { value: "lt", label: "数值小于 (<)" },
              { value: "is_true", label: "布尔值为真 (true / PASS)" },
              { value: "is_false", label: "布尔值为假 (false / 0 / 空)" },
              { value: "contains", label: "文本包含关键词" },
              { value: "not_contains", label: "文本不包含关键词" },
              { value: "non_empty", label: "文本非空" },
              { value: "regex", label: "匹配正则表达式" },
            ]}
          />
        </div>
        {node.conditionMode !== "non_empty" &&
          node.conditionMode !== "is_true" &&
          node.conditionMode !== "is_false" && (
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-500">对比目标值 / 关键词</label>
              <input
                type="text"
                value={node.conditionPattern ?? ""}
                onChange={(e) => onUpdateNode(node.id, { conditionPattern: e.target.value })}
                placeholder="例如：0 或 PASS 或 FAIL"
                className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] outline-none"
              />
            </div>
          )}
        <div className="space-y-2 rounded-xl border border-orange-200/80 bg-orange-50/40 p-2.5">
          <div>
            <div className="text-[11px] font-semibold text-orange-900">未通过时打回上游节点（有界循环）</div>
            <div className="text-[10px] text-orange-700/80">
              命中未通过分支时自动回到上游重跑，并注入评审反馈至 {`{{loop.last_error}}`}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <div className="col-span-2">
              <Dropdown
                value={node.loopbackTargetNodeId ?? ""}
                onChange={(v) =>
                  onUpdateNode(node.id, {
                    loopbackTargetNodeId: v || undefined,
                    loopbackBranch: "false",
                  })
                }
                maxWidthClass="max-w-none"
                triggerClassName="rounded-lg border-orange-200 bg-white px-2 py-1 text-[11px] text-zinc-700 font-normal"
                menuClassName="w-[240px]"
                options={[
                  { value: "", label: "不打回（仅走下方分支）" },
                  ...allNodes
                    .filter((n) => n.id !== node.id && n.kind !== "start" && n.kind !== "end")
                    .map((n) => ({ value: n.id, label: `回到：${n.name}` })),
                ]}
              />
            </div>
            <Dropdown
              value={String(node.loopbackMaxRounds ?? 2)}
              disabled={!node.loopbackTargetNodeId}
              onChange={(v) =>
                onUpdateNode(node.id, {
                  loopbackMaxRounds: Math.min(3, Math.max(1, Number(v) || 2)),
                })
              }
              align="right"
              maxWidthClass="max-w-none"
              triggerClassName="rounded-lg border-orange-200 bg-white px-2 py-1 text-[11px] text-zinc-700 font-normal"
              menuClassName="w-[130px]"
              options={[
                { value: "1", label: "最多 1 轮" },
                { value: "2", label: "最多 2 轮" },
                { value: "3", label: "最多 3 轮" },
              ]}
            />
          </div>
        </div>
      </div>
    );
  }

  if (kind === "approval") {
    return (
      <div className="space-y-1.5">
        <label className="text-[11px] font-medium text-zinc-500">审批弹窗说明</label>
        <textarea
          rows={4}
          value={node.approvalPrompt ?? ""}
          onChange={(e) => onUpdateNode(node.id, { approvalPrompt: e.target.value })}
          placeholder="说明需要人工审核哪些内容..."
          className="w-full rounded-xl border border-zinc-200 p-2.5 text-[12px] outline-none"
        />
      </div>
    );
  }

  if (kind === "merge") {
    return (
      <div className="space-y-1.5">
        <label className="text-[11px] font-medium text-zinc-500">并行分支合并策略</label>
        <Dropdown
          value={node.mergeStrategy ?? "concat"}
          onChange={(v) =>
            onUpdateNode(node.id, {
              mergeStrategy: v as NonNullable<AcpWorkflowNode["mergeStrategy"]>,
            })
          }
          maxWidthClass="max-w-none"
          triggerClassName="rounded-xl border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-normal"
          menuClassName="w-[280px]"
          options={[
            { value: "concat", label: "按分节拼接全部已完成上游（推荐）" },
            { value: "first_success", label: "取第一个成功分支的输出" },
            { value: "json", label: "合并为结构化 JSON 对象" },
          ]}
        />
      </div>
    );
  }

  return null;
};
