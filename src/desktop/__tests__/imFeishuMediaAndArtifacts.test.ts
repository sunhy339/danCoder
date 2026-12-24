import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  inferFeishuFileType,
  sendFeishuOutboundAttachments,
  uploadAndSendFeishuAttachment,
  type FeishuMediaClientLike,
} from "../imFeishuMedia.js";
import { buildOnlineArtifactTools, sanitizeArtifactFileName, type OnlineArtifactAttachment } from "../../input/onlineArtifactTools.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Feishu media upload & online artifact tools", () => {
  it("maps file extensions to Feishu file_type accurately", () => {
    expect(inferFeishuFileType("report.pdf")).toBe("pdf");
    expect(inferFeishuFileType("spec.docx")).toBe("doc");
    expect(inferFeishuFileType("bills.xlsx")).toBe("xls");
    expect(inferFeishuFileType("deck.pptx")).toBe("ppt");
    expect(inferFeishuFileType("demo.mp4")).toBe("mp4");
    expect(inferFeishuFileType("summary.md")).toBe("stream");
    expect(inferFeishuFileType("data.csv")).toBe("stream");
  });

  it("uploads and replies images and files via Feishu SDK client", async () => {
    const dir = makeTempDir("dc-fs-media-");
    const pngPath = path.join(dir, "avatar.png");
    const mdPath = path.join(dir, "weekly.md");
    fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
    fs.writeFileSync(mdPath, "# 周报\n完成所有测试。", "utf8");

    const imageCreate = vi.fn().mockResolvedValue({ image_key: "img_v3_123" });
    const fileCreate = vi.fn().mockResolvedValue({ file_key: "file_v3_456" });
    const msgReply = vi.fn().mockResolvedValue({ data: { message_id: "om_reply" } });
    const client: FeishuMediaClientLike = {
      im: {
        v1: {
          image: { create: imageCreate },
          file: { create: fileCreate },
          message: { reply: msgReply, create: vi.fn() },
        },
      },
    };

    const logs: string[] = [];
    await sendFeishuOutboundAttachments(client, {
      replyToMessageId: "om_src",
      attachments: [
        { kind: "image", filePath: pngPath, fileName: "avatar.png" },
        { kind: "file", filePath: mdPath, fileName: "weekly.md" },
      ],
      pushLog: (_ch, _dir, s) => logs.push(s),
    });

    expect(imageCreate).toHaveBeenCalledTimes(1);
    expect(fileCreate).toHaveBeenCalledTimes(1);
    expect(msgReply).toHaveBeenCalledTimes(2);
    expect(msgReply).toHaveBeenNthCalledWith(1, {
      path: { message_id: "om_src" },
      data: { msg_type: "image", content: JSON.stringify({ image_key: "img_v3_123" }) },
    });
    expect(msgReply).toHaveBeenNthCalledWith(2, {
      path: { message_id: "om_src" },
      data: { msg_type: "file", content: JSON.stringify({ file_key: "file_v3_456" }) },
    });
    expect(logs.some((l) => l.includes("avatar.png"))).toBe(true);
    expect(logs.some((l) => l.includes("weekly.md"))).toBe(true);
  });

  it("surfaces clear im:resource permission hint on Feishu scope error", async () => {
    const dir = makeTempDir("dc-fs-perm-");
    const pngPath = path.join(dir, "x.png");
    fs.writeFileSync(pngPath, Buffer.from([1, 2, 3, 4]));
    const client: FeishuMediaClientLike = {
      im: {
        v1: {
          image: { create: vi.fn().mockRejectedValue(new Error("code 99991672 missing im:resource permission")) },
          file: { create: vi.fn() },
          message: { reply: vi.fn(), create: vi.fn() },
        },
      },
    };
    const res = await uploadAndSendFeishuAttachment(client, {
      replyToMessageId: "om_1",
      attachment: { kind: "image", filePath: pngPath, fileName: "x.png" },
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("im:resource");
  });

  it("create_file writes into isolated artifact dir and queues outbound file attachment", async () => {
    const emitted: OnlineArtifactAttachment[] = [];
    const tools = buildOnlineArtifactTools({
      allTools: [],
      onAttachment: (att) => emitted.push(att),
    });
    const createFile = tools.find((t) => t.name === "create_file")!;
    const res = await createFile.execute(
      { file_name: "../evil/report.md", content: "# Hello Feishu" },
      { workspaceRoot: "", sessionId: "im-general", sandbox: {} as any },
    );
    expect(res.isError).toBeFalsy();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.kind).toBe("file");
    expect(emitted[0]!.fileName).toBe("report.md");
    expect(fs.readFileSync(emitted[0]!.filePath, "utf8")).toBe("# Hello Feishu");
    expect(sanitizeArtifactFileName("  ", ".png")).toMatch(/\.png$/);
    fs.rmSync(path.dirname(emitted[0]!.filePath), { recursive: true, force: true });
  });
});
