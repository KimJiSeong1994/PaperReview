import { createContext } from 'react';
import type { TrialKey } from '../components/home/labTools';
import type { Changes } from '../components/home/LabTrial';

export type TrialSnapshot = { tool: TrialKey; changes: Changes };
export const TrialContext = createContext<{
  session: number;
  snapshot?: TrialSnapshot;
  update: (next?: TrialSnapshot) => void;
} | null>(null);
