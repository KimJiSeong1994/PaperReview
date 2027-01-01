import { api } from './base';
import type { Experiment } from '../utils/experimentMath';
import type { EvidenceCard, EvidenceRef, Passage } from '../utils/projectEvidence';

export const statuses = {
  proposed: '검토 제안', adopted: '채택', deferred: '보류', rejected: '기각', experiment_result: '자체 실험 결과',
};
export const planFields = {
  hypothesis: '연구 가설', baseline: '비교 기준선', controls: '통제할 조건', success_criteria: '성공 기준',
};
export type ExperimentPlan = Record<keyof typeof planFields, string>;
export type CardLink = EvidenceRef & { key: string };
export type EvidenceDecision = {
  status: keyof typeof statuses;
  text: string;
  evidence: CardLink[];
};
export type LinkedPdf = { id: string; title: string; available: boolean };
export type Notebook = ExperimentPlan & {
  revision: number;
  documents: LinkedPdf[];
  cards: EvidenceCard[];
  comparison: string[];
  experiment?: Experiment;
  decisions: (EvidenceDecision & { created_at: string; plan: ExperimentPlan; experiment?: Experiment })[];
};
export interface EvidenceResults {
  search_info?: {
    mode: 'terms' | 'hybrid'; candidate_count: number;
    reason: 'ok' | 'unavailable' | 'busy' | 'too_long' | 'insufficient' | 'error';
  };
  question: string;
  sources: (EvidenceRef & {
    title: string; status: 'ready' | 'empty' | 'unavailable'; passages: Passage[];
  })[];
  answers: { text: string; citations: string[] }[];
}

const url = (id: string) => '/api/me/research-projects/' + encodeURIComponent(id) + '/workspace';
export const readWorkspace = async (id: string, signal: AbortSignal) =>
  (await api.get<Notebook>(url(id), { signal })).data;

// This endpoint only prepares local weights. It receives neither the question nor the sources.
export async function prepareWorkspaceSearch(id: string, signal: AbortSignal) {
  await api.post(url(id) + '/prepare-semantic', {}, { signal });
}

export const askWorkspace = async (
  id: string, sources: EvidenceRef[], question: string, synthesize: boolean, signal: AbortSignal, semantic = false,
) => (await api.post<EvidenceResults>(url(id) + '/query', {
  question, synthesize, ...(semantic && { semantic }), sources: sources.map(({ kind, id }) => ({ kind, id })),
}, { signal })).data;

export const cardLink = ({ kind, id, key }: EvidenceCard): CardLink => ({ kind, id, key });
export function workspaceBody(book: Notebook, decision?: EvidenceDecision) {
  return {
    hypothesis: book.hypothesis, baseline: book.baseline, controls: book.controls,
    success_criteria: book.success_criteria,
    document_ids: book.documents.map(d => d.id), comparison: book.comparison,
    cards: book.cards.map(c => ({ ...cardLink(c), note: c.note })),
    ...(book.experiment && { experiment: book.experiment }),
    ...(decision && { decision }),
  };
}
export const saveWorkspace = async (id: string, book: Notebook, decision?: EvidenceDecision) =>
  (await api.put<Notebook>(url(id), workspaceBody(book, decision), { params: { revision: book.revision } })).data;
