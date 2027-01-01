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

export type SearchProgram = {
  title: string; baseline: string; candidate: string; model_version: string; router_version: string;
  thresholds: string[]; strategy: 'adaptive' | 'fixed';
  minimum_gain: string; max_null_drop: string; max_latency_increase: string;
  max_candidates: number; max_seconds: number; max_evaluations: number; patience: number;
};
export type SearchTrial = {
  threshold: string; count: number; routed: number; baseline_correct: number; candidate_correct: number;
  delta: string; null_delta: string; baseline_ms: string; candidate_ms: string; latency_change: string;
  verdict: 'met' | 'missed'; reasons: string[];
};
export type SearchRun = {
  id: string; revision: number; created_at: string; updated_at: string;
  status: 'draft' | 'queued' | 'running' | 'paused' | 'completed' | 'expired' | 'stopped' | 'failed';
  details: {
    version: number; program: SearchProgram; evaluator: string;
    manifest: { dataset_version: string; explore_count: number; confirm_count: number;
      reference_sha256: string; predictions_sha256: string };
    phase: 'explore' | 'confirm'; best_threshold: string | null; evaluated_rows: number;
    trials: (SearchTrial & { rationale: string; kept: boolean })[]; confirmation: SearchTrial | null;
    recorded: boolean; search_end?: string; reason: string; deadline_at: string | null; draft_expires_at: string;
    events: { action: string; at: string }[];
  };
};
export type SearchAction = 'start' | 'pause' | 'resume' | 'stop' | 'record';
export async function listRuns(id: string, signal: AbortSignal) {
  return (await api.get<{ runs: SearchRun[] }>(url(id) + '/runs', { signal })).data.runs;
}
export async function draftRun(id: string, revision: number, program: SearchProgram, reference: string, predictions: string) {
  return (await api.post<SearchRun>(url(id) + '/runs', { revision, program, reference, predictions })).data;
}
export async function actOnRun(id: string, revision: number, run: SearchRun, action: SearchAction) {
  return (await api.post<{ run: SearchRun; workspace?: Notebook }>(
    url(id) + '/runs/' + encodeURIComponent(run.id) + '/' + action,
    { revision, version: run.details.version, confirm: true },
  )).data;
}
