import React, { useEffect, useState } from "react";
import { AlertTriangle, Check, ChevronDown, ChevronUp, Loader2, RotateCcw, Sparkles, Wrench } from "lucide-react";
import { toast } from "sonner";

interface FailureCluster {
  signature: string;
  toolName: string;
  count: number;
  sessionCount: number;
  sampleError: string;
}

interface SkillProposal {
  slug: string;
  title: string;
  action: "create" | "update";
  rationale: string;
  skillMarkdown: string;
  appliedAt?: number;
  rolledBackAt?: number;
}

interface HarnessIssueFinding {
  title: string;
  severity: "high" | "medium" | "low";
  evidence: string;
  suggestedFix: string;
}

interface EvolutionReport {
  id: string;
  createdAt: number;
  workspaceRoot: string;
  audit: {
    scannedSessions: number;
    totalTurns: number;
    totalToolCalls: number;
    totalToolErrors: number;
    toolErrorRate: number;
    failureClusters: FailureCluster[];
    userCorrections: Array<{ sessionId: string; excerpt: string }>;
  };
  summary: string;
  skillProposals: SkillProposal[];
  harnessIssues: HarnessIssueFinding[];
  pruneSuggestions: string[];
}

export const SelfEvolutionPanel: React.FC<{ onSkillsMutated?: () => void }> = ({ onSkillsMutated }) => {
  const [reports, setReports] = useState<EvolutionReport[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [expandedSlug, setExpandedSlug] = useState<string | null>(null);
  const [knowledgeTelemetry, setKnowledgeTelemetry] = useState<{
    skills: Array<{ name: string; hits: number; lastHitAt: number | null; stale: boolean }>;
    memories: Array<{ name: string; hits: number; lastHitAt: number | null; stale: boolean }>;
    totals: {
      totalSkills: number;
      activeSkills: number;
      staleSkills: number;
      totalMemories: number;
      activeMemories: number;
      staleMemories: number;
    };
  } | null>(null);

  const loadKnowledgeTelemetry = async () => {
    try {
      const res = await fetch("/api/telemetry/knowledge");
      if (!res.ok) return;
      const data = (await res.json()) as { telemetry?: typeof knowledgeTelemetry };
      if (data.telemetry) setKnowledgeTelemetry(data.telemetry);
    } catch {
      // ignore
    }
  };

  const loadHistory = async () => {
    try {
      const res = await fetch("/api/evolve/history");
      if (res.ok) {
        const data = (await res.json()) as { reports?: EvolutionReport[] };
        const list = data.reports ?? [];
        setReports(list);
        if (!selectedId && list[0]) setSelectedId(list[0].id);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadHistory();
    void loadKnowledgeTelemetry();
  }, []);

  const handleRun = async () => {
    setRunning(true);
    try {
      const res = await fetch("/api/evolve/run", { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; report?: EvolutionReport; reports?: EvolutionReport[]; error?: string };
      if (!res.ok || !data.ok || !data.report) {
        toast.error(data.error || "自我进化分析失败");
        return;
      }
      setReports(data.reports ?? [data.report]);
      setSelectedId(data.report.id);
      toast.success("已完成近期会话轨迹分析与进化提案生成");
    } catch (err) {
      toast.error((err as Error).message || "请求失败");
    } finally {
      setRunning(false);
    }
  };

  const handleApply = async (reportId: string, slug: string) => {
    setBusySlug(slug);
    try {
      const res = await fetch("/api/evolve/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reportId, slug }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; reports?: EvolutionReport[] };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "采纳失败");
        return;
      }
      if (data.reports) setReports(data.reports);
      onSkillsMutated?.();
      toast.success(`已采纳并热加载 Skill「${slug}」`);
    } finally {
      setBusySlug(null);
    }
  };

  const handleRollback = async (slug: string) => {
    setBusySlug(slug);
    try {
      const res = await fetch("/api/evolve/rollback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; reports?: EvolutionReport[] };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "回滚失败");
        return;
      }
      if (data.reports) setReports(data.reports);
      onSkillsMutated?.();
      toast.success(`已回滚 Skill「${slug}」`);
    } finally {
      setBusySlug(null);
    }
  };

  const active = reports.find((r) => r.id === selectedId) ?? reports[0] ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-4 py-3.5">
        <div>
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--dc-text)]">
            <Sparkles className="h-4 w-4 text-blue-600" />
            <span>受控自我进化（RSI · 轨迹蒸馏）</span>
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--dc-muted)]">
            自动扫描近期会话的高频工具报错与纠正轨迹，蒸馏为可校验、可回滚的项目 Skill 提案与 Harness 诊断（绝不静默修改核心源码）。
          </p>
        </div>
        <button
          type="button"
          disabled={running}
          onClick={() => void handleRun()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--dc-accent)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
        >
          {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          <span>{running ? "分析中..." : "分析近期会话"}</span>
        </button>
      </div>

      {/* Knowledge Hit-Rate Telemetry */}
      {knowledgeTelemetry && (knowledgeTelemetry.totals.totalSkills > 0 || knowledgeTelemetry.totals.totalMemories > 0) && (
        <div className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="font-semibold text-[var(--dc-text)]">技能与记忆命中率观测</span>
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-[var(--dc-muted)]">
              <span>
                Skills 活跃 <strong className="text-emerald-700">{knowledgeTelemetry.totals.activeSkills}</strong>/{knowledgeTelemetry.totals.totalSkills}
                {knowledgeTelemetry.totals.staleSkills > 0 && (
                  <span className="ml-1 text-amber-600">（{knowledgeTelemetry.totals.staleSkills} 项长期未命中）</span>
                )}
              </span>
              <span>
                Memory 活跃 <strong className="text-emerald-700">{knowledgeTelemetry.totals.activeMemories}</strong>/{knowledgeTelemetry.totals.totalMemories}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {knowledgeTelemetry.skills.slice(0, 8).map((s) => (
              <span
                key={`sk:${s.name}`}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] ${
                  s.stale
                    ? "border-[var(--dc-border)] bg-[var(--dc-surface-2)] text-[var(--dc-subtle)]"
                    : "border-emerald-200 bg-emerald-50 text-emerald-700"
                }`}
              >
                <span>@{s.name}</span>
                <span className="opacity-75">×{s.hits}</span>
              </span>
            ))}
            {knowledgeTelemetry.memories.slice(0, 6).map((m) => (
              <span
                key={`mem:${m.name}`}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] ${
                  m.stale
                    ? "border-[var(--dc-border)] bg-[var(--dc-surface-2)] text-[var(--dc-subtle)]"
                    : "border-blue-200 bg-blue-50 text-blue-700"
                }`}
              >
                <span>mem:{m.name}</span>
                <span className="opacity-75">×{m.hits}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-14 text-[13px] text-[var(--dc-subtle)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 加载历史记录...
        </div>
      ) : !active ? (
        <div className="rounded-2xl border border-dashed border-[var(--dc-border)] bg-[var(--dc-surface)] px-6 py-12 text-center">
          <div className="text-[13.5px] font-medium text-[var(--dc-text-2)]">尚无进化分析记录</div>
          <p className="mt-1 text-[12px] text-[var(--dc-subtle)]">
            点击右上角「分析近期会话」，或在聊天框运行 <code className="rounded bg-[var(--dc-surface-2)] px-1.5 py-0.5">/evolve</code> 开始一次受控复盘。
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {reports.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {reports.slice(0, 6).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedId(r.id)}
                  className={`rounded-lg px-2.5 py-1 font-mono text-[11.5px] transition-colors cursor-pointer ${
                    r.id === active.id
                      ? "bg-[var(--dc-accent)] text-[var(--dc-accent-fg)]"
                      : "border border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                  }`}
                >
                  {r.id}
                </button>
              ))}
            </div>
          )}

          <div className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4 space-y-3">
            <div className="text-[13.5px] font-medium text-[var(--dc-text)]">{active.summary}</div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl bg-[var(--dc-surface-2)] px-3 py-2">
                <div className="text-[11px] text-[var(--dc-subtle)]">扫描会话</div>
                <div className="mt-0.5 font-mono text-[16px] font-semibold text-[var(--dc-text)]">{active.audit.scannedSessions}</div>
              </div>
              <div className="rounded-xl bg-[var(--dc-surface-2)] px-3 py-2">
                <div className="text-[11px] text-[var(--dc-subtle)]">工具调用</div>
                <div className="mt-0.5 font-mono text-[16px] font-semibold text-[var(--dc-text)]">{active.audit.totalToolCalls}</div>
              </div>
              <div className="rounded-xl bg-[var(--dc-surface-2)] px-3 py-2">
                <div className="text-[11px] text-[var(--dc-subtle)]">工具错误率</div>
                <div className="mt-0.5 font-mono text-[16px] font-semibold text-[var(--dc-text)]">
                  {(active.audit.toolErrorRate * 100).toFixed(1)}%
                </div>
              </div>
              <div className="rounded-xl bg-[var(--dc-surface-2)] px-3 py-2">
                <div className="text-[11px] text-[var(--dc-subtle)]">失败模式聚类</div>
                <div className="mt-0.5 font-mono text-[16px] font-semibold text-[var(--dc-text)]">
                  {active.audit.failureClusters.length}
                </div>
              </div>
            </div>

            {active.audit.failureClusters.length > 0 && (
              <div className="pt-1">
                <div className="mb-1.5 text-[12px] font-medium text-[var(--dc-muted)]">高频失败签名</div>
                <div className="space-y-1">
                  {active.audit.failureClusters.slice(0, 6).map((c, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[var(--dc-surface-2)] px-2.5 py-1.5 text-[12px]"
                    >
                      <code className="truncate font-mono text-[var(--dc-text-2)]">{c.signature}</code>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--dc-subtle)]">
                        {c.count} 次 · {c.sessionCount} 会话
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {active.skillProposals.length > 0 && (
            <div className="space-y-2.5">
              <div className="text-[12.5px] font-semibold text-[var(--dc-text)]">Skill 进化提案（需人工确认）</div>
              {active.skillProposals.map((p) => {
                const isApplied = Boolean(p.appliedAt && !p.rolledBackAt);
                const isOpen = expandedSlug === p.slug;
                return (
                  <div key={p.slug} className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[13.5px] font-semibold text-[var(--dc-text)]">{p.title}</span>
                          <code className="rounded bg-[var(--dc-surface-2)] px-1.5 py-0.5 text-[11px] text-[var(--dc-text-2)]">{p.slug}</code>
                          <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] text-blue-700">
                            {p.action === "update" ? "修订" : "新增"}
                          </span>
                          {isApplied && (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] text-emerald-700">
                              <Check className="h-3 w-3" /> 已采纳
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[12.5px] text-[var(--dc-text-2)]">{p.rationale}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setExpandedSlug(isOpen ? null : p.slug)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] px-2.5 py-1 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
                        >
                          <span>预览</span>
                          {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        </button>
                        {isApplied ? (
                          <button
                            type="button"
                            disabled={busySlug === p.slug}
                            onClick={() => void handleRollback(p.slug)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[12px] font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>回滚</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busySlug === p.slug}
                            onClick={() => void handleApply(active.id, p.slug)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--dc-accent)] px-2.5 py-1 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>采纳并加载</span>
                          </button>
                        )}
                      </div>
                    </div>
                    {isOpen && (
                      <pre className="mt-3 max-h-64 overflow-auto rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--dc-text)] whitespace-pre-wrap">
                        {p.skillMarkdown}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {active.harnessIssues.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--dc-text)]">
                <Wrench className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                <span>Harness / 工具级诊断（建议代码层修复）</span>
              </div>
              {active.harnessIssues.map((h, i) => (
                <div key={i} className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2.5 text-[12.5px]">
                  <div className="flex items-center gap-2 font-medium text-[var(--dc-text)]">
                    <AlertTriangle
                      className={`h-3.5 w-3.5 ${
                        h.severity === "high"
                          ? "text-rose-500"
                          : h.severity === "medium"
                            ? "text-amber-500"
                            : "text-[var(--dc-subtle)]"
                      }`}
                    />
                    <span>{h.title}</span>
                  </div>
                  <div className="mt-1 text-[12px] text-[var(--dc-muted)]">证据：{h.evidence}</div>
                  <div className="mt-0.5 text-[12px] text-[var(--dc-text-2)]">建议：{h.suggestedFix}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
