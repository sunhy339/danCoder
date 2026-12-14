import React, { useMemo, useState } from "react";
import { AlertTriangle, Eye, History, Loader2, Play } from "lucide-react";
import type { AcpNodeRunResult, AcpWorkflowNode } from "../types";

export interface NodeTestInputOverrides {
  mockUpstreamByNode?: Record<string, string>;
  mockStructuredByNode?: Record<string, Record<string, unknown>>;
}

interface PreviewReport {
  maskedPrompt: string;
  resolvedVariables: Array<{ token: string; valuePreview: string; masked: boolean }>;
  missingVariables: string[];
}

export interface NodeTestInputPanelProps {
  node: AcpWorkflowNode;
  allNodes: AcpWorkflowNode[];
  liveResults: Record<string, AcpNodeRunResult>;
  goal: string;
  formInputs: Record<string, string>;
  mockUpstream: string;
  onChangeMockUpstream: (val: string) => void;
  onTestNode: (nodeId: string, overrides?: NodeTestInputOverrides) => void;
}

export const NodeTestInputPanel: React.FC<NodeTestInputPanelProps> = ({
  node,
  allNodes,
  liveResults,
  goal,
  formInputs,
  mockUpstream,
  onChangeMockUpstream,
  onTestNode,
}) => {
  const deps = useMemo(() => node.dependsOn ?? [], [node.dependsOn]);
  const [byNodeText, setByNodeText] = useState<Record<string, string>>({});
  const [byNodeStructured, setByNodeStructured] = useState<Record<string, Record<string, unknown>>>({});
  const [preview, setPreview] = useState<PreviewReport | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const hasHistoricalSnapshot = useMemo(
    () => deps.some((id) => Boolean(liveResults[id]?.output || liveResults[id]?.outputs)),
    [deps, liveResults],
  );

  const buildOverrides = (): NodeTestInputOverrides => {
    const cleanText: Record<string, string> = {};
    for (const [k, v] of Object.entries(byNodeText)) {
      if (v.trim()) cleanText[k] = v;
    }
    return {
      mockUpstreamByNode: Object.keys(cleanText).length > 0 ? cleanText : undefined,
      mockStructuredByNode: Object.keys(byNodeStructured).length > 0 ? byNodeStructured : undefined,
    };
  };

  const handleLoadFromSnapshot = () => {
    const nextText: Record<string, string> = {};
    const nextStruct: Record<string, Record<string, unknown>> = {};
    for (const depId of deps) {
      const res = liveResults[depId];
      if (!res) continue;
      if (res.output) nextText[depId] = res.output;
      if (res.outputs) nextStruct[depId] = res.outputs;
    }
    setByNodeText(nextText);
    setByNodeStructured(nextStruct);
    setPreview(null);
  };

  const handlePreview = async () => {
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const overrides = buildOverrides();
      const res = await fetch("/api/acp/node/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          node,
          goal: goal.trim() || "单步试跑测试目标",
          inputs: formInputs,
          mockUpstream: mockUpstream.trim() || undefined,
          mockUpstreamByNode: overrides.mockUpstreamByNode,
          mockStructuredByNode: overrides.mockStructuredByNode,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; preview?: PreviewReport; error?: string };
      if (!res.ok || !json.ok || !json.preview) {
        setPreviewError(json.error || "预览变量解析失败");
      } else {
        setPreview(json.preview);
      }
    } catch (err) {
      setPreviewError((err as Error).message || "预览请求失败");
    } finally {
      setPreviewLoading(false);
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/60 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-zinc-700">单步试跑输入（与正式运行共用变量解析）</span>
        {hasHistoricalSnapshot && (
          <button
            type="button"
            onClick={handleLoadFromSnapshot}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
          >
            <History className="h-3 w-3" />
            从上次运行填充快照
          </button>
        )}
      </div>

      {deps.length > 0 ? (
        <div className="space-y-1.5">
          {deps.map((depId) => {
            const depNode = allNodes.find((n) => n.id === depId);
            const structKeys = Object.keys(byNodeStructured[depId] ?? {});
            return (
              <div key={depId} className="space-y-0.5">
                <div className="flex items-center justify-between text-[10.5px] text-zinc-500">
                  <span>
                    上游 <strong className="text-zinc-700">{depNode?.name || depId}</strong> (<code>{depId}</code>)
                  </span>
                  {structKeys.length > 0 && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0 font-mono text-[9.5px] text-emerald-700">
                      含结构化字段: {structKeys.slice(0, 4).join(", ")}
                    </span>
                  )}
                </div>
                <textarea
                  rows={2}
                  value={byNodeText[depId] ?? ""}
                  onChange={(e) => setByNodeText((prev) => ({ ...prev, [depId]: e.target.value }))}
                  placeholder={`填入 {{node.${depId}.text}} / {{prev_output}} 模拟值...`}
                  className="w-full rounded-lg border border-zinc-200 bg-white p-1.5 font-mono text-[11px] outline-none focus:border-zinc-400"
                />
              </div>
            );
          })}
        </div>
      ) : (
        <textarea
          rows={2}
          value={mockUpstream}
          onChange={(e) => onChangeMockUpstream(e.target.value)}
          placeholder="可选：替代 {{prev_output}} 的模拟上游文本..."
          className="w-full rounded-lg border border-zinc-200 bg-white p-1.5 font-mono text-[11px] outline-none focus:border-zinc-400"
        />
      )}

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => void handlePreview()}
          disabled={previewLoading}
          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 cursor-pointer"
        >
          {previewLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Eye className="h-3 w-3" />}
          预览变量与提示词
        </button>
        <button
          type="button"
          onClick={() => onTestNode(node.id, buildOverrides())}
          className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
        >
          <Play className="h-3 w-3" />
          以此快照试跑
        </button>
      </div>

      {previewError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] text-rose-700">{previewError}</div>
      )}

      {preview && (
        <div className="space-y-1.5 rounded-lg border border-zinc-200 bg-white p-2 text-[11px]">
          {preview.missingVariables.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-1.5 text-amber-900">
              <div className="flex items-center gap-1 font-semibold">
                <AlertTriangle className="h-3 w-3 shrink-0 text-amber-600" />
                未提供的变量（不会假装命中）：
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {preview.missingVariables.map((v) => (
                  <code key={v} className="rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-950">
                    {v}
                  </code>
                ))}
              </div>
            </div>
          )}

          {preview.resolvedVariables.length > 0 && (
            <div className="space-y-0.5">
              <div className="text-[10.5px] font-medium text-zinc-500">已解析变量（敏感凭据已遮蔽）：</div>
              {preview.resolvedVariables.map((v) => (
                <div key={v.token} className="flex items-baseline gap-1.5 font-mono text-[10px]">
                  <span className="shrink-0 text-indigo-700">{v.token}</span>
                  <span className="truncate text-zinc-600">= {v.valuePreview || "(空)"}</span>
                </div>
              ))}
            </div>
          )}

          <div>
            <div className="mb-0.5 text-[10.5px] font-medium text-zinc-500">最终提示词预览（凭据已遮蔽）：</div>
            <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded border border-zinc-100 bg-zinc-50 p-1.5 font-mono text-[10px] text-zinc-700">
              {preview.maskedPrompt}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
