import fs from "node:fs";
import path from "node:path";
import type { ImageAttachment } from "../contracts/types.js";
import type { AcpNodePermissionMode, AcpWorkflowNode, WorkflowErrorClassification } from "./types.js";

const IMAGE_EXT_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export function extractWorkspaceImages(
  sources: readonly string[],
  workspaceRoot: string,
  maxImages = 4,
  maxBytesPerImage = 6 * 1024 * 1024,
): { images: ImageAttachment[]; skipped: string[] } {
  const candidates: string[] = [];
  const mdRe = /!\[[^\]]*\]\(([^)\r\n]+?\.(?:png|jpe?g|webp|gif))\)/gi;
  const plainRe = /(?:^|[\s`"'(\[=：:,，;；])([^\s`"'()\[\]=：:,，;；]+?\.(?:png|jpe?g|webp|gif))(?=$|[\s`"')\]|,，;；])/gim;
  for (const src of sources) {
    if (!src) continue;
    const trimmed = src.trim();
    for (const line of trimmed.split(/\r?\n/)) {
      const cleanLine = line.trim().replace(/^["'`]|["'`]$/g, "");
      if (/\.(?:png|jpe?g|webp|gif)$/i.test(cleanLine) && !/^https?:\/\//i.test(cleanLine)) {
        candidates.push(cleanLine);
      }
    }
    for (const m of src.matchAll(mdRe)) {
      if (m[1]) candidates.push(m[1].trim());
    }
    for (const m of src.matchAll(plainRe)) {
      if (m[1]) candidates.push(m[1].trim());
    }
  }

  const rootResolved = path.resolve(workspaceRoot);
  const seen = new Set<string>();
  const images: ImageAttachment[] = [];
  const skipped: string[] = [];

  for (const raw of candidates) {
    if (/^https?:\/\//i.test(raw) || raw.startsWith("data:")) continue;
    const cleaned = raw.replace(/^file:\/\/\/?/i, "").trim();
    const abs = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(rootResolved, cleaned);
    const rel = path.relative(rootResolved, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const normKey = abs.toLowerCase();
    if (seen.has(normKey)) continue;
    seen.add(normKey);
    if (!fs.existsSync(abs)) continue;
    const ext = path.extname(abs).toLowerCase();
    const mimeType = IMAGE_EXT_MIME[ext];
    if (!mimeType) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile()) continue;
      if (stat.size > maxBytesPerImage) {
        skipped.push(`${rel.replace(/\\/g, "/")} (超过 6MB)`);
        continue;
      }
      if (images.length >= maxImages) {
        skipped.push(`${rel.replace(/\\/g, "/")} (超出 ${maxImages} 张上限)`);
        continue;
      }
      const b64 = fs.readFileSync(abs).toString("base64");
      images.push({
        path: rel.replace(/\\/g, "/"),
        mimeType,
        dataUrl: `data:${mimeType};base64,${b64}`,
      });
    } catch {
      // ignore unreadable file
    }
  }
  return { images, skipped };
}

export function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (
    !h ||
    h === "localhost" ||
    h === "::1" ||
    h === "::" ||
    h === "0:0:0:0:0:0:0:1" ||
    h === "0:0:0:0:0:0:0:0" ||
    h === "0.0.0.0" ||
    h === "metadata.google.internal" ||
    h === "metadata" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".localhost")
  ) {
    return true;
  }
  if (h.includes(":")) {
    if (h.startsWith("::ffff:") || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd") || h === "::1" || h === "::") {
      return true;
    }
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) return true;
  const m172 = /^172\.(\d+)\./.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  const m100 = /^100\.(\d+)\./.exec(h);
  if (m100) {
    const second = Number(m100[1]);
    if (second >= 64 && second <= 127) return true;
  }
  return false;
}

export function formatStructuredValue(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    return val.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join("\n");
  }
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

export function classifyWorkflowError(errMsg: string): WorkflowErrorClassification {
  const m = String(errMsg || "");
  if (
    /authentication required|not logged in|please run \/login|api key is missing|not configured|unauthorized|invalid[_\s-]?api[_\s-]?key|\b401\b|\b403\b|未登录|鉴权失败|登录/i.test(
      m,
    )
  ) {
    return {
      retryable: false,
      category: "auth",
      hint: "外部底座未登录或缺少凭证（非瞬时故障，已跳过无效重试；可在节点设置中配置备选底座 fallbackAgent）",
    };
  }
  if (
    /unknown acp agent|not found|enoent|未指定|越出工作区|未配置支持生图|invalid acp workflow|找不到子工作流|工具未注册|does not exist/i.test(
      m,
    )
  ) {
    return {
      retryable: false,
      category: "config",
      hint: "节点配置或环境缺失（非瞬时故障，请修正节点配置或前置环境）",
    };
  }
  if (/\b429\b|rate[_\s-]?limit|too many requests|quota exceeded/i.test(m)) {
    return { retryable: true, category: "rate_limit", hint: "触发上游限流，将退避后重试" };
  }
  if (/timed?\s*out|etimedout|超时/i.test(m)) {
    return { retryable: true, category: "timeout", hint: "执行超时，将退避后重试" };
  }
  if (/\b50[234]\b|econnreset|econnrefused|fetch failed|socket hang up|empty response|network/i.test(m)) {
    return { retryable: true, category: "network", hint: "网络或上游服务瞬时抖动，将退避后重试" };
  }
  return { retryable: true, category: "unknown", hint: "遇到临时错误，将退避后重试" };
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Pipeline aborted."));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Pipeline aborted."));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function budgetTextValue(val: string, maxChars: number): string {
  if (!maxChars || val.length <= maxChars) return val;
  const headLen = Math.floor(maxChars * 0.65);
  const tailLen = Math.floor(maxChars * 0.25);
  const omitted = val.length - headLen - tailLen;
  return `${val.slice(0, headLen)}\n\n...[上下文预算保护：内容过长已智能折叠中间 ${omitted} 字符，保留首尾要点；如需完整源码细节请按路径调用 read_file]...\n\n${val.slice(val.length - tailLen)}`;
}

export interface NodePromptRenderExtra {
  inputs?: Readonly<Record<string, string>>;
  structuredOutputsById?: ReadonlyMap<string, Record<string, unknown>>;
  sysContext?: { workspace: string; branch: string; changedFiles: string[]; files?: string[]; chatSummary?: string };
  contextValue?: string;
  loopIteration?: number;
  loopLastError?: string;
  iterItem?: string;
  iterIndex?: number;
  maxVarChars?: number;
}

export interface ResolvedVariableEntry {
  token: string;
  valuePreview: string;
  masked: boolean;
}

export interface RenderedTemplateDetails {
  rendered: string;
  maskedRendered: string;
  resolvedVariables: ResolvedVariableEntry[];
  missingVariables: string[];
}

const SENSITIVE_PATTERNS: ReadonlyArray<{ re: RegExp; replace: string }> = [
  { re: /\b(sk-[a-zA-Z0-9_-]{12,})\b/g, replace: "***REDACTED***" },
  { re: /\b(gh[pou]_[a-zA-Z0-9]{12,})\b/g, replace: "***REDACTED***" },
  { re: /\b(AIza[0-9A-Za-z_-]{20,})\b/g, replace: "***REDACTED***" },
  { re: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, replace: "$1***REDACTED***" },
  {
    re: /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|authorization)\s*[:=]\s*["']?)([^\s"',;}\r\n]{6,})/gi,
    replace: "$1***REDACTED***",
  },
];

export function maskSensitiveText(text: string): string {
  let out = text;
  for (const { re, replace } of SENSITIVE_PATTERNS) {
    out = out.replace(re, replace);
  }
  return out;
}

export function renderNodePromptDetailed(
  template: string,
  goal: string,
  outputsById: ReadonlyMap<string, string>,
  directDeps: readonly string[],
  extra?: NodePromptRenderExtra,
): RenderedTemplateDetails {
  const budget = (s: string): string => (extra?.maxVarChars ? budgetTextValue(s, extra.maxVarChars) : s);
  const validDeps = directDeps.filter((id) => outputsById.has(id));
  const prevOutput =
    validDeps.length > 0
      ? validDeps
          .map((id) => {
            const val = budget(outputsById.get(id) ?? "");
            return validDeps.length > 1 ? `### [${id}]\n${val}` : val;
          })
          .join("\n\n")
      : "";

  const resolvedMap = new Map<string, ResolvedVariableEntry>();
  const missingSet = new Set<string>();

  const recordResolved = (token: string, rawVal: string) => {
    const maskedVal = maskSensitiveText(rawVal);
    const preview = maskedVal.length > 120 ? `${maskedVal.slice(0, 120)}...` : maskedVal;
    resolvedMap.set(token, { token, valuePreview: preview, masked: maskedVal !== rawVal });
  };

  const replaceSimple = (input: string, re: RegExp, tokenName: string, value: string, isPresent: boolean): string =>
    input.replace(re, () => {
      if (isPresent) recordResolved(tokenName, value);
      else missingSet.add(tokenName);
      return value;
    });

  let rendered = template;
  rendered = replaceSimple(rendered, /\{\{\s*(?:goal|sys\.goal)\s*\}\}/g, "{{goal}}", goal, Boolean(goal));
  rendered = replaceSimple(
    rendered,
    /\{\{\s*sys\.workspace\s*\}\}/g,
    "{{sys.workspace}}",
    extra?.sysContext?.workspace ?? "",
    Boolean(extra?.sysContext?.workspace),
  );
  rendered = replaceSimple(
    rendered,
    /\{\{\s*sys\.branch\s*\}\}/g,
    "{{sys.branch}}",
    extra?.sysContext?.branch ?? "",
    extra?.sysContext !== undefined,
  );
  rendered = replaceSimple(
    rendered,
    /\{\{\s*sys\.changed_files\s*\}\}/g,
    "{{sys.changed_files}}",
    (extra?.sysContext?.changedFiles ?? []).join("\n"),
    extra?.sysContext !== undefined,
  );
  rendered = replaceSimple(
    rendered,
    /\{\{\s*sys\.files\s*\}\}/g,
    "{{sys.files}}",
    (extra?.sysContext?.files ?? []).join("\n"),
    extra?.sysContext !== undefined,
  );
  rendered = replaceSimple(
    rendered,
    /\{\{\s*sys\.chat_summary\s*\}\}/g,
    "{{sys.chat_summary}}",
    budget(extra?.sysContext?.chatSummary ?? ""),
    Boolean(extra?.sysContext?.chatSummary),
  );
  rendered = replaceSimple(
    rendered,
    /\{\{\s*context\s*\}\}/g,
    "{{context}}",
    budget(extra?.contextValue ?? ""),
    Boolean(extra?.contextValue),
  );
  rendered = replaceSimple(
    rendered,
    /\{\{\s*prev_output\s*\}\}/g,
    "{{prev_output}}",
    prevOutput,
    validDeps.length > 0,
  );
  rendered = replaceSimple(
    rendered,
    /\{\{\s*loop\.iteration\s*\}\}/g,
    "{{loop.iteration}}",
    String(extra?.loopIteration ?? 1),
    true,
  );
  rendered = replaceSimple(
    rendered,
    /\{\{\s*loop\.last_error\s*\}\}/g,
    "{{loop.last_error}}",
    budget(extra?.loopLastError ?? ""),
    extra?.loopLastError !== undefined,
  );
  rendered = replaceSimple(
    rendered,
    /\{\{\s*iter\.item\s*\}\}/g,
    "{{iter.item}}",
    extra?.iterItem ?? "",
    extra?.iterItem !== undefined,
  );
  rendered = replaceSimple(
    rendered,
    /\{\{\s*iter\.index\s*\}\}/g,
    "{{iter.index}}",
    String(extra?.iterIndex ?? 0),
    extra?.iterIndex !== undefined,
  );

  rendered = rendered.replace(/\{\{\s*node\.([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)\s*\}\}/g, (_m, id: string, field: string) => {
    const token = `{{node.${id}.${field}}}`;
    if (field === "output") {
      if (outputsById.has(id)) {
        const val = budget(outputsById.get(id) ?? "");
        recordResolved(token, val);
        return val;
      }
      missingSet.add(token);
      return "";
    }
    const bag = extra?.structuredOutputsById?.get(id);
    if (bag && Object.prototype.hasOwnProperty.call(bag, field) && bag[field] !== undefined) {
      const val = budget(formatStructuredValue(bag[field]));
      recordResolved(token, val);
      return val;
    }
    if (field === "text" && outputsById.has(id)) {
      const val = budget(outputsById.get(id) ?? "");
      recordResolved(token, val);
      return val;
    }
    missingSet.add(token);
    return "";
  });

  rendered = rendered.replace(/\{\{\s*input\.([a-zA-Z0-9_-]+)\s*\}\}/g, (_m, key: string) => {
    const token = `{{input.${key}}}`;
    if (extra?.inputs && Object.prototype.hasOwnProperty.call(extra.inputs, key) && extra.inputs[key] !== undefined) {
      const val = extra.inputs[key] ?? "";
      recordResolved(token, val);
      return val;
    }
    missingSet.add(token);
    return "";
  });

  return {
    rendered,
    maskedRendered: maskSensitiveText(rendered),
    resolvedVariables: Array.from(resolvedMap.values()),
    missingVariables: Array.from(missingSet),
  };
}

export function renderNodePrompt(
  template: string,
  goal: string,
  outputsById: ReadonlyMap<string, string>,
  directDeps: readonly string[],
  extra?: NodePromptRenderExtra,
): string {
  return renderNodePromptDetailed(template, goal, outputsById, directDeps, extra).rendered;
}

/**
 * Builds unified upstream text & structured output maps for single-node test/preview.
 * Per-node overrides (`mockUpstreamByNode`, `mockStructuredByNode`) take precedence over
 * legacy single-string `mockUpstream` so multi-upstream structured references stay faithful.
 */
export function buildNodeTestOutputs(opts: {
  dependsOn?: readonly string[];
  mockUpstream?: string;
  mockUpstreamByNode?: Readonly<Record<string, string>>;
  mockStructuredByNode?: Readonly<Record<string, Record<string, unknown>>>;
}): { outputs: Map<string, string>; structuredOutputs: Map<string, Record<string, unknown>> } {
  const outputs = new Map<string, string>();
  const structuredOutputs = new Map<string, Record<string, unknown>>();

  if (opts.mockUpstreamByNode) {
    for (const [id, text] of Object.entries(opts.mockUpstreamByNode)) {
      if (typeof text === "string") outputs.set(id, text);
    }
  }
  if (opts.mockStructuredByNode) {
    for (const [id, bag] of Object.entries(opts.mockStructuredByNode)) {
      if (bag && typeof bag === "object") {
        structuredOutputs.set(id, bag);
        if (!outputs.has(id) && typeof bag.text === "string") {
          outputs.set(id, bag.text);
        }
      }
    }
  }
  if (opts.mockUpstream !== undefined) {
    for (const dep of opts.dependsOn ?? []) {
      if (!outputs.has(dep)) outputs.set(dep, opts.mockUpstream);
    }
  }
  return { outputs, structuredOutputs };
}

/**
 * Computes the exact prompt and variable resolution report for a node using the
 * same template, contextVariable, budgeting, and permission-prefix rules as production runs.
 */
export function previewNodePromptInput(opts: {
  node: AcpWorkflowNode;
  goal: string;
  outputsById: ReadonlyMap<string, string>;
  structuredOutputsById: ReadonlyMap<string, Record<string, unknown>>;
  inputs?: Readonly<Record<string, string>>;
  sysContext?: NodePromptRenderExtra["sysContext"];
}): {
  renderedPrompt: string;
  maskedPrompt: string;
  resolvedVariables: ResolvedVariableEntry[];
  missingVariables: string[];
} {
  const deps = opts.node.dependsOn ?? [];
  const baseExtra: NodePromptRenderExtra = {
    inputs: opts.inputs,
    structuredOutputsById: opts.structuredOutputsById,
    sysContext: opts.sysContext,
    maxVarChars: 16_000,
  };
  let resolvedContextVal = "";
  const ctxMissing: string[] = [];
  const ctxResolved: ResolvedVariableEntry[] = [];
  if (opts.node.contextVariable?.trim()) {
    const ctxDetails = renderNodePromptDetailed(
      opts.node.contextVariable.trim(),
      opts.goal,
      opts.outputsById,
      deps,
      baseExtra,
    );
    resolvedContextVal = budgetTextValue(ctxDetails.rendered.trim(), 16_000);
    ctxMissing.push(...ctxDetails.missingVariables);
    ctxResolved.push(...ctxDetails.resolvedVariables);
  }
  const tpl = opts.node.promptTemplate || "{{goal}}";
  const mainDetails = renderNodePromptDetailed(tpl, opts.goal, opts.outputsById, deps, {
    ...baseExtra,
    contextValue: resolvedContextVal,
  });
  let rendered = mainDetails.rendered;
  if (resolvedContextVal && !tpl.includes("{{context}}")) {
    rendered = `<context>\n${resolvedContextVal}\n</context>\n\n${rendered}`;
  }
  rendered = budgetTextValue(rendered, 36_000);
  const finalPrompt = `${buildPermissionPrefix(opts.node.permissionMode)}${rendered}`;
  const allResolved = new Map<string, ResolvedVariableEntry>();
  for (const r of [...ctxResolved, ...mainDetails.resolvedVariables]) allResolved.set(r.token, r);
  const allMissing = Array.from(new Set([...ctxMissing, ...mainDetails.missingVariables]));
  return {
    renderedPrompt: finalPrompt,
    maskedPrompt: maskSensitiveText(finalPrompt),
    resolvedVariables: Array.from(allResolved.values()),
    missingVariables: allMissing,
  };
}

export function buildPermissionPrefix(mode?: AcpNodePermissionMode): string {
  if (mode === "chat") {
    return "[执行模式：纯推理（无工具），请直接基于输入与上下文给出结论，不要调用任何文件或终端工具。]\n\n";
  }
  if (mode === "readonly") {
    return "[权限约束：本节点为只读分析模式，禁止修改文件或执行破坏性命令，仅输出分析与建议。]\n\n";
  }
  if (mode === "workspace-write") {
    return "[权限约束：本节点允许在工作区内修改代码与运行测试，禁止越界操作工作区外文件。]\n\n";
  }
  return "";
}
