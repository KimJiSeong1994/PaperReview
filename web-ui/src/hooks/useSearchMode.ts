import { createContext, useContext } from 'react';
import type { Learning } from '../api/searchFeedback';

interface Mode {
  owner: string;
  adaptive: boolean;
  fast: boolean;
  change: (fast: boolean) => void;
  learning?: Learning;
  update: (next: Learning) => void;
  setPreference: (grant: string, relation: Learning['preferred']) => void;
}

export const FollowUp = createContext<Mode | null>(null);

export function useSearchMode() {
  return useContext(FollowUp);
}
