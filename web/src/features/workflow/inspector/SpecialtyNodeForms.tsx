import React from "react";
import { Dropdown } from "../../../components/Dropdown";
import { buildDefaultToolArgsJson, ToolArgsFormEditor } from "../../../components/ui/ToolArgsFormEditor";
import { VariablePromptEditor } from "../../../components/ui/VariablePromptEditor";
import { VariableSelector } from "../../../components/ui/VariableSelector";
import type { WorkflowNodeKind, WorkflowVariableItem } from "../../../lib/workflowPresets";
import { IMAGE_SIZE_PRESET_SET, IMAGE_SIZE_PRESETS } from "../nodeCatalog";
import type { AcpToolOption, AcpWorkflowNode } from "../types";

export interface SpecialtyNodeFormsProps {
  node: AcpWorkflowNode;
  kind: WorkflowNodeKind;
  availableTools: AcpToolOption[];
  availableVars: WorkflowVariableItem[];
  onUpdateNode: (nodeId: string, patch: Partial<AcpWorkflowNode>) => void;
}

export const SpecialtyNodeForms: React.FC<SpecialtyNodeFormsProps> = ({
  node,
  kind,
  availableTools,
  availableVars,
  onUpdateNode,
}) => {
  if (kind === "end") {
    return (
      <div className="space-y-3">
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-zinc-600">直接回复来源变量（可选，优先于下方模板）</label>
          <VariableSelector
            value={node.contextVariable}
            onChange={(next) =>
              onUpdateNode(node.id, {
                contextVariable: next || undefined,
                ...(next ? { promptTemplate: next } : {}),
              })
            }
            variables={availableVars}
            placeholder="选择某个上游节点的输出作为最终交付内容"
          />
        </div>
        <VariablePromptEditor
          value={node.promptTemplate}
          onChange={(next) => onUpdateNode(node.id, { promptTemplate: next })}
          variables={availableVars}
          placeholder="留空则默认直接输出上游汇总内容..."
          minRows={4}
        />
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-zinc-500">
            自动写入工作区文件（可选，留空则仅展示）
          </label>
          <input
            type="text"
            spellCheck={false}
            value={node.outputFilePath ?? ""}
            onChange={(e) => onUpdateNode(node.id, { outputFilePath: e.target.value })}
            placeholder="例如：reports/workflow-summary.md"
            className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] outline-none"
          />
        </div>
      </div>
    );
  }

  if (kind === "tool") {
    return (
      <div className="space-y-3">
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-zinc-500">选择要调用的 MCP 连接器或内置工具</label>
          <Dropdown
            value={node.toolName ?? ""}
            searchable={availableTools.length > 6}
            onChange={(v) => {
              const nextTool = availableTools.find((t) => t.name === v);
              const nextPatch: Partial<AcpWorkflowNode> = { toolName: v };
              const curJson = (node.toolArgsJson ?? "").trim();
              if (nextTool && (!curJson || curJson === "{}" || node.toolName !== v)) {
                nextPatch.toolArgsJson = buildDefaultToolArgsJson(nextTool);
              }
              onUpdateNode(node.id, nextPatch);
            }}
            maxWidthClass="max-w-none"
            triggerClassName="rounded-xl border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12px] font-normal"
            menuClassName="w-[300px]"
            options={[
              { value: "", label: "-- 请选择工具 --" },
              ...availableTools.map((t) => ({
                value: t.name,
                label: `${t.isMcp ? "[MCP] " : ""}${t.name}`,
                description: t.description.slice(0, 60),
              })),
            ]}
          />
        </div>
        <ToolArgsFormEditor
          tool={availableTools.find((t) => t.name === node.toolName)}
          valueJson={node.toolArgsJson ?? "{}"}
          onChangeJson={(next) => onUpdateNode(node.id, { toolArgsJson: next })}
          variables={availableVars}
        />
      </div>
    );
  }

  if (kind === "review") {
    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-orange-200 bg-orange-50/50 p-2.5 text-[11.5px] text-orange-900">
          自动调用 DanCoder 3 视角并行审查引擎（安全边界 / 逻辑架构 / 测试性能），输出结构化缺陷报告。
        </div>
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-zinc-500">Git 对比基线（可选，留空审查当前工作区改动）</label>
          <input
            type="text"
            value={node.reviewRef ?? ""}
            onChange={(e) => onUpdateNode(node.id, { reviewRef: e.target.value })}
            placeholder="例如：HEAD~1 或 main"
            className="w-full rounded-xl border border-zinc-200 px-3 py-1.5 font-mono text-[12px] outline-none"
          />
        </div>
        <label className="flex items-center gap-2 text-[12px] text-zinc-700 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(node.reviewStaged)}
            onChange={(e) => onUpdateNode(node.id, { reviewStaged: e.target.checked })}
          />
          <span>仅审查暂存区（git diff --staged）</span>
        </label>
      </div>
    );
  }

  if (kind === "http") {
    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-2.5 text-[11px] text-sky-900">
          发送 HTTP / Webhook 请求（支持飞书、钉钉、企业微信机器人或外部 API），默认拦截内网地址防 SSRF。
        </div>
        <div className="grid grid-cols-4 gap-2">
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-zinc-500">方法</label>
            <Dropdown
              value={node.httpMethod ?? "POST"}
              onChange={(v) =>
                onUpdateNode(node.id, {
                  httpMethod: v as NonNullable<AcpWorkflowNode["httpMethod"]>,
                })
              }
              maxWidthClass="max-w-none"
              triggerClassName="rounded-xl border-zinc-200 bg-white px-2 py-1.5 text-[12px] font-normal"
              menuClassName="w-[120px]"
              options={[
                { value: "POST", label: "POST" },
                { value: "GET", label: "GET" },
                { value: "PUT", label: "PUT" },
                { value: "PATCH", label: "PATCH" },
                { value: "DELETE", label: "DELETE" },
              ]}
            />
          </div>
          <div className="col-span-3 space-y-1">
            <label className="text-[11px] font-medium text-zinc-500">请求 URL</label>
            <input
              type="text"
              value={node.httpUrl ?? ""}
              onChange={(e) => onUpdateNode(node.id, { httpUrl: e.target.value })}
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
              className="w-full rounded-xl border border-zinc-200 px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
            />
          </div>
        </div>
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-zinc-500">请求头 Headers JSON（可选）</label>
          <textarea
            rows={2}
            value={node.httpHeadersJson ?? ""}
            onChange={(e) => onUpdateNode(node.id, { httpHeadersJson: e.target.value })}
            placeholder='{"Authorization": "Bearer ..."}'
            className="w-full rounded-xl border border-zinc-200 p-2 font-mono text-[11px] outline-none"
          />
        </div>
        {(node.httpMethod ?? "POST") !== "GET" && (
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-zinc-500">请求体 Body 模板（按 / 插入变量）</label>
            <VariablePromptEditor
              value={node.httpBodyTemplate ?? ""}
              onChange={(next) => onUpdateNode(node.id, { httpBodyTemplate: next })}
              variables={availableVars}
              placeholder='{"msg_type":"text","content":{"text":"{{prev_output}}"}}'
              minRows={4}
            />
          </div>
        )}
        <label className="flex items-center gap-2 text-[11px] text-zinc-600 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(node.httpAllowLocal)}
            onChange={(e) => onUpdateNode(node.id, { httpAllowLocal: e.target.checked })}
          />
          <span>允许访问本机 / 内网地址（本地调试 Webhook 时开启）</span>
        </label>
      </div>
    );
  }

  if (kind === "image_gen") {
    const curSize = (node.imageSize ?? "1024x1024").trim() || "1024x1024";
    const isCustomSize = !IMAGE_SIZE_PRESET_SET.has(curSize);
    const dimMatch = /^(\d+)\s*[xX×*]\s*(\d+)$/.exec(curSize);
    const customW = dimMatch ? dimMatch[1] : "";
    const customH = dimMatch ? dimMatch[2] : "";
    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-pink-200 bg-pink-50/50 p-2.5 text-[11px] text-pink-900">
          调用「设置 → 模型配置」中已开启的图片生成接口；生成的图片路径 <code className="font-mono">image_path</code> 与预览{" "}
          <code className="font-mono">markdown</code> 可直接被下游节点引用。
        </div>
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-500">图片尺寸</label>
              <Dropdown
                value={isCustomSize ? "__custom__" : curSize}
                onChange={(v) => {
                  if (v === "__custom__") {
                    onUpdateNode(node.id, { imageSize: isCustomSize ? curSize : "1200x800" });
                  } else {
                    onUpdateNode(node.id, { imageSize: v });
                  }
                }}
                maxWidthClass="max-w-none"
                triggerClassName="rounded-xl border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] font-normal"
                menuClassName="w-[235px]"
                options={[
                  ...IMAGE_SIZE_PRESETS,
                  { value: "__custom__", label: "自定义尺寸（宽 × 高 / 变量）..." },
                ]}
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-500">保存路径（可选）</label>
              <input
                type="text"
                spellCheck={false}
                value={node.imageOutputPath ?? ""}
                onChange={(e) => onUpdateNode(node.id, { imageOutputPath: e.target.value })}
                placeholder="留空自动保存到 assets/"
                className="w-full rounded-xl border border-zinc-200 px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
              />
            </div>
          </div>
          {isCustomSize && (
            <div className="space-y-1.5 rounded-xl border border-pink-200/70 bg-pink-50/30 p-2">
              <div className="flex items-center justify-between text-[10.5px] text-zinc-600">
                <span className="font-medium">自定义像素尺寸（或填比例 / 上游变量）</span>
                <span className="font-mono text-[10px] text-pink-700">{curSize}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={128}
                  max={4096}
                  value={customW}
                  placeholder="宽(如1200)"
                  onChange={(e) => {
                    const w = e.target.value.trim();
                    const h = customH || "800";
                    if (w) onUpdateNode(node.id, { imageSize: `${w}x${h}` });
                  }}
                  className="w-24 rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11.5px] outline-none focus:border-pink-400"
                />
                <span className="text-[11px] text-zinc-400">×</span>
                <input
                  type="number"
                  min={128}
                  max={4096}
                  value={customH}
                  placeholder="高(如800)"
                  onChange={(e) => {
                    const h = e.target.value.trim();
                    const w = customW || "1200";
                    if (h) onUpdateNode(node.id, { imageSize: `${w}x${h}` });
                  }}
                  className="w-24 rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11.5px] outline-none focus:border-pink-400"
                />
                <input
                  type="text"
                  spellCheck={false}
                  value={curSize}
                  onChange={(e) => onUpdateNode(node.id, { imageSize: e.target.value })}
                  placeholder="或 {{input.size}}"
                  className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11px] outline-none focus:border-pink-400"
                />
              </div>
            </div>
          )}
        </div>
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-zinc-500">画面提示词（按 / 可引用上游扩写结果）</label>
          <VariablePromptEditor
            value={node.promptTemplate}
            onChange={(next) => onUpdateNode(node.id, { promptTemplate: next })}
            variables={availableVars}
            placeholder="输入画面描述，或按 / 引用上游提示词节点输出..."
            minRows={4}
          />
        </div>
      </div>
    );
  }

  if (kind === "iteration") {
    return (
      <div className="space-y-3">
        <div className="grid grid-cols-3 gap-2">
          <div className="space-y-1">
            <label className="text-[10.5px] font-medium text-zinc-500">拆分方式</label>
            <Dropdown
              value={node.iterationSplit ?? "lines"}
              onChange={(v) =>
                onUpdateNode(node.id, {
                  iterationSplit: v as "lines" | "json_array" | "comma",
                })
              }
              maxWidthClass="max-w-none"
              triggerClassName="rounded-lg border-zinc-200 bg-white px-2 py-1 text-[11.5px] font-normal"
              menuClassName="w-[150px]"
              options={[
                { value: "lines", label: "按行拆分" },
                { value: "comma", label: "按逗号拆分" },
                { value: "json_array", label: "JSON 数组" },
              ]}
            />
          </div>
          <div className="space-y-1">
            <label className="text-[10.5px] font-medium text-zinc-500">并发数 (1-5)</label>
            <input
              type="number"
              min={1}
              max={5}
              value={node.iterationConcurrency ?? 3}
              onChange={(e) =>
                onUpdateNode(node.id, {
                  iterationConcurrency: Math.min(5, Math.max(1, Number(e.target.value) || 3)),
                })
              }
              className="w-full rounded-lg border border-zinc-200 px-2 py-1 font-mono text-[11.5px]"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[10.5px] font-medium text-zinc-500">上限 (1-20)</label>
            <input
              type="number"
              min={1}
              max={20}
              value={node.iterationMaxItems ?? 10}
              onChange={(e) =>
                onUpdateNode(node.id, {
                  iterationMaxItems: Math.min(20, Math.max(1, Number(e.target.value) || 10)),
                })
              }
              className="w-full rounded-lg border border-zinc-200 px-2 py-1 font-mono text-[11.5px]"
            />
          </div>
        </div>
        <VariablePromptEditor
          value={node.promptTemplate}
          onChange={(next) => onUpdateNode(node.id, { promptTemplate: next })}
          variables={availableVars}
          placeholder="输入对每一项条目的处理指令，按 / 插入「当前条目」..."
          minRows={5}
        />
      </div>
    );
  }

  return null;
};
