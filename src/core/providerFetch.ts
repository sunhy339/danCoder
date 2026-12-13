import { proxyFetch } from "./proxyFetch.js";

// One FIFO across provider instances, including model discovery and retries.
export const PROVIDER_CONCURRENCY = 4;
let active = 0;
const waiting = new Set<() => void>();

function acquire(signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const admit = () => {
      waiting.delete(admit);
      signal?.removeEventListener("abort", abort);
      active++;
      resolve();
    };
    const abort = () => {
      waiting.delete(admit);
      reject(signal?.reason);
    };
    if (active < PROVIDER_CONCURRENCY) return admit();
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
  const signal = args[1]?.signal;
  await acquire(signal);
  let released = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let output: ReadableStreamDefaultController<Uint8Array> | undefined;
  const release = () => {
    if (released) return;
    released = true;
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
    const response = await proxyFetch(...args);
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
          if (!chunk.done) return controller.enqueue(chunk.value);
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
