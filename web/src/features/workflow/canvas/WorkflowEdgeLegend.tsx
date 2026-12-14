import React, { useState } from "react";
import { ChevronDown, ChevronUp, Info } from "lucide-react";

export const WorkflowEdgeLegend: React.FC = () => {
  const [open, setOpen] = useState(false);

  return (
    <div className="pointer-events-auto absolute bottom-3 left-14 z-10 rounded-xl border border-zinc-200/90 bg-white/95 text-[11px] text-zinc-700 shadow-xs backdrop-blur-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 px-2.5 py-1.5 font-medium text-zinc-700 hover:text-zinc-950 cursor-pointer"
      >
        <Info className="h-3.5 w-3.5 text-zinc-500" />
        <span>连线图例</span>
        {open ? <ChevronDown className="h-3 w-3 text-zinc-400" /> : <ChevronUp className="h-3 w-3 text-zinc-400" />}
      </button>
      {open && (
        <div className="space-y-1 border-t border-zinc-100 px-2.5 py-2 text-[10.5px]">
          <div className="flex items-center gap-2">
            <span className="inline-block h-0.5 w-5 bg-zinc-700" />
            <span>普通实线：执行依赖（等待上游完成）</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-block h-0.5 w-5 bg-emerald-500" />
            <span>绿色实线：条件成立（通过）</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-block h-0.5 w-5 bg-rose-500" />
            <span>红色实线：条件不成立（否）</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-block h-0 w-5 border-t-2 border-dashed border-orange-500" />
            <span>橙色回线：打回重试（受最大轮次保护）</span>
          </div>
        </div>
      )}
    </div>
  );
};
