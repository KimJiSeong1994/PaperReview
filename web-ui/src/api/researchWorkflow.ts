import type { EvidenceRef } from '../utils/projectEvidence';
import { groups, type TrialKey } from '../components/home/labTools';
import { api } from './base';

export interface WorkflowInput {
  revision: number;
  project_revision: number;
  goal: string;
  source_keys: string[];
  sources: EvidenceRef[];
  semantic: boolean;
  use_experiment: boolean;
  benchmark_id: string | null;
  direction: '' | 'higher' | 'lower';
  minimum_gain: string;
  repetitions: number;
}

export type WorkflowReceipt = {
  protocol: 'research-workflow-v1';
  receipt_id: string;
  revision: number;
  project_revision: number;
  status: 'ready' | 'blocked' | 'review';
  summary: string;
  steps: {
    tool: 'scope' | 'retrieve' | 'compare' | 'design' | 'measure' | 'verify' | 'decide';
    status: 'done' | 'held'; message: string;
  }[];
  blockers: string[];
  next: { tool: TrialKey; label: string; reason: string };
  action: 'pin' | 'propose' | 'none';
  evidence: (EvidenceRef & {
    key: string; saved: boolean; title: string; text: string; type: string;
    page: number | null; table: string | null; row: string | null;
    column: string | null; verification: string | null;
  })[];
  search_info: { mode: 'terms' | 'hybrid'; reason: string; candidate_count: number } | null;
  comparison: {
    status: 'conditional' | 'hold'; reason: string; baseline: string; candidate: string;
    metric: string; unit: string; delta: string | null; relative: string | null;
  } | null;
  design: { hypothesis: string; controls: string; success_criteria: string; risk: string; falsifier: string; repetitions: number } | null;
  measurement: {
    status: 'met' | 'missed' | 'pending'; completed: number; planned: number;
    baseline_mean: string | null; candidate_mean: string | null; delta: string | null;
    improved: number; declined: number; tied: number; reason: string;
  } | null;
  verification: {
    benchmark_id: string;
    status: 'entailed' | 'undetermined' | 'inconsistent' | 'refuted';
    lean_status: 'verified' | 'unavailable' | 'error'; lean_version: string | null;
    criteria: { symbol: string; label: string; met: boolean }[];
  } | null;
  external_calls: 0;
};

export type Advance = { action: 'pin' | 'propose'; revision: number; proposal_id: string | null };
const path = (projectId: string) => '/api/me/research-projects/' + encodeURIComponent(projectId) + '/workspace/agent/workflow';

export async function runWorkflow(projectId: string, input: WorkflowInput, signal: AbortSignal) {
  const { data } = await api.post<WorkflowReceipt>(path(projectId), input, { signal });
  // Only accept an action bound to this exact workspace, evidence set and request.
  if (data.protocol !== 'research-workflow-v1' || !/^[a-f0-9]{64}$/.test(data.receipt_id)
    || data.revision !== input.revision || data.project_revision !== input.project_revision || data.external_calls !== 0
    || !['ready', 'blocked', 'review'].includes(data.status) || !['pin', 'propose', 'none'].includes(data.action)
    || !Array.isArray(data.steps) || data.steps[0]?.tool !== 'scope' || data.steps.at(-1)?.tool !== 'decide'
    || !Array.isArray(data.blockers) || !groups.some(group => group.tools.some(tool => tool.id === data.next?.tool))
    || (data.action !== 'none' && (input.use_experiment || input.benchmark_id !== null))
    || Boolean(data.search_info) !== Boolean(input.sources.length)
    || Boolean(data.measurement) !== input.use_experiment || Boolean(data.verification) !== Boolean(input.benchmark_id)
    || (data.verification && !Array.isArray(data.verification.criteria))
    || !Array.isArray(data.evidence) || data.evidence.length > 2
    || new Set(data.evidence.map(e => e.key)).size !== data.evidence.length
    || data.evidence.some(e => !/^[a-f0-9]{64}$/.test(e.key) || typeof e.saved !== 'boolean'
      || (!input.source_keys.includes(e.key) && !input.sources.some(s => s.kind === e.kind && s.id === e.id)))
    || (input.source_keys.length === 2 && !input.sources.length
      && (data.evidence.length !== 2 || data.evidence.some((e, i) => e.key !== input.source_keys[i] || !e.saved)))
    || (data.verification && data.verification.benchmark_id !== input.benchmark_id)
    || (data.action === 'pin' && (data.status !== 'review' || !data.evidence.some(e => !e.saved)))
    || (data.action === 'propose' && (data.status !== 'ready' || data.blockers.length || !data.design
      || data.comparison?.status !== 'conditional'
      || data.evidence.length !== 2 || data.evidence.some(e => !e.saved || e.verification !== 'verified')))) {
    throw new Error('Invalid workflow receipt');
  }
  return data;
}

export async function advanceWorkflow(projectId: string, input: WorkflowInput, receipt: WorkflowReceipt, signal: AbortSignal) {
  if (receipt.action === 'none') throw new Error('No action');
  const { data } = await api.post<Advance>(path(projectId) + '/advance', {
    ...input, receipt_id: receipt.receipt_id, confirm: true,
  }, { signal });
  if (data.action !== receipt.action || (data.action === 'propose' && (!data.proposal_id || data.revision !== input.revision))
    || (data.action === 'pin' && (data.revision !== input.revision + 1 || data.proposal_id !== null))) {
    throw new Error('Invalid workflow action receipt');
  }
  return data;
}
