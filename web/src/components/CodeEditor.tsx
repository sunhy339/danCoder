import React, { useEffect, useMemo, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";

interface CodeEditorProps {
  value: string;
  filePath: string;
  readOnly?: boolean;
  onChange?: (val: string) => void;
  onSave?: () => void;
}

function getLanguageExtension(filePath: string): Extension[] {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "ts":
      return [javascript({ typescript: true, jsx: false })];
    case "tsx":
      return [javascript({ typescript: true, jsx: true })];
    case "js":
    case "mjs":
    case "cjs":
      return [javascript({ typescript: false, jsx: false })];
    case "jsx":
      return [javascript({ typescript: false, jsx: true })];
    case "json":
    case "jsonc":
      return [json()];
    case "css":
    case "scss":
      return [css()];
    case "html":
    case "htm":
      return [html()];
    case "md":
    case "markdown":
      return [markdown()];
    case "py":
      return [python()];
    default:
      return [];
  }
}

const baseEditorTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "12.5px",
    fontFamily: "var(--font-mono)",
  },
  ".cm-scroller": {
    overflow: "auto",
    lineHeight: "1.6",
    fontFamily: "var(--font-mono)",
  },
  ".cm-gutters": {
    borderRight: "1px solid var(--dc-border)",
    backgroundColor: "var(--dc-surface-2)",
    color: "var(--dc-text-3)",
    fontSize: "11px",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "rgba(37, 99, 235, 0.08)",
  },
  ".cm-activeLine": {
    backgroundColor: "rgba(37, 99, 235, 0.045)",
  },
  "&.cm-focused": {
    outline: "none",
  },
});

export const CodeEditor: React.FC<CodeEditorProps> = ({
  value,
  filePath,
  readOnly = false,
  onChange,
  onSave,
}) => {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== "undefined" ? document.documentElement.classList.contains("dark") : false,
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains("dark"));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  const extensions = useMemo(() => {
    return [...getLanguageExtension(filePath), baseEditorTheme, EditorView.lineWrapping];
  }, [filePath]);

  return (
    <div
      className="h-full w-full overflow-hidden"
      onKeyDown={(e) => {
        if (!readOnly && onSave && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          onSave();
        }
      }}
    >
      <CodeMirror
        value={value}
        height="100%"
        theme={isDark ? oneDark : "light"}
        extensions={extensions}
        editable={!readOnly}
        readOnly={readOnly}
        onChange={(val) => {
          if (!readOnly && onChange) onChange(val);
        }}
        basicSetup={{
          lineNumbers: true,
          highlightActiveLineGutter: !readOnly,
          highlightActiveLine: !readOnly,
          foldGutter: true,
          dropCursor: !readOnly,
          allowMultipleSelections: !readOnly,
          indentOnInput: !readOnly,
          bracketMatching: true,
          closeBrackets: !readOnly,
          autocompletion: !readOnly,
          searchKeymap: true,
          tabSize: 2,
        }}
        className="h-full"
      />
    </div>
  );
};
