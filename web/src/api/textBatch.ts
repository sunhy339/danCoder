type Event = Record<string, any>;

export function textBatch(deliver: (event: Event) => void) {
  const pending = new Map<string, { event: Event; timer: ReturnType<typeof setTimeout> }>();

  function flushSession(id: string) {
    const batch = pending.get(id);
    if (!batch) return;
    pending.delete(id);
    clearTimeout(batch.timer);
    deliver(batch.event);
  }

  function flush() {
    for (const id of pending.keys()) flushSession(id);
  }

  function push(event: Event) {
    const { sessionId: id, type } = event;
    // Authoritative snapshots can replace active state even with a sessionId.
    if (typeof id !== 'string' || !id || type === 'sync_state' || type === 'state_snapshot' || type === 'state_sync') {
      flush();
      deliver(event);
      return;
    }

    const isText = type === 'text_delta' || type === 'thinking_delta';
    const isTool = type === 'tool_output_delta' && !!event.callId;
    const field = isTool ? 'chunk' : 'delta';
    if ((!isText && !isTool) || typeof event[field] !== 'string') {
      flushSession(id);
      deliver(event);
      return;
    }

    let batch = pending.get(id);
    if (batch && (batch.event.type !== type || batch.event.messageId !== event.messageId ||
        batch.event.callId !== event.callId)) {
      flushSession(id);
      batch = undefined;
    }
    if (batch) {
      batch.event = { ...event, [field]: batch.event[field] + event[field] };
    } else {
      batch = { event: { ...event }, timer: setTimeout(() => flushSession(id), 16) };
      pending.set(id, batch);
    }
    if (isTool && batch.event.chunk.length >= 65_536) flushSession(id);
  }
  return { push, flush };
}
