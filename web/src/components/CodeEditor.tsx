import React, { useEffect, useMemo, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { java } from "@codemirror/lang-java";
import { xml } from "@codemirror/lang-xml";
import { sql } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";
import { cpp } from "@codemirror/lang-cpp";
import { oneDark } from "@codemirror/theme-one-dark";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";

const lightHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword], color: "#cf222e", fontWeight: "500" },
  { tag: [t.typeName, t.className, t.namespace], color: "#953800" },
  { tag: [t.meta, t.annotation], color: "#8250df" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: "#8250df" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "#0a3069" },
  { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.variableName)], color: "#0550ae" },
  { tag: [t.propertyName, t.attributeName], color: "#0550ae" },
  { tag: [t.variableName, t.definition(t.variableName)], color: "#24292f" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "#6e7781", fontStyle: "italic" },
  { tag: [t.tagName], color: "#116329" },
  { tag: [t.operator, t.punctuation], color: "#57606a" },
  { tag: [t.heading], color: "#0550ae", fontWeight: "700" },
  { tag: [t.link, t.url], color: "#0969da", textDecoration: "underline" },
]);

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
    case "java":
    case "kt":
    case "kts":
    case "groovy":
      return [java()];
    case "xml":
    case "svg":
    case "pom":
    case "plist":
      return [xml()];
    case "sql":
      return [sql()];
    case "yml":
    case "yaml":
      return [yaml()];
    case "c":
    case "h":
    case "cpp":
    case "cc":
    case "cxx":
    case "hpp":
    case "cs":
    case "go":
    case "rs":
      return [cpp()];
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
    const base = [...getLanguageExtension(filePath), baseEditorTheme, EditorView.lineWrapping];
    if (!isDark) {
      base.push(syntaxHighlighting(lightHighlightStyle));
    }
    return base;
  }, [filePath, isDark]);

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
