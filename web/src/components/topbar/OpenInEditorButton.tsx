import React, { useEffect, useState } from "react";
import { ChevronDown, Code2, FolderOpen, Terminal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Hint } from "../ui/tooltip";
import { Badge } from "../ui/Badge";

interface DetectedOpenTargetItem {
  id: string;
  label: string;
  kind: "ide" | "file_manager" | "terminal";
}

const FALLBACK_OPEN_TARGETS: DetectedOpenTargetItem[] = [
  { id: "vscode", label: "VS Code", kind: "ide" },
  { id: "explorer", label: "文件资源管理器", kind: "file_manager" },
  { id: "terminal", label: "系统终端", kind: "terminal" },
];

export const OpenInEditorButton: React.FC = () => {
  const [targets, setTargets] = useState<DetectedOpenTargetItem[]>(FALLBACK_OPEN_TARGETS);
  const [preferredId, setPreferredId] = useState<string>(() => {
    try {
      return localStorage.getItem("dc_default_editor") || "vscode";
    } catch {
      return "vscode";
    }
  });

  useEffect(() => {
    let cancelled = false;
    const loadTargets = async () => {
      try {
        const res = await fetch("/api/open-in-editor/targets");
        if (!res.ok) return;
        const data = (await res.json()) as { targets?: DetectedOpenTargetItem[] };
        if (!cancelled && Array.isArray(data.targets) && data.targets.length > 0) {
          setTargets(data.targets);
        }
      } catch {
        // keep fallback targets
      }
    };
    void loadTargets();

    const onCfg = (ev: Event) => {
      const d = (ev as CustomEvent<{ defaultEditor?: string }>).detail;
      if (d?.defaultEditor) setPreferredId(d.defaultEditor);
    };
    window.addEventListener("dc-general-config-changed", onCfg);
    return () => {
      cancelled = true;
      window.removeEventListener("dc-general-config-changed", onCfg);
    };
  }, []);

  const primaryTarget =
    targets.find((t) => t.id === preferredId) ??
    targets.find((t) => t.kind === "ide") ??
    targets[0] ??
    FALLBACK_OPEN_TARGETS[0];

  const launch = async (targetId: string) => {
    try {
      const res = await fetch("/api/open-in-editor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: targetId }),
      });
      if (res.ok && targetId !== "terminal") {
        setPreferredId(targetId);
        try {
          localStorage.setItem("dc_default_editor", targetId);
        } catch {
          // ignore storage failure
        }
      }
    } catch {
      // ignore launch error silently
    }
  };

  const renderTargetIcon = (item: DetectedOpenTargetItem) => {
    if (item.kind === "terminal") return <Terminal className="h-3.5 w-3.5 text-[var(--dc-muted)]" />;
    if (item.kind === "file_manager") return <FolderOpen className="h-3.5 w-3.5 text-[var(--dc-wn)]" />;
    if (item.id === "vscode") return <Code2 className="h-3.5 w-3.5 text-[var(--dc-brand)]" />;
    if (item.id === "windsurf") return <Code2 className="h-3.5 w-3.5 text-[var(--dc-ok)]" />;
    return <Code2 className="h-3.5 w-3.5 text-[var(--dc-text-2)]" />;
  };

  const orderedTargets = [
    ...targets.filter((t) => t.id === primaryTarget.id),
    ...targets.filter((t) => t.id !== primaryTarget.id && t.kind !== "terminal"),
    ...targets.filter((t) => t.id !== primaryTarget.id && t.kind === "terminal"),
  ];

  return (
    <div className="inline-flex h-7 items-center overflow-hidden rounded-lg border border-transparent hover:border-[var(--dc-border)] hover:bg-[var(--dc-hover)] transition-colors">
      <Hint label={`在 ${primaryTarget.label} 中打开工作区`}>
        <button
          type="button"
          onClick={() => void launch(primaryTarget.id)}
          className="inline-flex h-full items-center gap-1.5 px-2 text-[12px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] cursor-pointer outline-none"
        >
          {renderTargetIcon(primaryTarget)}
        </button>
      </Hint>
      <DropdownMenu>
        <Hint label="选择其他已安装的编辑器或终端">
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="inline-flex h-full items-center pr-1.5 pl-0.5 text-[var(--dc-subtle)] hover:text-[var(--dc-text)] cursor-pointer outline-none"
            >
              <ChevronDown className="h-3 w-3" />
            </button>
          </DropdownMenuTrigger>
        </Hint>
        <DropdownMenuContent align="end" className="w-52">
          {orderedTargets.map((item) => (
            <DropdownMenuItem key={item.id} onSelect={() => void launch(item.id)}>
              {renderTargetIcon(item)}
              <span className="flex-1 truncate">
                {item.kind === "ide" ? `在 ${item.label} 中打开` : item.label}
              </span>
              {item.id === primaryTarget.id && (
                <Badge tone="neutral">默认</Badge>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};

