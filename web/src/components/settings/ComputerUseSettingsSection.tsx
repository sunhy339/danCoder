import React, { useEffect, useState } from "react";
import { Monitor, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { SettingsPageHeader } from "./SettingsPrimitives";
import { Switch } from "../ui/Switch";

export const ComputerUseSettingsSection: React.FC = () => {
  const [status, setStatus] = useState<{
    enabled: boolean;
    requireApproval: boolean;
    platform: string;
    supported: boolean;
  }>({
    enabled: false,
    requireApproval: true,
    platform: "win32",
    supported: true,
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/computer-use/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setStatus(d);
      })
      .catch(() => {});
  }, []);

  const update = async (patch: Partial<{ enabled: boolean; requireApproval: boolean }>) => {
    setSaving(true);
    try {
      const res = await fetch("/api/computer-use/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const d = await res.json();
        setStatus(d);
        toast.success(
          patch.enabled !== undefined
            ? patch.enabled
              ? "已开启操作电脑能力"
              : "已关闭操作电脑能力"
            : "已更新安全配置",
        );
      } else {
        toast.error("更新失败");
      }
    } catch {
      toast.error("无法连接后端服务");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <SettingsPageHeader
        title="操作电脑"
        description="授权 DanCoder 查看桌面窗口、截取屏幕并在审批后执行鼠标点击与键盘输入（Windows 原生）"
        action={
          <label className="inline-flex items-center gap-2.5 cursor-pointer select-none whitespace-nowrap">
            <span className={`text-[12.5px] font-medium ${status.enabled ? "text-[var(--dc-brand-ink)]" : "text-[var(--dc-muted)]"}`}>
              {status.enabled ? "已开启" : "已关闭"}
            </span>
            <Switch
              checked={status.enabled}
              disabled={saving || !status.supported}
              onChange={(checked) => void update({ enabled: checked })}
            />
          </label>
        }
      />

      {/* Safety Notice */}
      <div className="flex items-start gap-3 rounded-xl border border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] px-4 py-3.5 text-[12.5px] text-[var(--dc-wn-ink)]">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--dc-wn)]" />
        <div className="space-y-1">
          <div className="font-semibold">安全提示</div>
          <div className="opacity-90 leading-relaxed">
            开启后，AI 可调用桌面窗口枚举、截屏以及鼠标/键盘模拟工具。鼠标点击与按键发送默认属于高危操作，执行前会弹出审批确认卡片；网页任务仍建议优先使用「浏览器操控」。
          </div>
        </div>
      </div>

      {/* Available Native Tools */}
      <div className="rounded-2xl border border-zinc-200 bg-[#FAFAFA] p-5 space-y-3">
        <div className="inline-flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
          <Monitor className="h-4 w-4 text-zinc-500" /> 已内置原生桌面工具
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {[
            { name: "desktop_list_windows", risk: "只读", desc: "枚举当前可见桌面应用窗口标题与进程" },
            { name: "desktop_screenshot", risk: "只读", desc: "截取主屏幕 PNG 并保存到工作区供分析" },
            { name: "desktop_click", risk: "高危审批", desc: "在指定屏幕坐标执行左键 / 右键 / 双击" },
            { name: "desktop_send_keys", risk: "高危审批", desc: "向当前焦点窗口发送文本或快捷键组合" },
          ].map((t) => (
            <div key={t.name} className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[12px] font-semibold text-zinc-800">{t.name}</span>
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${
                    t.risk === "只读" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"
                  }`}
                >
                  {t.risk}
                </span>
              </div>
              <div className="mt-1 text-[11.5px] text-zinc-500">{t.desc}</div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
};
