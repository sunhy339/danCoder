import React from "react";
import {
  Check,
  Clipboard,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Languages,
  Loader2,
  RefreshCw,
  Send,
  Square,
  Wand2,
  Wrench,
  X,
} from "lucide-react";
import { isPlainEnter } from "../../lib/keyboard";
import type { ClipPreviewState, QuickImage, QuickMode } from "./types";

export interface PetQuickTabProps {
  clipPreview: ClipPreviewState;
  refreshClipboardPreview: () => Promise<void>;
  streaming: boolean;
  runClipboardAction: (mode: QuickMode) => Promise<void>;
  attachClipboardImage: () => Promise<void>;
  attachedFileRel: string;
  clearAttachedFile: () => void;
  attachedImage: QuickImage | null;
  setAttachedImage: (img: QuickImage | null) => void;
  prompt: string;
  setPrompt: (v: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  runQuick: () => Promise<void>;
  abortQuick: () => void;
  answer: string;
  answerMeta: string;
  fastModelLabel: string;
  streamElapsedSec: number;
  copied: boolean;
  onCopyAnswer: () => Promise<void>;
  onDispatchToMain: (
    text: string,
    opts?: { workflowId?: string; agentId?: string; openMain?: boolean },
  ) => Promise<void>;
  flashNotice: (msg: string, kind?: "info" | "warn" | "error" | "success", ms?: number) => void;
}

export const PetQuickTab: React.FC<PetQuickTabProps> = ({
  clipPreview,
  refreshClipboardPreview,
  streaming,
  runClipboardAction,
  attachClipboardImage,
  attachedFileRel,
  clearAttachedFile,
  attachedImage,
  setAttachedImage,
  prompt,
  setPrompt,
  inputRef,
  runQuick,
  abortQuick,
  answer,
  answerMeta,
  fastModelLabel,
  streamElapsedSec,
  copied,
  onCopyAnswer,
  onDispatchToMain,
  flashNotice,
}) => (
  <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
    {/* Live Clipboard Preview Strip */}
    <div className="flex items-center justify-between gap-1.5 rounded-lg border border-zinc-200/70 bg-zinc-50/80 px-2 py-1 text-[10.5px] text-zinc-500">
      <span className="truncate">
        {clipPreview.kind === "text"
          ? `📋 剪贴板：${clipPreview.summary}`
          : clipPreview.kind === "image"
            ? `🖼️ 剪贴板：${clipPreview.summary}`
            : "📋 剪贴板暂无内容（复制文字/截屏后点下方按钮）"}
      </span>
      <button
        type="button"
        title="刷新剪贴板状态"
        onClick={() => void refreshClipboardPreview()}
        className="shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
      >
        <RefreshCw className="h-3 w-3" />
      </button>
    </div>

    {/* Single-row compact 5 action pills */}
    <div className="grid grid-cols-5 gap-1">
      <button
        type="button"
        disabled={streaming}
        onClick={() => void runClipboardAction("translate")}
        className="inline-flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-50 cursor-pointer"
      >
        <Languages className="h-3 w-3 shrink-0" />
        <span>翻译</span>
      </button>
      <button
        type="button"
        disabled={streaming}
        onClick={() => void runClipboardAction("explain_error")}
        className="inline-flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 cursor-pointer"
      >
        <Wrench className="h-3 w-3 shrink-0" />
        <span>排错</span>
      </button>
      <button
        type="button"
        disabled={streaming}
        onClick={() => void runClipboardAction("summarize")}
        className="inline-flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700 disabled:opacity-50 cursor-pointer"
      >
        <Clipboard className="h-3 w-3 shrink-0" />
        <span>总结</span>
      </button>
      <button
        type="button"
        disabled={streaming}
        onClick={() => void runClipboardAction("polish")}
        className="inline-flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-700 disabled:opacity-50 cursor-pointer"
      >
        <Wand2 className="h-3 w-3 shrink-0" />
        <span>润色</span>
      </button>
      <button
        type="button"
        disabled={streaming}
        onClick={() => void attachClipboardImage()}
        title="读取剪贴板截屏图片"
        className="inline-flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700 disabled:opacity-50 cursor-pointer"
      >
        <ImageIcon className="h-3 w-3 shrink-0" />
        <span>截屏</span>
      </button>
    </div>

    {attachedFileRel && (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5">
        <span className="min-w-0 truncate font-mono text-[10.5px] text-emerald-800" title={attachedFileRel}>
          📎 {attachedFileRel}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() =>
              void onDispatchToMain(prompt.trim() || `请分析处理文件：${attachedFileRel}`, {
                agentId: "dancoder",
              })
            }
            className="rounded-md bg-emerald-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
          >
            交给 Agent
          </button>
          <button
            type="button"
            title="移除已添加的文件"
            onClick={clearAttachedFile}
            className="rounded p-0.5 text-emerald-700 hover:bg-emerald-100 cursor-pointer"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>
    )}

    {attachedImage && (
      <div className="flex items-center justify-between rounded-xl border border-sky-200 bg-sky-50/60 px-2.5 py-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <img src={attachedImage.dataUrl} alt="" className="h-7 w-7 rounded object-cover" />
          <span className="truncate text-[11px] text-sky-900">{attachedImage.path}</span>
        </div>
        <button
          type="button"
          onClick={() => setAttachedImage(null)}
          className="rounded p-0.5 text-sky-600 hover:bg-sky-100 cursor-pointer"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    )}

    {/* Input Row */}
    <div className="flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 focus-within:border-indigo-400">
      <input
        ref={inputRef}
        type="text"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onPaste={(e) => {
          const items = e.clipboardData?.items;
          if (!items) return;
          for (const item of Array.from(items)) {
            if (item.type.startsWith("image/")) {
              e.preventDefault();
              const file = item.getAsFile();
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => {
                setAttachedImage({
                  path: file.name || "pasted-screenshot.png",
                  mimeType: file.type || "image/png",
                  dataUrl: String(reader.result || ""),
                });
                flashNotice("已粘贴剪贴板截图", "success", 2000);
              };
              reader.readAsDataURL(file);
              return;
            }
          }
        }}
        onKeyDown={(e) => {
          if (isPlainEnter(e) && !streaming) {
            e.preventDefault();
            void runQuick();
          }
        }}
        placeholder="快速问一句，或拖入图片/文件..."
        className="min-w-0 flex-1 bg-transparent text-[12px] text-zinc-800 placeholder:text-zinc-400 outline-none"
      />
      {streaming ? (
        <button
          type="button"
          onClick={abortQuick}
          className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-rose-500 text-white hover:bg-rose-600 cursor-pointer"
          title="停止"
        >
          <Square className="h-3 w-3 fill-current" />
        </button>
      ) : (
        <button
          type="button"
          disabled={!prompt.trim() && !attachedImage}
          onClick={() => void runQuick()}
          className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-zinc-900 text-white hover:bg-zinc-700 disabled:opacity-40 cursor-pointer"
          title="发送 (Enter)"
        >
          <Send className="h-3 w-3" />
        </button>
      )}
    </div>

    {/* Streaming Answer Area */}
    {(answer || streaming) && (
      <div className="flex min-h-0 flex-1 flex-col rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5">
        <div className="max-h-[155px] overflow-y-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-zinc-800 select-text">
          {answer || (
            <span className="inline-flex items-center gap-1.5 text-zinc-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
              <span>{fastModelLabel || "快模型"} 处理中 {streamElapsedSec.toFixed(1)}s...</span>
            </span>
          )}
        </div>
        <div className="mt-2 flex items-center justify-between border-t border-zinc-200/70 pt-1.5">
          <span className="text-[10px] text-zinc-400">{answerMeta || "快模型通道"}</span>
          <div className="flex items-center gap-1.5">
            {answer && (
              <button
                type="button"
                onClick={() => void onCopyAnswer()}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] text-zinc-600 hover:bg-zinc-100 cursor-pointer"
              >
                {copied ? <Check className="h-2.5 w-2.5 text-emerald-600" /> : <Copy className="h-2.5 w-2.5" />}
                <span>{copied ? "已复制" : "复制"}</span>
              </button>
            )}
            {prompt.trim() && (
              <button
                type="button"
                onClick={() => void onDispatchToMain(prompt.trim())}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                <ExternalLink className="h-2.5 w-2.5" />
                <span>转交主窗口</span>
              </button>
            )}
          </div>
        </div>
      </div>
    )}
  </div>
);
