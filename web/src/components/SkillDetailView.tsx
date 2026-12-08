import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FolderOpen,
  History,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { MarkdownView } from "./MarkdownView";
import { Dropdown } from "./Dropdown";

export interface SkillRiskItem {
  level: "high" | "medium" | "low";
  title: string;
  detail: string;
  evidence?: string;
}

export interface SkillFileEntry {
  path: string;
  size: number;
  contentType?: string;
  sha256?: string;
}

export interface SkillChangelogEntry {
  version: string;
  createdAt: number;
  changelog: string;
}

export interface SkillSecurityDimension {
  name: string;
  label: string;
  rating: string;
  detail: string;
}

export interface SkillSecurityReport {
  status: "clean" | "suspicious" | "high_risk" | "unknown";
  summary?: string;
  guidance?: string;
  score?: number;
  severity?: string;
  recommendation?: string;
  issueCount?: number;
  dimensions: SkillSecurityDimension[];
  localRisks: SkillRiskItem[];
}

export interface SkillFrontmatter {
  name?: string;
  description?: string;
  allowedTools?: string;
  userInvocable?: boolean;
  hooksRaw?: string;
  extra: Record<string, string>;
}

export interface SkillDetailPayload {
  sourceKind: "clawhub" | "skillsh" | "local" | "preset";
  slug: string;
  displayName: string;
  summary: string;
  version: string;
  author: string;
  authorHandle?: string;
  sourceLabel: string;
  sourceUrl?: string;
  license?: string;
  category: string;
  tags: string[];
  featured?: boolean;
  updatedAt?: number;
  stats: {
    downloads: number;
    installs: number;
    stars: number;
    fileCount: number;
  };
  skillMd: string;
  frontmatter: SkillFrontmatter;
  files: SkillFileEntry[];
  changelog: SkillChangelogEntry[];
  security: SkillSecurityReport;
  localFilePath?: string;
  localScope?: string;
  repoSource?: string;
}

interface SkillDetailViewProps {
  detail: SkillDetailPayload;
  installed: boolean;
  installing: boolean;
  onBack: () => void;
  onInstall: (scope: "user" | "project") => Promise<void>;
  onUninstall?: () => Promise<void>;
  onUseSkill: (slug: string) => void;
}

function fmtCompact(n: number): string {
  if (!n || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtDate(ts?: number): string {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export const SkillDetailView: React.FC<SkillDetailViewProps> = ({
  detail,
  installed,
  installing,
  onBack,
  onInstall,
  onUninstall,
  onUseSkill,
}) => {
  const [subTab, setSubTab] = useState<"overview" | "files" | "security" | "changelog">("overview");
  const [installScope, setInstallScope] = useState<"user" | "project">("user");
  const [selectedFile, setSelectedFile] = useState<string>(detail.files[0]?.path || "SKILL.md");
  const [fileContent, setFileContent] = useState<string>("");
  const [fileLoading, setFileLoading] = useState(false);

  const hasRisk =
    detail.security.status === "suspicious" ||
    detail.security.status === "high_risk" ||
    detail.security.localRisks.length > 0;

  useEffect(() => {
    setSelectedFile(detail.files[0]?.path || "SKILL.md");
    setFileContent("");
    setSubTab("overview");
  }, [detail.slug, detail.sourceKind]);

  useEffect(() => {
    if (subTab !== "files" || !selectedFile) return;
    if (selectedFile.toLowerCase() === "skill.md" && detail.sourceKind !== "clawhub" && detail.sourceKind !== "local") {
      setFileContent(detail.skillMd);
      return;
    }
    let cancelled = false;
    setFileLoading(true);
    const load = async () => {
      try {
        if (detail.sourceKind === "clawhub") {
          const ownerQuery = detail.authorHandle ? `&owner=${encodeURIComponent(detail.authorHandle)}` : "";
          const r = await fetch(
            `/api/marketplace/clawhub/file?slug=${encodeURIComponent(detail.slug)}&path=${encodeURIComponent(selectedFile)}${ownerQuery}`,
          );
          const d = (await r.json()) as { content?: string; error?: string };
          if (!cancelled) setFileContent(d.content ?? d.error ?? "(无法读取)");
        } else if (detail.sourceKind === "local") {
          const r = await fetch(
            `/api/skills/file?name=${encodeURIComponent(detail.slug)}&path=${encodeURIComponent(selectedFile)}`,
          );
          const d = (await r.json()) as { content?: string; error?: string };
          if (!cancelled) setFileContent(d.content ?? d.error ?? "(无法读取)");
        } else {
          if (!cancelled) setFileContent(detail.skillMd);
        }
      } catch (err) {
        if (!cancelled) setFileContent(`读取失败: ${(err as Error).message}`);
      } finally {
        if (!cancelled) setFileLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [subTab, selectedFile, detail.slug, detail.sourceKind, detail.skillMd]);

  const riskBadge = () => {
    if (detail.security.status === "high_risk") {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 border border-rose-200">
          <ShieldAlert className="w-3 h-3" /> 高风险
        </span>
      );
    }
    if (hasRisk) {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 border border-amber-200">
          <ShieldAlert className="w-3 h-3" /> 存在风险
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 border border-emerald-200">
        <ShieldCheck className="w-3 h-3" /> 扫描正常
      </span>
    );
  };

  const initialLetter = (detail.displayName || detail.slug || "S").slice(0, 1).toUpperCase();

  return (
    <div className="flex-1 overflow-y-auto bg-white px-8 py-6">
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Top back bar */}
        <button
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-[13px] text-[#666] hover:text-[#111] transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>返回技能市场</span>
        </button>

        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0 flex-1">
            <div className="w-12 h-12 rounded-xl bg-[#F4F4F5] border border-[#E5E5E5] flex items-center justify-center text-[18px] font-bold text-[#333] shrink-0">
              {initialLetter}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-[22px] font-bold tracking-tight text-[#111]">{detail.displayName}</h1>
                {detail.version && (
                  <span className="rounded-md border border-[#E5E5E5] bg-[#FAFAFA] px-2 py-0.5 text-[11px] font-mono text-[#666]">
                    {detail.version}
                  </span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[#777]">
                <span>作者 {detail.author}</span>
                <span>·</span>
                <span>{detail.sourceLabel}</span>
                {detail.license && (
                  <>
                    <span>·</span>
                    <span>{detail.license}</span>
                  </>
                )}
                {detail.updatedAt ? (
                  <>
                    <span>·</span>
                    <span>更新于 {fmtDate(detail.updatedAt)}</span>
                  </>
                ) : null}
              </div>
              {detail.summary && (
                <p className="mt-2 text-[13px] text-[#444] leading-relaxed">{detail.summary}</p>
              )}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {riskBadge()}
                {detail.featured && (
                  <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 border border-blue-200">
                    精选
                  </span>
                )}
                {detail.category && (
                  <span className="rounded-md bg-[#F3F4F6] px-2 py-0.5 text-[11px] text-[#555]">
                    {detail.category}
                  </span>
                )}
                {detail.tags.map((t) => (
                  <span key={t} className="rounded-md bg-[#F7F7F7] px-2 py-0.5 text-[11px] text-[#666]">
                    {t}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Right actions */}
          <div className="flex items-center gap-2 shrink-0">
            {detail.sourceUrl && (
              <a
                href={detail.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 h-9 px-3 rounded-xl border border-[#E5E5E5] bg-white text-[12.5px] font-medium text-[#444] hover:bg-[#F7F7F7]"
              >
                <span>源仓库</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            {detail.localFilePath && (
              <button
                onClick={() => {
                  const dir = detail.localFilePath!.replace(/[\\/][^\\/]+$/, "");
                  void fetch("/api/open-explorer", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ path: dir }),
                  });
                }}
                className="inline-flex items-center gap-1 h-9 px-3 rounded-xl border border-[#E5E5E5] bg-white text-[12.5px] font-medium text-[#444] hover:bg-[#F7F7F7]"
                title="在文件管理器中打开所在目录"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>打开目录</span>
              </button>
            )}
            {installed ? (
              <>
                <button
                  onClick={() => onUseSkill(detail.slug)}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-[#111] text-[12.5px] font-medium text-white hover:bg-[#2B2B2B]"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>使用 /{detail.slug}</span>
                </button>
                {onUninstall && detail.localFilePath?.replace(/\\/g, "/").toLowerCase().includes("/.dancoder/skills/") && (
                  <button
                    onClick={() => void onUninstall()}
                    className="inline-flex items-center justify-center w-9 h-9 rounded-xl border border-[#E5E5E5] text-[#666] hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50"
                    title="卸载技能"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </>
            ) : (
              <div className="flex items-center gap-1.5">
                <Dropdown
                  value={installScope}
                  align="right"
                  options={[
                    { value: "user", label: "全局 ~/.dancoder", description: "所有项目通用" },
                    { value: "project", label: "当前项目 .dancoder", description: "仅当前工作区生效" },
                  ]}
                  onChange={(v) => setInstallScope(v as "user" | "project")}
                />
                <button
                  disabled={installing}
                  onClick={() => void onInstall(installScope)}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-[#111] text-[12.5px] font-medium text-white hover:bg-[#2B2B2B] disabled:opacity-50"
                >
                  {installing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  <span>{installing ? "安装中..." : "安装"}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 4 Stats cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: "下载量", value: fmtCompact(detail.stats.downloads) },
            { label: "安装量", value: fmtCompact(detail.stats.installs) },
            { label: "收藏", value: fmtCompact(detail.stats.stars) },
            { label: "文件", value: String(detail.stats.fileCount) },
          ].map((st) => (
            <div key={st.label} className="rounded-xl border border-[#EAEAEA] bg-white px-4 py-3">
              <div className="text-[11.5px] text-[#888]">{st.label}</div>
              <div className="mt-1 text-[20px] font-bold text-[#111] tabular-nums">{st.value}</div>
            </div>
          ))}
        </div>

        {/* Sub-tabs */}
        <div className="flex items-center gap-6 border-b border-[#EFEFEF]">
          {[
            { id: "overview" as const, label: "概览", icon: BookOpen },
            { id: "files" as const, label: `文件`, badge: String(detail.files.length), icon: FileCode2 },
            { id: "security" as const, label: "安全报告", dot: hasRisk, icon: ShieldCheck },
            { id: "changelog" as const, label: "更新日志", icon: History },
          ].map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id)}
                className={`relative flex items-center gap-1.5 pb-2.5 text-[13px] font-medium transition-colors ${
                  active ? "text-[#111]" : "text-[#777] hover:text-[#333]"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
                {t.badge && (
                  <span className="rounded bg-[#F3F4F6] px-1.5 py-0.2 text-[10.5px] text-[#666]">{t.badge}</span>
                )}
                {t.dot && <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />}
                {active && <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[#111] rounded-full" />}
              </button>
            );
          })}
        </div>

        {/* 2-Column body */}
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_276px] gap-6 items-start">
          {/* Main Left Column */}
          <div className="min-w-0 space-y-4">
            {subTab === "overview" && (
              <>
                {/* Pre-install risk summary card */}
                {detail.security.localRisks.length > 0 && (
                  <div className="rounded-xl border border-[#EAEAEA] bg-white overflow-hidden">
                    <div className="flex items-center justify-between px-4 py-3 border-b border-[#F2F2F2] bg-[#FAFAFA]">
                      <div className="flex items-center gap-2 text-[13px] font-semibold text-[#111]">
                        <AlertTriangle className="w-4 h-4 text-amber-500" />
                        <span>安装前请了解：这个技能会做什么</span>
                      </div>
                      <button
                        onClick={() => setSubTab("security")}
                        className="text-[12px] text-[#666] hover:text-[#111]"
                      >
                        查看完整报告 →
                      </button>
                    </div>
                    <div className="divide-y divide-[#F4F4F4]">
                      {detail.security.localRisks.map((risk, idx) => (
                        <div key={idx} className="flex items-start justify-between gap-3 px-4 py-3">
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-[#222]">{risk.title}</div>
                            <div className="mt-0.5 text-[12px] text-[#666]">
                              {risk.detail}
                              {risk.evidence && (
                                <code className="ml-1.5 rounded bg-[#F5F5F5] px-1.5 py-0.5 text-[11px] text-[#444]">
                                  {risk.evidence}
                                </code>
                              )}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                              risk.level === "high"
                                ? "bg-rose-50 text-rose-700 border border-rose-200"
                                : risk.level === "medium"
                                  ? "bg-amber-50 text-amber-700 border border-amber-200"
                                  : "bg-zinc-100 text-zinc-600"
                            }`}
                          >
                            {risk.level === "high" ? "高" : risk.level === "medium" ? "中" : "低"}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="px-4 py-2.5 bg-[#FAFAFA] border-t border-[#F2F2F2] text-[11.5px] text-[#888]">
                      以上按规则从 SKILL.md 和文件列表中识别，仅供参考；安装本身不会执行任何脚本。
                    </div>
                  </div>
                )}

                {/* Rendered SKILL.md */}
                <div className="rounded-xl border border-[#EAEAEA] bg-white px-6 py-5">
                  <MarkdownView content={detail.skillMd || "*该技能暂无详细文档*"} />
                </div>
              </>
            )}

            {subTab === "files" && (
              <div className="grid grid-cols-1 md:grid-cols-[240px_1fr] rounded-xl border border-[#EAEAEA] bg-white overflow-hidden min-h-[420px]">
                <div className="border-r border-[#EFEFEF] bg-[#FAFAFA] overflow-y-auto max-h-[560px] divide-y divide-[#F3F3F3]">
                  {detail.files.map((f) => {
                    const active = selectedFile === f.path;
                    return (
                      <button
                        key={f.path}
                        onClick={() => setSelectedFile(f.path)}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-[12px] transition-colors ${
                          active ? "bg-white font-medium text-[#111]" : "text-[#555] hover:bg-[#F3F3F3]"
                        }`}
                      >
                        <span className="truncate font-mono">{f.path}</span>
                        <span className="shrink-0 text-[10.5px] text-[#999]">{fmtBytes(f.size)}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-col min-w-0 max-h-[560px]">
                  <div className="flex items-center justify-between px-4 py-2 border-b border-[#EFEFEF] bg-[#FAFAFA]">
                    <span className="text-[12px] font-mono text-[#333] truncate">{selectedFile}</span>
                    <button
                      onClick={() => {
                        void navigator.clipboard.writeText(fileContent);
                        toast.success("已复制文件内容");
                      }}
                      className="inline-flex items-center gap-1 text-[11.5px] text-[#666] hover:text-[#111]"
                    >
                      <Copy className="w-3 h-3" /> 复制
                    </button>
                  </div>
                  <div className="flex-1 overflow-auto p-4">
                    {fileLoading ? (
                      <div className="flex items-center justify-center py-16 text-[12.5px] text-[#888] gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" /> 加载文件源码...
                      </div>
                    ) : (
                      <pre className="text-[12px] font-mono text-[#222] whitespace-pre-wrap break-words leading-relaxed">
                        {fileContent}
                      </pre>
                    )}
                  </div>
                </div>
              </div>
            )}

            {subTab === "security" && (
              <div className="space-y-4">
                <div className="rounded-xl border border-[#EAEAEA] bg-white p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="text-[14px] font-semibold text-[#111]">安全审计结论</div>
                    {riskBadge()}
                  </div>
                  {detail.security.summary && (
                    <p className="text-[13px] text-[#444] leading-relaxed">{detail.security.summary}</p>
                  )}
                  {detail.security.guidance && (
                    <div className="rounded-lg bg-amber-50/70 border border-amber-200 px-3.5 py-2.5 text-[12.5px] text-amber-900 leading-relaxed">
                      <strong>安全建议：</strong>
                      {detail.security.guidance}
                    </div>
                  )}
                  {detail.security.issueCount !== undefined && (
                    <div className="flex flex-wrap gap-4 pt-1 text-[12px] text-[#666]">
                      <span>风险评分：{detail.security.score ?? "—"}</span>
                      <span>严重等级：{detail.security.severity ?? "—"}</span>
                      <span>发现项数：{detail.security.issueCount}</span>
                    </div>
                  )}
                </div>

                {detail.security.dimensions.length > 0 && (
                  <div className="rounded-xl border border-[#EAEAEA] bg-white overflow-hidden">
                    <div className="px-4 py-3 border-b border-[#F2F2F2] bg-[#FAFAFA] text-[13px] font-semibold text-[#111]">
                      多维度安全扫描明细
                    </div>
                    <div className="divide-y divide-[#F4F4F4]">
                      {detail.security.dimensions.map((dim) => (
                        <div key={dim.name} className="px-4 py-3 space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="text-[13px] font-medium text-[#222]">{dim.label}</span>
                            <span
                              className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                                dim.rating === "ok"
                                  ? "bg-emerald-50 text-emerald-700"
                                  : "bg-amber-50 text-amber-700"
                              }`}
                            >
                              {dim.rating}
                            </span>
                          </div>
                          <p className="text-[12px] text-[#666] leading-relaxed">{dim.detail}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="rounded-xl border border-[#EAEAEA] bg-white overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#F2F2F2] bg-[#FAFAFA] text-[13px] font-semibold text-[#111]">
                    本地静态规则检查
                  </div>
                  {detail.security.localRisks.length === 0 ? (
                    <div className="px-4 py-6 text-center text-[12.5px] text-emerald-700 flex items-center justify-center gap-1.5">
                      <Check className="w-4 h-4" /> 未命中高危命令、Hook 或敏感路径规则
                    </div>
                  ) : (
                    <div className="divide-y divide-[#F4F4F4]">
                      {detail.security.localRisks.map((r, i) => (
                        <div key={i} className="flex items-start justify-between gap-3 px-4 py-3">
                          <div>
                            <div className="text-[13px] font-medium text-[#222]">{r.title}</div>
                            <div className="text-[12px] text-[#666] mt-0.5">{r.detail}</div>
                          </div>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                              r.level === "high" ? "bg-rose-50 text-rose-700" : "bg-amber-50 text-amber-700"
                            }`}
                          >
                            {r.level === "high" ? "高" : "中"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {subTab === "changelog" && (
              <div className="rounded-xl border border-[#EAEAEA] bg-white overflow-hidden">
                {detail.changelog.length === 0 ? (
                  <div className="py-12 text-center text-[13px] text-[#888]">暂无历史更新日志</div>
                ) : (
                  <div className="divide-y divide-[#F2F2F2]">
                    {detail.changelog.map((c) => (
                      <div key={c.version} className="px-5 py-4 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[13px] font-semibold text-[#111]">v{c.version.replace(/^v/, "")}</span>
                          <span className="text-[12px] text-[#888]">{fmtDate(c.createdAt)}</span>
                        </div>
                        <p className="text-[12.5px] text-[#555] whitespace-pre-wrap leading-relaxed">
                          {c.changelog || "常规维护更新"}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Info Sidebar */}
          <div className="space-y-4">
            <div className="rounded-xl border border-[#EAEAEA] bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-[#F2F2F2] text-[13px] font-semibold text-[#111]">信息</div>
              <div className="divide-y divide-[#F5F5F5] text-[12.5px]">
                {[
                  { k: "作者", v: detail.author },
                  { k: "来源", v: detail.sourceLabel },
                  { k: "分类", v: detail.category || "—" },
                  { k: "版本", v: detail.version || "—" },
                  { k: "许可证", v: detail.license || "—" },
                  { k: "更新时间", v: fmtDate(detail.updatedAt) },
                ].map((row) => (
                  <div key={row.k} className="flex items-start justify-between gap-3 px-4 py-2.5">
                    <span className="text-[#888] shrink-0">{row.k}</span>
                    <span className="text-[#111] font-medium text-right break-all">{row.v}</span>
                  </div>
                ))}
              </div>
            </div>

            {(detail.frontmatter.allowedTools ||
              detail.frontmatter.userInvocable !== undefined ||
              detail.frontmatter.hooksRaw ||
              Object.keys(detail.frontmatter.extra).length > 0) && (
              <div className="rounded-xl border border-[#EAEAEA] bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-[#F2F2F2] text-[13px] font-semibold text-[#111]">
                  元信息
                </div>
                <div className="divide-y divide-[#F5F5F5] text-[12px]">
                  {detail.frontmatter.allowedTools && (
                    <div className="flex items-start justify-between gap-3 px-4 py-2.5">
                      <span className="text-[#888] font-mono shrink-0">allowed-tools</span>
                      <span className="text-[#222] font-mono text-right break-words">
                        {detail.frontmatter.allowedTools}
                      </span>
                    </div>
                  )}
                  {detail.frontmatter.userInvocable !== undefined && (
                    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <span className="text-[#888] font-mono">user-invocable</span>
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] text-emerald-700">
                        {String(detail.frontmatter.userInvocable)}
                      </span>
                    </div>
                  )}
                  {detail.frontmatter.hooksRaw && (
                    <div className="px-4 py-2.5 space-y-1.5">
                      <div className="text-[#888] font-mono">hooks</div>
                      <pre className="max-h-48 overflow-auto rounded-lg bg-[#F7F7F7] p-2.5 text-[11px] font-mono text-[#333] whitespace-pre-wrap break-all">
                        {detail.frontmatter.hooksRaw}
                      </pre>
                    </div>
                  )}
                  {Object.entries(detail.frontmatter.extra)
                    .slice(0, 6)
                    .map(([k, v]) => (
                      <div key={k} className="flex items-start justify-between gap-3 px-4 py-2.5">
                        <span className="text-[#888] font-mono shrink-0">{k}</span>
                        <span className="text-[#222] text-right break-all line-clamp-2">{v}</span>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
