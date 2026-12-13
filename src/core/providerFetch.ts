import { proxyFetch } from "./proxyFetch.js";

// One FIFO across provider instances, including model discovery and retries.
export const PROVIDER_CONCURRENCY = 4;
export const PROVIDER_QUEUE_LIMIT = 32;
const WAIT_MS = 60_000;
const IDLE_MS = 120_000;
export class ProviderLimitError extends Error {}
let active = 0;
const waiting = new Set<() => void>();

function acquire(signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    if (active < PROVIDER_CONCURRENCY) {
      active++;
      return resolve();
    }
    if (waiting.size >= PROVIDER_QUEUE_LIMIT) return reject(new ProviderLimitError('模型请求队列已满，请稍后重试'));
    const cleanup = () => {
      clearTimeout(timer);
      waiting.delete(admit);
      signal?.removeEventListener('abort', abort);
    };
    const admit = () => { cleanup(); active++; resolve(); };
    const abort = () => { cleanup(); reject(signal?.reason); };
    const timer = setTimeout(() => {
      cleanup();
      reject(new ProviderLimitError('模型请求排队超过 60 秒，请稍后重试'));
    }, WAIT_MS);
    waiting.add(admit);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

// A protocol terminator or consumer break can precede HTTP EOF.
export function closeProviderReader(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  void reader.cancel().catch(() => {});
  reader.releaseLock();
}

export async function providerFetch(...args: Parameters<typeof proxyFetch>): Promise<Response> {
  const caller = args[1]?.signal;
  await acquire(caller);
  const deadline = new AbortController();
  const signal = caller ? AbortSignal.any([caller, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(new ProviderLimitError('模型连续 120 秒无响应')), IDLE_MS);
  timer.unref?.();
  let released = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let output: ReadableStreamDefaultController<Uint8Array> | undefined;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    active--;
    waiting.values().next().value?.();
  };
  const abort = () => {
    output?.error(signal?.reason);
    if (reader) closeProviderReader(reader);
    release();
  };

  try {
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    const response = await proxyFetch(args[0], { ...args[1], signal }, args[2]);
    if (signal?.aborted) {
      void response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
    }
    if (!response.body) {
      release();
      return response;
    }

    // Transfer the slot to the body. Don't read ahead while the SSE consumer is paused.
    const source = reader = response.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { output = controller; },
      async pull(controller) {
        try {
          const chunk = await source.read();
          if (released) return;
          if (!chunk.done) {
            if (chunk.value.byteLength) timer.refresh();
            return controller.enqueue(chunk.value);
          }
          controller.close();
        } catch (error) {
          if (released) return;
          controller.error(error);
        }
        source.releaseLock();
        release();
      },
      cancel() {
        closeProviderReader(source);
        release();
      },
    }, { highWaterMark: 0 });
    return new Response(body, response);
  } catch (error) {
    if (reader && !released) closeProviderReader(reader);
    release();
    throw error;
  }
}
