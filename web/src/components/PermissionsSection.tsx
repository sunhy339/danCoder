import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type { AppState, PermissionsDiagnosticsPayload } from "../types";
import { Badge, StatusDot } from "./ui/Badge";
import { Card } from "./ui/Card";
import { ModelBrandIcon } from "./ui/ModelBrandIcon";
import { SettingsPageHeader } from "./settings/SettingsPrimitives";

interface PermissionsSectionProps {
  state: AppState;
  onRefreshState?: () => void;
}

const RULE_TEMPLATES: Array<{ kind: "allow" | "deny"; rule: string; label: string }> = [
  { kind: "allow", rule: "run_shell:npm test", label: "放行 npm test" },
  { kind: "allow", rule: "run_shell:npm run build", label: "放行 npm run build" },
  { kind: "allow", rule: "write_file:src/*", label: "放行写 src/*" },
  { kind: "deny", rule: "run_shell:rm*", label: "硬拒绝 rm" },
  { kind: "deny", rule: "run_shell:git push*", label: "硬拒绝 git push" },
];

function formatModelFamilyLabel(family?: string): string {
  switch ((family || "").toLowerCase()) {
    case "claude":
      return "Claude";
    case "gpt":
    case "openai":
      return "GPT / OpenAI";
    case "gemini":
      return "Gemini";
    case "deepseek":
      return "DeepSeek";
    case "qwen":
      return "Qwen";
    default:
      return family || "Generic";
  }
}

export const PermissionsSection: React.FC<PermissionsSectionProps> = ({ state, onRefreshState }) => {
  const [data, setData] = useState<PermissionsDiagnosticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [newKind, setNewKind] = useState<"allow" | "deny">("allow");
  const [newRule, setNewRule] = useState("");
  const [filter, setFilter] = useState("");

  const loadPermissions = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/permissions");
      if (res.ok) {
        const payload = (await res.json()) as PermissionsDiagnosticsPayload;
        setData(payload);
      }
    } catch {
      toast.error("加载权限规则失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPermissions();
  }, [state.permissionMode, state.runtimeCapabilities?.shadowedRuleCount]);

  const handleAddRule = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const rule = newRule.trim();
    if (!rule) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/permissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: newKind, rule }),
      });
      if (res.ok) {
        const json = (await res.json()) as { permissions?: PermissionsDiagnosticsPayload };
        if (json.permissions) setData(json.permissions);
        setNewRule("");
        toast.success(`已添加 ${newKind === "allow" ? "Allow" : "Deny"} 规则`);
        onRefreshState?.();
      } else {
        toast.error("添加规则失败");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteRule = async (kind: "allow" | "deny" | "sessionAllow", rule: string) => {
    setSubmitting(true);
    try {
      const res = await fetch("/api/permissions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, rule }),
      });
      if (res.ok) {
        const json = (await res.json()) as { permissions?: PermissionsDiagnosticsPayload };
        if (json.permissions) setData(json.permissions);
        toast.success(rule ? "规则已移除" : "已清空本会话临时放行");
        onRefreshState?.();
      } else {
        toast.error("移除规则失败");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const q = filter.trim().toLowerCase();
  const filteredAllow = useMemo(
    () => (data?.allow ?? []).filter((r) => !q || r.toLowerCase().includes(q)),
    [data?.allow, q],
  );
  const filteredDeny = useMemo(
    () => (data?.deny ?? []).filter((r) => !q || r.toLowerCase().includes(q)),
    [data?.deny, q],
  );
  const filteredSession = useMemo(
    () => (data?.sessionAllow ?? []).filter((r) => !q || r.toLowerCase().includes(q)),
    [data?.sessionAllow, q],
  );

  const shadowedList = data?.shadowed ?? [];
  const totalRules = (data?.allow.length ?? 0) + (data?.deny.length ?? 0) + (data?.sessionAllow.length ?? 0);
  const denialStats = data?.denialStats ?? state.runtimeCapabilities?.denialStats ?? {
    consecutiveDenials: 0,
    totalDenials: 0,
    thresholdReached: false,
  };

  return (
    <div className="space-y-5">
      <SettingsPageHeader
        title="权限与规则"
        description="管理项目级 Allow / Deny 权限规则、排查被覆盖（Shadowed）的冲突规则与运行时安全护栏"
        action={
          <button
            type="button"
            onClick={() => void loadPermissions()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>刷新</span>
          </button>
        }
      />

      {/* 3-Column Tabular Metrics Grid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card padding="sm">
          <div className="text-[11.5px] text-[var(--dc-muted)]">已配置规则</div>
          <div className="mt-1 flex items-baseline gap-2 font-mono text-[20px] font-semibold tabular-nums text-[var(--dc-text)]">
            <span>{totalRules}</span>
            <span className="text-[11px] font-normal text-[var(--dc-subtle)]">
              {data?.allow.length ?? 0} allow · {data?.deny.length ?? 0} deny · {data?.sessionAllow.length ?? 0} 临时
            </span>
          </div>
        </Card>

        <Card padding="sm">
          <div className="flex items-center justify-between text-[11.5px] text-[var(--dc-muted)]">
            <span>被覆盖规则 (Shadowed)</span>
            {shadowedList.length > 0 ? (
              <Badge tone="warning" pill icon={<AlertTriangle className="h-3 w-3" />}>
                需处理
              </Badge>
            ) : (
              <Badge tone="success" pill icon={<CheckCircle2 className="h-3 w-3" />}>
                健康
              </Badge>
            )}
          </div>
          <div
            className="mt-1 font-mono text-[20px] font-semibold tabular-nums"
            style={{ color: shadowedList.length > 0 ? "var(--dc-wn-ink)" : "var(--dc-text)" }}
          >
            {shadowedList.length}
          </div>
        </Card>

        <Card padding="sm">
          <div className="flex items-center justify-between text-[11.5px] text-[var(--dc-muted)]">
            <span>DenialTracker 计数</span>
            {denialStats.thresholdReached && (
              <Badge tone="danger" pill>
                已触发引导
              </Badge>
            )}
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono text-[20px] font-semibold tabular-nums text-[var(--dc-text)]">
            <span>{denialStats.totalDenials}</span>
            <span className="text-[11px] font-normal text-[var(--dc-subtle)]">
              连续拒绝 {denialStats.consecutiveDenials} 次
            </span>
          </div>
        </Card>
      </div>

      {/* Shadowed Rules Diagnostic Alert */}
      {shadowedList.length > 0 && (
        <div className="rounded-xl border border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--dc-wn-ink)]">
            <ShieldAlert className="h-4 w-4 text-[var(--dc-wn)] shrink-0" />
            <span>检测到 {shadowedList.length} 条 Allow 规则被更高优先级的 Deny 规则覆盖</span>
          </div>
          <p className="text-[12px] text-[var(--dc-wn-ink)] opacity-90">
            Deny 规则永远优先于 Allow 规则。下列放行规则在实际执行时不会生效，建议移除冗余条目或调整对应 Deny 规则：
          </p>
          <div className="space-y-1.5">
            {shadowedList.map((item, idx) => (
              <div
                key={`${item.source}-${item.allowRule}-${idx}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-[var(--dc-wn-border)] bg-[var(--dc-surface)] px-3 py-2 text-[12px]"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone="success" mono>
                      allow: {item.allowRule}
                    </Badge>
                    <span className="text-[11px] text-[var(--dc-muted)]">被覆盖于</span>
                    <Badge tone="danger" mono>
                      deny: {item.shadowedBy}
                    </Badge>
                  </div>
                  <div className="text-[11.5px] text-[var(--dc-muted)]">{item.fix}</div>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() =>
                    void handleDeleteRule(item.source === "session" ? "sessionAllow" : "allow", item.allowRule)
                  }
                  className="shrink-0 rounded-md border border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-wn-ink)] hover:opacity-85 disabled:opacity-50 cursor-pointer"
                >
                  移除此 Allow
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add Rule Form */}
      <div className="dc-card rounded-xl p-4 space-y-3">
        <div className="text-[13px] font-semibold text-zinc-900">新增持久化权限规则</div>
        <form onSubmit={(e) => void handleAddRule(e)} className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-zinc-200 bg-[#FAFAFA] p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setNewKind("allow")}
              className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                newKind === "allow"
                  ? "bg-white text-emerald-700 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800"
              }`}
            >
              Allow 放行
            </button>
            <button
              type="button"
              onClick={() => setNewKind("deny")}
              className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                newKind === "deny"
                  ? "bg-white text-rose-700 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800"
              }`}
            >
              Deny 拒绝
            </button>
          </div>
          <input
            value={newRule}
            onChange={(e) => setNewRule(e.target.value)}
            placeholder="例如 run_shell:npm test 或 write_file:src/*"
            className="min-w-[240px] flex-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[12.5px] text-zinc-800 outline-none focus:border-zinc-400"
          />
          <button
            type="submit"
            disabled={submitting || !newRule.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加规则</span>
          </button>
        </form>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-zinc-400">快捷模板：</span>
          {RULE_TEMPLATES.map((tpl) => (
            <button
              key={`${tpl.kind}:${tpl.rule}`}
              type="button"
              onClick={() => {
                setNewKind(tpl.kind);
                setNewRule(tpl.rule);
              }}
              className="rounded-md border border-zinc-200 bg-[#FAFAFA] px-2 py-0.5 text-[11px] text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
            >
              {tpl.label}
            </button>
          ))}
        </div>
      </div>

      {/* Filter + Rules Lists */}
      <div className="dc-card rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[13px] font-semibold text-zinc-900">生效规则清单</div>
          <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-[#FAFAFA] px-2.5 py-1">
            <Search className="h-3.5 w-3.5 text-zinc-400" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="筛选规则..."
              className="w-44 bg-transparent text-[12px] text-zinc-800 outline-none placeholder:text-zinc-400"
            />
          </div>
        </div>

        {/* Allow Rules */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--dc-ok-ink)]">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>持久化 Allow 规则</span>
            <Badge tone="neutral" mono>
              {filteredAllow.length}
            </Badge>
          </div>
          {filteredAllow.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--dc-border-strong)] px-3 py-2 text-[12px] text-[var(--dc-muted)]">
              暂无持久化 Allow 规则（可在审批弹窗选择「始终允许」或上方手动添加）
            </div>
          ) : (
            <div className="space-y-1">
              {filteredAllow.map((rule) => (
                <div
                  key={`allow-${rule}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5"
                >
                  <code className="truncate text-[12px] text-[var(--dc-text)]">{rule}</code>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDeleteRule("allow", rule)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-er-soft)] hover:text-[var(--dc-er-ink)] cursor-pointer"
                    title="删除此规则"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Deny Rules */}
        <div className="space-y-1.5 border-t border-[var(--dc-border)] pt-3">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--dc-er-ink)]">
            <ShieldOff className="h-3.5 w-3.5" />
            <span>持久化 Deny 规则（最高优先级）</span>
            <Badge tone="neutral" mono>
              {filteredDeny.length}
            </Badge>
          </div>
          {filteredDeny.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--dc-border-strong)] px-3 py-2 text-[12px] text-[var(--dc-muted)]">
              暂无自定义 Deny 规则（内置危险命令拦截仍默认生效）
            </div>
          ) : (
            <div className="space-y-1">
              {filteredDeny.map((rule) => (
                <div
                  key={`deny-${rule}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--dc-er-border)] bg-[var(--dc-er-soft)] px-3 py-1.5"
                >
                  <code className="truncate text-[12px] text-[var(--dc-er-ink)]">{rule}</code>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDeleteRule("deny", rule)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--dc-er-ink)] opacity-75 hover:opacity-100 cursor-pointer"
                    title="删除此规则"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Session Allow Rules */}
        <div className="space-y-1.5 border-t border-[var(--dc-border)] pt-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--dc-info-ink)]">
              <Lock className="h-3.5 w-3.5" />
              <span>当前会话临时放行</span>
              <Badge tone="neutral" mono>
                {filteredSession.length}
              </Badge>
            </div>
            {(data?.sessionAllow.length ?? 0) > 0 && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleDeleteRule("sessionAllow", "")}
                className="text-[11.5px] text-[var(--dc-muted)] hover:text-[var(--dc-er-ink)] cursor-pointer"
              >
                清空全部临时放行
              </button>
            )}
          </div>
          {filteredSession.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--dc-border-strong)] px-3 py-2 text-[12px] text-[var(--dc-muted)]">
              当前会话暂无临时放行规则
            </div>
          ) : (
            <div className="space-y-1">
              {filteredSession.map((rule) => (
                <div
                  key={`sess-${rule}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--dc-info-border)] bg-[var(--dc-info-soft)] px-3 py-1.5"
                >
                  <code className="truncate text-[12px] text-[var(--dc-info-ink)]">{rule}</code>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDeleteRule("sessionAllow", rule)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--dc-info-ink)] opacity-75 hover:opacity-100 cursor-pointer"
                    title="移除此临时放行"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Runtime Guardrails Summary */}
      <div className="dc-card rounded-xl p-4 space-y-2.5">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-900">
          <Cpu className="h-4 w-4 text-zinc-500" />
          <span>内置运行时安全与多模型护栏</span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-[12px]">
          <div className="flex items-center justify-between rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2">
            <span className="text-[var(--dc-text-2)]">当前模型族适配</span>
            <Badge
              tone="neutral"
              mono
              icon={
                <ModelBrandIcon
                  modelOrFamily={data?.modelFamily ?? state.runtimeCapabilities?.modelFamily}
                  className="h-3 w-3"
                />
              }
            >
              {formatModelFamilyLabel(data?.modelFamily ?? state.runtimeCapabilities?.modelFamily)}
            </Badge>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2">
            <span className="text-[var(--dc-text-2)]">只读 Shell 自动放行</span>
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--dc-ok-ink)]">
              <StatusDot tone="success" /> Fail-Closed 白名单
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2">
            <span className="text-[var(--dc-text-2)]">PowerShell 参数混淆防护</span>
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--dc-ok-ink)]">
              <StatusDot tone="success" /> 已启用
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2">
            <span className="text-[var(--dc-text-2)]">反代直连桥接阻断</span>
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--dc-ok-ink)]">
              <StatusDot tone="success" /> 已启用
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
