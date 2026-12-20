import React, { useEffect, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, Loader2, RotateCcw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Dropdown } from "../../components/Dropdown";
import { SettingsGroup, SettingsRow, SettingsSection } from "../../components/settings/SettingsPrimitives";

const TERMINAL_FONT_OPTIONS = [
  { value: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace", label: "Cascadia Code / JetBrains Mono" },
  { value: "'JetBrains Mono', Consolas, monospace", label: "JetBrains Mono" },
  { value: "Consolas, 'Courier New', monospace", label: "Consolas (Windows 默认)" },
  { value: "'Fira Code', Consolas, monospace", label: "Fira Code" },
];

const TERMINAL_SIZE_OPTIONS = [11, 12, 12.5, 13, 14, 15, 16].map((n) => ({
  value: String(n),
  label: `${n} px`,
}));

export const TerminalSettingsCard: React.FC = () => {
  const [shell, setShell] = useState("auto");
  const [fontSize, setFontSize] = useState(12.5);
  const [fontFamily, setFontFamily] = useState(TERMINAL_FONT_OPTIONS[0].value);
  const [shells, setShells] = useState<Array<{ id: string; label: string; available: boolean }>>([
    { id: "auto", label: "自动选择 (PowerShell)", available: true },
    { id: "powershell", label: "Windows PowerShell", available: true },
    { id: "cmd", label: "命令提示符 (CMD)", available: true },
  ]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/terminal/config")
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          d: {
            config?: { shell?: string; fontSize?: number; fontFamily?: string };
            availableShells?: Array<{ id: string; label: string; available: boolean }>;
          } | null,
        ) => {
          if (d?.config) {
            if (d.config.shell) setShell(d.config.shell);
            if (typeof d.config.fontSize === "number") setFontSize(d.config.fontSize);
            if (d.config.fontFamily) setFontFamily(d.config.fontFamily);
          }
          if (Array.isArray(d?.availableShells) && d.availableShells.length > 0) {
            setShells(d.availableShells);
          }
        },
      )
      .catch(() => {});
  }, []);

  const updateConfig = async (patch: Partial<{ shell: string; fontSize: number; fontFamily: string }>) => {
    setSaving(true);
    try {
      const res = await fetch("/api/terminal/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        config?: { shell: string; fontSize: number; fontFamily: string };
      };
      if (res.ok && data.config) {
        setShell(data.config.shell);
        setFontSize(data.config.fontSize);
        setFontFamily(data.config.fontFamily);
        window.dispatchEvent(new CustomEvent("dc-terminal-config-changed", { detail: data.config }));
        toast.success(patch.shell ? "已更新默认 Shell（新开或重置终端后生效）" : "已更新终端外观");
      } else {
        toast.error("保存终端设置失败");
      }
    } catch {
      toast.error("无法连接后端服务");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection
      title="内置终端设置"
      description="字体大小与字体族实时应用于底部终端（Ctrl+`）；切换 Shell 后点击终端右上角「重置」生效"
      action={saving ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-muted)]" /> : undefined}
    >
      <SettingsGroup>
        <SettingsRow title="默认 Shell" description="新开内置终端时优先启动的命令行环境">
          <div className="w-52">
            <Dropdown
              value={shell}
              options={shells.filter((s) => s.available).map((s) => ({ value: s.id, label: s.label }))}
              onChange={(v) => void updateConfig({ shell: v })}
              maxWidthClass="max-w-none"
            />
          </div>
        </SettingsRow>
        <SettingsRow title="字体大小" description="底部终端正文渲染字号">
          <div className="w-36">
            <Dropdown
              value={String(fontSize)}
              options={TERMINAL_SIZE_OPTIONS}
              onChange={(v) => void updateConfig({ fontSize: Number(v) })}
              maxWidthClass="max-w-none"
            />
          </div>
        </SettingsRow>
        <SettingsRow title="等宽字体" description="优先使用本机已安装的编程等宽字体">
          <div className="w-52">
            <Dropdown
              value={fontFamily}
              options={TERMINAL_FONT_OPTIONS}
              onChange={(v) => void updateConfig({ fontFamily: v })}
              maxWidthClass="max-w-none"
            />
          </div>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
};

interface DoctorCheckItem {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  detail: string;
}

export const DoctorDiagnosticsCard: React.FC = () => {
  const [running, setRunning] = useState(false);
  const [checks, setChecks] = useState<DoctorCheckItem[] | null>(null);

  const runDoctor = async () => {
    setRunning(true);
    try {
      const res = await fetch("/api/doctor");
      const data = (await res.json()) as { checks?: DoctorCheckItem[] };
      setChecks(data.checks ?? []);
    } catch (err) {
      toast.error(`健康检查失败: ${(err as Error).message}`);
    } finally {
      setRunning(false);
    }
  };

  const resetUiCache = () => {
    try {
      const keysToClear: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith("dc_") || k.startsWith("dancoder"))) {
          keysToClear.push(k);
        }
      }
      for (const k of keysToClear) localStorage.removeItem(k);
      toast.success("已清理界面布局缓存（模型、会话与记忆不受影响），正在刷新...");
      setTimeout(() => window.location.reload(), 600);
    } catch {
      toast.error("清理缓存失败");
    }
  };

  return (
    <SettingsSection
      title="环境健康检查 (Doctor)"
      description="一键排查 Node、Git、ripgrep、安全信任、独立验收、LSP 与模型接口连通性"
      action={
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={resetUiCache}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
            <span>重置界面缓存</span>
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void runDoctor()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--dc-accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
            <span>{running ? "诊断中..." : "运行健康检查"}</span>
          </button>
        </div>
      }
    >
      {checks && (
        <SettingsGroup>
          {checks.map((c) => (
            <div key={c.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-[12.5px]">
              <div className="flex items-center gap-2 shrink-0">
                {c.status === "pass" && <CheckCircle2 className="h-4 w-4 text-[var(--dc-ok-ink)] shrink-0" />}
                {c.status === "warn" && <AlertTriangle className="h-4 w-4 text-[var(--dc-wn-ink)] shrink-0" />}
                {c.status === "fail" && <XCircle className="h-4 w-4 text-[var(--dc-er-ink)] shrink-0" />}
                <span className="font-medium text-[var(--dc-text)] whitespace-nowrap">{c.label}</span>
              </div>
              <span className="min-w-0 truncate text-right font-mono text-[11.5px] text-[var(--dc-muted)]" title={c.detail}>
                {c.detail}
              </span>
            </div>
          ))}
        </SettingsGroup>
      )}
    </SettingsSection>
  );
};
