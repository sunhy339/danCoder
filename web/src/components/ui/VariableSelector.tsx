import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  ChevronDown,
  Flag,
  GitBranch,
  GitMerge,
  Image as ImageIcon,
  Layers,
  PlayCircle,
  Repeat,
  Search,
  SearchCheck,
  ShieldAlert,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import type { WorkflowNodeKind, WorkflowVariableItem } from "../../lib/workflowPresets";

function KindMiniIcon({ kind }: { kind?: WorkflowNodeKind }) {
  const cls = "h-3 w-3 shrink-0";
  switch (kind) {
    case "start":
      return <PlayCircle className={`${cls} text-emerald-600`} />;
    case "loop":
      return <Repeat className={`${cls} text-violet-600`} />;
    case "shell":
      return <Terminal className={`${cls} text-zinc-700`} />;
    case "condition":
      return <GitBranch className={`${cls} text-cyan-600`} />;
    case "approval":
      return <ShieldAlert className={`${cls} text-amber-600`} />;
    case "merge":
      return <GitMerge className={`${cls} text-teal-600`} />;
    case "end":
      return <Flag className={`${cls} text-rose-600`} />;
    case "tool":
      return <Wrench className={`${cls} text-sky-600`} />;
    case "review":
      return <SearchCheck className={`${cls} text-orange-600`} />;
    case "iteration":
      return <Layers className={`${cls} text-fuchsia-600`} />;
    case "image_gen":
      return <ImageIcon className={`${cls} text-pink-600`} />;
    default:
      return <Bot className={`${cls} text-indigo-600`} />;
  }
}

export function VariablePillBadge({
  token,
  variables,
  compact = false,
}: {
  token: string;
  variables: WorkflowVariableItem[];
  compact?: boolean;
}) {
  const matched = variables.find((v) => v.token === token);
  const nodeLabel = matched?.nodeName || (token.startsWith("{{input.") ? "开始" : "变量");
  const fieldLabel = matched?.fieldKey || token.replace(/^\{\{\s*|\s*\}\}$/g, "");
  const valType = matched?.valueType;

  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 rounded-md border border-zinc-200/90 bg-white font-medium text-zinc-800 shadow-[0_1px_1px_rgba(0,0,0,0.03)] ${
        compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[11px]"
      }`}
    >
      <KindMiniIcon kind={matched?.nodeKind} />
      <span className="truncate text-zinc-600">{nodeLabel}</span>
      <span className="text-zinc-300">/</span>
      <span className="font-mono font-semibold text-blue-600">{`{x}`}</span>
      <span className="truncate font-mono text-blue-700">{fieldLabel}</span>
      {valType && !compact && (
        <span className="ml-0.5 shrink-0 font-mono text-[9.5px] font-normal text-zinc-400">{valType}</span>
      )}
    </span>
  );
}

interface VariableSelectorProps {
  value?: string;
  onChange: (nextToken: string) => void;
  variables: WorkflowVariableItem[];
  placeholder?: string;
  allowClear?: boolean;
}

export const VariableSelector: React.FC<VariableSelectorProps> = ({
  value,
  onChange,
  variables,
  placeholder = "设置变量值",
  allowClear = true,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? variables.filter(
          (v) =>
            v.label.toLowerCase().includes(q) ||
            v.desc.toLowerCase().includes(q) ||
            (v.nodeName ?? "").toLowerCase().includes(q) ||
            (v.fieldKey ?? "").toLowerCase().includes(q),
        )
      : variables;

    const map = new Map<string, WorkflowVariableItem[]>();
    for (const item of filtered) {
      const groupKey =
        item.group === "上游节点" && item.nodeName ? item.nodeName : item.group;
      const arr = map.get(groupKey) ?? [];
      arr.push(item);
      map.set(groupKey, arr);
    }
    return Array.from(map.entries());
  }, [variables, query]);

  return (
    <div ref={containerRef} className="relative">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        className={`flex min-h-[34px] w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer ${
          open
            ? "border-blue-400 bg-white ring-2 ring-blue-100"
            : "border-zinc-200 bg-zinc-50/80 hover:border-zinc-300 hover:bg-white"
        }`}
      >
        <div className="min-w-0 flex-1">
          {value ? (
            <VariablePillBadge token={value} variables={variables} />
          ) : (
            <span className="inline-flex items-center gap-1.5 text-zinc-400">
              <span className="font-mono text-[11px] font-semibold text-zinc-400">{`{x}`}</span>
              <span>{placeholder}</span>
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {value && allowClear && (
            <button
              type="button"
              title="清除变量绑定"
              onClick={(e) => {
                e.stopPropagation();
                onChange("");
              }}
              className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
          <ChevronDown className={`h-3.5 w-3.5 text-zinc-400 transition-transform ${open ? "rotate-180" : ""}`} />
        </div>
      </div>

      {open && (
        <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-50 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xl">
          <div className="flex items-center gap-1.5 border-b border-zinc-100 px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 text-zinc-400" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索节点或变量字段..."
              className="w-full bg-transparent text-[11.5px] text-zinc-800 placeholder:text-zinc-400 outline-none"
            />
          </div>
          <div className="max-h-64 overflow-y-auto p-1.5">
            {grouped.length === 0 ? (
              <div className="py-6 text-center text-[11px] text-zinc-400">未找到匹配的变量</div>
            ) : (
              grouped.map(([groupTitle, items]) => (
                <div key={groupTitle} className="mb-1.5 last:mb-0">
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">
                    {groupTitle}
                  </div>
                  {items.map((item) => {
                    const active = item.token === value;
                    return (
                      <button
                        key={item.token}
                        type="button"
                        onClick={() => {
                          onChange(item.token);
                          setOpen(false);
                          setQuery("");
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
                          active ? "bg-blue-50 text-blue-800" : "hover:bg-zinc-50 text-zinc-700"
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[10.5px] font-semibold text-blue-600">{`{x}`}</span>
                            <span className="truncate font-mono text-[11.5px] font-medium text-zinc-800">
                              {item.fieldKey || item.label}
                            </span>
                          </div>
                          <div className="truncate text-[10px] text-zinc-400">{item.desc}</div>
                        </div>
                        {item.valueType && (
                          <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-500">
                            {item.valueType}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
