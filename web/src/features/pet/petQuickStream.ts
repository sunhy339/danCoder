import type { QuickImage, QuickMode } from "./types";

export async function streamPetQuickRequest(params: {
  prompt: string;
  mode: QuickMode;
  model?: string;
  image?: QuickImage | null;
  signal: AbortSignal;
  onModel: (model: string) => void;
  onDelta: (text: string) => void;
  onDone: (meta: { modelUsed: string; firstTokenMs: number | null; totalSec: string }) => void;
  onErrorEvent: (message: string) => void;
}): Promise<void> {
  const t0 = performance.now();
  let firstTokenMs: number | null = null;
  let modelUsed = params.model || "";

  const res = await fetch("/api/pet/quick", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: params.prompt,
      mode: params.mode,
      model: params.model || undefined,
      images: params.image ? [params.image] : undefined,
    }),
    signal: params.signal,
  });
  if (!res.ok || !res.body) {
    let errMsg = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j?.error) errMsg = j.error;
    } catch {
      const t = await res.text().catch(() => "");
      if (t) errMsg = t;
    }
    throw new Error(errMsg);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const frames = buf.split("\n\n");
    buf = frames.pop() ?? "";
    for (const frame of frames) {
      let evType = "message";
      let dataStr = "";
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith("event:")) evType = line.slice(6).trim();
        else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      try {
        const payload = JSON.parse(dataStr) as { text?: string; model?: string; durationMs?: number; message?: string };
        if (evType === "meta" && payload.model) {
          modelUsed = payload.model;
          params.onModel(payload.model);
        } else if (evType === "delta" && payload.text) {
          if (firstTokenMs === null) firstTokenMs = Math.round(performance.now() - t0);
          params.onDelta(payload.text);
        } else if (evType === "done") {
          const totalSec = ((payload.durationMs ?? performance.now() - t0) / 1000).toFixed(1);
          params.onDone({ modelUsed, firstTokenMs, totalSec });
        } else if (evType === "error") {
          params.onErrorEvent(payload.message || "请求失败");
        }
      } catch {
        // ignore malformed SSE chunk
      }
    }
  }
}

export async function uploadDroppedPetFile(file: File): Promise<
  | { kind: "image"; image: QuickImage }
  | { kind: "file"; path: string }
  | { kind: "error"; error: string }
> {
  const dataUrl = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.readAsDataURL(file);
  });
  if (file.type.startsWith("image/")) {
    return { kind: "image", image: { path: file.name, mimeType: file.type, dataUrl } };
  }
  try {
    const res = await fetch("/api/acp/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        dataBase64: dataUrl,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; path?: string; error?: string };
    if (data.ok && data.path) return { kind: "file", path: data.path };
    return { kind: "error", error: data.error || "文件上传失败" };
  } catch {
    return { kind: "error", error: "文件上传失败" };
  }
}
