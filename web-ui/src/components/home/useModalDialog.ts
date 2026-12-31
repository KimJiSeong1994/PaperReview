import { useLayoutEffect, useRef } from 'react';

/**
 * Opens a <dialog> as a modal for as long as the component is mounted.
 * Closed in a layout cleanup, while it is still in the document: that is what
 * lets the browser put focus back on the control that opened it.
 * Mark the field to start in with `data-autofocus`; React's autoFocus moves
 * focus before the dialog opens and would lose that control.
 */
export function useModalDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => dialog.close?.();
  }, []);
  return ref;
}
