import { describe, expect, it } from "vitest";
import {
  buildCaptureWindowScript,
  buildListWindowsScript,
  createWindowCaptureTools,
  parseCaptureOutputLine,
  sanitizeScreenshotFilename,
} from "../windowCaptureTool.js";

describe("windowCaptureTool", () => {
  it("exposes deferred read-only list_windows and capture_window tools", () => {
    const tools = createWindowCaptureTools();
    expect(tools.map((t) => t.name)).toEqual(["list_windows", "capture_window"]);
    for (const tool of tools) {
      expect(tool.readOnly).toBe(true);
      expect(tool.riskLevel).toBe("safe");
      expect(tool.deferred).toBe(true);
    }
  });

  it("enforces at least one selector on capture_window schema", () => {
    const [, captureTool] = createWindowCaptureTools();
    expect(captureTool!.schema.safeParse({}).success).toBe(false);
    expect(captureTool!.schema.safeParse({ title: "CardGame" }).success).toBe(true);
    expect(captureTool!.schema.safeParse({ process_name: "godot", wait_ms: 500, max_width: 1280 }).success).toBe(true);
    expect(captureTool!.schema.safeParse({ pid: 1234 }).success).toBe(true);
    expect(captureTool!.schema.safeParse({ title: "x", max_width: 100 }).success).toBe(false);
    expect(captureTool!.schema.safeParse({ title: "x", wait_ms: 99999 }).success).toBe(false);
  });

  it("sanitizes screenshot filenames against path traversal and ensures image extension", () => {
    expect(sanitizeScreenshotFilename("../../evil/shot.png")).toBe("shot.png");
    expect(sanitizeScreenshotFilename("battle ui!@#")).toBe("battle_ui___.png");
    expect(sanitizeScreenshotFilename("frame.jpg")).toBe("frame.jpg");
    expect(sanitizeScreenshotFilename(undefined, "win")).toMatch(/^win-\d+\.png$/);
  });

  it("parses OK and ERR capture output lines accurately (including pipes in paths)", () => {
    const ok = parseCaptureOutputLine(
      "OK|4321|Godot_v4.7|Ashen Hearth|1920|1080|1280|720|print_window|image/png|D:\\proj\\.dancoder\\screenshots\\battle.png",
    );
    expect(ok).toEqual({
      ok: true,
      pid: 4321,
      processName: "Godot_v4.7",
      title: "Ashen Hearth",
      originalWidth: 1920,
      originalHeight: 1080,
      savedWidth: 1280,
      savedHeight: 720,
      method: "print_window",
      mimeType: "image/png",
      savedPath: "D:\\proj\\.dancoder\\screenshots\\battle.png",
    });

    const err = parseCaptureOutputLine("ERR|No matching visible window found.");
    expect(err).toEqual({
      ok: false,
      error: "No matching visible window found.",
    });
  });

  it("escapes single quotes in generated PowerShell scripts", () => {
    const listScript = buildListWindowsScript("Bob's App");
    expect(listScript).toContain("ListWindows('Bob''s App')");

    const capScript = buildCaptureWindowScript({
      pid: 42,
      processName: "my'proc",
      title: "Hero's Hearth",
      maxWidth: 1280,
      outPngPath: "D:\\work'dir\\out.png",
    });
    expect(capScript).toContain("CaptureWindowToFile(42, 'my''proc', 'Hero''s Hearth', 1280, 'D:\\work''dir\\out.png')");
  });
});
