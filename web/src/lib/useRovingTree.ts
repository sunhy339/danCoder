import { useCallback, useRef, useState, type KeyboardEvent } from "react";

export interface TreeNavRow {
  path: string;
  depth: number;
  isDir: boolean;
  expanded?: boolean;
}

export type RovingTreeAction =
  | { type: "focus"; path: string }
  | { type: "toggle"; path: string }
  | { type: "activate"; path: string }
  | null;

export function resolveRovingTreeKeyAction(
  rows: readonly TreeNavRow[],
  currentPath: string,
  key: string,
): RovingTreeAction {
  const idx = rows.findIndex((r) => r.path === currentPath);
  if (idx < 0) return null;
  const row = rows[idx]!;

  const focusAt = (targetIdx: number): RovingTreeAction => {
    const clamped = Math.max(0, Math.min(rows.length - 1, targetIdx));
    const target = rows[clamped];
    return target ? { type: "focus", path: target.path } : null;
  };

  switch (key) {
    case "ArrowDown":
      return focusAt(idx + 1);
    case "ArrowUp":
      return focusAt(idx - 1);
    case "ArrowRight":
      if (row.isDir && !row.expanded) return { type: "toggle", path: row.path };
      if (row.isDir) return focusAt(idx + 1);
      return null;
    case "ArrowLeft":
      if (row.isDir && row.expanded) return { type: "toggle", path: row.path };
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (rows[i]!.depth < row.depth) return focusAt(i);
      }
      return null;
    case "Home":
      return focusAt(0);
    case "End":
      return focusAt(rows.length - 1);
    case "Enter":
    case " ":
      return { type: "activate", path: row.path };
    default:
      return null;
  }
}

export interface UseRovingTreeOptions<T extends TreeNavRow> {
  selectedPath?: string | null;
  onActivate: (row: T) => void;
  onToggleDir: (row: T) => void;
}

export function useRovingTree<T extends TreeNavRow>(
  rows: readonly T[],
  { selectedPath, onActivate, onToggleDir }: UseRovingTreeOptions<T>,
) {
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const elByPath = useRef(new Map<string, HTMLElement>());

  const activePath = rows.some((r) => r.path === focusedPath)
    ? focusedPath
    : (rows.find((r) => r.path === selectedPath)?.path ?? rows[0]?.path ?? null);

  const registerRow = useCallback(
    (path: string) => (el: HTMLElement | null) => {
      if (el) elByPath.current.set(path, el);
      else elByPath.current.delete(path);
    },
    [],
  );

  const focusPath = useCallback((path: string) => {
    setFocusedPath(path);
    const el = elByPath.current.get(path);
    if (el) {
      el.focus();
      el.scrollIntoView({ block: "nearest" });
    }
  }, []);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>, row: T) => {
      const action = resolveRovingTreeKeyAction(rows, row.path, e.key);
      if (!action) return;
      e.preventDefault();
      if (action.type === "focus") {
        focusPath(action.path);
      } else if (action.type === "toggle") {
        onToggleDir(row);
      } else {
        onActivate(row);
      }
    },
    [focusPath, onActivate, onToggleDir, rows],
  );

  return { activePath, focusPath, handleKeyDown, registerRow, setFocusedPath };
}
