import { useState } from 'react';

interface PreviewState {
  poster: { html: string; warning: string | null } | null;
  busy: boolean;
  error: string | null;
}

const empty: PreviewState = { poster: null, busy: false, error: null };

// The owning panel survives a tab switch. No private HTML is written to browser
// storage or held in a module cache, and a late request cannot populate a new review.
export function usePosterPreview(sessionId?: string) {
  let owner: string | null = null;
  try { owner = localStorage.getItem('username'); } catch { /* private browsing */ }
  const [state, setState] = useState({ owner, sessionId, ...empty });
  if (state.owner !== owner || state.sessionId !== sessionId) {
    setState({ owner, sessionId, ...empty });
  }
  function update(change: Partial<PreviewState>) {
    setState(previous => previous.owner === owner && previous.sessionId === sessionId
      ? { ...previous, ...change } : previous);
  }
  return { ...state, update };
}
