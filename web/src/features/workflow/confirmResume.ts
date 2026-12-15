import { toast } from "sonner";

/** A conflict without an explicit rerun list must never be retried automatically. */
export async function confirmResume(response: Response, signal: AbortSignal): Promise<boolean> {
  const conflict = await response.json();
  if (signal.aborted) return false;
  if (!conflict.confirmationRequired?.length) {
    toast.error(conflict.error);
    return false;
  }
  return new Promise<boolean>(resolve => {
    const finish = (confirmed: boolean) => {
      signal.removeEventListener("abort", cancel);
      resolve(confirmed);
    };
    const cancel = () => { toast.dismiss(id); finish(false); };
    const id = toast.warning(conflict.error, {
      duration: 30000,
      action: { label: "确认重跑", onClick: () => finish(true) },
      cancel: { label: "取消", onClick: () => finish(false) },
      onDismiss: () => finish(false),
      onAutoClose: () => finish(false),
    });
    signal.addEventListener("abort", cancel, { once: true });
  });
}
