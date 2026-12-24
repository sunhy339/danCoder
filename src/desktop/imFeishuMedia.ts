import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { ImLogEntry, ImOutboundAttachment } from "./imBotHelpers.js";

/**
 * Wraps file bytes into an in-memory Readable with `.path` set so axios + form-data
 * emits proper `filename="..."` and inferred Content-Type for Feishu multipart APIs,
 * without holding an open OS file descriptor.
 */
export function createNamedUploadStream(filePath: string, fileName: string): Readable & { path: string } {
  const buf = fs.readFileSync(filePath);
  const stream = Readable.from(buf) as Readable & { path: string };
  stream.path = path.basename(fileName || filePath);
  return stream;
}

export type FeishuMediaClientLike = {
  im: {
    v1: {
      image: {
        create: (args: {
          data: { image_type: "message" | "avatar"; image: fs.ReadStream | Buffer };
        }) => Promise<{ image_key?: string; data?: { image_key?: string } } | null>;
      };
      file: {
        create: (args: {
          data: {
            file_type: "opus" | "mp4" | "pdf" | "doc" | "xls" | "ppt" | "stream";
            file_name: string;
            file: fs.ReadStream | Buffer;
          };
        }) => Promise<{ file_key?: string; data?: { file_key?: string } } | null>;
      };
      message: {
        reply: (args: {
          path: { message_id: string };
          data: { msg_type: "text" | "interactive" | "image" | "file"; content: string };
        }) => Promise<unknown>;
        create: (args: {
          params: { receive_id_type: "chat_id" };
          data: { receive_id: string; msg_type: "text" | "interactive" | "image" | "file"; content: string };
        }) => Promise<unknown>;
      };
    };
  };
};

export function inferFeishuFileType(
  fileName: string,
): "opus" | "mp4" | "pdf" | "doc" | "xls" | "ppt" | "stream" {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".pdf") return "pdf";
  if (ext === ".doc" || ext === ".docx") return "doc";
  if (ext === ".xls" || ext === ".xlsx") return "xls";
  if (ext === ".ppt" || ext === ".pptx") return "ppt";
  if (ext === ".mp4") return "mp4";
  if (ext === ".opus") return "opus";
  return "stream";
}

function formatFeishuMediaError(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw ?? "未知错误");
  if (/99991672|im:resource|permission|scope/i.test(msg)) {
    return "飞书应用缺少上传图片/文件权限（请在飞书开放平台开启 im:resource 权限并重新发布版本）";
  }
  return msg.slice(0, 220);
}

export async function uploadAndSendFeishuAttachment(
  client: FeishuMediaClientLike,
  opts: {
    replyToMessageId?: string;
    chatId?: string;
    attachment: ImOutboundAttachment;
  },
): Promise<{ ok: boolean; error?: string }> {
  const { attachment, replyToMessageId, chatId } = opts;
  if (!attachment.filePath || !fs.existsSync(attachment.filePath)) {
    return { ok: false, error: `附件不存在: ${attachment.fileName}` };
  }
  const stat = fs.statSync(attachment.filePath);
  if (!stat.isFile() || stat.size === 0) {
    return { ok: false, error: `附件为空或不是文件: ${attachment.fileName}` };
  }
  if (stat.size > 25 * 1024 * 1024) {
    return { ok: false, error: `附件超过 25MB 限制: ${attachment.fileName}` };
  }

  const sendPayload = async (msgType: "image" | "file", contentObj: Record<string, string>) => {
    const content = JSON.stringify(contentObj);
    if (replyToMessageId) {
      await client.im.v1.message.reply({
        path: { message_id: replyToMessageId },
        data: { msg_type: msgType, content },
      });
    } else if (chatId) {
      await client.im.v1.message.create({
        params: { receive_id_type: "chat_id" },
        data: { receive_id: chatId, msg_type: msgType, content },
      });
    } else {
      throw new Error("缺少回复目标 message_id 或 chat_id");
    }
  };

  try {
    const fileName = path.basename(attachment.fileName || attachment.filePath);
    // Feishu /im/v1/images enforces a 10MB limit; larger images automatically fall back to file upload (up to 25MB).
    if (attachment.kind === "image" && stat.size <= 10 * 1024 * 1024) {
      const uploadRes = await client.im.v1.image.create({
        data: {
          image_type: "message",
          image: createNamedUploadStream(attachment.filePath, fileName) as unknown as Buffer,
        },
      });
      const imageKey = uploadRes?.image_key ?? uploadRes?.data?.image_key;
      if (!imageKey) {
        return { ok: false, error: "飞书图片上传未返回 image_key（请检查 im:resource 权限）" };
      }
      await sendPayload("image", { image_key: imageKey });
      return { ok: true };
    }

    const uploadRes = await client.im.v1.file.create({
      data: {
        file_type: inferFeishuFileType(fileName),
        file_name: fileName,
        file: createNamedUploadStream(attachment.filePath, fileName) as unknown as Buffer,
      },
    });
    const fileKey = uploadRes?.file_key ?? uploadRes?.data?.file_key;
    if (!fileKey) {
      return { ok: false, error: "飞书文件上传未返回 file_key（请检查 im:resource 权限）" };
    }
    await sendPayload("file", { file_key: fileKey });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: formatFeishuMediaError(err) };
  }
}

export async function sendFeishuOutboundAttachments(
  client: FeishuMediaClientLike,
  opts: {
    replyToMessageId?: string;
    chatId?: string;
    attachments: ImOutboundAttachment[];
    pushLog: (channel: ImLogEntry["channel"], direction: ImLogEntry["direction"], summary: string) => void;
    onUploadWarning?: (warningText: string) => Promise<void>;
  },
): Promise<void> {
  const seen = new Set<string>();
  const deduped = opts.attachments.filter((a) => {
    const key = path.resolve(a.filePath).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const failures: string[] = [];
  for (const attachment of deduped.slice(0, 5)) {
    const res = await uploadAndSendFeishuAttachment(client, {
      replyToMessageId: opts.replyToMessageId,
      chatId: opts.chatId,
      attachment,
    });
    if (res.ok) {
      opts.pushLog(
        "feishu",
        "out",
        `已发送飞书${attachment.kind === "image" ? "图片" : "文件"}: ${attachment.fileName}`,
      );
    } else {
      opts.pushLog("feishu", "error", `飞书附件发送失败 (${attachment.fileName}): ${res.error}`);
      failures.push(`${attachment.fileName}：${res.error}`);
    }
  }

  if (failures.length > 0 && opts.onUploadWarning) {
    await opts.onUploadWarning(`⚠️ 部分附件未能直接回传飞书：\n- ${failures.join("\n- ")}`).catch(() => {});
  }
}
