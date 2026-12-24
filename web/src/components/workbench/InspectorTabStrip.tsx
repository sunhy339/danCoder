import React from "react";
import { Folder, GitCompare, Globe, Layers, MessageSquare, Plus, Terminal, Workflow, X } from "lucide-react";
import type { OpenWorkbenchTab } from "../Inspector";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { getFileBadge } from "../../lib/workbenchUtils";

function renderTabIcon(ot: OpenWorkbenchTab) {
  switch (ot.kind) {
    case "files":
      return <Folder className="h-3.5 w-3.5 text-[var(--dc-muted)]" />;
    case "browser":
      return <Globe className="h-3.5 w-3.5 text-[var(--dc-muted)]" />;
    case "review":
      return <GitCompare className="h-3.5 w-3.5 text-[var(--dc-ok)]" />;
    case "side_chat":
      return <MessageSquare className="h-3.5 w-3.5 text-[var(--dc-brand)]" />;
    case "workflow":
      return <Workflow className="h-3.5 w-3.5 text-[var(--dc-info)]" />;
    case "deliverables":
      return <Layers className="h-3.5 w-3.5 text-[var(--dc-brand)]" />;
    case "terminal":
      return <Terminal className="h-3.5 w-3.5 text-[var(--dc-muted)]" />;
    default: {
      const badge = getFileBadge(ot.path, ot.kind);
      return <span className={`font-mono text-[11px] font-bold ${badge.colorClass}`}>{badge.label}</span>;
    }
  }
}

export interface InspectorTabStripProps {
  isElectron: boolean;
  isMacElectron: boolean;
  openTabs: OpenWorkbenchTab[];
  currentTabId: string | undefined;
  activeTab: string;
  activeTabElRef: React.MutableRefObject<HTMLDivElement | null>;
  experimentalWorkflows: boolean;
  showPlusMenu: boolean;
  onSetShowPlusMenu: (open: boolean) => void;
  isGitRepo: boolean;
  gitChangesCount: number;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onOpenSingletonTab: (
    kind: "files" | "review" | "browser" | "side_chat" | "terminal" | "workflow" | "deliverables",
    title: string,
  ) => void;
  onOpenNewTerminalTab: () => void;
  onOpenNewBrowserTab: () => void;
}

export const InspectorTabStrip: React.FC<InspectorTabStripProps> = ({
  isElectron,
  isMacElectron,
  openTabs,
  currentTabId,
  activeTab,
  activeTabElRef,
  experimentalWorkflows,
  showPlusMenu,
  onSetShowPlusMenu,
  isGitRepo,
  gitChangesCount,
  onSelectTab,
  onCloseTab,
  onOpenSingletonTab,
  onOpenNewTerminalTab,
  onOpenNewBrowserTab,
}) => (
  <div
    className={`flex h-11 shrink-0 items-center border-b border-[var(--dc-border)] bg-[var(--dc-bg)] pl-2.5 ${
      isElectron ? (isMacElectron ? "electron-drag pr-2" : "electron-drag pr-[152px]") : "pr-2"
    }`}
  >
    <div className={`no-scrollbar flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto ${isElectron ? "electron-no-drag" : ""}`}>
      {openTabs.map((ot) => {
        const isAct = currentTabId === ot.id;
        return (
          <div
            key={ot.id}
            ref={isAct ? activeTabElRef : null}
            onClick={() => onSelectTab(ot.id)}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                onCloseTab(ot.id);
              }
            }}
            className={`group inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] transition-colors cursor-pointer ${
              isAct
                ? "bg-[var(--dc-surface-2)] font-medium text-[var(--dc-text)]"
                : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text-2)]"
            }`}
          >
            {renderTabIcon(ot)}
            <span className="max-w-[128px] truncate">{ot.title}</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                onCloseTab(ot.id);
              }}
              title="关闭标签页"
              className={`rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer ${
                isAct ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-100"
              }`}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        );
      })}
    </div>

    <div className={`relative ml-1 flex shrink-0 items-center gap-0.5 ${isElectron ? "electron-no-drag" : ""}`}>
      {isGitRepo && gitChangesCount > 0 && (
        <button
          type="button"
          title={`查看 ${gitChangesCount} 处 Git 变更差异`}
          onClick={() => onOpenSingletonTab("review", "审查")}
          className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium cursor-pointer outline-none ${
            activeTab === "review"
              ? "bg-[var(--dc-ok-soft)] text-[var(--dc-ok-ink)]"
              : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-ok)]"
          }`}
        >
          <GitCompare className="h-3.5 w-3.5" />
          <span className="font-mono tabular-nums">{gitChangesCount}</span>
        </button>
      )}
      <button
        type="button"
        title="成果实时预览（Markdown / Mermaid 图 / HTML 原型）"
        onClick={() => onOpenSingletonTab("deliverables", "成果预览")}
        className={`rounded-md p-1.5 cursor-pointer outline-none ${
          activeTab === "deliverables"
            ? "bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)]"
            : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-brand)]"
        }`}
      >
        <Layers className="h-3.5 w-3.5" />
      </button>
      {experimentalWorkflows && (
        <button
          type="button"
          title="在右侧栏打开节点编排（与当前对话联动）"
          onClick={() => onOpenSingletonTab("workflow", "节点编排")}
          className={`rounded-md p-1.5 cursor-pointer outline-none ${
            activeTab === "workflow"
              ? "bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)]"
              : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-brand)]"
          }`}
        >
          <Workflow className="h-3.5 w-3.5" />
        </button>
      )}
      <DropdownMenu open={showPlusMenu} onOpenChange={onSetShowPlusMenu}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            title="新建工作台标签页"
            className={`rounded-md p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer outline-none ${
              showPlusMenu ? "bg-[var(--dc-active)] text-[var(--dc-text)]" : ""
            }`}
          >
            <Plus className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="bottom" sideOffset={6} className="w-56">
          <DropdownMenuItem onSelect={() => onOpenSingletonTab("deliverables", "成果预览")} className="justify-between">
            <span className="inline-flex items-center gap-2.5"><Layers className="h-4 w-4 text-[var(--dc-brand)]" /><span>成果实时预览</span></span>
          </DropdownMenuItem>
          {experimentalWorkflows && (
            <DropdownMenuItem onSelect={() => onOpenSingletonTab("workflow", "节点编排")} className="justify-between">
              <span className="inline-flex items-center gap-2.5"><Workflow className="h-4 w-4 text-[var(--dc-brand)]" /><span>节点编排（联动对话）</span></span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => onOpenSingletonTab("side_chat", "侧边聊天")} className="justify-between">
            <span className="inline-flex items-center gap-2.5"><MessageSquare className="h-4 w-4 text-[var(--dc-muted)]" /><span>侧边聊天</span></span>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!isGitRepo} onSelect={() => onOpenSingletonTab("review", "审查")} className="justify-between">
            <span className="inline-flex items-center gap-2.5"><GitCompare className="h-4 w-4 text-[var(--dc-muted)]" /><span>审查</span></span>
            {!isGitRepo ? <span className="text-[11px] text-[var(--dc-muted)]">不是 Git 仓库</span> : <span className="font-mono text-[11px] text-[var(--dc-muted)]">{gitChangesCount}</span>}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onOpenNewTerminalTab()} className="justify-between">
            <span className="inline-flex items-center gap-2.5"><Terminal className="h-4 w-4 text-[var(--dc-muted)]" /><span>终端</span></span>
            <span className="font-mono text-[11px] text-[var(--dc-muted)]">Ctrl+`</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onOpenNewBrowserTab()} className="justify-between">
            <span className="inline-flex items-center gap-2.5"><Globe className="h-4 w-4 text-[var(--dc-muted)]" /><span>浏览器</span></span>
            <span className="font-mono text-[11px] text-[var(--dc-muted)]">Ctrl+T</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onOpenSingletonTab("files", "文件")} className="justify-between">
            <span className="inline-flex items-center gap-2.5"><Folder className="h-4 w-4 text-[var(--dc-muted)]" /><span>文件</span></span>
            <span className="font-mono text-[11px] text-[var(--dc-muted)]">Ctrl+P</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </div>
);
