// Count trailing blank lines too, matching the cards' original split semantics.
export function outputPreview(text: string, limit: number, normalizeCRLF = false) {
  let end = text.length;
  let breaks = 0;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
    if (++breaks === limit) end = normalizeCRLF && text[i - 1] === "\r" ? i - 1 : i;
  }
  return { preview: text.slice(0, end), hiddenCount: Math.max(0, breaks + 1 - limit) };
}
