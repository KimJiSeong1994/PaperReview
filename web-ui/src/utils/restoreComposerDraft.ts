import type { ResearchRef } from '../types';

/** Capture the owner before a 401 interceptor clears credentials. Never overwrite a newer draft. */
export function draftRecovery(message: string, reference?: ResearchRef, reply = false) {
  let owner: string | null = null;
  try { owner = localStorage.getItem('username'); } catch { /* Storage is optional. */ }
  const key = reply
    ? `jh.composerDraft:reply:${owner}:${window.location.pathname}`
    : `jh.composerDraft:home:member:${owner}`;
  return () => {
    if (!owner) return;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, message);
      if (reference) sessionStorage.setItem(key + ':source', JSON.stringify(reference));
      else sessionStorage.removeItem(key + ':source');
    } catch { /* The session can still be restored without browser storage. */ }
  };
}
