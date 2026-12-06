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
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-zinc-900">权限与规则诊断</h1>
          <p className="mt-1 text-[13px] text-zinc-500">
            管理项目级 Allow / Deny 权限规则、排查被覆盖（Shadowed）的冲突规则与运行时安全护栏
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPermissions()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>刷新</span>
        </button>
      </div>

      {/* 3-Column Tabular Metrics Grid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="dc-card rounded-xl p-3.5">
          <div className="text-[11.5px] text-zinc-500">已配置规则</div>
          <div className="mt-1 flex items-baseline gap-2 font-mono text-[20px] font-semibold tabular-nums text-zinc-900">
            <span>{totalRules}</span>
            <span className="text-[11px] font-normal text-zinc-400">
              {data?.allow.length ?? 0} allow · {data?.deny.length ?? 0} deny · {data?.sessionAllow.length ?? 0} 临时
            </span>
          </div>
        </div>

        <div className="dc-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-[11.5px] text-zinc-500">
            <span>被覆盖规则 (Shadowed)</span>
            {shadowedList.length > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 border border-amber-200/80">
                <AlertTriangle className="h-3 w-3" /> 需处理
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 border border-emerald-200/80">
                <CheckCircle2 className="h-3 w-3" /> 健康
              </span>
            )}
          </div>
          <div
            className={`mt-1 font-mono text-[20px] font-semibold tabular-nums ${
              shadowedList.length > 0 ? "text-amber-600" : "text-zinc-900"
            }`}
          >
            {shadowedList.length}
          </div>
        </div>

        <div className="dc-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-[11.5px] text-zinc-500">
            <span>DenialTracker 计数</span>
            {denialStats.thresholdReached && (
              <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10.5px] font-medium text-rose-700">
                已触发引导
              </span>
            )}
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono text-[20px] font-semibold tabular-nums text-zinc-900">
            <span>{denialStats.totalDenials}</span>
            <span className="text-[11px] font-normal text-zinc-400">
              连续拒绝 {denialStats.consecutiveDenials} 次
            </span>
          </div>
        </div>
      </div>

      {/* Shadowed Rules Diagnostic Alert */}
      {shadowedList.length > 0 && (
        <div className="rounded-xl border border-amber-200/90 bg-amber-50/60 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-amber-900">
            <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0" />
            <span>检测到 {shadowedList.length} 条 Allow 规则被更高优先级的 Deny 规则覆盖</span>
          </div>
          <p className="text-[12px] text-amber-800/90">
            Deny 规则永远优先于 Allow 规则。下列放行规则在实际执行时不会生效，建议移除冗余条目或调整对应 Deny 规则：
          </p>
          <div className="space-y-1.5">
            {shadowedList.map((item, idx) => (
              <div
                key={`${item.source}-${item.allowRule}-${idx}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-amber-200/80 bg-white px-3 py-2 text-[12px]"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[12px]">
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700 border border-emerald-200/70">
                      allow: {item.allowRule}
                    </span>
                    <span className="text-zinc-400">被覆盖于</span>
                    <span className="rounded bg-rose-50 px-1.5 py-0.5 text-rose-700 border border-rose-200/70">
                      deny: {item.shadowedBy}
                    </span>
                  </div>
                  <div className="text-[11.5px] text-zinc-500">{item.fix}</div>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() =>
                    void handleDeleteRule(item.source === "session" ? "sessionAllow" : "allow", item.allowRule)
                  }
                  className="shrink-0 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11.5px] font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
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
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-emerald-700">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>持久化 Allow 规则</span>
            <span className="rounded bg-zinc-100 px-1.5 py-0.2 font-mono text-[10.5px] text-zinc-500">
              {filteredAllow.length}
            </span>
          </div>
          {filteredAllow.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-200 px-3 py-2 text-[12px] text-zinc-400">
              暂无持久化 Allow 规则（可在审批弹窗选择「始终允许」或上方手动添加）
            </div>
          ) : (
            <div className="space-y-1">
              {filteredAllow.map((rule) => (
                <div
                  key={`allow-${rule}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/80 bg-[#FAFAFA] px-3 py-1.5"
                >
                  <code className="truncate text-[12px] text-zinc-800">{rule}</code>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDeleteRule("allow", rule)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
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
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-rose-700">
            <ShieldOff className="h-3.5 w-3.5" />
            <span>持久化 Deny 规则（最高优先级）</span>
            <span className="rounded bg-zinc-100 px-1.5 py-0.2 font-mono text-[10.5px] text-zinc-500">
              {filteredDeny.length}
            </span>
          </div>
          {filteredDeny.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-200 px-3 py-2 text-[12px] text-zinc-400">
              暂无自定义 Deny 规则（内置危险命令拦截仍默认生效）
            </div>
          ) : (
            <div className="space-y-1">
              {filteredDeny.map((rule) => (
                <div
                  key={`deny-${rule}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-rose-200/60 bg-rose-50/40 px-3 py-1.5"
                >
                  <code className="truncate text-[12px] text-rose-800">{rule}</code>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDeleteRule("deny", rule)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-rose-100 hover:text-rose-700 cursor-pointer"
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
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-blue-700">
              <Lock className="h-3.5 w-3.5" />
              <span>当前会话临时放行</span>
              <span className="rounded bg-zinc-100 px-1.5 py-0.2 font-mono text-[10.5px] text-zinc-500">
                {filteredSession.length}
              </span>
            </div>
            {(data?.sessionAllow.length ?? 0) > 0 && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleDeleteRule("sessionAllow", "")}
                className="text-[11.5px] text-zinc-400 hover:text-rose-600 cursor-pointer"
              >
                清空全部临时放行
              </button>
            )}
          </div>
          {filteredSession.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-200 px-3 py-2 text-[12px] text-zinc-400">
              当前会话暂无临时放行规则
            </div>
          ) : (
            <div className="space-y-1">
              {filteredSession.map((rule) => (
                <div
                  key={`sess-${rule}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-blue-200/60 bg-blue-50/40 px-3 py-1.5"
                >
                  <code className="truncate text-[12px] text-blue-900">{rule}</code>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDeleteRule("sessionAllow", rule)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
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
          <div className="flex items-center justify-between rounded-lg border border-zinc-200/80 bg-[#FAFAFA] px-3 py-2">
            <span className="text-zinc-600">当前模型族适配</span>
            <span className="rounded-md bg-white px-2 py-0.5 font-mono text-[11.5px] font-medium text-zinc-800 border border-zinc-200">
              {formatModelFamilyLabel(data?.modelFamily ?? state.runtimeCapabilities?.modelFamily)}
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-zinc-200/80 bg-[#FAFAFA] px-3 py-2">
            <span className="text-zinc-600">只读 Shell 自动放行</span>
            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Fail-Closed 白名单
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-zinc-200/80 bg-[#FAFAFA] px-3 py-2">
            <span className="text-zinc-600">PowerShell 参数混淆防护</span>
            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> 已启用
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-zinc-200/80 bg-[#FAFAFA] px-3 py-2">
            <span className="text-zinc-600">反代直连桥接阻断</span>
            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> 已启用
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
