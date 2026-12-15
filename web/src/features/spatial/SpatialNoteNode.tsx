import { memo, useEffect, useRef, useState } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Play, StickyNote, Trash2 } from "lucide-react";
import type { SpatialAgentNodeData } from "./types";

const LEGACY_NOTE_PREFIXES = [
  "在这里写下核心需求、接口约定或注意事项",
  "把需要解决的 Bug 现象、报错日志或性能瓶颈粘贴在这里",
];

function stripLegacyPlaceholder(raw?: string): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  return LEGACY_NOTE_PREFIXES.some((p) => s.startsWith(p)) ? "" : (raw ?? "");
}

/**
 * TermCanvas-inspired Pin / PRD Note window.
 * Uses an uncontrolled textarea + ref sync so Windows Chinese IME composition
 * inside CSS-transformed React Flow nodes never resets or duplicates syllables.
 */
export const SpatialNoteNode = memo<NodeProps<Node<SpatialAgentNodeData>>>(({ data, selected }) => {
  const { window: win, downstreamCount, onUpdateWindow, onHandoffToDownstream, onDeleteWindow } = data;
  const [editingTitle, setEditingTitle] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isComposingRef = useRef(false);
  const isFocusedRef = useRef(false);
  const debounceTimerRef = useRef<number | null>(null);
  const normalizedInitial = stripLegacyPlaceholder(win.noteContent);
  const lastCommittedRef = useRef(normalizedInitial);

  // Sync external noteContent updates (e.g. template load / reset) only when not focused/composing
  useEffect(() => {
    const incoming = stripLegacyPlaceholder(win.noteContent);
    if (incoming !== (win.noteContent ?? "")) {
      onUpdateWindow(win.id, { noteContent: incoming, lastOutput: incoming });
    }
    lastCommittedRef.current = incoming;
    if (
      !isFocusedRef.current &&
      !isComposingRef.current &&
      textareaRef.current &&
      textareaRef.current.value !== incoming
    ) {
      textareaRef.current.value = incoming;
    }
  }, [win.id, win.noteContent, onUpdateWindow]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const flushNote = (val: string) => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (val !== lastCommittedRef.current) {
      lastCommittedRef.current = val;
      onUpdateWindow(win.id, { noteContent: val, lastOutput: val });
    }
  };

  const scheduleFlushNote = (val: string) => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      if (!isComposingRef.current && val !== lastCommittedRef.current) {
        lastCommittedRef.current = val;
        onUpdateWindow(win.id, { noteContent: val, lastOutput: val });
      }
    }, 220);
  };

  const commitTitle = () => {
    setEditingTitle(false);
    const cleaned = (titleInputRef.current?.value ?? "").trim();
    if (cleaned && cleaned !== win.title) onUpdateWindow(win.id, { title: cleaned });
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
                ref={titleInputRef}
                autoFocus
                defaultValue={win.title}
                onBlur={commitTitle}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter") commitTitle();
                  if (e.key === "Escape") setEditingTitle(false);
                }}
                className="nodrag nopan w-36 rounded border border-amber-300 bg-white px-1.5 py-0.5 text-[11px] font-medium text-zinc-900 outline-none"
              />
            ) : (
              <span
                onDoubleClick={(e) => {
                  e.stopPropagation();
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
          ref={textareaRef}
          defaultValue={normalizedInitial}
          onFocus={() => {
            isFocusedRef.current = true;
          }}
          onBlur={(e) => {
            isFocusedRef.current = false;
            isComposingRef.current = false;
            flushNote(e.currentTarget.value);
          }}
          onCompositionStart={() => {
            isComposingRef.current = true;
            if (debounceTimerRef.current !== null) {
              window.clearTimeout(debounceTimerRef.current);
              debounceTimerRef.current = null;
            }
          }}
          onCompositionEnd={(e) => {
            isComposingRef.current = false;
            flushNote(e.currentTarget.value);
          }}
          onChange={(e) => {
            const nativeComposing = Boolean((e.nativeEvent as { isComposing?: boolean } | null)?.isComposing);
            if (!isComposingRef.current && !nativeComposing) {
              scheduleFlushNote(e.currentTarget.value);
            }
          }}
          placeholder="写下需求 PRD、接口规范或报错日志；从右侧拖线连到 Agent 窗口即可自动共享..."
          className="nodrag nopan nowheel min-h-0 flex-1 resize-none bg-transparent p-3 text-[12px] leading-relaxed text-zinc-800 outline-none placeholder:text-amber-900/35"
        />

        <div
          className="nodrag nopan flex items-center justify-between border-t border-amber-200/70 bg-[#fbf6e4]/90 px-2.5 py-1.5"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {downstreamCount > 0 ? (
            <>
              <span className="text-[10.5px] text-amber-900/70">写完即可一键并行启动下游</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (textareaRef.current) flushNote(textareaRef.current.value);
                  onHandoffToDownstream(win.id);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
              >
                <Play className="h-3 w-3 fill-current" /> 派发给下游 ({downstreamCount})
              </button>
            </>
          ) : (
            <span className="text-[10.5px] text-amber-900/60">
              从右侧圆点拖线连到 Agent 窗口，即可一键派发需求
            </span>
          )}
        </div>
      </div>
    </div>
  );
});
SpatialNoteNode.displayName = "SpatialNoteNode";
