import { api } from './base';
import type { ExperimentPlan, Notebook } from './projectWorkspace';
import type { Experiment, analyzePair } from '../utils/experimentMath';

export type ReviewInput = {
  source_keys: string[]; goal: string; direction: Experiment['direction'];
  minimum_gain: string; repetitions: number; use_ai: boolean;
};
export type ReplayInput = {
  baseline: string; candidate: string; reference: string; predictions: string;
  minimum_gain: string; max_null_drop: string; max_latency_increase: string;
};
type Slice = {
  question_type: string; count: number; baseline: string; candidate: string; delta: string;
  baseline_correct: number; candidate_correct: number;
};
export type Replay = {
  baseline: string; candidate: string;
  result: {
    dataset_version: string; split: string; count: number; overall: Slice; slices: Slice[];
    latency: null | { baseline_ms: string; candidate_ms: string; relative: string | null };
    verdict: 'met' | 'missed' | 'pending'; reasons: string[];
    limits: Pick<ReplayInput, 'minimum_gain' | 'max_null_drop' | 'max_latency_increase'>;
    reference_sha256: string; predictions_sha256: string;
  };
};
export type Review = {
  goal: string; source_keys: string[]; pair: ReturnType<typeof analyzePair>;
  plan: ExperimentPlan & { experiment: Experiment }; can_apply: boolean;
  locations: { table?: string; page?: number; row?: string; column?: string }[];
  advice: { mode: 'model' | 'fallback' | 'rules'; risk: string; falsifier: string; next_step: string };
};
export type Proposal = {
  id: string; revision: number; created_at: string; status: 'pending' | 'approved' | 'rejected';
} & ({ kind: 'review'; details: Review } | { kind: 'replay'; details: Replay });

const url = (id: string) => '/api/me/research-projects/' + encodeURIComponent(id) + '/workspace/agent';
export async function getProposals(id: string, signal: AbortSignal) {
  return (await api.get<{ proposals: Proposal[] }>(url(id), { signal })).data.proposals;
}
export async function propose(id: string, revision: number, input: ReviewInput | ReplayInput) {
  const path = 'goal' in input ? '/review' : '/replay';
  return (await api.post<Proposal>(url(id) + path, { revision, ...input })).data;
}
export async function resolveProposal(id: string, revision: number, proposal: Proposal, approve: boolean) {
  const path = url(id) + '/' + encodeURIComponent(proposal.id) + (approve ? '/approve' : '/reject');
  return (await api.post<{ proposal: Proposal; workspace: Notebook }>(path, { revision, confirm: true })).data;
}
