import { api } from './base';

export interface TrendPaper {
  arxiv_id: string;
  title: string;
  authors: string[];
  abstract: string;
  published_date: string;
  field: string;
  /** Written by a model from the abstract, or by a person; absent when it failed its check. */
  summary_ko: string | null;
}

export interface Trends {
  generated_at: string | null;
  fields: { code: string; label: string }[];
  items: TrendPaper[];
}

/** Newest arXiv papers per field; public. The home gets three, without abstracts. */
export const fetchTrends = async (signal?: AbortSignal, home = false): Promise<Trends> => {
  const { data } = await api.get<Trends>('/api/trends', { signal, params: home ? { home: true } : undefined });
  if (!Array.isArray(data?.items)) throw new Error('Unexpected trends response');
  return data;
};

// A daily job; a day and a half means at least one run was missed.
export const isStale = (generatedAt: string, now: number) => now - Date.parse(generatedAt) > 36 * 3_600_000;

export const arxivUrl = (id: string) => `https://arxiv.org/abs/${id}`;

/** "12월 31일": the day is arXiv's own, so it must not shift with the reader's time zone. */
export const dayLabel = (date: string) => {
  const [, month, day] = date.split('-').map(Number);
  return month && day ? `${month}월 ${day}일` : '';
};

const SEEN = 'jh.trendsSeen';
/** Ids listed now but not on the last visit. Reloading the same list keeps the same answer. */
export function newSinceLastVisit({ generated_at, items }: Trends): Set<string> {
  // An empty answer is not a visit: it would make the whole next list look new.
  if (!items.length) return new Set();
  const ids = items.map(item => item.arxiv_id);
  try {
    const stored = JSON.parse(localStorage.getItem(SEEN) ?? 'null') as { at: string; ids: string[]; before: string[] } | null;
    const before = !stored ? ids : stored.at === generated_at ? stored.before : stored.ids;
    localStorage.setItem(SEEN, JSON.stringify({ at: generated_at, ids, before }));
    return new Set(ids.filter(id => !before.includes(id)));
  } catch {
    // Storage is off or damaged: mark nothing now, and start over next time.
    try { localStorage.removeItem(SEEN); } catch { /* Storage is off. */ }
    return new Set();
  }
}
