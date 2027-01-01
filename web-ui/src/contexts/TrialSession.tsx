import { useEffect, useState, type ReactNode } from 'react';
import { TrialContext, type TrialSnapshot } from './trialContext';

// Stay inside one login and one document. No URL/history state, server or Web Storage.
export function TrialSession({ session, children }: { session: number; children: ReactNode }) {
  const [saved, setSaved] = useState<{ session: number; snapshot: TrialSnapshot }>();
  if (saved && saved.session !== session) setSaved(undefined);
  const snapshot = saved?.session === session ? saved.snapshot : undefined;
  const dirty = !!snapshot;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  return <TrialContext.Provider value={{
    session, snapshot,
    update: next => setSaved(next ? { session, snapshot: next } : undefined),
  }}>{children}</TrialContext.Provider>;
}
