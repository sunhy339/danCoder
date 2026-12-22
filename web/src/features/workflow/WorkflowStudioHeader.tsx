import React from "react";
import { Download, FileText, History, Loader2, Play, Save, Trash2, Upload, Workflow } from "lucide-react";
import { toast } from "sonner";
import { Dropdown, type DropdownOption } from "../../components/Dropdown";
import type { AcpAgentStatus, AcpPipelineRunReport, AcpWorkflowDefinition } from "./index";

interface WorkflowStudioHeaderProps {
  draft: AcpWorkflowDefinition;
  workflows: AcpWorkflowDefinition[];
  workflowDropdownOptions: DropdownOption[];
  agents: AcpAgentStatus[];
  availableAgentsCount: number;
  previewOpen: boolean;
  running: boolean;
  lastRunReport: AcpPipelineRunReport | null;
  resultDrawerOpen: boolean;
  historyOpen: boolean;
  runHistoryCount: number;
  saving: boolean;
  confirmDeleteWf: boolean;
  onSelectWorkflow: (wfId: string) => void;
  onChangeName: (name: string) => void;
  onTogglePreview: () => void;
  onToggleResultDrawer: () => void;
  onToggleHistory: () => void;
  onImportWorkflow: (wf: AcpWorkflowDefinition) => void;
  onCreateBlank: () => void;
  onSaveWorkflow: () => void;
  onDeleteWorkflow: () => void;
  onResetConfirmDelete: () => void;
}

export const WorkflowStudioHeader: React.FC<WorkflowStudioHeaderProps> = ({
  draft,
  workflows,
  workflowDropdownOptions,
  agents,
  availableAgentsCount,
  previewOpen,
  running,
  lastRunReport,
  resultDrawerOpen,
  historyOpen,
  runHistoryCount,
  saving,
  confirmDeleteWf,
  onSelectWorkflow,
  onChangeName,
  onTogglePreview,
  onToggleResultDrawer,
  onToggleHistory,
  onImportWorkflow,
  onCreateBlank,
  onSaveWorkflow,
  onDeleteWorkflow,
  onResetConfirmDelete,
}) => {
  return (
    <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-zinc-200/90 bg-white px-3.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white">
          <Workflow className="h-4 w-4" />
        </div>
        <Dropdown
          searchable
          maxWidthClass="max-w-[230px]"
          value={workflows.some((w) => w.id === draft.id) ? draft.id : "__unsaved__"}
          options={workflowDropdownOptions}
          onChange={(val) => { if (val && val !== "__unsaved__") onSelectWorkflow(val); }}
        />
        <input
          type="text"
          value={draft.name}
          onChange={(e) => onChangeName(e.target.value)}
          title="点击修改当前工作流名称"
          className="min-w-[110px] max-w-[210px] flex-1 truncate rounded-lg border border-transparent bg-transparent px-2 py-1 text-[12.5px] font-semibold text-zinc-900 outline-none hover:border-zinc-200 focus:border-zinc-300 focus:bg-white"
        />
        {agents.length > 0 && (
          <span
            title={agents.map((a) => `${a.available ? "●" : "○"} ${a.id} (${a.name})`).join("\n")}
            className="hidden shrink-0 items-center gap-1.5 rounded-full border border-zinc-200/80 bg-zinc-50 px-2.5 py-0.5 text-[11px] font-medium text-zinc-600 lg:inline-flex"
          >
            <span className={`h-1.5 w-1.5 rounded-full ${availableAgentsCount > 0 ? "bg-emerald-500" : "bg-zinc-300"}`} />
            <span>{availableAgentsCount}/{agents.length} 底座</span>
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
        <button
          type="button"
          onClick={onTogglePreview}
          className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 text-[12px] font-medium cursor-pointer transition-colors ${
            previewOpen ? "border border-emerald-300 bg-emerald-50 text-emerald-700" : "bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs"
          }`}
        >
          {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
          <span>{running ? "运行中..." : "试运行"}</span>
        </button>
        {lastRunReport && (
          <button
            type="button"
            onClick={onToggleResultDrawer}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-medium cursor-pointer ${
              resultDrawerOpen
                ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                : lastRunReport.ok
                  ? "border-emerald-200 bg-emerald-50/70 text-emerald-700 hover:bg-emerald-50"
                  : "border-rose-200 bg-rose-50/70 text-rose-700 hover:bg-rose-50"
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>结果</span>
          </button>
        )}
        <button
          type="button"
          onClick={onToggleHistory}
          title={`运行历史 (${runHistoryCount})`}
          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] cursor-pointer ${
            historyOpen ? "border-indigo-300 bg-indigo-50 font-medium text-indigo-700" : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
          }`}
        >
          <History className="h-3.5 w-3.5" />
          <span>历史 ({runHistoryCount})</span>
        </button>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(JSON.stringify(draft, null, 2));
            toast.success("已复制当前编排图 JSON 到剪贴板");
          }}
          title="导出当前编排图为 JSON"
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={async () => {
            try {
              const raw = await navigator.clipboard.readText();
              const parsed = JSON.parse(raw) as AcpWorkflowDefinition;
              if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) {
                toast.error("剪贴板内容不是有效的编排图 JSON");
                return;
              }
              onImportWorkflow({
                id: parsed.id || `imported-${Date.now().toString(36).slice(-4)}`,
                name: parsed.name || "导入的编排图",
                description: parsed.description || "",
                nodes: parsed.nodes,
                builtin: false,
              });
              toast.success(`已导入 ${parsed.nodes.length} 个节点的编排图`);
            } catch {
              toast.error("请先复制有效的编排图 JSON 到剪贴板再点导入");
            }
          }}
          title="从剪贴板 JSON 导入编排图"
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 cursor-pointer"
        >
          <Upload className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onCreateBlank}
          className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
        >
          新建空白
        </button>
        <button
          type="button"
          onClick={onSaveWorkflow}
          disabled={saving}
          className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
        >
          <Save className="h-3.5 w-3.5" />
          <span>{saving ? "保存中..." : "保存模板"}</span>
        </button>
        {!draft.builtin && workflows.some((w) => w.id === draft.id) && (
          <button
            type="button"
            onClick={onDeleteWorkflow}
            onMouseLeave={onResetConfirmDelete}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] cursor-pointer ${
              confirmDeleteWf ? "border-rose-300 bg-rose-50 text-rose-700" : "border-zinc-200 bg-white text-zinc-500 hover:text-rose-600"
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{confirmDeleteWf ? "确认删除" : "删除"}</span>
          </button>
        )}
      </div>
    </div>
  );
};
