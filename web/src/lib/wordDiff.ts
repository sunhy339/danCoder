export interface WordDiffSegment {
  text: string;
  changed: boolean;
}

export interface WordDiffResult {
  left: WordDiffSegment[];
  right: WordDiffSegment[];
}

const MAX_WORD_DIFF_CHARS = 500;
const MAX_TOKENS = 160;

function tokenizeLine(line: string): string[] {
  // Split into identifiers/numbers, whitespace runs, or single punctuation chars
  return line.match(/[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]/g) ?? [];
}

function mergeSegments(raw: WordDiffSegment[]): WordDiffSegment[] {
  const out: WordDiffSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.changed === seg.changed) {
      prev.text += seg.text;
    } else {
      out.push({ ...seg });
    }
  }
  return out;
}

/**
 * Computes token-level inline diff segments between an old line and a new line.
 * Returns null if lines are too long or have no meaningful shared context.
 */
export function computeWordDiff(oldLine: string, newLine: string): WordDiffResult | null {
  if (!oldLine || !newLine || oldLine === newLine) return null;
  if (oldLine.length > MAX_WORD_DIFF_CHARS || newLine.length > MAX_WORD_DIFF_CHARS) return null;

  const a = tokenizeLine(oldLine);
  const b = tokenizeLine(newLine);
  if (a.length === 0 || b.length === 0 || a.length > MAX_TOKENS || b.length > MAX_TOKENS) {
    return null;
  }

  // Trim common prefix & suffix for speed
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const m = aMid.length;
  const n = bMid.length;

  // LCS DP over the middle slice
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (aMid[i] === bMid[j]) {
        row[j] = nextRow[j + 1]! + 1;
      } else {
        row[j] = Math.max(nextRow[j]!, row[j + 1]!);
      }
    }
  }

  const leftRaw: WordDiffSegment[] = [];
  const rightRaw: WordDiffSegment[] = [];

  if (prefix > 0) {
    const pText = a.slice(0, prefix).join("");
    leftRaw.push({ text: pText, changed: false });
    rightRaw.push({ text: pText, changed: false });
  }

  let i = 0;
  let j = 0;
  const countNonSpace = (tokens: string[]) => tokens.filter((t) => /\S/.test(t)).length;
  let commonNonSpace =
    countNonSpace(a.slice(0, prefix)) + countNonSpace(a.slice(a.length - suffix));
  while (i < m && j < n) {
    if (aMid[i] === bMid[j]) {
      leftRaw.push({ text: aMid[i]!, changed: false });
      rightRaw.push({ text: bMid[j]!, changed: false });
      if (/\S/.test(aMid[i]!)) commonNonSpace++;
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      leftRaw.push({ text: aMid[i]!, changed: true });
      i++;
    } else {
      rightRaw.push({ text: bMid[j]!, changed: true });
      j++;
    }
  }
  while (i < m) {
    leftRaw.push({ text: aMid[i++]!, changed: true });
  }
  while (j < n) {
    rightRaw.push({ text: bMid[j++]!, changed: true });
  }

  if (suffix > 0) {
    const sText = a.slice(a.length - suffix).join("");
    leftRaw.push({ text: sText, changed: false });
    rightRaw.push({ text: sText, changed: false });
  }

  // If the lines share < 25% non-whitespace tokens, skip noisy word highlights
  const maxNonSpace = Math.max(countNonSpace(a), countNonSpace(b));
  if (commonNonSpace === 0 || maxNonSpace === 0 || commonNonSpace / maxNonSpace < 0.25) {
    return null;
  }

  return {
    left: mergeSegments(leftRaw),
    right: mergeSegments(rightRaw),
  };
}
