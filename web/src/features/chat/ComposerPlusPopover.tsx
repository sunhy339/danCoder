import React, { memo, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileCode2, Folder, Globe, Monitor, Paperclip, Plus, Search, Users, X } from "lucide-react";
import { usePortalPopover } from "../../hooks/usePortalPopover";
import { PlusWorkflowSection, type PlusWorkflowItem } from "./PlusWorkflowSection";
import type { SlashPopoverEntry } from "./MentionSlashPopover";

export interface ComposerPlusPopoverProps {
  hasMessages: boolean;
  mountedAcpAgent: { id: string; name: string } | null;
  agentTeamEnabled: boolean;
  experimentalWorkflows: boolean;
  workflows: PlusWorkflowItem[];
  allSlashEntries: SlashPopoverEntry[];
  onToggleAgentTeam: () => void;
  onMediaFilesSelected: (files: FileList | null) => void;
  onInsertFileMention: (relPath: string) => void;
  onApplySlashCommand: (cmd: string, kind?: SlashPopoverEntry["kind"]) => void;
  onOpenSlashInput: () => void;
  onLoadWorkflows: () => void;
  onSelectWorkflow: (wf: PlusWorkflowItem) => void;
  onOpenWorkflowStudio?: () => void;
  onReportError: (msg: string) => void;
}

export const ComposerPlusPopover: React.FC<ComposerPlusPopoverProps> = memo(({
  hasMessages,
  mountedAcpAgent,
  agentTeamEnabled,
  experimentalWorkflows,
  workflows,
  allSlashEntries,
  onToggleAgentTeam,
  onMediaFilesSelected,
  onInsertFileMention,
  onApplySlashCommand,
  onOpenSlashInput,
  onLoadWorkflows,
  onSelectWorkflow,
  onOpenWorkflowStudio,
  onReportError,
}) => {
  const [showPlusMenu, setShowPlusMenu] = useState(false);
  const [plusSearch, setPlusSearch] = useState("");
  const [plusFileHits, setPlusFileHits] = useState<Array<{ path: string; isDir: boolean }>>([]);
  const [browserEnabled, setBrowserEnabled] = useState(false);
  const [browserToggling, setBrowserToggling] = useState(false);
  const [computerUseEnabled, setComputerUseEnabled] = useState(false);
  const [computerUseToggling, setComputerUseToggling] = useState(false);

  const plusMenuRef = useRef<HTMLDivElement>(null);
  const plusTriggerRef = useRef<HTMLButtonElement>(null);
  const plusPopoverRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const portalPos = usePortalPopover({
    open: showPlusMenu,
    anchorRef: plusTriggerRef,
    preferredDirection: !hasMessages ? "down" : "up",
    align: "left",
    width: 290,
    estimatedHeight: 360,
    offset: 8,
  });

  const fetchCapabilityStatuses = () => {
    fetch("/api/browser/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => {
        if (d && typeof d.enabled === "boolean") setBrowserEnabled(d.enabled);
      })
      .catch(() => {});
    fetch("/api/computer-use/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => {
        if (d && typeof d.enabled === "boolean") setComputerUseEnabled(d.enabled);
      })
      .catch(() => {});
  };

  useEffect(() => {
    fetchCapabilityStatuses();
  }, []);

  useEffect(() => {
    if (!showPlusMenu) return;
    fetchCapabilityStatuses();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        plusMenuRef.current &&
        !plusMenuRef.current.contains(target) &&
        (!plusPopoverRef.current || !plusPopoverRef.current.contains(target))
      ) {
        setShowPlusMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowPlusMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showPlusMenu]);

  useEffect(() => {
    if (!showPlusMenu) return;
    const q = plusSearch.trim();
    if (!q) {
      setPlusFileHits([]);
      return;
    }
    const timer = setTimeout(() => {
      fetch(`/api/search-files?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : { items: [] }))
        .then((d: { items?: Array<{ path: string; isDir: boolean }> }) => setPlusFileHits((d.items ?? []).slice(0, 6)))
        .catch(() => setPlusFileHits([]));
    }, 120);
    return () => clearTimeout(timer);
  }, [showPlusMenu, plusSearch]);

  const toggleComputerUse = async () => {
    if (computerUseToggling) return;
    const next = !computerUseEnabled;
    setComputerUseToggling(true);
    try {
      const res = await fetch("/api/computer-use/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (res.ok) {
        const d = (await res.json()) as { enabled?: boolean };
        setComputerUseEnabled(Boolean(d.enabled));
      } else {
        onReportError("切换操作电脑开关失败");
      }
    } catch {
      onReportError("无法连接到本地后端服务");
    } finally {
      setComputerUseToggling(false);
    }
  };

  const toggleBrowserControl = async () => {
    if (browserToggling) return;
    const next = !browserEnabled;
    setBrowserToggling(true);
    try {
      const res = await fetch("/api/browser/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (res.ok) {
        const d = (await res.json()) as { enabled?: boolean };
        setBrowserEnabled(Boolean(d.enabled));
      } else {
        onReportError("切换浏览器操控开关失败");
      }
    } catch {
      onReportError("无法连接到本地后端服务");
    } finally {
      setBrowserToggling(false);
    }
  };

  const q = plusSearch.trim().toLowerCase();
  const allCmds = q
    ? allSlashEntries.filter((h) => h.cmd.toLowerCase().includes(q) || h.desc.toLowerCase().includes(q))
    : [];

  return (
    <div ref={plusMenuRef} className="relative flex items-center gap-1">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,application/pdf,audio/*,video/mp4,video/webm"
        multiple
        className="hidden"
        onChange={(e) => {
          onMediaFilesSelected(e.target.files);
          e.target.value = "";
        }}
      />
      <button
        ref={plusTriggerRef}
        onClick={() => {
          setPlusSearch("");
          setShowPlusMenu((v) => {
            const next = !v;
            if (next && experimentalWorkflows && !mountedAcpAgent) onLoadWorkflows();
            return next;
          });
        }}
        title="添加文件、运行方式与斜杠命令"
        className={`relative flex h-7 w-7 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
          showPlusMenu
            ? "border-[var(--dc-border)] bg-[var(--dc-active)] text-[var(--dc-text)]"
            : "border-transparent text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
        }`}
      >
        <Plus className="h-4 w-4" />
        {(browserEnabled || (!mountedAcpAgent && agentTeamEnabled) || computerUseEnabled) && (
          <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-[var(--dc-brand)]" />
        )}
      </button>
      {!mountedAcpAgent && agentTeamEnabled && (
        <button
          type="button"
          onClick={onToggleAgentTeam}
          title="已开启强制团队计划模式（点击恢复默认自动协作）"
          className="inline-flex items-center gap-1 rounded-full bg-[var(--dc-brand-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--dc-brand-ink)] ring-1 ring-[var(--dc-brand-border)] hover:opacity-90 cursor-pointer whitespace-nowrap"
        >
          <Users className="h-3 w-3 shrink-0" />
          <span>团队计划</span>
          <X className="h-2.5 w-2.5 opacity-60" />
        </button>
      )}

      {showPlusMenu &&
        portalPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={plusPopoverRef}
            style={portalPos.style}
            className="flex flex-col overflow-hidden rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[var(--dc-shadow-popover)]"
          >
            <div className="flex shrink-0 items-center gap-2 border-b border-[var(--dc-border-subtle)] px-3 py-2.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--dc-text-3)]" />
            <input
              autoFocus
              value={plusSearch}
              onChange={(e) => setPlusSearch(e.target.value)}
              placeholder="搜索技能、文件、斜杠命令..."
              className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--dc-text-1)] placeholder:text-[var(--dc-text-3)] outline-none"
            />
            <kbd className="rounded border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-text-3)]">
              Esc
            </kbd>
          </div>

          {q ? (
            <div className="max-h-64 overflow-y-auto p-1.5 space-y-1">
              {allCmds.length === 0 && plusFileHits.length === 0 ? (
                <div className="px-2.5 py-3 text-center text-[12px] text-[var(--dc-text-3)]">无匹配项</div>
              ) : (
                <>
                  {plusFileHits.length > 0 && (
                    <div>
                      <div className="px-2 py-0.5 text-[11px] font-medium text-[var(--dc-text-3)]">工作区文件</div>
                      {plusFileHits.map((f) => (
                        <button
                          key={f.path}
                          onClick={() => {
                            onInsertFileMention(f.path);
                            setShowPlusMenu(false);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--dc-text-1)] hover:bg-[var(--dc-surface-2)] cursor-pointer"
                        >
                          {f.isDir ? (
                            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
                          ) : (
                            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--dc-text-3)]" />
                          )}
                          <span className="truncate font-mono">{f.path}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {allCmds.length > 0 && (
                    <div>
                      <div className="px-2 py-0.5 text-[11px] font-medium text-[var(--dc-text-3)]">命令与技能</div>
                      {allCmds.map((h) => (
                        <button
                          key={h.cmd}
                          onClick={() => {
                            onApplySlashCommand(h.cmd, h.kind);
                            setShowPlusMenu(false);
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] hover:bg-[var(--dc-surface-2)] cursor-pointer"
                        >
                          <span className="font-medium text-[var(--dc-text-1)]">{h.cmd}</span>
                          <span className="truncate text-[11px] text-[var(--dc-text-3)]">{h.desc}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="p-2">
                <div className="px-2 pb-1 text-[11px] font-medium text-[var(--dc-text-3)]">给这次任务用</div>
                <button
                  onClick={() => {
                    setShowPlusMenu(false);
                    fileInputRef.current?.click();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] text-[var(--dc-text-1)] hover:bg-[var(--dc-surface-2)] transition-colors cursor-pointer"
                >
                  <Paperclip className="h-4 w-4 text-[var(--dc-text-2)]" />
                  <span>添加图片 / PDF / 音视频</span>
                </button>
              </div>

              <div className="border-t border-[var(--dc-border-subtle)] p-2">
                <div className="px-2 pb-1 text-[11px] font-medium text-[var(--dc-text-3)]">运行方式</div>
                {!mountedAcpAgent && (
                  <button
                    onClick={onToggleAgentTeam}
                    title="默认模式已自动按需派发子代理；开启后将先生成可编辑的团队分工计划卡"
                    className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-[var(--dc-text-1)] hover:bg-[var(--dc-surface-2)] transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Users className="h-4 w-4 text-[var(--dc-text-2)]" />
                      <span>团队计划模式</span>
                    </span>
                    <span
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                        agentTeamEnabled ? "bg-[var(--dc-brand)]" : "bg-[var(--dc-border-strong)]"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                          agentTeamEnabled ? "translate-x-4.5" : "translate-x-0.5"
                        }`}
                      />
                    </span>
                  </button>
                )}
                <button
                  onClick={() => void toggleBrowserControl()}
                  disabled={browserToggling}
                  className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-[var(--dc-text-1)] hover:bg-[var(--dc-surface-2)] transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Globe className="h-4 w-4 text-[var(--dc-text-2)]" />
                    <span>浏览器操控</span>
                  </span>
                  <span
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      browserEnabled ? "bg-[var(--dc-brand)]" : "bg-[var(--dc-border-strong)]"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        browserEnabled ? "translate-x-4.5" : "translate-x-0.5"
                      }`}
                    />
                  </span>
                </button>
                <button
                  onClick={() => void toggleComputerUse()}
                  disabled={computerUseToggling}
                  className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-[var(--dc-text-1)] hover:bg-[var(--dc-surface-2)] transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Monitor className="h-4 w-4 text-[var(--dc-text-2)]" />
                    <span>操作电脑</span>
                  </span>
                  <span
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      computerUseEnabled ? "bg-[var(--dc-brand)]" : "bg-[var(--dc-border-strong)]"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        computerUseEnabled ? "translate-x-4.5" : "translate-x-0.5"
                      }`}
                    />
                  </span>
                </button>
              </div>

              {experimentalWorkflows && !mountedAcpAgent && (
                <PlusWorkflowSection
                  workflows={workflows}
                  onSelect={(wf) => {
                    onSelectWorkflow(wf);
                    setShowPlusMenu(false);
                  }}
                  onOpenStudio={
                    onOpenWorkflowStudio
                      ? () => {
                          setShowPlusMenu(false);
                          onOpenWorkflowStudio();
                        }
                      : undefined
                  }
                />
              )}

              <div className="border-t border-[var(--dc-border-subtle)] p-1.5">
                <button
                  onClick={() => {
                    setShowPlusMenu(false);
                    onOpenSlashInput();
                  }}
                  className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-[var(--dc-text-1)] hover:bg-[var(--dc-surface-2)] transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span className="inline-flex h-4 w-4 items-center justify-center font-mono text-[13px] text-[var(--dc-text-2)]">
                      /
                    </span>
                    <span>斜杠命令</span>
                  </span>
                  <kbd className="rounded border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-text-3)]">
                    /
                  </kbd>
                </button>
              </div>
            </div>
          )}
          </div>,
          document.body,
        )}
    </div>
  );
});
ComposerPlusPopover.displayName = "ComposerPlusPopover";
