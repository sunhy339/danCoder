import React, { useState } from "react";
import { ChevronDown, ChevronRight, FileCode2, FileDiff, MoreHorizontal, RotateCcw } from "lucide-react";
import { toast } from "sonner";

export interface ChangedFileSummary {
  path: string;
  added: number;
  removed: number;
}

export const TurnChangedFilesCard: React.FC<{
  files: ChangedFileSummary[];
  rewindCheckpointId?: string;
  onRewind?: (cpId: string) => void;
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
}> = ({ files, rewindCheckpointId, onRewind, onOpenDiffTab, onOpenFileTab }) => {
  const [open, setOpen] = useState(true);
  const [menuPath, setMenuPath] = useState<string | null>(null);
  if (files.length === 0) return null;

  const totalAdd = files.reduce((s, f) => s + f.added, 0);
  const totalRem = files.reduce((s, f) => s + f.removed, 0);

  return (
    <div className="rounded-2xl border border-zinc-200/90 bg-white shadow-2xs">
      <div
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between px-4 py-2.5 text-left text-[13px] hover:bg-[#FAFAFA] rounded-2xl cursor-pointer"
      >
        <div className="flex items-center gap-2.5">
          <FileDiff className="h-4 w-4 text-zinc-500" />
          <span className="font-medium text-zinc-800">{files.length} 个文件已更改</span>
          {(totalAdd > 0 || totalRem > 0) && (
            <span className="inline-flex items-center gap-1.5 font-mono text-[12px] tabular-nums">
              <span className="text-emerald-600">+{totalAdd}</span>
              <span className="text-rose-600">-{totalRem}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5">
          {rewindCheckpointId && onRewind && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onRewind(rewindCheckpointId);
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium text-zinc-500 hover:bg-amber-50 hover:text-amber-700 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" /> 撤销本轮
            </button>
          )}
          {open ? <ChevronDown className="h-4 w-4 text-zinc-400" /> : <ChevronRight className="h-4 w-4 text-zinc-400" />}
        </div>
      </div>

      {open && (
        <div className="border-t border-zinc-100 px-2 py-1.5 space-y-0.5">
          {files.map((f) => {
            const ext = (f.path.split(".").pop() || "FILE").toUpperCase();
            return (
              <div
                key={f.path}
                onClick={() => onOpenDiffTab?.(f.path)}
                className="relative group flex items-center justify-between gap-3 rounded-xl px-2.5 py-1.5 text-[12.5px] hover:bg-[#F5F5F5] cursor-pointer"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <FileCode2 className="h-4 w-4 shrink-0 text-indigo-500" />
                  <span className="truncate font-mono text-zinc-700">{f.path}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-zinc-400">
                  <span className="font-mono font-medium text-zinc-500">{ext}</span>
                  <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setMenuPath((cur) => (cur === f.path ? null : f.path));
                    }}
                    className="rounded p-1 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>
                </div>

                {menuPath === f.path && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute right-2 top-9 z-20 w-36 rounded-xl border border-zinc-200 bg-white p-1 shadow-lg text-[12px]"
                  >
                    <button
                      onClick={() => {
                        setMenuPath(null);
                        onOpenDiffTab?.(f.path);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                    >
                      查看 Diff
                    </button>
                    <button
                      onClick={() => {
                        setMenuPath(null);
                        onOpenFileTab?.(f.path);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                    >
                      打开源码
                    </button>
                    <button
                      onClick={() => {
                        setMenuPath(null);
                        navigator.clipboard?.writeText(f.path);
                        toast.success(`已复制 ${f.path}`);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                    >
                      复制路径
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

