import { useCallback, useRef, useSyncExternalStore } from "react";
import type { ChatStore, ChatStoreSnapshot } from "./chatStore";

export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) {
    return false;
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (
      !Object.prototype.hasOwnProperty.call(b, k) ||
      !Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
    ) {
      return false;
    }
  }
  return true;
}

export function createUseChatStore(store: ChatStore) {
  function useChatStoreHook(): ChatStoreSnapshot;
  function useChatStoreHook<T>(
    selector: (snapshot: ChatStoreSnapshot) => T,
    isEqual?: (a: T, b: T) => boolean,
  ): T;
  function useChatStoreHook<T = ChatStoreSnapshot>(
    selector?: (snapshot: ChatStoreSnapshot) => T,
    isEqual: (a: T, b: T) => boolean = Object.is,
  ): T {
    const selectorRef = useRef(selector);
    const isEqualRef = useRef(isEqual);
    const cacheRef = useRef<{ hasValue: boolean; value: T }>({
      hasValue: false,
      value: undefined as T,
    });

    selectorRef.current = selector;
    isEqualRef.current = isEqual;

    const getSelection = useCallback((): T => {
      const snap = store.getSnapshot();
      const sel = selectorRef.current;
      const next = sel ? sel(snap) : (snap as unknown as T);
      if (cacheRef.current.hasValue && isEqualRef.current(cacheRef.current.value, next)) {
        return cacheRef.current.value;
      }
      cacheRef.current = { hasValue: true, value: next };
      return next;
    }, []);

    return useSyncExternalStore(store.subscribe, getSelection, getSelection);
  }

  return useChatStoreHook;
}
