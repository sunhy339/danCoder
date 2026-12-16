import React from "react";
import { X } from "lucide-react";

export interface FolderPickerModalProps {
  open: boolean;
  path: string;
  parent: string | null;
  dirs: Array<{ name: string; path: string }>;
  loading: boolean;
  onPathChange: (val: string) => void;
  onLoadDirs: (targetPath?: string) => void;
  onConfirm: (dirPath: string) => void;
  onClose: () => void;
}

export const FolderPickerModal: React.FC<FolderPickerModalProps> = ({
  open,
  path,
  parent,
  dirs,
  loading,
  onPathChange,
  onLoadDirs,
  onConfirm,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[1px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[460px] rounded-2xl border border-[#E5E5E5] bg-white shadow-2xl overflow-hidden dc-pop"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#EFEFEF]">
          <span className="text-[14px] font-semibold text-[#111]">选择项目文件夹</span>
          <button
            onClick={onClose}
            className="w-6 h-6 rounded-md flex items-center justify-center text-[#777] hover:bg-[#F3F3F3]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 space-y-3">
          <div className="flex items-center gap-1.5">
            <input
              value={path}
              onChange={(e) => onPathChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && path.trim()) {
                  onLoadDirs(path.trim());
                }
              }}
              placeholder="输入绝对路径，回车浏览..."
              className="flex-1 h-8 rounded-lg border border-[#E5E5E5] bg-[#FAFAFA] px-2.5 text-[12px] font-mono text-[#222] outline-none focus:border-[#111] focus:bg-white"
            />
            {parent && (
              <button
                onClick={() => onLoadDirs(parent)}
                className="h-8 px-2.5 rounded-lg border border-[#E5E5E5] text-[12px] text-[#555] hover:bg-[#F5F5F5]"
              >
                上级
              </button>
            )}
          </div>
          <div className="h-[220px] overflow-y-auto rounded-xl border border-[#ECECEC] divide-y divide-[#F4F4F4]">
            {loading ? (
              <div className="py-10 text-center text-[12px] text-[#999]">加载目录中...</div>
            ) : dirs.length === 0 ? (
              <div className="py-10 text-center text-[12px] text-[#999]">当前目录下没有子文件夹</div>
            ) : (
              dirs.map((d) => (
                <button
                  key={d.path}
                  onClick={() => onLoadDirs(d.path)}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[12.5px] text-[#222] hover:bg-[#F7F7F7]"
                >
                  <span className="text-[#888]">📁</span>
                  <span className="truncate flex-1">{d.name}</span>
                </button>
              ))
            )}
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              onClick={onClose}
              className="h-8 px-3 rounded-lg border border-[#E5E5E5] text-[12px] text-[#555] hover:bg-[#F5F5F5]"
            >
              取消
            </button>
            <button
              disabled={!path.trim()}
              onClick={() => onConfirm(path.trim())}
              className="h-8 px-4 rounded-lg bg-[#111] text-[12px] font-medium text-white hover:bg-[#2B2B2B] disabled:opacity-40"
            >
              打开此文件夹
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
