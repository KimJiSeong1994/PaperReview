import { useRef, useState } from 'react';
import { autoHighlightBookmark, getBookmarkDetail, updateBookmarkNotes, type HighlightItem } from '../api/client';

export type HighlightStatus = 'idle' | 'saving' | 'error' | 'auto' | 'auto-error';
type Change = { add: HighlightItem } | { remove: string[] };
interface Draft {
  id: string;
  key: string | null;
  base: HighlightItem[];
  changes: Change[];
  busy: boolean;
}

function storageKey(id: string): string | null {
  try {
    const owner = localStorage.getItem('username');
    return owner ? 'jh.highlightDraft:' + encodeURIComponent(owner) + ':' + encodeURIComponent(id) : null;
  } catch { return null; }
}

function readChanges(key: string | null): Change[] {
  if (!key) return [];
  try {
    const changes = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    return Array.isArray(changes) && changes.every(change => Array.isArray(change?.remove) ||
      (typeof change?.add?.id === 'string' && typeof change?.add?.text === 'string')) ? changes : [];
  } catch { return []; }
}

function persist({ key, changes }: Draft) {
  if (!key) return;
  try {
    if (changes.length) sessionStorage.setItem(key, JSON.stringify(changes));
    else sessionStorage.removeItem(key);
  } catch { /* In-memory retries still work without tab storage. */ }
}

// Reapply just this tab's operations to the latest server snapshot. In particular,
// "clear" removes the IDs the user saw, never a newer mark added in the PDF viewer.
function apply(base: HighlightItem[], changes: Change[]): HighlightItem[] {
  return changes.reduce((items, change) => {
    if ('remove' in change) return items.filter(item => !change.remove.includes(item.id));
    return items.some(item => item.id === change.add.id) ? items : [...items, change.add];
  }, base);
}

export function useHighlightChanges(
  selectedId: string | undefined,
  onSaved: (id: string, items: HighlightItem[]) => void,
) {
  const current = useRef<Draft | null>(null);
  const [userHighlights, setItems] = useState<HighlightItem[]>([]);
  const [highlightStatus, setStatus] = useState<HighlightStatus>('idle');

  function initialize(id: string | null, base: HighlightItem[]) {
    const key = id ? storageKey(id) : null;
    const changes = readChanges(key);
    current.current = id ? { id, key, base, changes, busy: false } : null;
    const visible = apply(base, changes);
    // The previous request may have committed before its response was lost.
    if (changes.length && visible.length === base.length && visible.every((item, i) => item.id === base[i].id)) {
      changes.length = 0;
      if (current.current) persist(current.current);
    }
    setItems(visible);
    setStatus(changes.length ? 'error' : 'idle');
    return changes.length > 0;
  }

  async function flush(draft: Draft) {
    if (draft.busy || !draft.changes.length) return;
    draft.busy = true;
    setStatus('saving');
    try {
      while (draft.changes.length && current.current === draft) {
        const pending = draft.changes.slice();
        for (let attempt = 0; ; attempt++) {
          const next = apply(draft.base, pending);
          const ids = draft.base.map(item => item.id).filter(id => typeof id === 'string' && id.length > 0);
          try {
            await updateBookmarkNotes(draft.id, undefined, next, undefined, ids);
            if (current.current !== draft) return;
            draft.base = next;
            draft.changes.splice(0, pending.length);
            persist(draft);
            setItems(apply(next, draft.changes));
            onSaved(draft.id, next);
            break;
          } catch (error) {
            if (attempt || (error as { response?: { status?: number } })?.response?.status !== 409) throw error;
            if (current.current !== draft) return;
            const remote = await getBookmarkDetail(draft.id);
            if (current.current !== draft) return;
            if (!Array.isArray(remote.highlights)) throw error;
            draft.base = remote.highlights;
            setItems(apply(draft.base, draft.changes));
          }
        }
      }
      if (current.current === draft) setStatus('idle');
    } catch {
      if (current.current === draft) setStatus('error');
    } finally {
      draft.busy = false;
    }
  }

  async function changeHighlights(change: Change) {
    const draft = current.current;
    if (!draft || draft.id !== selectedId) return;
    draft.changes.push(change);
    persist(draft);
    setItems(apply(draft.base, draft.changes));
    await flush(draft);
  }

  async function handleAutoHighlight() {
    const draft = current.current;
    if (!draft || draft.id !== selectedId || draft.busy || draft.changes.length) return;
    draft.busy = true;
    setStatus('auto');
    try {
      const { highlights } = await autoHighlightBookmark(draft.id);
      if (current.current !== draft) return;
      draft.base = highlights;
      setItems(apply(highlights, draft.changes));
      onSaved(draft.id, highlights);
      setStatus('idle');
    } catch {
      if (current.current === draft) setStatus('auto-error');
    } finally {
      draft.busy = false;
      if (current.current === draft && draft.changes.length) await flush(draft);
    }
  }

  async function retryHighlights() {
    const draft = current.current;
    if (!draft || draft.id !== selectedId) return;
    if (highlightStatus === 'auto-error') await handleAutoHighlight();
    else await flush(draft);
  }

  return { initialize, userHighlights, highlightStatus, changeHighlights, retryHighlights, handleAutoHighlight };
}
