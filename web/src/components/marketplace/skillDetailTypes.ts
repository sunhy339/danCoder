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

export interface SkillDetailViewProps {
  detail: SkillDetailPayload;
  installed: boolean;
  installing: boolean;
  onBack: () => void;
  onInstall: (scope: "user" | "project") => Promise<void>;
  onUninstall?: () => Promise<void>;
  onUseSkill: (slug: string) => void;
}

export function fmtCompact(n: number): string {
  if (!n || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function fmtDate(ts?: number): string {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

