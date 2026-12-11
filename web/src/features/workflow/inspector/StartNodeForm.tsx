import React from "react";
import { ArrowRight, Copy, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Dropdown } from "../../../components/Dropdown";
import { SYSTEM_OUTPUT_SCHEMA } from "../../../lib/workflowPresets";
import type { AcpStartInputField, AcpWorkflowNode } from "../types";

export interface StartNodeFormProps {
  workflowId: string;
  node: AcpWorkflowNode;
  inputKeyRefs: Record<string, Array<{ id: string; name: string }>>;
  onUpdateNode: (nodeId: string, patch: Partial<AcpWorkflowNode>) => void;
  onSelectNode: (nodeId: string) => void;
}

export const StartNodeForm: React.FC<StartNodeFormProps> = ({
  workflowId,
  node,
  inputKeyRefs,
  onUpdateNode,
  onSelectNode,
}) => {
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-zinc-700">系统自动提供（无需手填）</span>
          <span className="text-[10px] text-zinc-400">下游直接引用</span>
        </div>
        <div className="space-y-1">
          {SYSTEM_OUTPUT_SCHEMA.map((sf) => (
            <button
              key={sf.key}
              type="button"
              title={`${sf.desc}（点击复制引用）`}
              onClick={() => {
                const tok = sf.key === "sys.goal" ? "{{goal}}" : `{{${sf.key}}}`;
                void navigator.clipboard.writeText(tok);
                toast.success(`已复制 ${tok}`);
              }}
              className="flex w-full items-center justify-between rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-1.5 text-left text-[11.5px] hover:border-blue-300 hover:bg-blue-50/40 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5 font-mono font-medium text-zinc-800">
                <span className="font-semibold text-blue-600">{`{x}`}</span>
                <span>{sf.key}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="rounded bg-white px-1.5 py-0.5 text-[9.5px] text-zinc-500">
                  {sf.sourceHint}
                </span>
                <span className="font-mono text-[10px] text-zinc-400">{sf.type}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between">
        <div>
          <label className="text-[11.5px] font-medium text-zinc-700">自定义入参字段</label>
          <p className="mt-0.5 text-[10.5px] text-zinc-400">
            试运行时弹出给用户填写，下游节点点「+ 插入变量」即可引用
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            const list = node.inputSchema ?? [];
            const nextKey = `param_${list.length + 1}`;
            onUpdateNode(node.id, {
              inputSchema: [
                ...list,
                { key: nextKey, label: `参数 ${list.length + 1}`, type: "text", defaultValue: "" },
              ],
            });
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
        >
          <Plus className="h-3 w-3" />
          <span>加字段</span>
        </button>
      </div>

      {(node.inputSchema ?? []).map((f, idx) => {
        const refs = f.key ? inputKeyRefs[f.key] ?? [] : [];
        return (
          <div key={idx} className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] text-zinc-400">
                引用名：{`{{input.${f.key || "key"}}}`}
              </span>
              {refs.length > 0 ? (
                <button
                  type="button"
                  title={`引用节点：${refs.map((r) => r.name).join("、")}（点击跳转）`}
                  onClick={() => onSelectNode(refs[0]!.id)}
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                >
                  <span>已被 {refs.length} 个下游引用</span>
                  <ArrowRight className="h-2.5 w-2.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const tok = `{{input.${f.key || "key"}}}`;
                    void navigator.clipboard.writeText(tok);
                    toast.success(`已复制 ${tok}，可粘贴到下游节点指令中`);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] text-zinc-500 hover:border-indigo-200 hover:text-indigo-600 cursor-pointer"
                >
                  <Copy className="h-2.5 w-2.5" />
                  <span>暂未引用 · 点复制</span>
                </button>
              )}
            </div>
            <div className="flex items-end gap-1.5">
              <div className="w-28 space-y-1">
                <span className="block text-[10px] font-medium text-zinc-500">变量键名（英文）</span>
                <input
                  type="text"
                  value={f.key}
                  onChange={(e) => {
                    const list = [...(node.inputSchema ?? [])];
                    list[idx] = { ...f, key: e.target.value.replace(/[^a-zA-Z0-9_-]/g, "") };
                    onUpdateNode(node.id, { inputSchema: list });
                  }}
                  placeholder="如 scope"
                  className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11px]"
                />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <span className="block text-[10px] font-medium text-zinc-500">表单显示名称</span>
                <input
                  type="text"
                  value={f.label}
                  onChange={(e) => {
                    const list = [...(node.inputSchema ?? [])];
                    list[idx] = { ...f, label: e.target.value };
                    onUpdateNode(node.id, { inputSchema: list });
                  }}
                  placeholder="如 改动范围/模块"
                  className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11.5px]"
                />
              </div>
              <button
                type="button"
                title="删除此入参字段"
                onClick={() => {
                  const list = (node.inputSchema ?? []).filter((_, i) => i !== idx);
                  onUpdateNode(node.id, { inputSchema: list });
                }}
                className="mb-0.5 rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-1">
                <span className="block text-[10px] font-medium text-zinc-500">字段类型</span>
                <Dropdown
                  value={f.type || "text"}
                  onChange={(v) => {
                    const list = [...(node.inputSchema ?? [])];
                    const nextType = v as AcpStartInputField["type"];
                    list[idx] = {
                      ...f,
                      type: nextType,
                      options: nextType === "select" && (!f.options || f.options.length === 0) ? ["选项1", "选项2"] : f.options,
                    };
                    onUpdateNode(node.id, { inputSchema: list });
                  }}
                  maxWidthClass="max-w-none"
                  triggerClassName="rounded-lg border-zinc-200 bg-white px-2 py-1 text-[11px] font-normal"
                  menuClassName="w-[180px]"
                  options={[
                    { value: "text", label: "单行文本" },
                    { value: "textarea", label: "多行文本" },
                    { value: "select", label: "下拉选项" },
                    { value: "boolean", label: "开关 (是/否)" },
                    { value: "file", label: "文件上传 (File)" },
                  ]}
                />
              </div>
              <div className="space-y-1">
                <span className="block text-[10px] font-medium text-zinc-500">默认值（可选）</span>
                <input
                  type="text"
                  value={f.defaultValue ?? ""}
                  onChange={(e) => {
                    const list = [...(node.inputSchema ?? [])];
                    list[idx] = { ...f, defaultValue: e.target.value };
                    onUpdateNode(node.id, { inputSchema: list });
                  }}
                  placeholder="留空无默认值"
                  className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px]"
                />
              </div>
            </div>
            {f.type === "select" && (
              <div className="space-y-1">
                <span className="block text-[10px] font-medium text-zinc-500">下拉选项（用逗号分隔）</span>
                <input
                  type="text"
                  value={(f.options ?? []).join(", ")}
                  onChange={(e) => {
                    const list = [...(node.inputSchema ?? [])];
                    list[idx] = {
                      ...f,
                      options: e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
                    };
                    onUpdateNode(node.id, { inputSchema: list });
                  }}
                  placeholder="例如：最小改动, 彻底重构, 仅补测试"
                  className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px]"
                />
              </div>
            )}
          </div>
        );
      })}

      {(node.inputSchema ?? []).length === 0 && (
        <p className="rounded-xl border border-dashed border-zinc-200 py-4 text-center text-[11.5px] text-zinc-400">
          暂无自定义表单字段，默认在右侧「试运行」输入任务目标即可启动
        </p>
      )}

      <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-2.5 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-emerald-900">在日常对话中怎么调用？</span>
          <button
            type="button"
            onClick={() => {
              const cmd = `/wf ${workflowId} 你的任务描述`;
              void navigator.clipboard.writeText(cmd);
              toast.success("已复制聊天调用命令");
            }}
            className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
          >
            <Copy className="h-2.5 w-2.5" />
            <span>复制命令</span>
          </button>
        </div>
        <code className="mt-1 block rounded-lg bg-white/90 px-2 py-1 font-mono text-[10.5px] text-emerald-800">
          /wf {workflowId} &lt;任务目标&gt;
        </code>
      </div>
    </div>
  );
};
