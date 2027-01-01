import { api } from './base';
import type { Followup } from './graphFollowup';

export interface Learning {
  grant: string | null;
  preferred: Followup['additions'][number]['via'] | null;
  available: boolean;
}

export interface LearningContext {
  grant: string;
  search_id: string;
  surface: 'conversation' | 'search';
  cache_hit?: boolean;
}

const path = '/api/search/graph-learning';

export async function readLearning(signal: AbortSignal) {
  const { data } = await api.get<Learning>(path, { signal, timeout: 1800 });
  return data;
}

export async function setLearning(value: Learning, session: string | null) {
  const current = () => !!session && localStorage.getItem('access_token') === session;
  if (!current()) throw new Error('Session changed');
  const { data: state } = await api.post<{ edit: string; grant: string | null }>(path + '/prepare', {}, { timeout: 4000 });
  if (!current() || state.grant !== value.grant) throw new Error('Settings changed');
  const { data } = await api.put<Learning>(path, { enabled: !value.grant, edit: state.edit }, { timeout: 5000 });
  if (!current()) throw new Error('Session changed');
  return data;
}

export function newContext(grant: string | null | undefined, conversation: boolean, cacheHit?: boolean): LearningContext | undefined {
  if (!grant || !globalThis.crypto?.getRandomValues) return;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return {
    grant, surface: conversation ? 'conversation' : 'search', cache_hit: cacheHit,
    search_id: Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''),
  };
}

export type Vote = 'helpful' | 'irrelevant' | 'clear';
type Event = { kind: 'expanded' | 'retained'; slots: number[] }
  | { kind: 'viewed' | 'opened' | Vote; slot: number };

// Keep display and explicit reactions ordered, including under a slow connection.
// No paper fields, search text, account identity or analytics IDs enter the event payload.
export function createRecorder(attempt: string) {
  let pending = Promise.resolve();
  return (event: Event) => {
    const result = pending.then(async () => {
      const { data } = await api.post<Pick<Learning, 'preferred'>>(path + '/events', { attempt, ...event }, { timeout: 4000 });
      return data;
    });
    pending = result.then(() => undefined, () => undefined);
    return result;
  };
}
