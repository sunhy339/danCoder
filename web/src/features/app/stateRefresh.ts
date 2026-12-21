export function stateRefresh(
  refresh: (scope: 'state' | 'all', signal?: AbortSignal) => Promise<unknown>,
  toolCoalesceMs = 50,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  let pending = false;
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    pending = false;
    active?.abort();
    active = undefined;
  }
  async function run(scope: 'state' | 'all') {
    const request = new AbortController();
    active = request;
    try {
      await refresh(scope, request.signal);
    } catch (error) {
      if (!request.signal.aborted) console.warn('State refresh failed', error);
    } finally {
      if (active === request) {
        active = undefined;
        if (pending) {
          pending = false;
          void run('state');
        }
      }
    }
  }
  function now() {
    cancel();
    void run('all');
  }
  function afterTool() {
    if (pending) return;
    timer ??= setTimeout(() => {
      timer = undefined;
      if (active) pending = true;
      else void run('state');
    }, toolCoalesceMs);
  }
  return { afterTool, now, cancel };
}
