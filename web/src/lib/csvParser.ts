export interface ParsedTable {
  headers: string[];
  rows: string[][];
  delimiter: "," | "\t";
  truncated: boolean;
  totalRows: number;
}

/**
 * Lightweight RFC 4180 compliant CSV / TSV parser for workbench preview.
 * Handles quoted fields, escaped quotes (""), and embedded newlines safely.
 */
export function parseDelimitedText(
  input: string,
  options?: { delimiter?: "," | "\t"; maxRows?: number },
): ParsedTable {
  const delimiter: "," | "\t" = options?.delimiter ?? ",";
  const maxRows = options?.maxRows ?? 2000;
  const text = input.replace(/^\uFEFF/, "");

  const allRows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") {
        allRows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") {
      allRows.push(row);
    }
  }

  if (allRows.length === 0) {
    return { headers: [], rows: [], delimiter, truncated: false, totalRows: 0 };
  }

  const headers = allRows[0];
  const bodyAll = allRows.slice(1);
  const colCount = Math.max(
    headers.length,
    ...bodyAll.slice(0, maxRows).map((r) => r.length),
  );

  const normalizedHeaders = Array.from({ length: colCount }, (_, idx) => headers[idx] ?? `Col ${idx + 1}`);
  const truncated = bodyAll.length > maxRows;
  const rows = bodyAll.slice(0, maxRows).map((r) =>
    Array.from({ length: colCount }, (_, idx) => r[idx] ?? ""),
  );

  return {
    headers: normalizedHeaders,
    rows,
    delimiter,
    truncated,
    totalRows: bodyAll.length,
  };
}
