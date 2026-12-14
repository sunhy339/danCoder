import { memo, useEffect, useRef, useState } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { StickyNote, Trash2 } from "lucide-react";
import type { SpatialAgentNodeData } from "./types";

/**
 * TermCanvas-inspired Pin / PRD Note window.
 * Connects to any number of downstream Agent windows so they automatically inherit
 * shared requirements, error logs, or design constraints.
 */
export const SpatialNoteNode = memo<NodeProps<Node<SpatialAgentNodeData>>>(({ data, selected }) => {
  const { window: win, downstreamCount, onUpdateWindow, onDeleteWindow } = data;
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(win.title);
  const [noteDraft, setNoteDraft] = useState(win.noteContent ?? "");
  const isComposingRef = useRef(false);
  const isFocusedRef = useRef(false);

  // Sync external noteContent updates (e.g. template load / reset) only when not actively composing/typing
  useEffect(() => {
    const incoming = win.noteContent ?? "";
    if (!isComposingRef.current && !isFocusedRef.current && incoming !== noteDraft) {
      setNoteDraft(incoming);
    }
  }, [win.noteContent]);

  const commitTitle = () => {
    setEditingTitle(false);
    const cleaned = titleDraft.trim();
    if (cleaned && cleaned !== win.title) onUpdateWindow(win.id, { title: cleaned });
    else setTitleDraft(win.title);
  };

  return (
    <div className="relative h-[280px] w-[340px]">
      <Handle
        type="source"
        position={Position.Right}
        className="!-right-[8px] !z-30 !h-4 !w-4 !cursor-crosshair !border-2 !border-white !bg-amber-500 !shadow-xs hover:!scale-125 hover:!bg-amber-600"
      />

      <div
        data-selected={selected ? "true" : "false"}
        className="dc-pane-card flex h-full w-full flex-col overflow-hidden !bg-[#fffdf6]"
      >

      <div className="dc-pane-header cursor-grab active:cursor-grabbing select-none !bg-[#fbf6e4] !border-amber-200/70">
        <div className="flex min-w-0 items-center gap-1.5">
          <StickyNote className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          {editingTitle ? (
            <input
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") commitTitle();
                if (e.key === "Escape") {
                  setTitleDraft(win.title);
                  setEditingTitle(false);
                }
              }}
              className="nodrag nopan w-36 rounded border border-amber-300 bg-white px-1.5 py-0.5 text-[11px] font-medium text-zinc-900 outline-none"
            />
          ) : (
            <span
              onDoubleClick={(e) => {
                e.stopPropagation();
                setTitleDraft(win.title);
                setEditingTitle(true);
              }}
              className="truncate font-semibold text-amber-950"
            >
              {win.title}
            </span>
          )}
        </div>

        <div className="nodrag nopan flex items-center gap-1.5" onMouseDown={(e) => e.stopPropagation()}>
          {downstreamCount > 0 && (
            <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[9.5px] font-medium text-amber-800">
              共享给 {downstreamCount} 窗口
            </span>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDeleteWindow(win.id);
            }}
            title="删除便签"
            className="rounded p-1 text-amber-700/60 hover:bg-amber-100 hover:text-rose-600 cursor-pointer"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      <textarea
        value={noteDraft}
        onFocus={() => {
          isFocusedRef.current = true;
        }}
        onBlur={(e) => {
          isFocusedRef.current = false;
          isComposingRef.current = false;
          const val = e.currentTarget.value;
          if (val !== (win.noteContent ?? "")) {
            onUpdateWindow(win.id, { noteContent: val, lastOutput: val });
          }
        }}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          isComposingRef.current = false;
          const val = e.currentTarget.value;
          setNoteDraft(val);
          onUpdateWindow(win.id, { noteContent: val, lastOutput: val });
        }}
        onChange={(e) => {
          const val = e.target.value;
          setNoteDraft(val);
          const nativeComposing = Boolean((e.nativeEvent as { isComposing?: boolean } | null)?.isComposing);
          if (!isComposingRef.current && !nativeComposing) {
            onUpdateWindow(win.id, { noteContent: val, lastOutput: val });
          }
        }}
        placeholder="写下需求 PRD、接口规范或报错日志；从右侧拖线连到 Agent 窗口即可自动共享..."
        className="nodrag nopan nowheel min-h-0 flex-1 resize-none bg-transparent p-3 text-[12px] leading-relaxed text-zinc-800 outline-none placeholder:text-amber-900/35"
      />
      </div>
    </div>
  );
});
SpatialNoteNode.displayName = "SpatialNoteNode";
