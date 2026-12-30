/** Headings rendered inside a post that are structural, not navigable sections. */
export const BODY_TOC_HEADINGS = new Set(['목차', 'Table of Contents']);

/** Last heading at or above the scroll-spy line wins. */
export function chooseActiveId(
  positions: { id: string; top: number }[],
  offset: number,
): string | null {
  let best: { id: string; top: number } | null = null;
  for (const position of positions) {
    if (position.top <= offset && (!best || position.top > best.top)) best = position;
  }
  return best ? best.id : null;
}
