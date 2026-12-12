export function stateRefresh(refresh: (scope: 'state' | 'all') => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
  }
  function now() {
    cancel();
    refresh('all');
  }
  function afterTool() {
    // Keep the first deadline so continuous completions cannot starve the UI.
    timer ??= setTimeout(() => {
      timer = undefined;
      refresh('state');
    }, 50);
  }
  return { afterTool, now, cancel };
}
