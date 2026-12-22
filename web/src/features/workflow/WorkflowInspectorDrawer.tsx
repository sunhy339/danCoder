import React from "react";
import { FastForward, HelpCircle, Loader2, Play, Plus, RotateCcw, X, XCircle } from "lucide-react";
import type { WorkflowNodeKind, WorkflowVariableItem } from "../../lib/workflowPresets";
import {
  CoreNodeForms,
  getKindMeta,
  NODE_CONTRACT_GUIDE,
  NODE_KIND_MENU,
  NodeAdvancedSettings,
  NodeLastRunTab,
  NodeOutputSchemaSection,
  SpecialtyNodeForms,
  StartNodeForm,
  type AcpAgentStatus,
  type AcpModelOption,
  type AcpNodeRunResult,
  type AcpToolOption,
  type AcpWorkflowDefinition,
  type AcpWorkflowNode,
  type LiveNodeState,
  type WorkspaceHints,
} from "./index";

export const WorkflowFailureBanner: React.FC<{
  failedNode: AcpNodeRunResult;
  doneNodesCount: number;
  onRetryNode: (nodeId: string) => void;
  onResumeFromNode: (nodeId: string) => void;
  onInspectError: (nodeId: string) => void;
}> = ({ failedNode, doneNodesCount, onRetryNode, onResumeFromNode, onInspectError }) => (
  <div className="absolute left-1/2 top-3 z-20 flex w-[640px] max-w-[94%] -translate-x-1/2 flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-white/95 px-4 py-2.5 shadow-lg backdrop-blur-md">
    <div className="flex min-w-0 items-center gap-2">
      <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
      <div className="min-w-0 text-[12px]">
        <span className="font-semibold text-rose-700">「{failedNode.name}」执行失败</span>
        <span className="ml-1.5 text-zinc-500">
          {doneNodesCount > 0 ? `上游 ${doneNodesCount} 个已成功节点的结果已保留，无需从头重跑` : "可检查报错或调整参数后单独重试"}
        </span>
      </div>
    </div>
    <div className="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        onClick={() => onRetryNode(failedNode.nodeId)}
        className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
      >
        <RotateCcw className="h-3 w-3" />
        <span>仅重跑此节点</span>
      </button>
      <button
        type="button"
        onClick={() => onResumeFromNode(failedNode.nodeId)}
        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
      >
        <FastForward className="h-3 w-3" />
        <span>从此继续跑完后续</span>
      </button>
      <button
        type="button"
        onClick={() => onInspectError(failedNode.nodeId)}
        className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
      >
        看报错
      </button>
    </div>
  </div>
);

interface WorkflowInspectorDrawerProps {
  draft: AcpWorkflowDefinition;
  selectedNode: AcpWorkflowNode;
  selectedKind: WorkflowNodeKind;
  selectedResult?: AcpNodeRunResult;
  downstreamNodes: AcpWorkflowNode[];
  inputKeyRefs: Record<string, AcpWorkflowNode[]>;
  agents: AcpAgentStatus[];
  availableModels: AcpModelOption[];
  availableTools: AcpToolOption[];
  defaultModel: string;
  hints: WorkspaceHints;
  availableVars: WorkflowVariableItem[];
  liveResults: Record<string, AcpNodeRunResult>;
  liveStates: Record<string, LiveNodeState>;
  liveProgress: Record<string, string>;
  liveProgressLogs: Record<string, string[]>;
  goal: string;
  formInputs: Record<string, string>;
  testingNodeId: string | null;
  inspectorTab: "settings" | "last_run";
  showNodeHelp: boolean;
  showOutputSchema: boolean;
  showAdvancedSection: boolean;
  nextStepMenuOpen: boolean;
  mockUpstream: string;
  showRenderedInput: boolean;
  outputViewMode: "markdown" | "raw";
  isPinned: boolean;
  onSetInspectorTab: (tab: "settings" | "last_run") => void;
  onToggleNodeHelp: () => void;
  onToggleOutputSchema: () => void;
  onToggleAdvancedSection: () => void;
  onOpenAdvancedRetry: () => void;
  onToggleNextStepMenu: () => void;
  onCloseNextStepMenu: () => void;
  onClose: () => void;
  onSelectNode: (id: string) => void;
  onUpdateNode: (nodeId: string, patch: Partial<AcpWorkflowNode>) => void;
  onToggleDep: (node: AcpWorkflowNode, depId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onCreateNode: (kind: WorkflowNodeKind, parentId?: string) => void;
  onTestNode: (nodeId: string, overrides?: { mockUpstreamByNode?: Record<string, string>; mockStructuredByNode?: Record<string, Record<string, unknown>> }) => void;
  onResumeFromNode: (nodeId: string) => void;
  onChangeMockUpstream: (val: string) => void;
  onToggleRenderedInput: () => void;
  onToggleOutputViewMode: () => void;
  onTogglePin: () => void;
}

export const WorkflowInspectorDrawer: React.FC<WorkflowInspectorDrawerProps> = (p) => {
  const { selectedNode, selectedKind, selectedResult, downstreamNodes } = p;
  return (
    <div className="flex w-[408px] shrink-0 flex-col border-l border-zinc-200 bg-white shadow-lg">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold text-zinc-900">{selectedNode.name}</div>
          <div className="font-mono text-[10.5px] text-zinc-400">{getKindMeta(selectedKind).label}</div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="查看节点说明"
            onClick={p.onToggleNodeHelp}
            className={`rounded-lg p-1 cursor-pointer ${p.showNodeHelp ? "bg-blue-50 text-blue-600" : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"}`}
          >
            <HelpCircle className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={Boolean(p.testingNodeId)}
            onClick={() => p.onTestNode(selectedNode.id)}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11.5px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
          >
            {p.testingNodeId === selectedNode.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
            <span>单步试跑</span>
          </button>
          <button type="button" onClick={p.onClose} className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex items-center gap-5 border-b border-zinc-200 bg-white px-4 pt-2.5 text-[12.5px]">
        {(
          [
            { id: "settings", label: "设置" },
            { id: "last_run", label: selectedResult ? "上次运行 ●" : "上次运行" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => p.onSetInspectorTab(t.id)}
            className={`border-b-2 pb-2 font-semibold transition-colors cursor-pointer ${
              p.inspectorTab === t.id ? "border-blue-600 text-zinc-900" : "border-transparent text-zinc-400 hover:text-zinc-700"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {p.inspectorTab === "settings" && (
          <>
            {p.showNodeHelp && (
              <div className="space-y-1.5 rounded-xl border border-blue-100 bg-blue-50/50 p-2.5 text-[11px] leading-relaxed text-zinc-600">
                <div>
                  <span className="mr-1.5 rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-zinc-700">说明</span>
                  {NODE_CONTRACT_GUIDE[selectedKind].what}
                </div>
                <div>
                  <span className="mr-1.5 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">输入</span>
                  {NODE_CONTRACT_GUIDE[selectedKind].input}
                </div>
                <div>
                  <span className="mr-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">输出</span>
                  {NODE_CONTRACT_GUIDE[selectedKind].output}
                </div>
              </div>
            )}

            {((selectedNode.dependsOn?.length ?? 0) > 0 || downstreamNodes.length > 0) && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-zinc-100 bg-zinc-50/70 px-2.5 py-1.5 text-[10.5px]">
                {(selectedNode.dependsOn?.length ?? 0) > 0 && (
                  <>
                    <span className="text-zinc-400">来自</span>
                    {selectedNode.dependsOn!.map((depId) => {
                      const depNode = p.draft.nodes.find((n) => n.id === depId);
                      return (
                        <button
                          key={depId}
                          type="button"
                          onClick={() => p.onSelectNode(depId)}
                          className="rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 font-medium text-zinc-700 hover:border-indigo-300 hover:text-indigo-700 cursor-pointer"
                        >
                          {depNode?.name ?? depId}
                        </button>
                      );
                    })}
                  </>
                )}
                {downstreamNodes.length > 0 && (
                  <>
                    <span className="text-zinc-400">→ 流向</span>
                    {downstreamNodes.map((dn) => (
                      <button
                        key={dn.id}
                        type="button"
                        onClick={() => p.onSelectNode(dn.id)}
                        className="rounded-md border border-emerald-200 bg-emerald-50/60 px-1.5 py-0.5 font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                      >
                        {dn.name}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-500">节点名称</label>
              <input
                type="text"
                value={selectedNode.name}
                onChange={(e) => p.onUpdateNode(selectedNode.id, { name: e.target.value })}
                className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 text-[12.5px] text-zinc-900 outline-none focus:border-zinc-400"
              />
            </div>

            {selectedKind === "start" && (
              <StartNodeForm
                workflowId={p.draft.id}
                node={selectedNode}
                inputKeyRefs={p.inputKeyRefs}
                onUpdateNode={p.onUpdateNode}
                onSelectNode={p.onSelectNode}
              />
            )}

            <CoreNodeForms
              node={selectedNode}
              kind={selectedKind}
              allNodes={p.draft.nodes}
              agents={p.agents}
              availableModels={p.availableModels}
              defaultModel={p.defaultModel}
              hints={p.hints}
              availableVars={p.availableVars}
              onUpdateNode={p.onUpdateNode}
            />

            <SpecialtyNodeForms
              node={selectedNode}
              kind={selectedKind}
              availableTools={p.availableTools}
              availableVars={p.availableVars}
              onUpdateNode={p.onUpdateNode}
            />

            {selectedKind !== "start" && (
              <NodeOutputSchemaSection
                node={selectedNode}
                kind={selectedKind}
                allNodes={p.draft.nodes}
                open={p.showOutputSchema}
                onToggle={p.onToggleOutputSchema}
              />
            )}

            <NodeAdvancedSettings
              node={selectedNode}
              kind={selectedKind}
              allNodes={p.draft.nodes}
              agents={p.agents}
              hints={p.hints}
              availableVars={p.availableVars}
              open={p.showAdvancedSection}
              onToggle={p.onToggleAdvancedSection}
              onUpdateNode={p.onUpdateNode}
              onToggleDep={p.onToggleDep}
              onDeleteNode={p.onDeleteNode}
            />

            {selectedKind !== "end" && (
              <div className="space-y-2 border-t border-zinc-100 pt-3">
                <div>
                  <div className="text-[12px] font-semibold text-zinc-800">下一步</div>
                  <div className="text-[10.5px] text-zinc-400">查看或添加此工作流中的下一个节点</div>
                </div>
                <div className="space-y-1.5">
                  {downstreamNodes.map((dn) => (
                    <button
                      key={dn.id}
                      type="button"
                      onClick={() => p.onSelectNode(dn.id)}
                      className="flex w-full items-center justify-between rounded-xl border border-zinc-200 bg-white px-3 py-2 text-left text-[12px] font-medium text-zinc-800 shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:border-blue-300 hover:bg-blue-50/30 cursor-pointer"
                    >
                      <span className="truncate">{dn.name}</span>
                      <span className="font-mono text-[10px] text-zinc-400">{getKindMeta(dn.kind ?? "agent").label}</span>
                    </button>
                  ))}
                  <div className="relative">
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={p.onToggleNextStepMenu}
                        className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 py-2 text-[11.5px] font-medium text-zinc-600 hover:border-blue-400 hover:bg-blue-50/40 hover:text-blue-700 cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{downstreamNodes.length > 0 ? "添加并行下游节点" : "选择下一个节点"}</span>
                      </button>
                    </div>
                    {p.nextStepMenuOpen && (
                      <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-lg">
                        {NODE_KIND_MENU.filter((x) => x.kind !== "start").map((opt) => (
                          <button
                            key={opt.kind}
                            type="button"
                            onClick={() => {
                              p.onCloseNextStepMenu();
                              p.onCreateNode(opt.kind, selectedNode.id);
                            }}
                            className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11px] text-zinc-700 hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
                          >
                            <opt.Icon className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                            <span className="truncate">{opt.label}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {p.inspectorTab === "last_run" && (
          <NodeLastRunTab
            node={selectedNode}
            allNodes={p.draft.nodes}
            liveResults={p.liveResults}
            goal={p.goal}
            formInputs={p.formInputs}
            result={selectedResult}
            liveState={p.liveStates[selectedNode.id]}
            liveProgress={p.liveProgress[selectedNode.id]}
            liveProgressLogs={p.liveProgressLogs[selectedNode.id]}
            mockUpstream={p.mockUpstream}
            onChangeMockUpstream={p.onChangeMockUpstream}
            showRenderedInput={p.showRenderedInput}
            onToggleRenderedInput={p.onToggleRenderedInput}
            outputViewMode={p.outputViewMode}
            onToggleOutputViewMode={p.onToggleOutputViewMode}
            isPinned={p.isPinned}
            onTogglePin={p.onTogglePin}
            onTestNode={p.onTestNode}
            onResumeFromNode={p.onResumeFromNode}
            onOpenAdvancedRetry={p.onOpenAdvancedRetry}
          />
        )}
      </div>
    </div>
  );
};
