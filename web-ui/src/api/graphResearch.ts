import { api } from './base';
import type { SavedPaper } from '../components/mypage/types';

type GraphStep = {
  step: number; action: string; status: string; new: number;
  linked_existing?: number;
  recovery?: 'missing_phrase' | 'missing_direction';
};
type GraphEdge = {
  from: string; to: string; relation: 'CITES' | 'SIMILAR_TO';
  direction: 'citing' | 'references' | 'similar'; basis: 'index_candidate';
};
export interface GraphPassage {
  paper_key: string;
  excerpt: string;
  location: string;
  path?: GraphEdge[];
  start?: number;
  end?: number;
  signal?: 'unmarked' | 'negative' | 'uncertain';
}
type GraphPaper = SavedPaper & { result_key: string; abstract?: string; graph_path?: GraphEdge[] };

export interface GraphSearch {
  papers: GraphPaper[];
  answer?: { paper_key: string; quote: string }[];
  metadata: {
    policy: string;
    trace: GraphStep[];
    stop_reason: string;
    evidence: GraphPassage[];
    evidence_status: string;
    evidence_version?: number;
    answer_status?: string;
    review_reasons?: string[];
  };
}

export type Direction = 'citing' | 'references';
interface Citation {
  kci_id: string;
  title: string;
  year: string;
  hop: number;
  path: { citing: string; cited: string; how: string }[];
  evidence: { field: string; excerpt: string };
}

export interface Citations {
  screened_direct?: number;
  direct_pool_truncated?: boolean;
  candidates_examined?: number;
  status: string;
  direction: Direction;
  seed: { kci_id: string } | null;
  direct: Citation[];
  indirect: Citation[];
  stop_reason: string;
}

export async function graphSupport(signal: AbortSignal) {
  const { data } = await api.get<{ capabilities?: string[] }>('/api/version', { signal, timeout: 5000 });
  const caps = data?.capabilities;
  if (!Array.isArray(caps)) return null;
  const manual = caps.includes('graph_agentic');
  const adaptive = manual && caps.includes('graph_followup');
  const learning = caps.includes('graph_learning_settings') || (adaptive && caps.includes('graph_learning'));
  return manual || learning ? { manual, adaptive, learning } : null;
}

function validPath(paper: GraphPaper, trace: GraphStep[]) {
  const path = paper.graph_path ?? [];
  if (!Array.isArray(path) || path.length > 2) return false;
  const seen = new Set<string>();
  let last = -1;
  for (const [i, edge] of path.entries()) {
    if (!edge || !['citing', 'references', 'similar'].includes(edge.direction)
      || edge.relation !== (edge.direction === 'similar' ? 'SIMILAR_TO' : 'CITES')
      || edge.basis !== 'index_candidate' || typeof edge.from !== 'string' || !edge.from.trim()
      || typeof edge.to !== 'string' || !edge.to.trim() || edge.from === edge.to || seen.has(edge.to)
      || (i > 0 && path[i - 1].to !== edge.from)) return false;
    seen.add(edge.from);
    last = trace.findIndex((step, index) => index > last && step.action === edge.direction);
    if (last < 0) return false;
  }
  return !path.length || path.at(-1)?.to === paper.result_key;
}

function validEvidence(data: GraphSearch) {
  const { evidence, trace, review_reasons: reasons } = data.metadata;
  if (reasons !== undefined && (!Array.isArray(reasons) || reasons.some(r => typeof r !== 'string'))) return false;
  if (evidence.length > 6 || data.papers.some(paper => !validPath(paper, trace))) return false;
  const seen = new Set<string>();
  return evidence.every(item => {
    const paper = data.papers.find(p => p.result_key === item?.paper_key);
    if (!paper || typeof paper.abstract !== 'string' || seen.has(item.paper_key)) return false;
    seen.add(item.paper_key);
    const { start, end, excerpt, signal } = item;
    // The server counts Unicode code points. JavaScript string offsets count UTF-16 units.
    const chars = Array.from(paper.abstract);
    if (item.location !== 'abstract' || typeof excerpt !== 'string' || !excerpt.trim()
      || typeof start !== 'number' || typeof end !== 'number' || !Number.isInteger(start)
      || !Number.isInteger(end) || start < 0 || end > chars.length || end <= start || end - start > 500
      || chars.slice(start, end).join('') !== excerpt
      || !signal || !['unmarked', 'negative', 'uncertain'].includes(signal)) return false;
    const steps = paper.graph_path ?? [];
    return Array.isArray(item.path) && item.path.length === steps.length && item.path.every((edge, i) =>
      edge?.from === steps[i].from && edge.to === steps[i].to && edge.direction === steps[i].direction
      && edge.relation === steps[i].relation && edge.basis === steps[i].basis);
  });
}

export async function exploreQuestion(query: string, signal: AbortSignal) {
  const { data } = await api.post<GraphSearch>('/api/deep-search', {
    query, graph_agentic: true, save_papers: false, max_results: 6,
  }, { signal });
  if (data?.metadata?.policy !== 'graph_agentic' || !Array.isArray(data.papers)
    || !Array.isArray(data.metadata.trace) || !Array.isArray(data.metadata.evidence)
    || (data.answer !== undefined && !Array.isArray(data.answer))
    || data.papers.some(p => typeof p?.result_key !== 'string' || !p.result_key.trim() || typeof p.title !== 'string')
    || data.metadata.trace.some(step => typeof step?.action !== 'string' || !Number.isInteger(step.new))
    || new Set(data.papers.map(p => p.result_key)).size !== data.papers.length
    || ![1, 2].includes(data.metadata.evidence_version ?? 1)
    || (data.metadata.evidence_version === 2 && !validEvidence(data))) {
    throw new Error('Unrecognized graph response');
  }
  return data;
}

export const validKciId = (id: unknown): id is string =>
  typeof id === 'string' && /^ART[0-9]{9}$/.test(id) && id !== 'ART000000000';

export async function exploreCitations(kciId: string, direction: Direction, query: string, signal: AbortSignal) {
  const { data } = await api.post<Citations>('/api/search/kci-citations', {
    kci_id: kciId, direction, limit: 5, max_hops: 2, doi_only: true, query,
  }, { signal });
  if (data?.direction !== direction || (data.seed && data.seed.kci_id !== kciId)
    || (data.screened_direct !== undefined && (!Number.isInteger(data.screened_direct)
      || data.screened_direct < 0 || data.screened_direct > 64))
    || (data.direct_pool_truncated !== undefined && typeof data.direct_pool_truncated !== 'boolean')
    || (data.direct_pool_truncated && data.screened_direct !== 64)
    || !Array.isArray(data.direct) || !Array.isArray(data.indirect)) {
    throw new Error('Unrecognized citation response');
  }
  if (data.status === 'ok') {
    if (!data.seed) throw new Error('Missing seed');
    for (const [i, papers] of [data.direct, data.indirect].entries()) {
      for (const paper of papers) {
        let current = kciId;
        if (paper.hop !== i + 1 || paper.path.length !== paper.hop) throw new Error('Invalid hop');
        for (const edge of paper.path) {
          const from = direction === 'citing' ? edge.cited : edge.citing;
          const to = direction === 'citing' ? edge.citing : edge.cited;
          if (edge.how !== 'doi' || from !== current || !validKciId(to) || to === current || to === kciId) {
            throw new Error('Invalid citation path');
          }
          current = to;
        }
        if (current !== paper.kci_id || !paper.evidence?.excerpt) throw new Error('Missing source');
      }
    }
  }
  return data;
}
