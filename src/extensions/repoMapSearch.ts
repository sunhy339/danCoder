import path from "node:path";
import type { CodeChunk, FileSymbolEntry } from "./repoMapParsing.js";

const CODE_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "where",
  "what", "how", "are", "was", "were", "have", "has", "been", "not", "but", "can",
  "return", "const", "let", "var", "import", "export", "default", "true", "false",
  "null", "undefined", "void", "async", "await", "function", "class", "def", "self",
]);

const BILINGUAL_CODE_CONCEPTS: ReadonlyArray<[RegExp, readonly string[]]> = [
  [/鉴权|认证|登录|令牌|授权|密钥/, ["auth", "authenticate", "login", "token", "oauth", "jwt", "credential", "session"]],
  [/限流|熔断|降级|重试|并发|超时/, ["rate", "limit", "breaker", "circuit", "throttle", "retry", "fallback", "concurrency", "timeout"]],
  [/压缩|上下文|窗口|摘要|预算|费用/, ["compact", "context", "window", "summary", "budget", "cost", "token", "estimate"]],
  [/权限|审批|拦截|安全|沙箱|隔离/, ["permission", "approval", "gate", "guard", "policy", "sandbox", "docker", "worktree", "deny"]],
  [/连接器|插件|技能|记忆|知识|进化/, ["connector", "plugin", "bundle", "skill", "memory", "telemetry", "evolve", "dream"]],
  [/终端|命令行|进程|后台|守护/, ["terminal", "pty", "shell", "spawn", "process", "background", "daemon", "task"]],
  [/浏览器|网页|截图|窗口|视觉|桌面/, ["browser", "playwright", "web", "fetch", "screenshot", "window", "capture", "desktop"]],
  [/审查|复核|验证|测试|基准|回归/, ["review", "adversarial", "verifier", "verify", "test", "eval", "harness", "baseline"]],
  [/编排|工作流|流水线|节点|子代理|协作/, ["workflow", "pipeline", "dag", "node", "subagent", "agent", "acp", "coordinator"]],
  [/符号|依赖|图谱|跳转|重命名|诊断/, ["symbol", "graph", "import", "lsp", "definition", "reference", "rename", "diagnostic"]],
  [/路由|接口|服务|流式|推送|事件/, ["route", "api", "bridge", "server", "stream", "sse", "websocket", "event"]],
  [/文件|编辑|差异|补丁|回滚|检查点/, ["file", "edit", "write", "diff", "patch", "rewind", "checkpoint", "rollback"]],
  [/数据库|缓存|索引|搜索|检索|向量/, ["database", "sql", "cache", "index", "search", "query", "vector", "bm25"]],
  [/配置|设置|模型|代理|标题|会话/, ["config", "settings", "model", "provider", "proxy", "title", "session"]],
];

const ENGLISH_CODE_SYNONYMS: Record<string, readonly string[]> = {
  auth: ["authentication", "authorize", "oauth", "token", "login"],
  db: ["database", "sql", "sqlite", "postgres"],
  cfg: ["config", "configuration", "settings"],
  ws: ["websocket", "socket"],
  err: ["error", "exception", "failure"],
  perm: ["permission", "approval", "policy"],
  ctx: ["context", "session"],
  sub: ["subagent", "delegate"],
  mem: ["memory", "memories"],
};

const HASH_VEC_DIM = 128;

export interface CodebaseSearchHit {
  relPath: string;
  startLine: number;
  endLine: number;
  symbolName: string;
  signature: string;
  score: number;
  preview: string;
}

function fnv1a32(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Code-aware semantic tokenizer: splits camelCase, PascalCase, snake_case, kebab-case,
 * and path segments so natural-language queries match code identifiers accurately.
 */
export function tokenizeCode(text: string): string[] {
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_\-/.:\\()[\]{}<>,;:'"`~!@#$%^&*+=?|]+/g, " ")
    .toLowerCase();
  const raw = expanded.split(/\s+/);
  const out: string[] = [];
  for (const tok of raw) {
    if (tok.length < 2 || tok.length > 48) continue;
    if (CODE_STOP_WORDS.has(tok)) continue;
    out.push(tok);
  }
  return out;
}

/**
 * Lightweight zero-dependency 128-dim character 3-gram + token feature-hashing vector (L2-normalized).
 * Captures substring/abbreviation/morphological similarity (e.g. `auth` <-> `authenticateUser`).
 */
export function computeHashedVector(tokens: readonly string[]): Float32Array {
  const vec = new Float32Array(HASH_VEC_DIM);
  for (const raw of tokens) {
    const tok = raw.toLowerCase();
    if (!tok) continue;
    const hTok = fnv1a32(tok);
    vec[hTok % HASH_VEC_DIM] += 1.5;
    if (tok.length >= 3) {
      const padded = `^${tok}$`;
      for (let i = 0; i <= padded.length - 3; i++) {
        const gram = padded.slice(i, i + 3);
        const h = fnv1a32(gram);
        vec[h % HASH_VEC_DIM] += 0.6;
      }
    }
  }
  let normSq = 0;
  for (let i = 0; i < HASH_VEC_DIM; i++) normSq += vec[i] * vec[i];
  if (normSq > 0) {
    const inv = 1 / Math.sqrt(normSq);
    for (let i = 0; i < HASH_VEC_DIM; i++) vec[i] *= inv;
  }
  return vec;
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < HASH_VEC_DIM; i++) dot += a[i] * b[i];
  return dot;
}

/**
 * Expands a natural-language (Chinese or English) query into primary code tokens
 * plus bilingual engineering intent / synonym tokens.
 */
export function expandBilingualQueryTokens(query: string): {
  primary: string[];
  expanded: string[];
} {
  const primary = [...new Set(tokenizeCode(query))];
  const primarySet = new Set(primary);
  const expandedSet = new Set<string>();

  for (const [re, concepts] of BILINGUAL_CODE_CONCEPTS) {
    if (re.test(query)) {
      for (const c of concepts) {
        if (!primarySet.has(c)) expandedSet.add(c);
      }
    }
  }
  for (const tok of primary) {
    const syns = ENGLISH_CODE_SYNONYMS[tok];
    if (syns) {
      for (const s of syns) {
        if (!primarySet.has(s)) expandedSet.add(s);
      }
    }
  }

  return { primary, expanded: [...expandedSet] };
}

export function buildChunksForFile(
  relPath: string,
  text: string,
  symbols: FileSymbolEntry["symbols"],
): CodeChunk[] {
  const lines = text.split(/\r?\n/);
  const pathTokens = new Set(tokenizeCode(relPath));
  const chunks: CodeChunk[] = [];

  const makeChunk = (startIdx: number, endIdx: number, symbolName: string, signature: string) => {
    const slice = lines.slice(startIdx, endIdx + 1);
    const body = slice.join("\n");
    const tokens = tokenizeCode(`${relPath} ${symbolName} ${body}`);
    const termFreqs = new Map<string, number>();
    for (const t of tokens) {
      termFreqs.set(t, (termFreqs.get(t) ?? 0) + 1);
    }
    const previewLines = slice.slice(0, 12).map((l, idx) => `  ${startIdx + idx + 1}: ${l.slice(0, 140)}`);
    chunks.push({
      relPath,
      startLine: startIdx + 1,
      endLine: endIdx + 1,
      symbolName,
      signature: signature || slice[0]?.trim().slice(0, 100) || relPath,
      preview: previewLines.join("\n"),
      termFreqs,
      tokenCount: Math.max(1, tokens.length),
      pathTokens,
      symbolTokens: new Set(tokenizeCode(symbolName)),
    });
  };

  if (symbols.length > 0) {
    for (let i = 0; i < symbols.length; i++) {
      const sym = symbols[i];
      const startIdx = Math.max(0, sym.line - 1);
      const nextLine = i + 1 < symbols.length ? symbols[i + 1].line - 2 : lines.length - 1;
      const endIdx = Math.min(lines.length - 1, Math.max(startIdx, Math.min(nextLine, startIdx + 55)));
      makeChunk(startIdx, endIdx, sym.name, sym.signature);
    }
  } else {
    const step = 45;
    for (let startIdx = 0; startIdx < lines.length; startIdx += step) {
      const endIdx = Math.min(lines.length - 1, startIdx + step - 1);
      makeChunk(startIdx, endIdx, path.basename(relPath), lines[startIdx]?.trim().slice(0, 100) ?? relPath);
    }
  }
  return chunks;
}

/**
 * Hybrid BM25 + 128-dim char 3-gram cosine similarity with Reciprocal Rank Fusion (RRF).
 */
export function rankCodeChunks(
  allChunks: readonly CodeChunk[],
  query: string,
  topK: number,
): CodebaseSearchHit[] {
  const { primary, expanded } = expandBilingualQueryTokens(query);
  const allQueryTokens = [...primary, ...expanded];
  if (allQueryTokens.length === 0 || allChunks.length === 0) return [];

  const N = allChunks.length;
  const avgDocLen = allChunks.reduce((s, c) => s + c.tokenCount, 0) / N;
  const docFreq = new Map<string, number>();
  for (const q of allQueryTokens) {
    let df = 0;
    for (const c of allChunks) {
      if (c.termFreqs.has(q)) df += 1;
    }
    docFreq.set(q, df);
  }

  const k1 = 1.5;
  const b = 0.75;
  const bm25Scores = new Map<number, number>();
  const primarySet = new Set(primary);

  for (let idx = 0; idx < allChunks.length; idx++) {
    const c = allChunks[idx];
    let score = 0;
    let matchedPrimary = 0;
    let matchedAny = 0;

    for (const q of allQueryTokens) {
      const isPrimary = primarySet.has(q);
      const weight = isPrimary ? 1.0 : 0.65;
      const tf = c.termFreqs.get(q) ?? 0;
      const df = docFreq.get(q) ?? 0;
      if (tf > 0) {
        matchedAny += 1;
        if (isPrimary) matchedPrimary += 1;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const bm25 = idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * c.tokenCount) / avgDocLen)));
        score += bm25 * weight;
      }
      if (c.symbolTokens.has(q)) score += 3.0 * weight;
      if (c.pathTokens.has(q)) score += 2.2 * weight;
    }
    if (score <= 0) continue;
    const denom = primary.length > 0 ? primary.length : allQueryTokens.length;
    const cov = (primary.length > 0 ? matchedPrimary : matchedAny) / denom;
    bm25Scores.set(idx, score * (1 + cov * 0.6));
  }

  const queryVec = computeHashedVector(allQueryTokens);
  const vecScores = new Map<number, number>();
  for (let idx = 0; idx < allChunks.length; idx++) {
    const c = allChunks[idx];
    if (!c.vec) {
      c.vec = computeHashedVector([
        ...c.symbolTokens,
        ...c.pathTokens,
        ...c.termFreqs.keys(),
      ]);
    }
    const sim = cosineSimilarity(queryVec, c.vec);
    if (sim >= 0.14) {
      vecScores.set(idx, sim);
    }
  }

  const bm25Order = [...bm25Scores.entries()].sort((a, b) => b[1] - a[1]);
  const vecOrder = [...vecScores.entries()].sort((a, b) => b[1] - a[1]);
  const bm25Rank = new Map<number, number>();
  const vecRank = new Map<number, number>();
  bm25Order.forEach(([idx], r) => bm25Rank.set(idx, r));
  vecOrder.forEach(([idx], r) => vecRank.set(idx, r));

  const candidateIndices = new Set<number>([
    ...bm25Order.slice(0, 60).map(([i]) => i),
    ...vecOrder.slice(0, 40).map(([i]) => i),
  ]);

  const RRF_K = 40;
  const scored: CodebaseSearchHit[] = [];
  for (const idx of candidateIndices) {
    const rB = bm25Rank.get(idx);
    const rV = vecRank.get(idx);
    const rrf =
      (rB !== undefined ? 1 / (RRF_K + rB) : 0) +
      (rV !== undefined ? 0.75 / (RRF_K + rV) : 0);
    if (rrf <= 0) continue;
    const bm25Bonus = (bm25Scores.get(idx) ?? 0) * 0.05;
    const finalScore = Math.round((rrf * 100 + bm25Bonus) * 100) / 100;
    const c = allChunks[idx];
    scored.push({
      relPath: c.relPath,
      startLine: c.startLine,
      endLine: c.endLine,
      symbolName: c.symbolName,
      signature: c.signature,
      score: finalScore,
      preview: c.preview,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}
