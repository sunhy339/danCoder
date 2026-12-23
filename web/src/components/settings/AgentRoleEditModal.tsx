import React from "react";
import { Folder, Loader2, User } from "lucide-react";
import { Dropdown } from "../Dropdown";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import {
  ALL_BUILTIN_TOOL_NAMES,
  type AgentColorId,
  type AgentEffortPref,
  type AgentRoleItem,
} from "./agentRoleMeta";

export interface AgentRoleEditModalProps {
  modalOpen: boolean;
  setModalOpen: (v: boolean) => void;
  editingAgent: AgentRoleItem | null;
  scope: "project" | "user";
  setScope: (v: "project" | "user") => void;
  name: string;
  setName: (v: string) => void;
  description: string;
  setDescription: (v: string) => void;
  systemPrompt: string;
  setSystemPrompt: (v: string) => void;
  model: string;
  setModel: (v: string) => void;
  effort: AgentEffortPref;
  setEffort: (v: AgentEffortPref) => void;
  toolMode: "all" | "readonly" | "custom";
  setToolMode: (v: "all" | "readonly" | "custom") => void;
  customTools: string[];
  setCustomTools: React.Dispatch<React.SetStateAction<string[]>>;
  color: AgentColorId;
  setColor: (v: AgentColorId) => void;
  modelOptions: Array<{ value: string; label: string }>;
  effortOptions: Array<{ value: string; label: string }>;
  colorOptions: Array<{ value: AgentColorId; label: string; dotClass: string }>;
  saving: boolean;
  saveAgent: () => Promise<void>;
}

export const AgentRoleEditModal: React.FC<AgentRoleEditModalProps> = ({
  modalOpen, setModalOpen, editingAgent, scope, setScope, name, setName,
  description, setDescription, systemPrompt, setSystemPrompt,
  model, setModel, effort, setEffort, toolMode, setToolMode,
  customTools, setCustomTools, color, setColor,
  modelOptions, effortOptions, colorOptions, saving, saveAgent,
}) => (
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-xl p-0 overflow-hidden">
          <div className="border-b border-zinc-100 px-6 py-4">
            <DialogTitle className="text-[17px] font-semibold text-zinc-900">
              {editingAgent ? `编辑 Agent · ${editingAgent.name}` : "创建 Agent"}
            </DialogTitle>
          </div>

          <div className="max-h-[75vh] overflow-y-auto px-6 py-4 space-y-4">
            {/* Scope Selector */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">
                配置范围 <span className="text-rose-500">*</span>
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                {[
                  { id: "user" as const, label: "用户", icon: <User className="h-4 w-4" /> },
                  { id: "project" as const, label: "项目", icon: <Folder className="h-4 w-4" /> },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setScope(opt.id)}
                    className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] font-medium transition-all cursor-pointer ${
                      scope === opt.id
                        ? "border-blue-500 bg-blue-50/50 text-zinc-900 ring-1 ring-blue-500/20"
                        : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                    }`}
                  >
                    <span className={scope === opt.id ? "text-blue-600" : "text-zinc-400"}>{opt.icon}</span>
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Name */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">
                名称 <span className="text-rose-500">*</span>
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="code-reviewer"
                className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[13px] text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>

            {/* Description */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">
                描述 <span className="text-rose-500">*</span>
              </label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="说明主 Agent 应在什么场景下委派给它。"
                className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[13px] text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>

            {/* System Prompt */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">
                系统提示词 <span className="text-rose-500">*</span>
              </label>
              <textarea
                rows={5}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder="定义这个 Agent 的职责、边界和预期输出。"
                className="w-full resize-y rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[13px] leading-relaxed text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>

            {/* Model + Reasoning Effort */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">模型</label>
                <Dropdown
                  value={model}
                  options={modelOptions}
                  onChange={setModel}
                  searchable
                  maxWidthClass="max-w-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">思考强度</label>
                <Dropdown
                  value={effort}
                  options={effortOptions}
                  onChange={(v) => setEffort(v as AgentEffortPref)}
                  maxWidthClass="max-w-none"
                />
              </div>
            </div>

            {/* Tools */}
            <div className="space-y-2">
              <label className="block text-[12.5px] font-medium text-zinc-700">工具</label>
              <Dropdown
                value={toolMode}
                options={[
                  { value: "all", label: "全部工具", description: "不限制工具，该 Agent 可使用全部内置工具" },
                  { value: "readonly", label: "仅只读探索工具", description: "仅允许 read_file / glob / grep / list_dir" },
                  { value: "custom", label: "自定义工具白名单", description: "手动勾选允许使用的工具" },
                ]}
                onChange={(v) => setToolMode(v as "all" | "readonly" | "custom")}
                maxWidthClass="max-w-none"
              />
              {toolMode === "custom" && (
                <div className="flex flex-wrap gap-1.5 rounded-xl border border-zinc-200 bg-[#FAFAFA] p-2.5">
                  {ALL_BUILTIN_TOOL_NAMES.map((t) => {
                    const checked = customTools.includes(t);
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() =>
                          setCustomTools((prev) =>
                            prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t],
                          )
                        }
                        className={`rounded-lg border px-2 py-1 font-mono text-[11.5px] transition-colors cursor-pointer ${
                          checked
                            ? "border-zinc-900 bg-zinc-900 text-white"
                            : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
                        }`}
                      >
                        {t}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Color */}
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-zinc-700">颜色</label>
              <Dropdown
                value={color}
                options={colorOptions}
                onChange={(v) => setColor(v as AgentColorId)}
                maxWidthClass="max-w-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-zinc-100 bg-[#FAFAFA] px-6 py-3.5">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-xl border border-zinc-200 bg-white px-4 py-1.5 text-[13px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving || !name.trim() || !systemPrompt.trim()}
              onClick={() => void saveAgent()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-1.5 text-[13px] font-medium text-white hover:bg-zinc-800 disabled:opacity-45 cursor-pointer"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>保存</span>
            </button>
          </div>
        </DialogContent>
      </Dialog>
);
