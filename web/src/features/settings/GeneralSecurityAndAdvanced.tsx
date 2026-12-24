import React, { useEffect, useState } from "react";
import { ChevronDown, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { AppState, PermissionsDiagnosticsPayload } from "../../types";
import { Dropdown } from "../../components/Dropdown";
import { BypassPermissionModal } from "../../components/ui/ConfirmModal";
import {
  SettingsBlock,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "../../components/settings/SettingsPrimitives";

interface GeneralSecurityAndAdvancedProps {
  state: AppState;
  models: string[];
  onQuickCommand: (cmd: string) => void;
  onRefreshState?: () => void;
}

export const PERMISSION_MODE_OPTIONS = [
  { value: "default", label: "询问权限", description: "读写文件与执行命令前确认", dotClass: "bg-blue-500" },
  { value: "auto-edit", label: "自动编辑", description: "自动改代码，执行命令前确认", dotClass: "bg-emerald-500" },
  { value: "plan", label: "规划模式", description: "仅只读分析与制定方案", dotClass: "bg-purple-500" },
  { value: "dontAsk", label: "免打扰模式", description: "未放行操作静默拒绝不弹窗", dotClass: "bg-amber-500" },
  { value: "bypass", label: "Turbo 跳过权限", description: "自动放行所有非高危操作", dotClass: "bg-rose-500" },
];

export const GeneralSecurityAndAdvanced: React.FC<GeneralSecurityAndAdvancedProps> = ({
  state,
  models,
  onQuickCommand,
  onRefreshState,
}) => {
  const [confirmBypassOpen, setConfirmBypassOpen] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [savedRules, setSavedRules] = useState<{ allow: string[]; deny: string[]; sessionAllow: string[] }>({
    allow: [],
    deny: [],
    sessionAllow: [],
  });
  const [clearingRules, setClearingRules] = useState(false);

  const [maxCtx, setMaxCtx] = useState(String(state.maxContextTokens));
  const [ratio, setRatio] = useState(String(Math.round(state.compactThresholdRatio * 100)));
  const [streamTimeoutSec, setStreamTimeoutSec] = useState(String(Math.round((state.streamIdleTimeoutMs ?? 90_000) / 1000)));
  const [maxSubagents, setMaxSubagents] = useState(String(state.maxConcurrentSubagents ?? 4));
  const [maxCostUsdInput, setMaxCostUsdInput] = useState(String(state.maxSessionCostUsd ?? 0));
  const [customShellInput, setCustomShellInput] = useState(state.customShellPath ?? "");
  const [verifyCommandsInput, setVerifyCommandsInput] = useState((state.verifyCommands ?? []).join(" ; "));
  const [additionalDirsInput, setAdditionalDirsInput] = useState((state.additionalDirs ?? []).join(" ; "));
  const [retentionDays, setRetentionDays] = useState(String(state.sessionRetentionDays ?? 0));
  const [verifierModelDraft, setVerifierModelDraft] = useState("");

  useEffect(() => { setMaxCtx(String(state.maxContextTokens)); }, [state.maxContextTokens, state.model]);
  useEffect(() => { setRatio(String(Math.round(state.compactThresholdRatio * 100))); }, [state.compactThresholdRatio]);
  useEffect(() => { setMaxCostUsdInput(String(state.maxSessionCostUsd ?? 0)); }, [state.maxSessionCostUsd]);
  useEffect(() => { setVerifyCommandsInput((state.verifyCommands ?? []).join(" ; ")); }, [state.verifyCommands]);
  useEffect(() => { setAdditionalDirsInput((state.additionalDirs ?? []).join(" ; ")); }, [state.additionalDirs]);

  const loadRuleSummary = async () => {
    try {
      const res = await fetch("/api/permissions");
      if (!res.ok) return;
      const d = (await res.json()) as PermissionsDiagnosticsPayload;
      setSavedRules({ allow: d.allow ?? [], deny: d.deny ?? [], sessionAllow: d.sessionAllow ?? [] });
    } catch {
      // ignore
    }
  };

  useEffect(() => { void loadRuleSummary(); }, [state.workspaceRoot, state.permissionMode]);

  const totalSavedRules = savedRules.allow.length + savedRules.deny.length + savedRules.sessionAllow.length;

  const clearAllSavedRules = async () => {
    if (clearingRules) return;
    setClearingRules(true);
    try {
      for (const r of savedRules.allow) {
        await fetch("/api/permissions", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "allow", rule: r }) });
      }
      for (const r of savedRules.deny) {
        await fetch("/api/permissions", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "deny", rule: r }) });
      }
      if (savedRules.sessionAllow.length > 0) {
        await fetch("/api/permissions", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "sessionAllow", rule: "" }) });
      }
      await loadRuleSummary();
      onRefreshState?.();
      toast.success("已清空已记住的权限放行规则");
    } catch {
      toast.error("清空规则失败");
    } finally {
      setClearingRules(false);
    }
  };

  const uniqueModels = Array.from(
    new Set([
      ...(state.fastModel ? [state.fastModel] : []),
      ...(state.fallbackModel ? [state.fallbackModel] : []),
      ...(state.model ? [state.model] : []),
      ...models,
    ]),
  );

  return (
    <>
      <SettingsSection title="权限与运行安全" description="与本地运行时（Antigravity 等）通用同步，作用于新建会话">
        <SettingsGroup>
          <SettingsRow
            title="默认会话权限"
            description="控制编辑文件与执行终端命令时是否需要确认；选择「自动接受编辑」将无需确认直接写入文件"
          >
            <div className="w-48">
              <Dropdown
                value={state.permissionMode}
                options={PERMISSION_MODE_OPTIONS}
                onChange={(v) => {
                  if (v === "bypass" && state.permissionMode !== "bypass") {
                    setConfirmBypassOpen(true);
                    return;
                  }
                  onQuickCommand(`/config set mode ${v}`);
                }}
                maxWidthClass="max-w-none"
              />
            </div>
          </SettingsRow>

          <SettingsRow title="默认推理强度" description="新建会话的默认深度思考档位">
            <div className="w-48">
              <Dropdown
                value={state.reasoningEffort}
                options={[
                  { value: "none", label: "关闭 (None)", description: "最快响应" },
                  { value: "low", label: "低 (Low)", description: "轻度推理" },
                  { value: "medium", label: "中 (Medium)", description: "默认平衡" },
                  { value: "high", label: "高 (High)", description: "复杂架构与排错" },
                  { value: "xhigh", label: "超高 (xhigh)", description: "深度攻坚" },
                  { value: "max", label: "极限 (max)", description: "最大思考预算" },
                ]}
                onChange={(v) => onQuickCommand(`/effort ${v}`)}
                maxWidthClass="max-w-none"
              />
            </div>
          </SettingsRow>

          <SettingsRow
            title="命令执行隔离"
            description={
              state.sandboxSafetyStatus === "isolated"
                ? "当前内核状态：全隔离（文件系统 + 断网 Namespace）"
                : state.sandboxSafetyStatus === "write_isolated"
                  ? "当前内核状态：Windows NT 低完整性写隔离 (S-1-16-4096) + Job Object"
                  : state.sandboxSafetyStatus === "degraded"
                    ? "当前内核状态：降级（建议启用 Docker 或 WSL2 + bwrap）"
                    : "选择运行终端命令时的安全隔离级别"
            }
          >
            <div className="w-52">
              <Dropdown
                value={state.sandboxMode}
                options={[
                  { value: "local", label: "本地护栏", description: "路径保护与高危命令拦截" },
                  { value: "os-sandbox", label: "OS 内核沙盒 (免 Docker)", description: "Windows 低完整性写隔离 / Linux bwrap / macOS Seatbelt" },
                  { value: "docker", label: "Docker 容器隔离", description: "会话级无外网容器隔离" },
                ]}
                onChange={(v) => onQuickCommand(`/config set sandbox ${v}`)}
                maxWidthClass="max-w-none"
              />
            </div>
          </SettingsRow>

          {totalSavedRules > 0 && (
            <SettingsRow
              title="已记住的放行规则"
              description={`当前项目已记录 ${totalSavedRules} 条（来自审批卡片「永久放行 / 本会话放行」或 /permissions）`}
            >
              <button
                type="button"
                disabled={clearingRules}
                onClick={() => void clearAllSavedRules()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:border-[var(--dc-er-border)] hover:bg-[var(--dc-er-soft)] hover:text-[var(--dc-er-ink)] cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>全部清空</span>
              </button>
            </SettingsRow>
          )}
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="高级引擎与上下文参数" description="面向进阶调优，日常使用保持默认即可">
        <SettingsGroup>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-3 text-left text-[13px] font-medium text-[var(--dc-text)] hover:bg-[var(--dc-hover)] transition-colors cursor-pointer"
          >
            <span>上下文压缩、快慢模型路由、独立验收（Auto Verify）与超时预算</span>
            <ChevronDown className={`h-4 w-4 shrink-0 text-[var(--dc-muted)] transition-transform ${showAdvanced ? "rotate-180" : ""}`} />
          </button>

          {showAdvanced && (
            <>
              <SettingsSwitchRow
                title="独立只读 Verifier 自动验收门禁"
                description="代码修改收尾前，自动派发独立只读评审检查 Diff 与需求符合度，发现阻断缺陷自动修复"
                checked={Boolean(state.autoVerify)}
                onChange={(next) => onQuickCommand(`/config set autoVerify ${next ? "on" : "off"}`)}
              />

              {state.autoVerify && (
                <SettingsRow title="独立验收模型（可选）" description="留空沿用主模型；建议配更强推理模型做跨模型验收">
                  <div className="flex items-center gap-1.5">
                    <input
                      value={verifierModelDraft}
                      onChange={(e) => setVerifierModelDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          onQuickCommand(`/config set verifierModel ${verifierModelDraft.trim() || "off"}`);
                          toast.success("已更新独立验收模型");
                        }
                      }}
                      placeholder="例如高阶推理模型 ID"
                      className="w-40 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-border-strong)]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onQuickCommand(`/config set verifierModel ${verifierModelDraft.trim() || "off"}`);
                        toast.success("已更新独立验收模型");
                      }}
                      className="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
                    >
                      应用
                    </button>
                  </div>
                </SettingsRow>
              )}

              <SettingsRow title="快模型路由" description="用于上下文摘要、标题生成与轻量只读探索">
                <div className="w-52">
                  <Dropdown
                    searchable
                    value={state.fastModel || "off"}
                    options={[
                      { value: "off", label: `继承主模型 (${state.model})` },
                      ...uniqueModels.map((m) => ({ value: m, label: m })),
                    ]}
                    onChange={(v) => onQuickCommand(`/config set fastModel ${v}`)}
                    maxWidthClass="max-w-none"
                  />
                </div>
              </SettingsRow>

              <SettingsRow title="容灾兜底模型" description="主模型 503/529 过载时自动降级切换">
                <div className="w-52">
                  <Dropdown
                    searchable
                    value={state.fallbackModel || "off"}
                    options={[
                      { value: "off", label: "不单独指定" },
                      ...uniqueModels.map((m) => ({ value: m, label: m })),
                    ]}
                    onChange={(v) => onQuickCommand(`/config set fallbackModel ${v}`)}
                    maxWidthClass="max-w-none"
                  />
                </div>
              </SettingsRow>

              <SettingsRow title="输出风格" description="调整回复的详略偏好">
                <div className="w-44">
                  <Dropdown
                    value={state.outputStyle ?? "default"}
                    options={[
                      { value: "default", label: "默认均衡" },
                      { value: "concise", label: "极简精炼" },
                      { value: "detailed", label: "详细讲解" },
                    ]}
                    onChange={(v) => onQuickCommand(`/config set outputStyle ${v}`)}
                    maxWidthClass="max-w-none"
                  />
                </div>
              </SettingsRow>

              <SettingsBlock className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">
                    上下文上限（{state.model}）
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {[64000, 128000, 200000, 1000000].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => { setMaxCtx(String(preset)); onQuickCommand(`/config set modelContext ${preset}`); }}
                        className={`rounded-lg border px-2 py-1 font-mono text-[11px] cursor-pointer ${
                          Number(maxCtx) === preset
                            ? "border-[var(--dc-accent)] bg-[var(--dc-accent)] text-[var(--dc-accent-fg)]"
                            : "border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                        }`}
                      >
                        {preset >= 1000000 ? `${preset / 1000000}M` : `${preset / 1000}k`}
                      </button>
                    ))}
                    <input
                      value={maxCtx}
                      onChange={(e) => setMaxCtx(e.target.value)}
                      onBlur={() => { if (maxCtx.trim() && Number(maxCtx) !== state.maxContextTokens) onQuickCommand(`/config set modelContext ${maxCtx.trim()}`); }}
                      className="w-20 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1 font-mono text-[12px] text-[var(--dc-text)] outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">自动压缩阈值 (%)</label>
                  <div className="flex flex-wrap gap-1.5">
                    {[70, 80, 90].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => { setRatio(String(preset)); onQuickCommand(`/config set compactThresholdRatio ${preset}%`); }}
                        className={`rounded-lg border px-2 py-1 font-mono text-[11px] cursor-pointer ${
                          Number(ratio) === preset
                            ? "border-[var(--dc-accent)] bg-[var(--dc-accent)] text-[var(--dc-accent-fg)]"
                            : "border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                        }`}
                      >
                        {preset}%
                      </button>
                    ))}
                    <input
                      value={ratio}
                      onChange={(e) => setRatio(e.target.value)}
                      onBlur={() => { if (ratio.trim()) onQuickCommand(`/config set compactThresholdRatio ${ratio.trim()}%`); }}
                      className="w-16 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1 font-mono text-[12px] text-[var(--dc-text)] outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">流式空闲超时（秒，10–600）</label>
                  <input
                    type="number" min={10} max={600} value={streamTimeoutSec}
                    onChange={(e) => setStreamTimeoutSec(e.target.value)}
                    onBlur={() => {
                      const sec = Number(streamTimeoutSec);
                      if (Number.isFinite(sec) && sec >= 10 && sec <= 600 && sec !== Math.round((state.streamIdleTimeoutMs ?? 90_000) / 1000)) {
                        onQuickCommand(`/config set streamIdleTimeoutMs ${sec}s`);
                      }
                    }}
                    className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-text-2)]">子代理并发</label>
                    <input
                      type="number" min={1} max={16} value={maxSubagents}
                      onChange={(e) => setMaxSubagents(e.target.value)}
                      onBlur={() => {
                        const n = Number(maxSubagents);
                        if (Number.isFinite(n) && n >= 1 && n <= 16 && n !== (state.maxConcurrentSubagents ?? 4)) {
                          onQuickCommand(`/config set maxConcurrentSubagents ${n}`);
                        }
                      }}
                      className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-text-2)]">保留天数</label>
                    <input
                      type="number" min={0} max={3650} value={retentionDays}
                      onChange={(e) => setRetentionDays(e.target.value)}
                      onBlur={() => {
                        const n = Number(retentionDays);
                        if (Number.isFinite(n) && n >= 0 && n <= 3650 && n !== (state.sessionRetentionDays ?? 0)) {
                          onQuickCommand(`/config set sessionRetentionDays ${n}`);
                        }
                      }}
                      className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--dc-text-2)]">费用上限 $</label>
                    <input
                      type="number" min={0} max={10000} step={0.5} value={maxCostUsdInput}
                      onChange={(e) => setMaxCostUsdInput(e.target.value)}
                      onBlur={() => {
                        const n = Number(maxCostUsdInput);
                        if (Number.isFinite(n) && n >= 0 && n <= 10000 && n !== (state.maxSessionCostUsd ?? 0)) {
                          onQuickCommand(`/config set maxSessionCostUsd ${n}`);
                        }
                      }}
                      className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none"
                    />
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">自定义验收命令（verifyCommands，多条用 ; 分隔）</label>
                  <input
                    value={verifyCommandsInput}
                    onChange={(e) => setVerifyCommandsInput(e.target.value)}
                    onBlur={() => {
                      const next = verifyCommandsInput.trim();
                      if (next !== (state.verifyCommands ?? []).join(" ; ")) {
                        onQuickCommand(`/config set verifyCommands ${next || "off"} --project`);
                        toast.success("已更新项目验收命令");
                      }
                    }}
                    placeholder="留空自动识别生态清单；例如 ./scripts/verify.sh ; cargo test"
                    className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">附加只读参考目录（additionalDirs，对标 --add-dir，用 ; 分隔）</label>
                  <input
                    value={additionalDirsInput}
                    onChange={(e) => setAdditionalDirsInput(e.target.value)}
                    onBlur={() => {
                      const next = additionalDirsInput.trim();
                      if (next !== (state.additionalDirs ?? []).join(" ; ")) {
                        onQuickCommand(`/config set additionalDirs ${next || "off"} --project`);
                        toast.success("已更新附加只读参考目录");
                      }
                    }}
                    placeholder="例如 ../shared-sdk ; ../backend-api"
                    className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[12px] font-medium text-[var(--dc-text-2)]">自定义 Shell 路径（可选）</label>
                  <input
                    value={customShellInput}
                    onChange={(e) => setCustomShellInput(e.target.value)}
                    onBlur={() => {
                      const next = customShellInput.trim();
                      if (next !== (state.customShellPath ?? "")) onQuickCommand(`/config set customShellPath ${next || "default"}`);
                    }}
                    placeholder="留空使用系统默认（Windows PowerShell / macOS & Linux sh）"
                    className="w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--dc-text)] outline-none"
                  />
                </div>
              </SettingsBlock>
            </>
          )}
        </SettingsGroup>
      </SettingsSection>

      <BypassPermissionModal
        open={confirmBypassOpen}
        workspaceRoot={state.workspaceRoot}
        onCancel={() => setConfirmBypassOpen(false)}
        onConfirm={() => {
          setConfirmBypassOpen(false);
          onQuickCommand("/config set mode bypass");
        }}
      />
    </>
  );
};
