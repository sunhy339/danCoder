import fs from "node:fs";
import path from "node:path";
import type { ImageAttachment } from "../contracts/types.js";
import type { AcpNodePermissionMode, WorkflowErrorClassification } from "./types.js";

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
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !h ||
    h === "localhost" ||
    h === "::1" ||
    h === "::" ||
    h === "0.0.0.0" ||
    h === "metadata.google.internal" ||
    h === "metadata" ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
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

export function renderNodePrompt(
  template: string,
  goal: string,
  outputsById: ReadonlyMap<string, string>,
  directDeps: readonly string[],
  extra?: {
    inputs?: Readonly<Record<string, string>>;
    structuredOutputsById?: ReadonlyMap<string, Record<string, unknown>>;
    sysContext?: { workspace: string; branch: string; changedFiles: string[]; files?: string[]; chatSummary?: string };
    contextValue?: string;
    loopIteration?: number;
    loopLastError?: string;
    iterItem?: string;
    iterIndex?: number;
    maxVarChars?: number;
  },
): string {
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

  let rendered = template
    .replace(/\{\{\s*(?:goal|sys\.goal)\s*\}\}/g, goal)
    .replace(/\{\{\s*sys\.workspace\s*\}\}/g, extra?.sysContext?.workspace ?? "")
    .replace(/\{\{\s*sys\.branch\s*\}\}/g, extra?.sysContext?.branch ?? "")
    .replace(/\{\{\s*sys\.changed_files\s*\}\}/g, (extra?.sysContext?.changedFiles ?? []).join("\n"))
    .replace(/\{\{\s*sys\.files\s*\}\}/g, (extra?.sysContext?.files ?? []).join("\n"))
    .replace(/\{\{\s*sys\.chat_summary\s*\}\}/g, budget(extra?.sysContext?.chatSummary ?? ""))
    .replace(/\{\{\s*context\s*\}\}/g, budget(extra?.contextValue ?? ""))
    .replace(/\{\{\s*prev_output\s*\}\}/g, prevOutput)
    .replace(/\{\{\s*loop\.iteration\s*\}\}/g, String(extra?.loopIteration ?? 1))
    .replace(/\{\{\s*loop\.last_error\s*\}\}/g, budget(extra?.loopLastError ?? ""))
    .replace(/\{\{\s*iter\.item\s*\}\}/g, extra?.iterItem ?? "")
    .replace(/\{\{\s*iter\.index\s*\}\}/g, String(extra?.iterIndex ?? 0));

  rendered = rendered.replace(/\{\{\s*node\.([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)\s*\}\}/g, (_m, id: string, field: string) => {
    if (field === "output") return budget(outputsById.get(id) ?? "");
    const bag = extra?.structuredOutputsById?.get(id);
    if (bag && Object.prototype.hasOwnProperty.call(bag, field)) {
      return budget(formatStructuredValue(bag[field]));
    }
    if (field === "text") return budget(outputsById.get(id) ?? "");
    return "";
  });

  rendered = rendered.replace(/\{\{\s*input\.([a-zA-Z0-9_-]+)\s*\}\}/g, (_m, key: string) => {
    return extra?.inputs?.[key] ?? "";
  });

  return rendered;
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
