import React from "react";
import { ArrowLeft, ArrowRight, ExternalLink, Globe, RefreshCw } from "lucide-react";

interface PreviewBrowserPaneProps {
  isElectron: boolean;
  browserInput: string;
  setBrowserInput: (val: string) => void;
  browserUrl: string;
  browserHistory: string[];
  browserHistIdx: number;
  browserRefreshKey: number;
  onBack: () => void;
  onForward: () => void;
  onRefresh: () => void;
  onNavigate: (raw: string) => void;
}

export const PreviewBrowserPane: React.FC<PreviewBrowserPaneProps> = ({
  isElectron,
  browserInput,
  setBrowserInput,
  browserUrl,
  browserHistory,
  browserHistIdx,
  browserRefreshKey,
  onBack,
  onForward,
  onRefresh,
  onNavigate,
}) => {
  return (
    <div className="flex h-full flex-col bg-[var(--dc-surface)]">
      <div className="flex items-center gap-1.5 border-b border-[var(--dc-border)] px-3 py-2">
        <button
          type="button"
          disabled={browserHistIdx <= 0}
          onClick={onBack}
          className="rounded-md p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] disabled:opacity-30 cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={browserHistIdx >= browserHistory.length - 1}
          onClick={onForward}
          className="rounded-md p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] disabled:opacity-30 cursor-pointer"
        >
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onRefresh}
          className="rounded-md p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
        <div className="flex flex-1 items-center gap-2 rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1">
          <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
          <input
            value={browserInput}
            onChange={(e) => setBrowserInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onNavigate(browserInput);
            }}
            placeholder="搜索或输入网址 / 工作区路径 (如 gomoku/index.html)"
            className="w-full bg-transparent text-[12.5px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-muted)]"
          />
        </div>
        {browserUrl && (
          <a
            href={browserUrl}
            target="_blank"
            rel="noreferrer"
            title="在系统浏览器中打开"
            className="rounded-md p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </div>

      {browserUrl ? (
        isElectron ? (
          <webview
            key={`${browserUrl}:${browserRefreshKey}`}
            src={browserUrl.startsWith("/") ? `${window.location.origin}${browserUrl}` : browserUrl}
            className="h-full w-full flex-1 bg-white"
          />
        ) : (
          <iframe
            key={`${browserUrl}:${browserRefreshKey}`}
            src={browserUrl}
            title="DanCoder Preview Browser"
            className="h-full w-full flex-1 border-0 bg-white"
          />
        )
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--dc-surface-2)] text-[var(--dc-muted)]">
            <Globe className="h-6 w-6" />
          </div>
          <div className="text-[15px] font-medium text-[var(--dc-text)]">开始浏览</div>
          <div className="mt-1 text-[12.5px] text-[var(--dc-muted)]">
            输入 URL（如 localhost:5173）或工作区 HTML 路径（如 gomoku/index.html）实时预览
          </div>
        </div>
      )}
    </div>
  );
};
