import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

/** A button that opens an `.ag-menu`. `align` is the edge of the button the menu starts from. */
export function useMenu(align: 'start' | 'end' = 'start') {
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = menu.current;
    if (!open || !panel || !trigger.current) return;
    // The top layer keeps the menu clear of the composer's edges and of scrolling panes.
    panel.showPopover?.();
    const at = trigger.current.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = panel;
    const below = at.bottom + 6;
    panel.style.top = `${below + height <= innerHeight - 8 ? below : Math.max(8, at.top - 6 - height)}px`;
    panel.style.left = `${Math.max(8, Math.min(align === 'end' ? at.right - width : at.left, innerWidth - width - 8))}px`;
    (panel.querySelector<HTMLElement>('[aria-checked=true]') ?? panel.querySelector('button'))?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!panel.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('scroll', outside, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', close);
    };
  }, [open, align]);

  const choose = (action: () => void) => {
    // Focus first: a dialog gives it back to whatever had it when it opened.
    trigger.current?.focus();
    setOpen(false);
    action();
  };
  const onTriggerKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); }
  };
  const onMenuKeyDown = (event: KeyboardEvent) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: (at + 1) % items.length, ArrowUp: (at - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[event.key];
    if (next !== undefined) { event.preventDefault(); items[next].focus(); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); choose(() => {}); }
    else if (event.key === 'Tab') { trigger.current?.focus(); setOpen(false); }
  };
  return { id, open, setOpen, trigger, menu, choose, onTriggerKeyDown, onMenuKeyDown };
}
