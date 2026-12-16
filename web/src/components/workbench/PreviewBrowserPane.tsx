import React, { useEffect, useRef, useState } from "react";
import { isPlainEnter } from "../../lib/keyboard";
import { ArrowLeft, ArrowRight, Code2, ExternalLink, Globe, RefreshCw } from "lucide-react";
import { resolveBrowserTarget } from "../../lib/workbenchUtils";

interface ElectronWebviewElement extends HTMLElement {
  src: string;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  goBack?: () => void;
  goForward?: () => void;
  reload?: () => void;
  openDevTools?: () => void;
  closeDevTools?: () => void;
  isDevToolsOpened?: () => boolean;
}

interface PreviewBrowserPaneProps {
  isElectron: boolean;
  initialUrl?: string;
  onTitleChange?: (title: string) => void;
}

export const PreviewBrowserPane: React.FC<PreviewBrowserPaneProps> = ({
  isElectron,
  initialUrl = "",
  onTitleChange,
}) => {
  const resolvedInit = initialUrl ? (resolveBrowserTarget(initialUrl) ?? "") : "";
  const [browserInput, setBrowserInput] = useState(initialUrl);
  const [browserUrl, setBrowserUrl] = useState(resolvedInit);
  const [browserHistory, setBrowserHistory] = useState<string[]>(resolvedInit ? [resolvedInit] : []);
  const [browserHistIdx, setBrowserHistIdx] = useState(resolvedInit ? 0 : -1);
  const [browserRefreshKey, setBrowserRefreshKey] = useState(0);
  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  const lastInitialUrlRef = useRef(initialUrl);
  const onTitleChangeRef = useRef(onTitleChange);
  onTitleChangeRef.current = onTitleChange;

  const navigate = (rawTarget: string) => {
    const resolved = resolveBrowserTarget(rawTarget);
    if (!resolved) return;
    setBrowserInput(rawTarget);
    setBrowserUrl(resolved);
    setBrowserHistory((prev) => {
      const next = [...prev.slice(0, browserHistIdx + 1), resolved];
      setBrowserHistIdx(next.length - 1);
      return next;
    });
    if (onTitleChange) {
      try {
        const host = new URL(resolved).host;
        if (host) onTitleChange(host);
      } catch {
        // local preview path
      }
    }
  };

  useEffect(() => {
    if (initialUrl && initialUrl !== lastInitialUrlRef.current) {
      lastInitialUrlRef.current = initialUrl;
      navigate(initialUrl);
    }
  }, [initialUrl]);

  useEffect(() => {
    if (!isElectron) return;
    const wv = webviewRef.current;
    if (!wv) return;
    const onNav = (e: Event) => {
      const nextUrl = (e as unknown as { url?: string }).url;
      if (nextUrl) setBrowserInput(nextUrl);
    };
    const onTitle = (e: Event) => {
      const title = (e as unknown as { title?: string }).title?.trim();
      if (title) onTitleChangeRef.current?.(title);
    };
    wv.addEventListener("did-navigate", onNav);
    wv.addEventListener("did-navigate-in-page", onNav);
    wv.addEventListener("page-title-updated", onTitle);
    return () => {
      wv.removeEventListener("did-navigate", onNav);
      wv.removeEventListener("did-navigate-in-page", onNav);
      wv.removeEventListener("page-title-updated", onTitle);
    };
  }, [isElectron, browserUrl, browserRefreshKey]);

  const handleBack = () => {
    const wv = webviewRef.current;
    if (isElectron && wv?.canGoBack?.()) {
      wv.goBack?.();
      return;
    }
    if (browserHistIdx <= 0) return;
    const idx = browserHistIdx - 1;
    setBrowserHistIdx(idx);
    setBrowserUrl(browserHistory[idx]);
    setBrowserInput(browserHistory[idx]);
  };

  const handleForward = () => {
    const wv = webviewRef.current;
    if (isElectron && wv?.canGoForward?.()) {
      wv.goForward?.();
      return;
    }
    if (browserHistIdx >= browserHistory.length - 1) return;
    const idx = browserHistIdx + 1;
    setBrowserHistIdx(idx);
    setBrowserUrl(browserHistory[idx]);
    setBrowserInput(browserHistory[idx]);
  };

  const handleRefresh = () => {
    const wv = webviewRef.current;
    if (isElectron && wv?.reload) {
      wv.reload();
      return;
    }
    setBrowserRefreshKey((k) => k + 1);
  };

  const handleToggleDevTools = () => {
    const wv = webviewRef.current;
    if (!wv) return;
    try {
      if (wv.isDevToolsOpened?.()) {
        wv.closeDevTools?.();
      } else {
        wv.openDevTools?.();
      }
    } catch {
      // webview not attached yet
    }
  };

  return (
    <div className="flex h-full flex-col bg-[var(--dc-surface)]">
      <div className="flex items-center gap-1.5 border-b border-[var(--dc-border)] px-3 py-2">
        <button
          type="button"
          onClick={handleBack}
          title="后退"
          className="rounded-md p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={handleForward}
          title="前进"
          className="rounded-md p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
        >
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={handleRefresh}
          title="刷新"
          className="rounded-md p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
        <div className="flex flex-1 items-center gap-2 rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1">
          <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
          <input
            value={browserInput}
            onChange={(e) => setBrowserInput(e.target.value)}
            onKeyDown={(e) => {
              if (isPlainEnter(e)) navigate(browserInput);
            }}
            placeholder="输入网址或工作区 HTML 路径"
            className="w-full bg-transparent text-[12.5px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-muted)]"
          />
        </div>
        {isElectron && browserUrl && (
          <button
            type="button"
            onClick={handleToggleDevTools}
            title="打开 / 关闭开发者工具 (DevTools)"
            className="rounded-md p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            <Code2 className="h-3.5 w-3.5" />
          </button>
        )}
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
            ref={webviewRef as React.RefObject<any>}
            key={browserRefreshKey}
            partition="persist:dancoder-preview"
            src={browserUrl.startsWith("/") ? `${window.location.origin}${browserUrl}` : browserUrl}
            className="h-full w-full flex-1 bg-white"
          />
        ) : (() => {
          const isLocalPreview = (() => {
            if (/^\/(?:api\/preview|workspace-preview)\//i.test(browserUrl)) return true;
            try {
              const parsed = new URL(browserUrl, window.location.origin);
              return (
                parsed.origin === window.location.origin &&
                /^\/(?:api\/preview|workspace-preview)\//i.test(parsed.pathname)
              );
            } catch {
              return false;
            }
          })();
          return (
            <iframe
              key={`${browserUrl}:${browserRefreshKey}`}
              src={browserUrl}
              title="DanCoder Preview Browser"
              sandbox={isLocalPreview ? "allow-scripts allow-forms allow-popups" : undefined}
              className="h-full w-full flex-1 border-0 bg-white"
            />
          );
        })()
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--dc-surface-2)] text-[var(--dc-muted)]">
            <Globe className="h-6 w-6" />
          </div>
          <div className="text-[14px] font-medium text-[var(--dc-text)]">内置工作台浏览器</div>
          <p className="mt-1 max-w-xs text-[12px] text-[var(--dc-muted)]">
            在上方地址栏输入本地服务地址（如 http://127.0.0.1:5180）或工作区 HTML 文件路径即可预览，支持多标签与 DevTools。
          </p>
        </div>
      )}
    </div>
  );
};
