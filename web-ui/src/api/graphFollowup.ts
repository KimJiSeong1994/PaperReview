import { api } from './base';
import type { LearningContext } from './searchFeedback';
import type { Paper } from '../types';

export const relations = {
  similar: '유사 논문', citing: '후속 연구', references: '선행 연구',
  kci_citing: 'KCI 후속 연구', kci_references: 'KCI 선행 연구',
};
type Relation = keyof typeof relations;
export interface Followup {
  attempt?: string;
  reason: string;
  stop_reason: string;
  steps: { action: Relation; status: string; new: number }[];
  additions: { title: string; year: string; url: string; via: Relation; seed_rank: number; excerpt?: string }[];
  evidence: { rank: number; excerpt: string; signal: 'negative' | 'uncertain' | 'unmarked' }[];
  needs_external: boolean;
}

const clip = (value: unknown, limit: number) =>
  typeof value === 'string' ? Array.from(value).slice(0, limit).join('') : '';

// Keep input order for citations. Never serialize arbitrary result metadata or a conversation.
export function publicSeeds(papers: Paper[]) {
  return papers.slice(0, 10).map(p => ({
    title: clip(p.title, 500), abstract: clip(p.abstract, 4000), year: clip(String(p.year ?? ''), 16),
    doi: clip(p.doi, 256), arxiv_id: clip(p.arxiv_id, 100), kci_id: clip(p.kci_id, 32),
    url: clip(p.url, 2048), source: clip(p.source, 80),
  }));
}

function safeLink(link: string) {
  try {
    const url = new URL(link);
    return url.protocol === 'https:' && !url.username && !url.password &&
      ['doi.org', 'arxiv.org', 'www.kci.go.kr'].includes(url.host);
  } catch { return false; }
}

export async function fetchFollowup(
  query: string, papers: ReturnType<typeof publicSeeds>, signal: AbortSignal,
  yearStart?: number | null, yearEnd?: number | null, learning?: LearningContext,
) {
  const { data } = await api.post<Followup>('/api/search/graph-followup', {
    query, papers, year_start: yearStart, year_end: yearEnd, ...(learning && { learning }),
  }, { signal, timeout: 15000 });
  const validRank = (rank: number) => Number.isInteger(rank) && rank >= 1 && rank <= papers.length;
  if (typeof data?.reason !== 'string' || typeof data.stop_reason !== 'string' ||
      typeof data.needs_external !== 'boolean' || !Array.isArray(data.steps) || data.steps.length > 3 ||
      !Array.isArray(data.evidence) || data.evidence.length > 3 ||
      !Array.isArray(data.additions) || data.additions.length > 6 ||
      data.steps.some(s => !Object.hasOwn(relations, s?.action) || typeof s.status !== 'string') ||
      data.evidence.some(e => !validRank(e?.rank) || typeof e.excerpt !== 'string' || !e.excerpt.trim() ||
        !papers[e.rank - 1].abstract.includes(e.excerpt) || !['negative', 'uncertain', 'unmarked'].includes(e.signal)) ||
      data.additions.some(a => !validRank(a?.seed_rank) || !safeLink(a.url) || typeof a.title !== 'string' ||
        !a.title.trim() || typeof a.year !== 'string' || (a.excerpt !== undefined && typeof a.excerpt !== 'string') ||
        !data.steps.some(s => s.action === a.via && s.status === 'ok'))) {
    throw new Error('Invalid local graph result');
  }
  return data;
}

const normalized = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// The original list can be longer than the seed budget and can gain references while we work.
export function uniqueAdditions(rows: Followup['additions'], papers: Paper[]) {
  const titles = new Set(papers.map(p => normalized(p.title)));
  const links = new Set<string>();
  for (const p of papers) {
    for (const id of [p.url, p.kci_id, p.arxiv_id, p.doi]) {
      if (typeof id === 'string' && id) links.add(id.toLowerCase());
    }
  }
  return rows.filter(row => {
    const title = normalized(row.title);
    const url = new URL(row.url);
    const id = url.searchParams.get('sereArticleSearchBean.artiId') ?? url.pathname.replace(/^\/(abs\/)?/, '');
    if (titles.has(title) || links.has(row.url.toLowerCase()) || links.has(id.toLowerCase())) return false;
    titles.add(title);
    links.add(row.url.toLowerCase());
    return true;
  });
}
