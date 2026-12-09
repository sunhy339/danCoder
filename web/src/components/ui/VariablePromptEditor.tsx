import React, { useEffect, useMemo, useRef, useState } from "react";
import type { WorkflowVariableItem } from "../../lib/workflowPresets";

interface VariablePromptEditorProps {
  value: string;
  onChange: (nextValue: string) => void;
  variables: WorkflowVariableItem[];
  placeholder?: string;
  minRows?: number;
}

const TOKEN_RE = /(\{\{\s*[a-zA-Z0-9_.-]+\s*\}\})/g;

function normalizeToken(raw: string): string {
  const inner = raw.replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "");
  return `{{${inner}}}`;
}

function getPillStyle(token: string): { bg: string; text: string; border: string } {
  if (token === "{{goal}}") {
    return { bg: "#eff6ff", text: "#1d4ed8", border: "#bfdbfe" };
  }
  if (token === "{{prev_output}}") {
    return { bg: "#f5f3ff", text: "#6d28d9", border: "#ddd6fe" };
  }
  if (token.startsWith("{{input.")) {
    return { bg: "#ecfdf5", text: "#047857", border: "#a7f3d0" };
  }
  if (token.startsWith("{{loop.") || token.startsWith("{{iter.")) {
    return { bg: "#fdf2f8", text: "#be185d", border: "#fbcfe8" };
  }
  return { bg: "#eef2ff", text: "#4338ca", border: "#c7d2fe" };
}

function getFriendlyLabel(token: string, varMap: Map<string, WorkflowVariableItem>): string {
  const found = varMap.get(token);
  if (found) {
    if (token === "{{goal}}") return "任务目标";
    if (token === "{{prev_output}}") return "上游输出";
    if (token === "{{loop.iteration}}") return "当前轮次";
    if (token === "{{loop.last_error}}") return "上轮验证报错";
    if (token === "{{iter.item}}") return "当前条目";
    if (token === "{{iter.index}}") return "条目序号";
    if (token.startsWith("{{input.")) return `表单 · ${found.desc || found.label}`;
    return `${found.label} · 输出`;
  }
  const inner = token.replace(/^\{\{|\}\}$/g, "");
  if (inner === "goal") return "任务目标";
  if (inner === "prev_output") return "上游输出";
  if (inner.startsWith("input.")) return `表单 · ${inner.slice(6)}`;
  if (inner.startsWith("node.") && inner.endsWith(".output")) return `节点 ${inner.slice(5, -7)} · 输出`;
  return inner;
}

function serializeEditorDom(root: HTMLElement): string {
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? "";
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const token = el.dataset.varToken;
    if (token) {
      out += token;
      return;
    }
    if (el.tagName === "BR") {
      out += "\n";
      return;
    }
    const isBlock = el.tagName === "DIV" || el.tagName === "P";
    if (isBlock && out.length > 0 && !out.endsWith("\n")) {
      out += "\n";
    }
    // Avoid doubling newline for empty block placeholder `<div><br></div>`
    if (isBlock && el.childNodes.length === 1 && el.firstChild?.nodeName === "BR") {
      if (!out.endsWith("\n")) out += "\n";
      return;
    }
    for (const child of Array.from(el.childNodes)) {
      walk(child);
    }
  };
  for (const child of Array.from(root.childNodes)) {
    walk(child);
  }
  return out;
}

/**
 * Dify / Coze-style rich variable prompt editor:
 * Renders raw `{{goal}}` / `{{input.scope}}` / `{{node.design.output}}` tokens as
 * readable Chinese colored pills, supports inserting at the exact cursor position
 * via `/` or picker button, zero red spellcheck squiggles, and optional raw-text toggle.
 */
export const VariablePromptEditor: React.FC<VariablePromptEditorProps> = ({
  value,
  onChange,
  variables,
  placeholder = "输入任务指令，按 `/` 插入上游中文变量...",
  minRows = 5,
}) => {
  const [rawMode, setRawMode] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const composingRef = useRef(false);
  const lastRenderedValueRef = useRef<string | null>(null);

  const varMap = useMemo(() => {
    const m = new Map<string, WorkflowVariableItem>();
    for (const v of variables) m.set(normalizeToken(v.token), v);
    return m;
  }, [variables]);

  const createPillElement = (rawToken: string): HTMLSpanElement => {
    const token = normalizeToken(rawToken);
    const style = getPillStyle(token);
    const label = getFriendlyLabel(token, varMap);

    const span = document.createElement("span");
    span.dataset.varToken = token;
    span.contentEditable = "false";
    span.title = `变量 ${token}（点击 × 删除）`;
    span.style.cssText = [
      "display:inline-flex",
      "align-items:center",
      "gap:4px",
      "margin:0 2px",
      "padding:1px 7px",
      "border-radius:6px",
      `background:${style.bg}`,
      `color:${style.text}`,
      `border:1px solid ${style.border}`,
      "font-size:11px",
      "font-weight:600",
      "line-height:1.45",
      "vertical-align:baseline",
      "user-select:none",
    ].join(";");

    const textEl = document.createElement("span");
    textEl.textContent = label;
    span.appendChild(textEl);

    const delBtn = document.createElement("span");
    delBtn.textContent = "×";
    delBtn.style.cssText = "cursor:pointer;opacity:0.65;font-size:12px;line-height:1;padding-left:1px;";
    delBtn.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      span.remove();
      if (editorRef.current) {
        const next = serializeEditorDom(editorRef.current);
        lastRenderedValueRef.current = next;
        onChange(next);
      }
    });
    span.appendChild(delBtn);

    return span;
  };

  // Render value -> DOM pills whenever external value changes (e.g. preset applied or node switched)
  useEffect(() => {
    if (rawMode || composingRef.current) return;
    const el = editorRef.current;
    if (!el) return;
    if (lastRenderedValueRef.current === value && el.childNodes.length > 0) return;

    el.innerHTML = "";
    const parts = (value || "").split(TOKEN_RE);
    for (const part of parts) {
      if (!part) continue;
      if (part.startsWith("{{") && part.endsWith("}}")) {
        el.appendChild(createPillElement(part));
      } else {
        const lines = part.split("\n");
        lines.forEach((line, i) => {
          if (i > 0) el.appendChild(document.createElement("br"));
          if (line) el.appendChild(document.createTextNode(line));
        });
      }
    }
    lastRenderedValueRef.current = value;
  }, [value, rawMode, varMap]);

  const saveSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editorRef.current) return;
    const range = sel.getRangeAt(0);
    if (editorRef.current.contains(range.commonAncestorContainer)) {
      savedRangeRef.current = range.cloneRange();
    }
  };

  const syncFromDom = () => {
    if (composingRef.current || !editorRef.current) return;
    const next = serializeEditorDom(editorRef.current);
    lastRenderedValueRef.current = next;
    onChange(next);
  };

  const insertTokenAtCursor = (token: string) => {
    setPickerOpen(false);
    const normalized = normalizeToken(token);

    if (rawMode && textareaRef.current) {
      const ta = textareaRef.current;
      const start = ta.selectionStart ?? value.length;
      const end = ta.selectionEnd ?? value.length;
      const before = value.slice(0, start).endsWith("/") ? value.slice(0, start - 1) : value.slice(0, start);
      const next = `${before}${normalized}${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        ta.focus();
        const pos = before.length + normalized.length;
        ta.setSelectionRange(pos, pos);
      });
      return;
    }

    const el = editorRef.current;
    if (!el) return;
    el.focus();

    const sel = window.getSelection();
    let range = savedRangeRef.current;
    if (!range || !el.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }

    // If user typed "/" right before cursor to summon the picker, remove that trailing "/"
    if (
      range.collapsed &&
      range.startContainer.nodeType === Node.TEXT_NODE &&
      range.startOffset > 0 &&
      (range.startContainer.textContent ?? "")[range.startOffset - 1] === "/"
    ) {
      range.setStart(range.startContainer, range.startOffset - 1);
      range.deleteContents();
    }

    const pill = createPillElement(normalized);
    const spacer = document.createTextNode(" ");
    range.deleteContents();
    range.insertNode(spacer);
    range.insertNode(pill);

    const after = document.createRange();
    after.setStartAfter(spacer);
    after.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(after);
    savedRangeRef.current = after.cloneRange();

    syncFromDom();
  };

  return (
    <div className="relative space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label className="text-[11px] font-medium text-zinc-500">
          任务指令（输入 <code className="rounded bg-zinc-100 px-1 text-zinc-700">/</code> 插入变量）
        </label>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              saveSelection();
              setPickerOpen((v) => !v);
            }}
            className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
          >
            + 插入变量
          </button>
          <button
            type="button"
            onClick={() => {
              lastRenderedValueRef.current = null;
              setRawMode((v) => !v);
            }}
            title="在中文胶囊视图与原始模板语法间切换"
            className="rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] text-zinc-500 hover:bg-zinc-50 cursor-pointer"
          >
            {rawMode ? "胶囊视图" : "源码"}
          </button>
        </div>
      </div>

      {/* Friendly Chinese Variable Picker Popover */}
      {pickerOpen && (
        <div className="z-30 max-h-52 overflow-y-auto rounded-xl border border-indigo-200 bg-white p-1.5 shadow-xl">
          <div className="px-2 py-1 text-[10px] font-medium text-zinc-400">点击插入到光标位置</div>
          {variables.map((v) => {
            const norm = normalizeToken(v.token);
            const friendly = getFriendlyLabel(norm, varMap);
            const st = getPillStyle(norm);
            return (
              <button
                key={v.token}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertTokenAtCursor(v.token);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-zinc-50 cursor-pointer"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    style={{ background: st.bg, color: st.text, borderColor: st.border }}
                    className="shrink-0 rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold"
                  >
                    {friendly}
                  </span>
                  <span className="truncate text-[10.5px] text-zinc-400">{v.desc}</span>
                </div>
                <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-[9.5px] text-zinc-500">
                  {v.group}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {rawMode ? (
        <textarea
          ref={textareaRef}
          rows={minRows}
          spellCheck={false}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            if (e.target.value.endsWith("/")) setPickerOpen(true);
          }}
          placeholder={placeholder}
          className="w-full rounded-xl border border-zinc-200 bg-zinc-50/40 p-2.5 font-mono text-[11.5px] leading-relaxed text-zinc-800 outline-none focus:border-indigo-400 focus:bg-white"
        />
      ) : (
        <div className="relative">
          {!value && (
            <div className="pointer-events-none absolute left-3 top-2.5 text-[12px] text-zinc-400">
              {placeholder}
            </div>
          )}
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            spellCheck={false}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              syncFromDom();
            }}
            onPaste={(e) => {
              e.preventDefault();
              const plain = e.clipboardData.getData("text/plain");
              if (!plain) return;
              const sel = window.getSelection();
              if (sel && sel.rangeCount > 0) {
                const range = sel.getRangeAt(0);
                range.deleteContents();
                const textNode = document.createTextNode(plain);
                range.insertNode(textNode);
                range.setStartAfter(textNode);
                range.collapse(true);
                sel.removeAllRanges();
                sel.addRange(range);
              }
              saveSelection();
              syncFromDom();
            }}
            onInput={() => {
              saveSelection();
              syncFromDom();
            }}
            onKeyUp={(e) => {
              saveSelection();
              if (e.key === "Escape") {
                setPickerOpen(false);
                return;
              }
              if (e.key === "/" && !composingRef.current) {
                // Only open variable picker when `/` is at start of line or after whitespace (avoid triggering on `src/auth/login.ts`)
                const sel = window.getSelection();
                const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
                let prevChar = "";
                if (range && range.startContainer.nodeType === Node.TEXT_NODE) {
                  const text = range.startContainer.textContent ?? "";
                  const idx = range.startOffset - 2;
                  prevChar = idx >= 0 ? text[idx] : "";
                }
                if (!prevChar || /\s/.test(prevChar)) {
                  setPickerOpen(true);
                }
              }
            }}
            onMouseUp={saveSelection}
            onBlur={saveSelection}
            style={{ minHeight: `${minRows * 24}px` }}
            className="w-full whitespace-pre-wrap break-words rounded-xl border border-zinc-200 bg-white p-2.5 text-[12.5px] leading-6 text-zinc-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10"
          />
        </div>
      )}
    </div>
  );
};
