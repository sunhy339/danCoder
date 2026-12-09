import { describe, expect, it } from "vitest";
import { isImeComposing, isPlainEnter } from "./keyboard";

function fakeKeyEvent(overrides: Partial<{
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  keyCode: number;
}>) {
  return {
    key: overrides.key ?? "Enter",
    shiftKey: overrides.shiftKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    metaKey: overrides.metaKey ?? false,
    altKey: overrides.altKey ?? false,
    nativeEvent: {
      isComposing: overrides.isComposing ?? false,
      keyCode: overrides.keyCode ?? 13,
    },
  } as any;
}

describe("keyboard IME & Enter utilities", () => {
  it("detects IME composition via isComposing or keyCode 229", () => {
    expect(isImeComposing(fakeKeyEvent({ isComposing: true }))).toBe(true);
    expect(isImeComposing(fakeKeyEvent({ keyCode: 229 }))).toBe(true);
    expect(isImeComposing(fakeKeyEvent({}))).toBe(false);
  });

  it("returns true for plain Enter only when unmodified and outside IME composition", () => {
    expect(isPlainEnter(fakeKeyEvent({}))).toBe(true);
    expect(isPlainEnter(fakeKeyEvent({ shiftKey: true }))).toBe(false);
    expect(isPlainEnter(fakeKeyEvent({ ctrlKey: true }))).toBe(false);
    expect(isPlainEnter(fakeKeyEvent({ isComposing: true }))).toBe(false);
    expect(isPlainEnter(fakeKeyEvent({ keyCode: 229 }))).toBe(false);
    expect(isPlainEnter(fakeKeyEvent({ key: "Escape" }))).toBe(false);
  });
});
