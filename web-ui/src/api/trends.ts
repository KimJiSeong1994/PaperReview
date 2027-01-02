import { api } from './base';

export interface TrendPaper {
  arxiv_id: string;
  title: string;
  authors: string[];
  abstract: string;
  published_date: string;
  field: string;
  /** Written by a model from the abstract; absent when it failed its check. */
  summary_ko: string | null;
}

export interface Trends {
  generated_at: string | null;
  fields: { code: string; label: string }[];
  items: TrendPaper[];
  /** For the home: lines a person checked. */
  picks: { arxiv_id: string; summary_ko: string }[];
}

/** Newest arXiv papers per field; public. */
export const fetchTrends = async (signal?: AbortSignal): Promise<Trends> => {
  const { data } = await api.get<Trends>('/api/trends', { signal });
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
