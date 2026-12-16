import React from "react";
import { Code2, Copy, ExternalLink, Eye, FileText, FolderOpen } from "lucide-react";
import type { FileEntry } from "../../types";
import { normalizeWorkspaceFullPath } from "../../lib/workbenchUtils";

export interface FileTreeContextMenuProps {
  x: number;
  y: number;
  entry: FileEntry;
  workspaceRoot: string;
  onAttachFile: (relPath: string) => void;
  onOpenExternally: (editor: "vscode" | "explorer" | "default", relPath: string) => void;
  onOpenFileTab: (relPath: string) => void;
  onCopyContent: (relPath: string) => void;
  onClose: () => void;
}

export const FileTreeContextMenu: React.FC<FileTreeContextMenuProps> = ({
  x,
  y,
  entry,
  workspaceRoot,
  onAttachFile,
  onOpenExternally,
  onOpenFileTab,
  onCopyContent,
  onClose,
}) => (
  <div
    style={{ left: x, top: y }}
    onMouseDown={(e) => e.stopPropagation()}
    onContextMenu={(e) => e.preventDefault()}
    className="fixed z-50 w-48 rounded-2xl border border-[var(--dc-border)] bg-white p-1.5 shadow-[var(--dc-shadow-lg)] text-[13px] text-zinc-700"
  >
    <button
      type="button"
      onClick={() => {
        onAttachFile(entry.isDir ? `${entry.path}/` : entry.path);
        onClose();
      }}
      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
    >
      <span>添加到对话</span>
    </button>
    <button
      type="button"
      onClick={() => {
        onOpenExternally("default", entry.path);
        onClose();
      }}
      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
    >
      <ExternalLink className="h-3.5 w-3.5 text-zinc-500" />
      <span>系统默认应用</span>
    </button>
    <button
      type="button"
      onClick={() => {
        onOpenExternally("vscode", entry.path);
        onClose();
      }}
      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
    >
      <Code2 className="h-3.5 w-3.5 text-blue-600" />
      <span>VS Code</span>
    </button>

    <div className="my-1 h-px bg-zinc-100" />

    <button
      type="button"
      onClick={() => {
        onOpenExternally("explorer", entry.path);
        onClose();
      }}
      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
    >
      <FolderOpen className="h-3.5 w-3.5 text-zinc-500" />
      <span>打开所在文件夹</span>
    </button>
    {!entry.isDir && (
      <button
        type="button"
        onClick={() => {
          onOpenFileTab(entry.path);
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
      >
        <Eye className="h-3.5 w-3.5 text-zinc-500" />
        <span>工作台预览</span>
      </button>
    )}
    <button
      type="button"
      onClick={() => {
        const full = normalizeWorkspaceFullPath(workspaceRoot, entry.path);
        navigator.clipboard?.writeText(full);
        onClose();
      }}
      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
    >
      <Copy className="h-3.5 w-3.5 text-zinc-500" />
      <span>复制路径</span>
    </button>
    {!entry.isDir && (
      <button
        type="button"
        onClick={() => {
          onCopyContent(entry.path);
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
      >
        <FileText className="h-3.5 w-3.5 text-zinc-500" />
        <span>复制文件内容</span>
      </button>
    )}
  </div>
);
