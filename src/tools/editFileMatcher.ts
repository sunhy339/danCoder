/**
 * Progressive 6-tier fuzzy text matcher for `edit_file` (inspired by OpenCode's replacer cascade).
 *
 * Tiers are attempted strictly from strictest to most lenient and ALWAYS require a unique match
 * on fuzzy tiers (Tiers 3-6) so small/local models recover cleanly from minor whitespace,
 * indentation, escape, or 1-char middle-line drift without risking ambiguous edits:
 *   1. Exact substring match
 *   1b. Curly-quote normalized match
 *   2. Line-by-line CRLF + trailing horizontal whitespace tolerant match
 *   3. Line-trimmed (indentation-insensitive) unique block match + indentation preservation
 *   4. Internal whitespace-normalized unique block match
 *   5. Escape-normalized unique match (unescapes accidental double-escaped \n/\t/\r/\")
 *   6. BlockAnchorReplacer (>=3 lines: exact trimmed first & last anchor + high middle similarity)
 */

export interface EditMatchHit {
  start: number;
  end: number;
  actualOld: string;
  fuzzyIndent: boolean;
  tier: string;
}

export type LocateEditResult =
  | { status: "ok"; matches: EditMatchHit[] }
  | { status: "not_found" }
  | { status: "multiple"; count: number };

export function normalizeCurlyQuotes(str: string): string {
  return str
    .replaceAll("\u2018", "'")
    .replaceAll("\u2019", "'")
    .replaceAll("\u201c", '"')
    .replaceAll("\u201d", '"');
}

export function restoreCurlyQuotes(oldStr: string, actualOld: string, newStr: string): string {
  if (oldStr === actualOld) return newStr;
  const hasDouble = actualOld.includes("\u201c") || actualOld.includes("\u201d");
  const hasSingle = actualOld.includes("\u2018") || actualOld.includes("\u2019");
  if (!hasDouble && !hasSingle) return newStr;

  const isOpening = (chars: string[], idx: number): boolean => {
    if (idx === 0) return true;
    const prev = chars[idx - 1];
    return prev === " " || prev === "\t" || prev === "\n" || prev === "\r" || prev === "(" || prev === "[" || prev === "{";
  };

  let out = newStr;
  if (hasDouble) {
    const chars = [...out];
    out = chars
      .map((ch, i) => (ch === '"' ? (isOpening(chars, i) ? "\u201c" : "\u201d") : ch))
      .join("");
  }
  if (hasSingle) {
    const chars = [...out];
    out = chars
      .map((ch, i) => {
        if (ch !== "'") return ch;
        const prev = i > 0 ? chars[i - 1] : "";
        const next = i + 1 < chars.length ? chars[i + 1] : "";
        if (/[A-Za-z]/.test(prev) && /[A-Za-z]/.test(next)) return "\u2019";
        return isOpening(chars, i) ? "\u2018" : "\u2019";
      })
      .join("");
  }
  return out;
}

/**
 * When an indentation-insensitive match succeeded (e.g., spaces in old_str matched tabs on disk),
 * preserve the disk indentation on lines where new_str kept old_str's indentation unchanged.
 */
export function preserveMatchedIndentation(oldStr: string, actualOld: string, newStr: string): string {
  if (oldStr === actualOld) return newStr;
  const oldLines = oldStr.replace(/\r\n/g, "\n").split("\n");
  const actualLines = actualOld.replace(/\r\n/g, "\n").split("\n");
  const newLines = newStr.replace(/\r\n/g, "\n").split("\n");
  if (oldLines.length !== actualLines.length || oldLines.length !== newLines.length) {
    return newStr;
  }
  return newLines
    .map((line, i) => {
      const oldIndent = oldLines[i]?.match(/^[ \t]*/)?.[0] ?? "";
      const actualIndent = actualLines[i]?.match(/^[ \t]*/)?.[0] ?? "";
      const newIndent = line.match(/^[ \t]*/)?.[0] ?? "";
      if (oldIndent === newIndent && oldIndent !== actualIndent) {
        return actualIndent + line.slice(newIndent.length);
      }
      return line;
    })
    .join("\n");
}

function unescapeDoubleEscaped(str: string): string {
  return str
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\r/g, "\r")
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'");
}

function collapseHorizontalWs(line: string): string {
  return normalizeCurlyQuotes(line.trim().replace(/[ \t]+/g, " "));
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  // Cap work on unusually long minified lines
  if (m > 400 || n > 400) return Math.abs(m - n) + 100;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n]!;
}

function lineSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(a, b) / maxLen;
}

interface IndexedLine {
  start: number;
  end: number;
  trimmedRight: string;
}

function indexLines(haystack: string): IndexedLine[] {
  const out: IndexedLine[] = [];
  let pos = 0;
  const reLine = /[^\n]*(\n|$)/g;
  let m: RegExpExecArray | null;
  while ((m = reLine.exec(haystack)) !== null) {
    if (m[0].length === 0) break;
    const rawLine = m[0];
    const noNl = rawLine.replace(/\r?\n$/, "");
    out.push({ start: pos, end: pos + noNl.length, trimmedRight: noNl.replace(/[ \t]+$/, "") });
    pos += rawLine.length;
  }
  return out;
}

function locateExactOrCurly(haystack: string, needle: string, replaceAll: boolean, tierPrefix: string): LocateEditResult {
  // Tier-1: exact substring match
  const exactMatches: EditMatchHit[] = [];
  let searchFrom = 0;
  while (true) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx === -1) break;
    exactMatches.push({ start: idx, end: idx + needle.length, actualOld: needle, fuzzyIndent: false, tier: `${tierPrefix}exact` });
    searchFrom = idx + Math.max(1, needle.length);
    if (!replaceAll && exactMatches.length > 1) {
      while (haystack.indexOf(needle, searchFrom) !== -1) {
        exactMatches.push({ start: 0, end: 0, actualOld: "", fuzzyIndent: false, tier: `${tierPrefix}exact` });
        searchFrom = haystack.indexOf(needle, searchFrom) + Math.max(1, needle.length);
      }
      return { status: "multiple", count: exactMatches.length };
    }
  }
  if (exactMatches.length > 0) return { status: "ok", matches: exactMatches };

  // Tier-1b: curly-quote normalized match
  const normNeedle = normalizeCurlyQuotes(needle);
  const normHay = normalizeCurlyQuotes(haystack);
  if (normNeedle !== needle || normHay !== haystack) {
    const quoteMatches: EditMatchHit[] = [];
    let qFrom = 0;
    while (true) {
      const idx = normHay.indexOf(normNeedle, qFrom);
      if (idx === -1) break;
      const actualOld = haystack.slice(idx, idx + normNeedle.length);
      quoteMatches.push({ start: idx, end: idx + normNeedle.length, actualOld, fuzzyIndent: false, tier: `${tierPrefix}curly-quote` });
      qFrom = idx + Math.max(1, normNeedle.length);
      if (!replaceAll && quoteMatches.length > 1) return { status: "multiple", count: quoteMatches.length };
    }
    if (quoteMatches.length > 0) return { status: "ok", matches: quoteMatches };
  }
  return { status: "not_found" };
}

export function locateEditMatches(haystack: string, needle: string, replaceAll: boolean): LocateEditResult {
  const exactRes = locateExactOrCurly(haystack, needle, replaceAll, "");
  if (exactRes.status !== "not_found") return exactRes;

  const hayLines = indexLines(haystack);
  const needleLines = needle.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, ""));
  if (needleLines.length === 0) return { status: "not_found" };

  // Tier-2: CRLF + trailing horizontal whitespace tolerant line match
  const tier2Hits: EditMatchHit[] = [];
  for (let i = 0; i <= hayLines.length - needleLines.length; i++) {
    let ok = true;
    for (let j = 0; j < needleLines.length; j++) {
      if (hayLines[i + j]!.trimmedRight !== needleLines[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const start = hayLines[i]!.start;
      const end = hayLines[i + needleLines.length - 1]!.end;
      tier2Hits.push({ start, end, actualOld: haystack.slice(start, end), fuzzyIndent: false, tier: "line-trimmed-right" });
      if (!replaceAll && tier2Hits.length > 1) return { status: "multiple", count: tier2Hits.length };
    }
  }
  if (tier2Hits.length > 0) return { status: "ok", matches: tier2Hits };

  if (replaceAll) return { status: "not_found" };

  // Tier-3: Indentation-insensitive unique block match
  const needleBothTrimmed = needleLines.map((l) => normalizeCurlyQuotes(l.trim()));
  if (needleBothTrimmed.some((l) => l.length > 0)) {
    const tier3Hits: EditMatchHit[] = [];
    for (let i = 0; i <= hayLines.length - needleBothTrimmed.length; i++) {
      let ok = true;
      for (let j = 0; j < needleBothTrimmed.length; j++) {
        if (normalizeCurlyQuotes(hayLines[i + j]!.trimmedRight.trim()) !== needleBothTrimmed[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const start = hayLines[i]!.start;
        const end = hayLines[i + needleBothTrimmed.length - 1]!.end;
        tier3Hits.push({ start, end, actualOld: haystack.slice(start, end), fuzzyIndent: true, tier: "indent-flexible" });
        if (tier3Hits.length > 1) return { status: "multiple", count: tier3Hits.length };
      }
    }
    if (tier3Hits.length === 1) return { status: "ok", matches: tier3Hits };
  }

  // Tier-4: Internal horizontal whitespace-normalized unique block match
  const needleWsNorm = needleLines.map(collapseHorizontalWs);
  if (needleWsNorm.some((l) => l.length > 0)) {
    const tier4Hits: EditMatchHit[] = [];
    for (let i = 0; i <= hayLines.length - needleWsNorm.length; i++) {
      let ok = true;
      for (let j = 0; j < needleWsNorm.length; j++) {
        if (collapseHorizontalWs(hayLines[i + j]!.trimmedRight) !== needleWsNorm[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const start = hayLines[i]!.start;
        const end = hayLines[i + needleWsNorm.length - 1]!.end;
        tier4Hits.push({ start, end, actualOld: haystack.slice(start, end), fuzzyIndent: true, tier: "whitespace-normalized" });
        if (tier4Hits.length > 1) return { status: "multiple", count: tier4Hits.length };
      }
    }
    if (tier4Hits.length === 1) return { status: "ok", matches: tier4Hits };
  }

  // Tier-5: Escape-normalized match (for small models double-escaping \n / \t inside JSON args)
  if (/\\[ntr"']/.test(needle)) {
    const unescaped = unescapeDoubleEscaped(needle);
    if (unescaped !== needle) {
      const escRes = locateExactOrCurly(haystack, unescaped, false, "escape-normalized:");
      if (escRes.status === "ok" && escRes.matches.length === 1) return escRes;
    }
  }

  // Tier-6: BlockAnchorReplacer (>= 3 lines: exact trimmed first & last anchor + >=0.72 middle similarity)
  if (needleBothTrimmed.length >= 3) {
    const firstAnchor = needleBothTrimmed[0]!;
    const lastAnchor = needleBothTrimmed[needleBothTrimmed.length - 1]!;
    if (firstAnchor.length >= 3 && lastAnchor.length >= 1) {
      const candidates: Array<{ hit: EditMatchHit; score: number }> = [];
      for (let i = 0; i < hayLines.length; i++) {
        if (normalizeCurlyQuotes(hayLines[i]!.trimmedRight.trim()) !== firstAnchor) continue;
        // Allow slight line-count drift (+/- 2 lines) around the requested block height
        const minEnd = Math.min(hayLines.length - 1, Math.max(i + 2, i + needleBothTrimmed.length - 3));
        const maxEnd = Math.min(hayLines.length - 1, i + needleBothTrimmed.length + 1);
        for (let endIdx = minEnd; endIdx <= maxEnd; endIdx++) {
          if (normalizeCurlyQuotes(hayLines[endIdx]!.trimmedRight.trim()) !== lastAnchor) continue;
          const midNeedle = needleBothTrimmed.slice(1, -1);
          const midHay = hayLines.slice(i + 1, endIdx).map((l) => normalizeCurlyQuotes(l.trimmedRight.trim()));
          const compareLen = Math.max(midNeedle.length, midHay.length);
          if (compareLen === 0) continue;
          let sumSim = 0;
          for (let k = 0; k < Math.min(midNeedle.length, midHay.length); k++) {
            sumSim += lineSimilarity(midNeedle[k]!, midHay[k]!);
          }
          const avgSim = sumSim / compareLen;
          if (avgSim >= 0.72) {
            const start = hayLines[i]!.start;
            const end = hayLines[endIdx]!.end;
            candidates.push({
              score: avgSim,
              hit: { start, end, actualOld: haystack.slice(start, end), fuzzyIndent: true, tier: "block-anchor" },
            });
          }
        }
      }
      if (candidates.length === 1) {
        return { status: "ok", matches: [candidates[0]!.hit] };
      }
      if (candidates.length > 1) {
        candidates.sort((a, b) => b.score - a.score);
        // Accept only if top candidate decisively beats runner-up
        if (candidates[0]!.score >= 0.85 && candidates[0]!.score - candidates[1]!.score >= 0.15) {
          return { status: "ok", matches: [candidates[0]!.hit] };
        }
        return { status: "multiple", count: candidates.length };
      }
    }
  }

  return { status: "not_found" };
}
