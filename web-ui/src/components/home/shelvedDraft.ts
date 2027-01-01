import type { ResearchSource } from '../../types';

/** A question set aside when the home composer was emptied or replaced. */
export interface ShelvedDraft {
  query: string;
  source?: ResearchSource;
  /** The question a related-paper search had put aside (HomeComposer's `:question`). */
  question?: string;
}

// Newest first, per account and tab. ponytail: the oldest beyond ten is dropped; the shelf shows one at a time.
const SHELF_LIMIT = 10;
const shelfKey = (owner: string) => `jh.composerDraft:home:${owner}:shelf`;

export function readShelf(owner: string | null): ShelvedDraft[] {
  if (!owner) return [];
  try {
    const saved = JSON.parse(sessionStorage.getItem(shelfKey(owner)) ?? 'null');
    return Array.isArray(saved) ? saved.filter(draft => typeof draft?.query === 'string') : [];
  } catch { return []; }
}

/** Returns what was kept, so the mounted home shows exactly that. */
export function writeShelf(owner: string | null, drafts: ShelvedDraft[]): ShelvedDraft[] {
  const kept = drafts.slice(0, SHELF_LIMIT);
  if (!owner) return kept;
  try {
    if (kept.length) sessionStorage.setItem(shelfKey(owner), JSON.stringify(kept));
    else sessionStorage.removeItem(shelfKey(owner));
  } catch { /* The mounted home still holds them in memory. */ }
  return kept;
}
