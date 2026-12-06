import { describe, expect, it } from "vitest";
import { computeWordDiff } from "./wordDiff";

describe("computeWordDiff", () => {
  it("highlights only changed identifier tokens while preserving equal prefix/suffix", () => {
    const res = computeWordDiff(
      "const timeout = 3000;",
      "const timeout = 12000;",
    );
    expect(res).not.toBeNull();
    expect(res!.left).toEqual([
      { text: "const timeout = ", changed: false },
      { text: "3000", changed: true },
      { text: ";", changed: false },
    ]);
    expect(res!.right).toEqual([
      { text: "const timeout = ", changed: false },
      { text: "12000", changed: true },
      { text: ";", changed: false },
    ]);
  });

  it("returns null for identical lines or completely unrelated lines", () => {
    expect(computeWordDiff("same line", "same line")).toBeNull();
    expect(computeWordDiff("alpha beta gamma", "123 456 789")).toBeNull();
  });

  it("guards against oversized lines without throwing", () => {
    const longA = "a".repeat(600);
    const longB = "a".repeat(599) + "b";
    expect(computeWordDiff(longA, longB)).toBeNull();
  });
});
