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
    const isTool = event.type === 'tool_output_delta' && !!event.callId;
    const field = isTool ? 'chunk' : 'delta';
    if ((!isText && !isTool) || !event.sessionId || typeof event[field] !== 'string') {
      flush();
      deliver(event);
      return;
    }
    if (pending && (pending.type !== event.type || pending.sessionId !== event.sessionId ||
        pending.messageId !== event.messageId || pending.callId !== event.callId)) flush();
    if (!pending) timer = setTimeout(flush, 16);
    pending = { ...event, [field]: (pending?.[field] ?? '') + event[field] };
    if (isTool && pending[field].length >= 65_536) flush();
  }
  return { push, flush };
}
