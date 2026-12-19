import React, { useEffect, useImperativeHandle, useRef, useState } from "react";

export type ComposerChipKind = "skill" | "mcp" | "file" | "folder" | "command";

export interface ComposerInputHandle {
  focus: (moveToEnd?: boolean) => void;
  focusAfterLeadingSlash: () => void;
  insertAtChip: (token: string, label: string, kind: ComposerChipKind) => void;
  insertLeadingSlashChip: (token: string, label: string, kind: ComposerChipKind) => void;
  getTextBeforeCaret: () => string;
  isOnFirstLine: () => boolean;
  isOnLastLine: () => boolean;
}

interface ComposerInputProps {
  value: string;
  onChange: (next: string, textBeforeCaret?: string) => void;
  onCaretChange?: (textBeforeCaret: string) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onPasteImages?: (files: File[]) => void;
  onClickFileChip?: (relPath: string) => void;
  placeholder?: string;
  className?: string;
  knownSkillNames?: Set<string>;
  knownMcpNames?: Set<string>;
  knownCommandNames?: Set<string>;
}

const ICON_SVG: Record<ComposerChipKind, string> = {
  // Lucide Box icon (matches cube skill badge aesthetic)
  skill:
    '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;color:#64748B"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  // Lucide Globe icon
  mcp:
    '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;color:#64748B"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>',
  // Lucide FileCode2 icon
  file:
    '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;color:#64748B"><path d="M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="m5 12-3 3 3 3"/><path d="m9 18 3-3-3-3"/></svg>',
  // Lucide Folder icon
  folder:
    '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;color:#64748B"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  // Lucide Terminal/Command icon
  command:
    '<svg xmlns="http://www.w3.org/2000/svg" width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;color:#64748B"><polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/></svg>',
};

const CHIP_CLASS: Record<ComposerChipKind, string> = {
  skill:
    "dc-inline-chip inline-flex items-center gap-1 align-baseline rounded-[5px] bg-[var(--dc-brand-soft)] px-1.5 py-[1px] mx-[1px] text-[13px] font-medium leading-[1.35] text-[var(--dc-brand-ink)] select-none",
  mcp:
    "dc-inline-chip inline-flex items-center gap-1 align-baseline rounded-[5px] bg-[var(--dc-brand-soft)] px-1.5 py-[1px] mx-[1px] text-[13px] font-medium leading-[1.35] text-[var(--dc-brand-ink)] select-none",
  file:
    "dc-inline-chip inline-flex items-center gap-1 align-baseline rounded-[5px] bg-[var(--dc-surface-2)] px-1.5 py-[1px] mx-[1px] text-[13px] font-medium leading-[1.35] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] select-none cursor-pointer",
  folder:
    "dc-inline-chip inline-flex items-center gap-1 align-baseline rounded-[5px] bg-[var(--dc-surface-2)] px-1.5 py-[1px] mx-[1px] text-[13px] font-medium leading-[1.35] text-[var(--dc-text-2)] select-none",
  command:
    "dc-inline-chip inline-flex items-center gap-1 align-baseline rounded-[5px] bg-[var(--dc-surface-2)] px-1.5 py-[1px] mx-[1px] text-[13px] font-medium leading-[1.35] text-[var(--dc-text)] select-none",
};

function createChipElement(token: string, label: string, kind: ComposerChipKind): HTMLSpanElement {
  const span = document.createElement("span");
  span.contentEditable = "false";
  span.dataset.token = token;
  span.dataset.kind = kind;
  if (kind === "file") {
    span.dataset.filePath = token.startsWith("@") ? token.slice(1) : token;
    span.title = `点击预览 ${span.dataset.filePath}`;
  }
  span.className = CHIP_CLASS[kind];

  const iconWrap = document.createElement("span");
  iconWrap.className = "inline-flex items-center";
  iconWrap.innerHTML = ICON_SVG[kind];

  const textSpan = document.createElement("span");
  textSpan.textContent = label;

  span.appendChild(iconWrap);
  span.appendChild(textSpan);
  return span;
}

function serializeNodes(parent: Node): string {
  let out = "";
  const children = parent.childNodes;
  for (let i = 0; i < children.length; i++) {
    const node = children[i];
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.textContent ?? "").replace(/\u00A0/g, " ");
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (el.dataset.token) {
        out += el.dataset.token;
      } else if (el.tagName === "BR") {
        // Ignore single trailing BR inserted by browser in empty/line-end contentEditable
        if (!(i === children.length - 1 && out.endsWith("\n"))) {
          out += "\n";
        }
      } else if (el.tagName === "DIV" || el.tagName === "P") {
        if (i > 0 && !out.endsWith("\n")) {
          out += "\n";
        }
        out += serializeNodes(el);
      } else {
        out += serializeNodes(el);
      }
    }
  }
  // Browser leaves a lone "\n" when deleting everything in contentEditable
  if (out === "\n" && parent.childNodes.length === 1 && (parent.firstChild as HTMLElement)?.tagName === "BR") {
    return "";
  }
  return out;
}

const INLINE_TOKEN_RE =
  /(?:^|(?<=\s))(@skill:[a-zA-Z0-9._-]+|@mcp:[a-zA-Z0-9._-]+|@[a-zA-Z0-9._\-\/\\]+(?:\.[a-zA-Z0-9]+|\/))(?=$|\s|[，。！？,;:)])/g;

function renderValueIntoEditor(
  el: HTMLElement,
  value: string,
  knownSkillNames?: Set<string>,
  knownMcpNames?: Set<string>,
  knownCommandNames?: Set<string>,
): void {
  el.innerHTML = "";
  if (!value) return;

  const appendTextWithBreaks = (text: string) => {
    const lines = text.split("\n");
    lines.forEach((line, idx) => {
      if (idx > 0) el.appendChild(document.createElement("br"));
      if (line) el.appendChild(document.createTextNode(line));
    });
  };

  let cursor = 0;

  // Check leading /skill, /mcp:server, or /command token when followed by space (i.e. already committed)
  const leadingSlash = /^\/(mcp:[a-zA-Z0-9._-]+|[a-zA-Z0-9._-]+)(?=\s)/.exec(value);
  if (leadingSlash) {
    const full = leadingSlash[0];
    const body = leadingSlash[1];
    if (body.startsWith("mcp:")) {
      const name = body.slice(4);
      el.appendChild(createChipElement(full, `/mcp:${name}`, "mcp"));
      cursor = full.length;
    } else if (knownSkillNames?.has(body)) {
      el.appendChild(createChipElement(full, `/${body}`, "skill"));
      cursor = full.length;
    } else if (knownCommandNames?.has(full)) {
      el.appendChild(createChipElement(full, full, "command"));
      cursor = full.length;
    }
  }

  const rest = value.slice(cursor);
  const re = new RegExp(INLINE_TOKEN_RE.source, "g");
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest)) !== null) {
    const token = m[1];
    const start = m.index + (m[0].length - token.length);
    if (start > lastIdx) {
      appendTextWithBreaks(rest.slice(lastIdx, start));
    }
    if (token.startsWith("@skill:")) {
      const name = token.slice(7);
      el.appendChild(createChipElement(token, `@${name}`, "skill"));
    } else if (token.startsWith("@mcp:")) {
      const name = token.slice(5);
      el.appendChild(createChipElement(token, `@${name}`, "mcp"));
    } else {
      const path = token.slice(1);
      const isDir = path.endsWith("/") || path.endsWith("\\");
      if (!isDir && knownMcpNames?.has(path)) {
        el.appendChild(createChipElement(`@mcp:${path}`, `@${path}`, "mcp"));
      } else {
        el.appendChild(createChipElement(token, token, isDir ? "folder" : "file"));
      }
    }
    lastIdx = start + token.length;
  }
  if (lastIdx < rest.length) {
    appendTextWithBreaks(rest.slice(lastIdx));
  }
}

function placeCaretAtEnd(el: HTMLElement): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

function placeCaretAfterNode(node: Node): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  if (node.nodeType === Node.TEXT_NODE) {
    const len = node.textContent?.length ?? 0;
    range.setStart(node, len);
    range.collapse(true);
  } else {
    range.setStartAfter(node);
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

function getSerializedBeforeCaret(el: HTMLElement): string {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return serializeNodes(el);
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return serializeNodes(el);
  const preRange = document.createRange();
  preRange.selectNodeContents(el);
  preRange.setEnd(range.startContainer, range.startOffset);
  const frag = preRange.cloneContents();
  return serializeNodes(frag);
}

export const ComposerInput = React.forwardRef<ComposerInputHandle, ComposerInputProps>(
  function ComposerInput(
    {
      value,
      onChange,
      onCaretChange,
      onKeyDown,
      onPasteImages,
      onClickFileChip,
      placeholder,
      className,
      knownSkillNames,
      knownMcpNames,
      knownCommandNames,
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement>(null);
    const lastSerializedRef = useRef<string>(value);
    const isComposingRef = useRef<boolean>(false);
    const [isComposing, setIsComposing] = useState<boolean>(false);

    // Sync external value changes (send clear, edit message, history nav, prefill, polish)
    useEffect(() => {
      const el = editorRef.current;
      if (!el) return;
      if (value === lastSerializedRef.current) return;
      lastSerializedRef.current = value;
      renderValueIntoEditor(el, value, knownSkillNames, knownMcpNames, knownCommandNames);
    }, [value, knownSkillNames, knownMcpNames, knownCommandNames]);

    // Initial mount sync
    useEffect(() => {
      const el = editorRef.current;
      if (!el) return;
      if (value) {
        renderValueIntoEditor(el, value, knownSkillNames, knownMcpNames, knownCommandNames);
        lastSerializedRef.current = value;
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const emitChange = () => {
      const el = editorRef.current;
      if (!el) return;
      const next = serializeNodes(el);
      lastSerializedRef.current = next;
      const before = getSerializedBeforeCaret(el);
      onChange(next, before);
    };

    useImperativeHandle(ref, () => ({
      focus(moveToEnd = false) {
        const el = editorRef.current;
        if (!el) return;
        el.focus();
        if (moveToEnd) {
          placeCaretAtEnd(el);
        }
      },

      focusAfterLeadingSlash() {
        const el = editorRef.current;
        if (!el) return;
        el.focus();
        const first = el.firstChild;
        if (first && first.nodeType === Node.TEXT_NODE && (first.textContent ?? "").startsWith("/")) {
          const sel = window.getSelection();
          if (sel) {
            const range = document.createRange();
            range.setStart(first, 1);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            return;
          }
        }
        placeCaretAtEnd(el);
      },

      getTextBeforeCaret() {
        const el = editorRef.current;
        if (!el) return "";
        return getSerializedBeforeCaret(el);
      },

      isOnFirstLine() {
        const el = editorRef.current;
        if (!el) return true;
        return !getSerializedBeforeCaret(el).includes("\n");
      },

      isOnLastLine() {
        const el = editorRef.current;
        if (!el) return true;
        const full = serializeNodes(el);
        const before = getSerializedBeforeCaret(el);
        return !full.slice(before.length).includes("\n");
      },

      insertAtChip(token: string, label: string, kind: ComposerChipKind) {
        const el = editorRef.current;
        if (!el) return;
        el.focus();

        const sel = window.getSelection();
        let replaced = false;

        if (sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)) {
          const range = sel.getRangeAt(0);
          const container = range.startContainer;
          if (container.nodeType === Node.TEXT_NODE) {
            const text = container.textContent ?? "";
            const upToCaret = text.slice(0, range.startOffset);
            const match = /(?:^|\s)(@[^\s]*)$/.exec(upToCaret);
            if (match) {
              const atStr = match[1];
              const atStart = range.startOffset - atStr.length;
              const delRange = document.createRange();
              delRange.setStart(container, atStart);
              delRange.setEnd(container, range.startOffset);
              delRange.deleteContents();

              const chip = createChipElement(token, label, kind);
              const space = document.createTextNode(" ");
              delRange.insertNode(space);
              delRange.insertNode(chip);
              placeCaretAfterNode(space);
              replaced = true;
            }
          }
        }

        if (!replaced) {
          // Fallback: replace trailing @query in serialized string and re-render
          const current = serializeNodes(el);
          const next = /(?:^|\s)@[^\s]*$/.test(current)
            ? current.replace(/@[^\s]*$/, `${token} `)
            : current
              ? `${current} ${token} `
              : `${token} `;
          renderValueIntoEditor(el, next, knownSkillNames, knownMcpNames, knownCommandNames);
          placeCaretAtEnd(el);
        }

        emitChange();
      },

      insertLeadingSlashChip(token: string, label: string, kind: ComposerChipKind) {
        const el = editorRef.current;
        if (!el) return;
        el.focus();

        const current = serializeNodes(el);
        const trimmed = current.trimStart();
        const rest = trimmed.startsWith("/") ? trimmed.replace(/^\/[^\s]*/, "").trimStart() : trimmed;

        el.innerHTML = "";
        const chip = createChipElement(token, label, kind);
        el.appendChild(chip);
        const space = document.createTextNode(" ");
        el.appendChild(space);
        if (rest) {
          const restFrag = document.createElement("div");
          renderValueIntoEditor(restFrag, rest, knownSkillNames, knownMcpNames, knownCommandNames);
          while (restFrag.firstChild) {
            el.appendChild(restFrag.firstChild);
          }
        }
        placeCaretAfterNode(space);
        emitChange();
      },
    }));

    const isEmpty = value.length === 0 && !isComposing;

    return (
      <div className="relative w-full">
        {isEmpty && placeholder && (
          <div className="pointer-events-none absolute inset-0 select-none truncate text-[14px] leading-relaxed text-zinc-400">
            {placeholder}
          </div>
        )}
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          spellCheck={false}
          onCompositionStart={() => {
            isComposingRef.current = true;
            setIsComposing(true);
          }}
          onCompositionEnd={() => {
            isComposingRef.current = false;
            setIsComposing(false);
            emitChange();
          }}
          onInput={() => {
            if (isComposingRef.current) return;
            emitChange();
          }}
          onKeyUp={() => {
            if (isComposingRef.current) return;
            const el = editorRef.current;
            if (el && onCaretChange) {
              onCaretChange(getSerializedBeforeCaret(el));
            }
          }}
          onClick={(e) => {
            const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-file-path]");
            if (target?.dataset.filePath && onClickFileChip) {
              e.preventDefault();
              onClickFileChip(target.dataset.filePath);
              return;
            }
            const el = editorRef.current;
            if (el && onCaretChange) {
              onCaretChange(getSerializedBeforeCaret(el));
            }
          }}
          onKeyDown={(e) => {
            const isComposing = e.nativeEvent.isComposing || e.keyCode === 229;
            // Insert plain newline on Shift+Enter consistently
            if (e.key === "Enter" && e.shiftKey && !isComposing) {
              e.preventDefault();
              document.execCommand("insertLineBreak");
              emitChange();
              return;
            }
            // Atomic Backspace / Delete for adjacent contentEditable="false" chips
            if (!isComposing && (e.key === "Backspace" || e.key === "Delete")) {
              const el = editorRef.current;
              const sel = window.getSelection();
              if (el && sel && sel.rangeCount > 0) {
                const range = sel.getRangeAt(0);
                if (range.collapsed && el.contains(range.startContainer)) {
                  const node = range.startContainer;
                  const offset = range.startOffset;
                  let targetChip: HTMLElement | null = null;
                  if (e.key === "Backspace") {
                    if (node.nodeType === Node.TEXT_NODE && offset === 0) {
                      const prev = node.previousSibling;
                      if (prev instanceof HTMLElement && prev.dataset.token) targetChip = prev;
                    } else if (node.nodeType === Node.ELEMENT_NODE && offset > 0) {
                      const prev = node.childNodes[offset - 1];
                      if (prev instanceof HTMLElement && prev.dataset.token) targetChip = prev;
                    }
                  } else {
                    if (node.nodeType === Node.TEXT_NODE && offset === (node.textContent?.length ?? 0)) {
                      const next = node.nextSibling;
                      if (next instanceof HTMLElement && next.dataset.token) targetChip = next;
                    } else if (node.nodeType === Node.ELEMENT_NODE && offset < node.childNodes.length) {
                      const next = node.childNodes[offset];
                      if (next instanceof HTMLElement && next.dataset.token) targetChip = next;
                    }
                  }
                  if (targetChip) {
                    e.preventDefault();
                    targetChip.remove();
                    emitChange();
                    return;
                  }
                }
              }
            }
            onKeyDown?.(e);
          }}
          onPaste={(e) => {
            const items = e.clipboardData?.items;
            const imageFiles: File[] = [];
            if (items) {
              for (const item of Array.from(items)) {
                if (item.type.startsWith("image/")) {
                  const f = item.getAsFile();
                  if (f) imageFiles.push(f);
                }
              }
            }
            if (imageFiles.length > 0) {
              e.preventDefault();
              onPasteImages?.(imageFiles);
              return;
            }
            // Strip rich HTML and paste plain text cleanly
            e.preventDefault();
            const text = e.clipboardData?.getData("text/plain") ?? "";
            if (text) {
              document.execCommand("insertText", false, text);
              emitChange();
            }
          }}
          className={
            className ??
            "min-h-[44px] max-h-[200px] w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent text-[14px] leading-relaxed text-zinc-900 outline-none"
          }
        />
      </div>
    );
  },
);
