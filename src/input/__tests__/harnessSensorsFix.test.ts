import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildPreflightContext, runAutoVerificationSensor } from "../harnessSensors.js";
import { FileStateTracker } from "../../tools/fileStateTracker.js";
import { LocalGuardedSandbox } from "../../tools/sandbox.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("HarnessSensors eval-driven friction fixes", () => {
  it("registers preflight-preloaded files into FileStateTracker so immediate edit_file is allowed", () => {
    const dir = makeTempDir("dc-preflight-sync-");
    const filePath = path.join(dir, "math.js");
    fs.writeFileSync(filePath, "export const add = (a, b) => a - b;\n", "utf8");

    const tracker = new FileStateTracker();
    // Before preflight, read-before-edit guard blocks editing
    expect(tracker.assertSafeToMutate(filePath, "math.js", "edit").ok).toBe(false);

    const block = buildPreflightContext(dir, "Fix the bug in math.js using edit_file.", [], tracker);
    expect(block).toContain("<preflight-files");
    expect(block).toContain("Do NOT call read_file");
    expect(block).toContain("math.js");

    // After preflight, FileStateTracker knows the exact mtime/hash so edit_file passes immediately
    expect(tracker.assertSafeToMutate(filePath, "math.js", "edit").ok).toBe(true);
  });

  it("verifies modified .json files deterministically in runAutoVerificationSensor (0 extra LLM turns)", async () => {
    const dir = makeTempDir("dc-json-sensor-");
    const sandbox = new LocalGuardedSandbox();

    fs.writeFileSync(path.join(dir, "app.json"), '{"name":"demo","port":3000}\n', "utf8");
    const okRes = await runAutoVerificationSensor(
      { workspaceRoot: dir, permissionMode: "bypass", sandbox },
      ["app.json"],
    );
    expect(okRes.ran).toBe(true);
    expect(okRes.passed).toBe(true);
    expect(okRes.command).toContain("json-parse");

    fs.writeFileSync(path.join(dir, "broken.json"), '{"name": bad}\n', "utf8");
    const badRes = await runAutoVerificationSensor(
      { workspaceRoot: dir, permissionMode: "bypass", sandbox },
      ["broken.json"],
    );
    expect(badRes.ran).toBe(true);
    expect(badRes.passed).toBe(false);
    expect(badRes.output).toContain("Invalid JSON");
  });

  it("auto-runs lightweight package.json node --test script in runAutoVerificationSensor and skips watch scripts", async () => {
    const dir = makeTempDir("dc-node-test-sensor-");
    const sandbox = new LocalGuardedSandbox();

    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "test"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "demo", scripts: { test: "node --test test/e2e.test.mjs" } }),
      "utf8",
    );
    fs.writeFileSync(path.join(dir, "src", "calc.mjs"), "export const add = (a, b) => a + b;\n", "utf8");
    fs.writeFileSync(
      path.join(dir, "test", "e2e.test.mjs"),
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/calc.mjs";\ntest("adds", () => assert.equal(add(2, 3), 5));\n',
      "utf8",
    );

    const passRes = await runAutoVerificationSensor(
      { workspaceRoot: dir, permissionMode: "bypass", sandbox },
      ["src/calc.mjs"],
    );
    expect(passRes.ran).toBe(true);
    expect(passRes.passed).toBe(true);
    expect(passRes.command).toBe("npm test");

    // Watch script must be skipped so the sensor never hangs
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "demo", scripts: { test: "vitest --watch" } }),
      "utf8",
    );
    const skipRes = await runAutoVerificationSensor(
      { workspaceRoot: dir, permissionMode: "bypass", sandbox },
      ["src/calc.mjs"],
    );
    expect(skipRes.ran).toBe(false);
  }, 20_000);
});
