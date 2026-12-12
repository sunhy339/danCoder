export function stateRefresh(refresh: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
  }
  function now() {
    cancel();
    refresh();
  }
  function afterTool() {
    // Keep the first deadline so continuous completions cannot starve the UI.
    timer ??= setTimeout(now, 50);
  }
  return { afterTool, now, cancel };
}
