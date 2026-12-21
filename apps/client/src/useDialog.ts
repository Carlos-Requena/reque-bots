import { useLayoutEffect, useRef } from "react";

export function useDialog(close: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.focus({ preventScroll: true });
    return () => dialog?.close();
  }, []);
  async function dismiss() {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.close();
    await Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished));
    if (ref.current) close();
  }
  return [ref, () => void dismiss()] as const;
}
