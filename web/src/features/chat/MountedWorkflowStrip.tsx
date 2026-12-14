import React from "react";
import { Loader2, Sparkles, Workflow, X } from "lucide-react";
import { Dropdown } from "../../components/Dropdown";
import { EngineSwitcherBar } from "./EngineSwitcherBar";

export interface MountedStartField {
  key: string;
  label?: string;
  type?: string;
  options?: string[];
  defaultValue?: string;
  placeholder?: string;
}

export interface MountedWorkflowInfo {
  id: string;
  name: string;
  nodes: unknown[];
}

export interface MountedWorkflowStripProps {
  wfLiveRunning: boolean;
  wfLiveName: string;
  wfLiveStates: Record<string, string>;
  wfLiveLogs: Record<string, string[]>;
  wfLiveProgress: Record<string, string>;
  onOpenWorkflowPane?: () => void;

  mountedAcpAgent: { id: string; name: string } | null;
  onSelectAcpAgent?: (agent: { id: string; name: string } | null) => void;
  onClearAcpAgent: () => void;

  mountedWorkflow: MountedWorkflowInfo | null;
  mountedStartFields: MountedStartField[];
  mountedWfInputs: Record<string, string>;
  setMountedWfInputs: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onOpenWorkflowStudio?: (workflowId?: string) => void;
  onClearWorkflow: () => void;
  reportError: (msg: string) => void;
}

export const MountedWorkflowStrip: React.FC<MountedWorkflowStripProps> = ({
  wfLiveRunning,
  wfLiveName,
  wfLiveStates,
  wfLiveLogs,
  wfLiveProgress,
  onOpenWorkflowPane,
  mountedAcpAgent,
  onSelectAcpAgent,
  onClearAcpAgent,
  mountedWorkflow,
  mountedStartFields,
  mountedWfInputs,
  setMountedWfInputs,
  onOpenWorkflowStudio,
  onClearWorkflow,
  reportError,
}) => (
  <>
    <EngineSwitcherBar mountedAcpAgent={mountedAcpAgent} onSelectAcpAgent={onSelectAcpAgent} />
    {/* In-chat Live Workflow Progress Card */}
    {wfLiveRunning && (
      <div className="mb-2 space-y-1.5 rounded-xl border border-blue-200 bg-blue-50/50 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-blue-900">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
            <span className="truncate">正在运行工作流：{wfLiveName || "ACP 编排"}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onOpenWorkflowPane && (
              <button
                type="button"
                onClick={onOpenWorkflowPane}
                className="rounded-md border border-blue-200 bg-white px-1.5 py-0.5 text-[10.5px] text-blue-700 hover:bg-blue-100 cursor-pointer"
              >
                详情
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void fetch("/api/acp/pipeline/cancel", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({}),
                }).catch(() => {});
              }}
              className="rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10.5px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
            >
              停止
            </button>
          </div>
        </div>
        <div className="space-y-1">
          {Object.entries(wfLiveStates).map(([nid, st]) => {
            const logs = wfLiveLogs[nid];
            const latest = logs?.[logs.length - 1] ?? wfLiveProgress[nid];
            return (
              <div key={nid} className="flex items-center justify-between gap-2 rounded-lg bg-white/90 px-2 py-1 text-[11px]">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span>{st === "running" ? "🔄" : st === "done" ? "✅" : st === "error" ? "❌" : "⏳"}</span>
                  <span className="shrink-0 font-mono font-medium text-zinc-800">{nid}</span>
                  {latest && <span className="truncate text-zinc-500">{latest}</span>}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    )}

    {/* Mounted Standalone ACP Agent Strip */}
    {mountedAcpAgent && (
      <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200/90 bg-amber-50/50 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-amber-900">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span className="truncate">单独 ACP 模式：{mountedAcpAgent.name}</span>
          <span className="shrink-0 font-mono text-[10px] font-normal text-amber-700">
            /acp run {mountedAcpAgent.id}
          </span>
        </div>
        <button
          type="button"
          title="退出 ACP 单步模式"
          onClick={onClearAcpAgent}
          className="rounded-md p-0.5 text-amber-500 hover:bg-amber-100 hover:text-amber-800 cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    )}

    {/* Mounted Workflow Strip (zero-friction Chat <-> Workflow trigger with inline Start params) */}
    {mountedWorkflow && (
      <div className="mb-2 space-y-2 rounded-xl border border-indigo-200/90 bg-indigo-50/50 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-indigo-900">
            <Workflow className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
            <span className="truncate">工作流模式：{mountedWorkflow.name}</span>
            <span className="shrink-0 rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px] font-normal text-indigo-600">
              {mountedWorkflow.nodes.length} 节点
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {onOpenWorkflowStudio && (
              <button
                type="button"
                onClick={() => onOpenWorkflowStudio(mountedWorkflow.id)}
                className="rounded-md border border-indigo-200 bg-white px-1.5 py-0.5 text-[10.5px] text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                去画布编辑
              </button>
            )}
            <button
              type="button"
              title="退出工作流模式"
              onClick={onClearWorkflow}
              className="rounded-md p-0.5 text-indigo-400 hover:bg-indigo-100 hover:text-indigo-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        {mountedStartFields.length > 0 && (
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {mountedStartFields.map((f) => (
              <div key={f.key} className="flex items-center gap-1.5 rounded-lg border border-indigo-200/70 bg-white px-2 py-1">
                <span className="shrink-0 text-[10.5px] font-medium text-zinc-500">{f.label || f.key}:</span>
                {f.type === "select" && Array.isArray(f.options) && f.options.length > 0 ? (
                  <div className="min-w-0 flex-1">
                    <Dropdown
                      value={mountedWfInputs[f.key] ?? f.defaultValue ?? f.options[0] ?? ""}
                      onChange={(v) => setMountedWfInputs((prev) => ({ ...prev, [f.key]: v }))}
                      direction="up"
                      maxWidthClass="max-w-none"
                      triggerClassName="border-0 bg-transparent px-1 py-0 text-[11px] font-normal text-zinc-800 hover:bg-indigo-50/60 rounded-md"
                      menuClassName="w-[240px]"
                      options={f.options.map((opt) => ({ value: opt, label: opt }))}
                    />
                  </div>
                ) : f.type === "file" ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    <input
                      type="text"
                      value={mountedWfInputs[f.key] ?? ""}
                      onChange={(e) => setMountedWfInputs((prev) => ({ ...prev, [f.key]: e.target.value }))}
                      placeholder={f.placeholder || "上传或填路径..."}
                      className="min-w-0 flex-1 bg-transparent font-mono text-[10.5px] text-zinc-800 placeholder:text-zinc-400 outline-none"
                    />
                    <label className="shrink-0 cursor-pointer rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-100">
                      上传
                      <input
                        type="file"
                        className="hidden"
                        onChange={async (e) => {
                          const picked = e.target.files?.[0];
                          e.target.value = "";
                          if (!picked) return;
                          try {
                            const dataBase64 = await new Promise<string>((resolve, reject) => {
                              const reader = new FileReader();
                              reader.onload = () => resolve(String(reader.result ?? ""));
                              reader.onerror = () => reject(new Error("读取失败"));
                              reader.readAsDataURL(picked);
                            });
                            const res = await fetch("/api/acp/upload", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ name: picked.name, mimeType: picked.type, dataBase64 }),
                            });
                            const d = await res.json();
                            if (res.ok && d.ok && d.path) {
                              setMountedWfInputs((prev) => ({ ...prev, [f.key]: String(d.path) }));
                            } else {
                              reportError(d.error || `文件上传失败 (HTTP ${res.status})`);
                            }
                          } catch (err) {
                            reportError((err as Error).message || "文件上传失败");
                          }
                        }}
                      />
                    </label>
                  </div>
                ) : f.type === "boolean" ? (
                  <label className="inline-flex items-center gap-1 text-[11px] text-zinc-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={(mountedWfInputs[f.key] ?? f.defaultValue ?? "") === "true"}
                      onChange={(e) =>
                        setMountedWfInputs((prev) => ({ ...prev, [f.key]: e.target.checked ? "true" : "false" }))
                      }
                    />
                    <span>{(mountedWfInputs[f.key] ?? f.defaultValue ?? "") === "true" ? "是" : "否"}</span>
                  </label>
                ) : (
                  <input
                    type="text"
                    value={mountedWfInputs[f.key] ?? ""}
                    onChange={(e) => setMountedWfInputs((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    placeholder={f.placeholder || (f.defaultValue ? `默认 ${f.defaultValue}` : "可选")}
                    className="min-w-0 flex-1 bg-transparent text-[11px] text-zinc-800 placeholder:text-zinc-400 outline-none"
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    )}
  </>
);
