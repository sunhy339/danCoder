import React, { useState } from "react";

// Delay mounting the formatter, not the text. A short but dense diff can also
// exceed DiffView's default preview even when well below the character limit.
export function DeferredOutput({ text, diff, children }: {
  text: string;
  diff?: boolean;
  children: React.ReactNode;
}) {
  const [formatted, setFormatted] = useState(false);
  if (text.length < 16_384 && !(diff && text.split("\n", 221).length > 220)) return <>{children}</>;
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex gap-3 text-xs text-[var(--dc-text-2)]">
        <button type="button" aria-pressed={formatted} onClick={() => setFormatted(!formatted)}>
          {formatted ? "查看原文" : "显示格式化内容"}
        </button>
        <button type="button" onClick={() => navigator.clipboard?.writeText(text)}>复制原文</button>
      </div>
      {formatted ? children : (
        <pre className="whitespace-pre-wrap break-words text-[13px] leading-relaxed">{text}</pre>
      )}
    </div>
  );
}
