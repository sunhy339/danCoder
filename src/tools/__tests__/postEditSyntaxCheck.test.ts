import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { quickSyntaxCheck } from "../postEditSyntaxCheck.js";

describe("postEditSyntaxCheck (TS/TSX in-process, JSONC-safe JSON, zero-pycache Python)", () => {
  it("catches TypeScript/TSX syntax errors in-process and accepts valid TS/TSX", () => {
    expect(quickSyntaxCheck("/tmp/ok.ts", "export const x: number = 42;\n")).toBeNull();
    expect(quickSyntaxCheck("/tmp/ok.tsx", "export const Btn = () => <button>OK</button>;\n")).toBeNull();

    const badTs = quickSyntaxCheck("/tmp/bad.ts", "export function broken(a: number {\n  return a;\n}\n");
    expect(badTs).toContain("TypeScript syntax error");
    expect(badTs).toContain("Line 1");
  });

  it("allows comments in tsconfig.json while catching malformed standard JSON", () => {
    expect(quickSyntaxCheck("/tmp/tsconfig.json", '{\n  // comment\n  "compilerOptions": {}\n}\n')).toBeNull();
    expect(quickSyntaxCheck("/tmp/package.json", '{ "name": "demo", }')).toContain("JSON syntax error");
  });

  it("validates Python syntax via ast.parse without creating __pycache__ artifacts", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-py-syntax-"));
    try {
      const okFile = path.join(dir, "ok.py");
      fs.writeFileSync(okFile, "def add(a, b):\n    return a + b\n", "utf8");
      expect(quickSyntaxCheck(okFile, fs.readFileSync(okFile, "utf8"))).toBeNull();
      expect(fs.existsSync(path.join(dir, "__pycache__"))).toBe(false);

      const badFile = path.join(dir, "bad.py");
      fs.writeFileSync(badFile, "def test_broken(self:\n    pass\n", "utf8");
      const err = quickSyntaxCheck(badFile, fs.readFileSync(badFile, "utf8"));
      expect(err).toContain("Python syntax error");
      expect(fs.existsSync(path.join(dir, "__pycache__"))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
