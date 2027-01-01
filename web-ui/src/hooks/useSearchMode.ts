import { createContext, useContext } from 'react';

interface Mode {
  owner: string;
  fast: boolean;
  change: (fast: boolean) => void;
}

export const FollowUp = createContext<Mode | null>(null);

export function useSearchMode() {
  return useContext(FollowUp);
}
