import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildAnthropicMediaBlocks,
  buildOpenAIChatMediaParts,
  buildOpenAIResponsesMediaParts,
} from "../mediaHelper.js";
import { buildAcpPromptBlocks } from "../../extensions/acpClientHelpers.js";
import { createBuiltinTools } from "../../tools/builtinTools.js";
import { expandFileMentions } from "../../input/mentionExpander.js";
import { validateImageAttachments } from "../../desktop/routes/routeContext.js";

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("Multimodal end-to-end pipeline (Image / PDF / Audio / Video)", () => {
  it("read_file natively loads image and PDF files as multimodal ToolResult.images while still rejecting executables", async () => {
    const dir = makeTmp("dc-mm-read-");
    fs.writeFileSync(path.join(dir, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
    fs.writeFileSync(path.join(dir, "spec.pdf"), Buffer.from("%PDF-1.4\nhello"));
    fs.writeFileSync(path.join(dir, "app.exe"), Buffer.from([0x4d, 0x5a, 0x00, 0x01]));

    const tools = createBuiltinTools();
    const readFile = tools.find((t) => t.name === "read_file")!;
    const ctx = { workspaceRoot: dir, sessionId: "s1", sandbox: {} as any };

    const imgRes = await readFile.execute({ path: "shot.png" }, ctx);
    expect(imgRes.isError).toBeFalsy();
    expect(imgRes.images).toHaveLength(1);
    expect(imgRes.images![0].mimeType).toBe("image/png");
    expect(imgRes.images![0].dataUrl.startsWith("data:image/png;base64,")).toBe(true);

    const pdfRes = await readFile.execute({ path: "spec.pdf" }, ctx);
    expect(pdfRes.isError).toBeFalsy();
    expect(pdfRes.images).toHaveLength(1);
    expect(pdfRes.images![0].mimeType).toBe("application/pdf");

    const exeRes = await readFile.execute({ path: "app.exe" }, ctx);
    expect(exeRes.isError).toBe(true);
  });

  it("expandFileMentions and validateImageAttachments accept image, PDF, audio, and video safely", () => {
    const dir = makeTmp("dc-mm-mention-");
    fs.writeFileSync(path.join(dir, "doc.pdf"), Buffer.from("%PDF-1.4\n"));
    fs.writeFileSync(path.join(dir, "voice.mp3"), Buffer.from("ID3\x03\x00"));
    fs.writeFileSync(path.join(dir, "clip.mp4"), Buffer.from("ftypmp42"));

    const expanded = expandFileMentions("check @doc.pdf @voice.mp3 @clip.mp4", dir);
    expect(expanded.images.map((m) => m.mimeType)).toEqual(["application/pdf", "audio/mpeg", "video/mp4"]);

    const validated = validateImageAttachments([
      ...expanded.images,
      { path: "bad.exe", mimeType: "application/x-msdownload", dataUrl: "data:application/x-msdownload;base64,AAAA" },
    ]);
    expect(validated).toHaveLength(3);
  });

  it("adapts image, PDF, audio, and video across OpenAI Chat, OpenAI Responses, Anthropic, and ACP", () => {
    const sample = [
      { path: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,QUFB" },
      { path: "b.pdf", mimeType: "application/pdf", dataUrl: "data:application/pdf;base64,QkJC" },
      { path: "c.mp3", mimeType: "audio/mpeg", dataUrl: "data:audio/mpeg;base64,Q0ND" },
      { path: "d.mp4", mimeType: "video/mp4", dataUrl: "data:video/mp4;base64,RERE" },
    ];

    const oaChat = buildOpenAIChatMediaParts(sample);
    expect(oaChat[0]).toEqual({ type: "image_url", image_url: { url: sample[0].dataUrl } });
    expect(oaChat[1]).toEqual({ type: "file", file: { filename: "b.pdf", file_data: sample[1].dataUrl } });
    expect(oaChat[2]).toEqual({ type: "input_audio", input_audio: { data: "Q0ND", format: "mp3" } });
    expect(oaChat[3].type).toBe("text");

    const oaResp = buildOpenAIResponsesMediaParts(sample);
    expect(oaResp[0]).toEqual({ type: "input_image", image_url: sample[0].dataUrl });
    expect(oaResp[1]).toEqual({ type: "input_file", filename: "b.pdf", file_data: sample[1].dataUrl });
    expect(oaResp[2].type).toBe("input_text");

    const anth = buildAnthropicMediaBlocks(sample);
    expect(anth[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: "QUFB" } });
    expect(anth[1]).toEqual({ type: "document", source: { type: "base64", media_type: "application/pdf", data: "QkJC" } });
    expect(anth[2].type).toBe("text");

    const acp = buildAcpPromptBlocks("inspect all", sample, true);
    expect(acp[0]).toEqual({ type: "image", data: "QUFB", mimeType: "image/png" });
    expect(acp[1].type).toBe("resource");
    expect(acp[2]).toEqual({ type: "audio", data: "Q0ND", mimeType: "audio/mpeg" });
    expect(acp[3].type).toBe("resource");
    expect(acp[4]).toEqual({ type: "text", text: "inspect all" });
  });
});
