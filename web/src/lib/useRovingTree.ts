import { useCallback, useRef, useState, type KeyboardEvent } from "react";

export interface TreeNavRow {
  path: string;
  depth: number;
  isDir: boolean;
  expanded?: boolean;
}

export interface UseRovingTreeOptions<T extends TreeNavRow> {
  selectedPath?: string | null;
  onActivate: (row: T) => void;
  onToggleDir: (row: T) => void;
}

/**
 * Accessible roving-tabindex keyboard controller for tree views:
 * - ArrowDown / ArrowUp: move focus between visible rows
 * - ArrowRight: expand closed directory, or descend into first child if already open
 * - ArrowLeft: collapse open directory, or ascend to nearest shallower parent row
 * - Home / End: jump to first / last visible row
 * - Enter / Space: activate file or toggle directory
 */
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
      const idx = rows.findIndex((r) => r.path === row.path);
      if (idx < 0) return;

      const moveTo = (targetIdx: number) => {
        const clamped = Math.max(0, Math.min(rows.length - 1, targetIdx));
        const target = rows[clamped];
        if (!target) return;
        e.preventDefault();
        focusPath(target.path);
      };

      switch (e.key) {
        case "ArrowDown":
          moveTo(idx + 1);
          break;
        case "ArrowUp":
          moveTo(idx - 1);
          break;
        case "ArrowRight":
          if (row.isDir && !row.expanded) {
            e.preventDefault();
            onToggleDir(row);
          } else if (row.isDir) {
            moveTo(idx + 1);
          }
          break;
        case "ArrowLeft":
          if (row.isDir && row.expanded) {
            e.preventDefault();
            onToggleDir(row);
          } else {
            for (let i = idx - 1; i >= 0; i -= 1) {
              if (rows[i]!.depth < row.depth) {
                moveTo(i);
                break;
              }
            }
          }
          break;
        case "Home":
          moveTo(0);
          break;
        case "End":
          moveTo(rows.length - 1);
          break;
        case "Enter":
        case " ":
          e.preventDefault();
          onActivate(row);
          break;
        default:
          break;
      }
    },
    [focusPath, onActivate, onToggleDir, rows],
  );

  return { activePath, focusPath, handleKeyDown, registerRow, setFocusedPath };
}
