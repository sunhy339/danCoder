import React, { useMemo, useState } from "react";
import { Code2, SlidersHorizontal } from "lucide-react";
import type { WorkflowVariableItem } from "../../lib/workflowPresets";
import { Dropdown } from "../Dropdown";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

export interface ToolJsonSchemaProp {
  type?: string | string[];
  description?: string;
  enum?: Array<string | number | boolean>;
  default?: unknown;
}

export interface ToolJsonSchema {
  type?: string;
  properties?: Record<string, ToolJsonSchemaProp>;
  required?: string[];
}

export interface ToolOptionWithSchema {
  name: string;
  description: string;
  isMcp: boolean;
  parameters?: ToolJsonSchema;
}

interface ToolArgsFormEditorProps {
  tool?: ToolOptionWithSchema;
  valueJson: string;
  onChangeJson: (nextJson: string) => void;
  variables: WorkflowVariableItem[];
}

function normalizeSchemaType(t?: string | string[]): string {
  if (Array.isArray(t)) return t.find((x) => x !== "null") ?? t[0] ?? "string";
  return t || "string";
}

function safeParseJsonObject(raw: string): { ok: boolean; data: Record<string, unknown> } {
  const trimmed = (raw || "").trim();
  if (!trimmed) return { ok: true, data: {} };
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ok: true, data: parsed as Record<string, unknown> };
    }
    return { ok: false, data: {} };
  } catch {
    return { ok: false, data: {} };
  }
}

export function buildDefaultToolArgsJson(tool?: ToolOptionWithSchema): string {
  const props = tool?.parameters?.properties;
  if (!props || Object.keys(props).length === 0) return "{}";
  const required = new Set(tool?.parameters?.required ?? []);
  const skeleton: Record<string, unknown> = {};
  const entries = Object.entries(props);
  // Pre-fill required fields (or the first field if none are strictly required)
  const targets = entries.filter(([k]) => required.has(k));
  const list = targets.length > 0 ? targets : entries.slice(0, 1);
  for (const [k, spec] of list) {
    if (spec.default !== undefined) {
      skeleton[k] = spec.default;
    } else if (Array.isArray(spec.enum) && spec.enum.length > 0) {
      skeleton[k] = spec.enum[0];
    } else {
      const typ = normalizeSchemaType(spec.type);
      if (typ === "boolean") skeleton[k] = false;
      else if (typ === "number" || typ === "integer") skeleton[k] = 0;
      else if (typ === "array") skeleton[k] = [];
      else if (typ === "object") skeleton[k] = {};
      else skeleton[k] = k === "query" || k === "prompt" || k === "pattern" ? "{{goal}}" : "";
    }
  }
  return JSON.stringify(skeleton, null, 2);
}

const InlineVarInsertButton: React.FC<{
  variables: WorkflowVariableItem[];
  onInsert: (token: string) => void;
}> = ({ variables, onInsert }) => {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title="插入上游节点或表单变量"
          className="shrink-0 rounded-md border border-indigo-200/80 bg-indigo-50/70 px-1.5 py-0.5 font-mono text-[10px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
        >
          + 变量
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[270px] overflow-hidden p-0">
        <div className="border-b border-zinc-100 px-2.5 py-1.5 text-[10.5px] font-semibold text-zinc-600">
          选择上游输出变量
        </div>
        <div className="max-h-60 overflow-y-auto p-1 space-y-0.5">
          {variables.length === 0 ? (
            <div className="px-2 py-3 text-center text-[11px] text-zinc-400">暂无可用上游变量</div>
          ) : (
            variables.map((v) => (
              <button
                key={v.token}
                type="button"
                onClick={() => {
                  onInsert(v.token);
                  setOpen(false);
                }}
                className="flex w-full flex-col rounded-lg px-2 py-1 text-left hover:bg-indigo-50/70 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] font-medium text-zinc-800">{v.label}</span>
                  {v.valueType && (
                    <span className="shrink-0 font-mono text-[9.5px] text-zinc-400">{v.valueType}</span>
                  )}
                </div>
                <span className="truncate font-mono text-[10px] text-indigo-600">{v.token}</span>
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};

export const ToolArgsFormEditor: React.FC<ToolArgsFormEditorProps> = ({
  tool,
  valueJson,
  onChangeJson,
  variables,
}) => {
  const properties = tool?.parameters?.properties ?? {};
  const requiredSet = useMemo(() => new Set(tool?.parameters?.required ?? []), [tool]);
  const propEntries = useMemo(
    () =>
      Object.entries(properties).sort(
        ([a], [b]) => Number(requiredSet.has(b)) - Number(requiredSet.has(a)) || a.localeCompare(b),
      ),
    [properties, requiredSet],
  );
  const hasSchema = propEntries.length > 0;
  const parsed = useMemo(() => safeParseJsonObject(valueJson), [valueJson]);
  const [mode, setMode] = useState<"form" | "json">("form");
  const effectiveMode = !hasSchema || !parsed.ok ? "json" : mode;

  const updateField = (key: string, nextVal: unknown) => {
    const nextObj: Record<string, unknown> = { ...parsed.data };
    if (nextVal === undefined || nextVal === "") {
      if (!requiredSet.has(key)) {
        delete nextObj[key];
      } else {
        nextObj[key] = "";
      }
    } else {
      nextObj[key] = nextVal;
    }
    onChangeJson(JSON.stringify(nextObj, null, 2));
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="text-[11px] font-medium text-zinc-600">
          工具输入参数{hasSchema ? `（共 ${propEntries.length} 个字段）` : "（JSON）"}
        </label>
        {hasSchema && (
          <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setMode("form")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium cursor-pointer ${
                effectiveMode === "form" ? "bg-white text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
              }`}
            >
              <SlidersHorizontal className="h-2.5 w-2.5" />
              <span>可视化表单</span>
            </button>
            <button
              type="button"
              onClick={() => setMode("json")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium cursor-pointer ${
                effectiveMode === "json" ? "bg-white text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
              }`}
            >
              <Code2 className="h-2.5 w-2.5" />
              <span>高级 JSON</span>
            </button>
          </div>
        )}
      </div>

      {tool?.description && (
        <p className="rounded-lg border border-zinc-100 bg-zinc-50/70 px-2.5 py-1.5 text-[10.5px] leading-relaxed text-zinc-500">
          {tool.description}
        </p>
      )}

      {effectiveMode === "form" ? (
        <div className="space-y-2">
          {propEntries.map(([key, spec]) => {
            const isReq = requiredSet.has(key);
            const typ = normalizeSchemaType(spec.type);
            const rawVal = parsed.data[key];
            const strVal =
              rawVal === undefined || rawVal === null
                ? ""
                : typeof rawVal === "string"
                  ? rawVal
                  : JSON.stringify(rawVal);

            return (
              <div key={key} className="space-y-1 rounded-xl border border-zinc-200/80 bg-zinc-50/50 p-2">
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="font-mono text-[11px] font-semibold text-zinc-800">
                      {key}
                      {isReq && <span className="ml-0.5 text-rose-500">*</span>}
                    </span>
                    <span className="rounded bg-zinc-200/70 px-1 py-0.5 font-mono text-[9.5px] text-zinc-600">
                      {typ}
                    </span>
                  </div>
                  {typ !== "boolean" && !spec.enum && (
                    <InlineVarInsertButton
                      variables={variables}
                      onInsert={(tok) => {
                        const next = strVal ? `${strVal}${tok}` : tok;
                        updateField(key, next);
                      }}
                    />
                  )}
                </div>

                {spec.description && (
                  <div className="text-[10px] leading-snug text-zinc-500">{spec.description}</div>
                )}

                {Array.isArray(spec.enum) && spec.enum.length > 0 ? (
                  <Dropdown
                    value={strVal}
                    placeholder="选择预设值..."
                    onChange={(v) => updateField(key, v)}
                    maxWidthClass="max-w-none"
                    triggerClassName="rounded-lg border-zinc-200 bg-white px-2 py-1 text-[11.5px] font-normal"
                    menuClassName="w-[240px]"
                    options={spec.enum.map((e) => ({ value: String(e), label: String(e) }))}
                  />
                ) : typ === "boolean" ? (
                  <label className="inline-flex items-center gap-2 text-[11px] text-zinc-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(rawVal)}
                      onChange={(e) => updateField(key, e.target.checked)}
                      className="h-3.5 w-3.5 accent-indigo-600 cursor-pointer"
                    />
                    <span>{rawVal ? "已开启 (true)" : "未开启 (false)"}</span>
                  </label>
                ) : typ === "number" || typ === "integer" ? (
                  <input
                    type="text"
                    spellCheck={false}
                    value={strVal}
                    onChange={(e) => {
                      const v = e.target.value.trim();
                      if (!v) {
                        updateField(key, undefined);
                      } else if (/^-?\d+(\.\d+)?$/.test(v)) {
                        updateField(key, Number(v));
                      } else {
                        // Allow template variables like {{input.limit}}
                        updateField(key, v);
                      }
                    }}
                    placeholder={spec.default !== undefined ? `默认：${String(spec.default)}` : "输入数字或点击右上角 + 变量"}
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1 font-mono text-[11.5px] text-zinc-800 outline-none focus:border-indigo-400"
                  />
                ) : typ === "array" || typ === "object" ? (
                  <textarea
                    rows={2}
                    spellCheck={false}
                    value={strVal}
                    onChange={(e) => {
                      const v = e.target.value;
                      try {
                        updateField(key, JSON.parse(v));
                      } catch {
                        updateField(key, v);
                      }
                    }}
                    placeholder={typ === "array" ? '例如：["a", "b"] 或 {{sys.files}}' : '例如：{"key": "value"}'}
                    className="w-full rounded-lg border border-zinc-200 bg-white p-2 font-mono text-[11px] text-zinc-800 outline-none focus:border-indigo-400"
                  />
                ) : (
                  <input
                    type="text"
                    spellCheck={false}
                    value={strVal}
                    onChange={(e) => updateField(key, e.target.value)}
                    placeholder={
                      spec.default !== undefined
                        ? `默认：${String(spec.default)}`
                        : isReq
                          ? "必填：输入内容或点右上角 + 变量引用上游"
                          : "可选：留空不传，或点 + 变量引用上游"
                    }
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1 font-mono text-[11.5px] text-zinc-800 outline-none focus:border-indigo-400"
                  />
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-1">
          {!parsed.ok && (
            <p className="text-[10.5px] text-amber-700">当前 JSON 格式暂未闭合，已自动切至高级 JSON 模式编辑。</p>
          )}
          <textarea
            rows={5}
            spellCheck={false}
            value={valueJson}
            onChange={(e) => onChangeJson(e.target.value)}
            className="w-full rounded-xl border border-zinc-200 bg-zinc-50 p-2.5 font-mono text-[11.5px] outline-none focus:border-indigo-400"
          />
        </div>
      )}
    </div>
  );
};
