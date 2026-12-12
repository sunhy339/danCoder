type Event = Record<string, any>;

export function textBatch(deliver: (event: Event) => void) {
  let pending: Event | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    if (!pending) return;
    clearTimeout(timer);
    const event = pending;
    pending = undefined;
    deliver(event);
  }
  function push(event: Event) {
    const isText = event.type === 'text_delta' || event.type === 'thinking_delta';
    if (!isText || !event.sessionId || typeof event.delta !== 'string') {
      flush();
      deliver(event);
      return;
    }
    if (pending && (pending.type !== event.type || pending.sessionId !== event.sessionId || pending.messageId !== event.messageId)) flush();
    if (!pending) timer = setTimeout(flush, 16);
    pending = { ...event, delta: (pending?.delta ?? '') + event.delta };
  }
  return { push, flush };
}
