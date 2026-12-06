import React, { useMemo, useState } from "react";
import { Search, Table2, X } from "lucide-react";
import { parseDelimitedText } from "../../lib/csvParser";

interface DataTablePreviewProps {
  content: string;
  filePath: string;
}

export const DataTablePreview: React.FC<DataTablePreviewProps> = ({ content, filePath }) => {
  const [query, setQuery] = useState("");
  const delimiter: "," | "\t" = /\.tsv$/i.test(filePath) ? "\t" : ",";

  const parsed = useMemo(() => parseDelimitedText(content, { delimiter, maxRows: 2000 }), [content, delimiter]);

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return parsed.rows;
    return parsed.rows.filter((r) => r.some((cell) => cell.toLowerCase().includes(q)));
  }, [parsed.rows, query]);

  if (parsed.headers.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-[13px] text-[var(--dc-muted)]">
        空表格文件
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-[var(--dc-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3.5 py-2">
        <div className="inline-flex items-center gap-2 text-[12px] text-[var(--dc-text-2)]">
          <Table2 className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
          <span className="tabular-nums">
            {filteredRows.length}
            {query.trim() ? ` / ${parsed.totalRows}` : ""} 行 · {parsed.headers.length} 列
          </span>
          {parsed.truncated && (
            <span className="rounded bg-[var(--dc-wn-soft)] px-1.5 py-0.5 text-[11px] text-[var(--dc-wn-ink)]">
              仅预览前 2000 行
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1">
          <Search className="h-3 w-3 text-[var(--dc-muted)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选单元格..."
            className="w-40 bg-transparent text-[12px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-muted)]"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="text-[var(--dc-muted)] hover:text-[var(--dc-text)] cursor-pointer"
              aria-label="清空筛选"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead className="sticky top-0 z-10 bg-[var(--dc-surface-2)] shadow-[0_1px_0_var(--dc-border)]">
            <tr>
              <th className="w-11 select-none border-r border-[var(--dc-border)] px-2.5 py-2 text-right font-mono text-[11px] font-normal text-[var(--dc-muted)]">
                #
              </th>
              {parsed.headers.map((h, i) => (
                <th
                  key={i}
                  className="max-w-[280px] truncate border-r border-[var(--dc-border)] px-3 py-2 font-medium text-[var(--dc-text)] last:border-r-0"
                  title={h}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--dc-border)]">
            {filteredRows.map((row, rowIdx) => (
              <tr key={rowIdx} className="hover:bg-[var(--dc-hover)] transition-colors">
                <td className="select-none border-r border-[var(--dc-border)] bg-[var(--dc-surface-2)]/60 px-2.5 py-1.5 text-right font-mono text-[11px] text-[var(--dc-muted)] tabular-nums">
                  {rowIdx + 1}
                </td>
                {row.map((cell, colIdx) => (
                  <td
                    key={colIdx}
                    className="max-w-[320px] truncate border-r border-[var(--dc-border)] px-3 py-1.5 font-mono text-[12px] text-[var(--dc-text-2)] last:border-r-0"
                    title={cell}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
