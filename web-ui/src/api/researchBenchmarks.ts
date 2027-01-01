import { api } from './base';
import type { Notebook } from './projectWorkspace';

export type Mode = 'tfidf' | 'minilm' | 'e5' | 'hybrid' | 'embedding';
export type SearchPath = 'lexical' | 'incumbent5' | 'incumbent' | 'hybrid';
export type Discovery = {
  k: number; judged_multiple: number;
  near_ties?: { version: 'ko-bigram-v1'; swaps: number; wins: number; losses: number; top1: number };
  paths: Record<SearchPath, {
    depth: number; top1: number; top5: number; topk: number; any1: number; any5: number; anyk: number; mrr: number;
  }>;
  paired: { wins: number; losses: number; delta_pp: number; ci_low_pp: number; ci_high_pp: number; p_value: number };
};
export type CaseReview = {
  near_tie_swap?: boolean;
  ranking?: Record<SearchPath, { rank: number | null; relevant_rank: number | null }>;
  position: number; outcome: 'both' | 'win' | 'loss' | 'neither';
  eligible: boolean; reranked: boolean; lexical_hit: boolean; shortlist_hit: boolean;
  baseline_abstained: boolean; candidate_abstained: boolean;
};
export type ErrorAudit = {
  eligible: number; reranked: number; lexical_misses: number; baseline_abstentions: number;
  candidate_abstentions: number; retrieved: number; missed_shortlist: number;
  within_shortlist_misses: number; distinct_targets: number;
  by_outcome: Record<CaseReview['outcome'], number>; warnings: string[];
};
export type BenchmarkPlan = {
  case_review?: boolean; title: string; mode: Mode; top_k: number; threshold: string; minimum_gain: string;
  max_latency_increase: string; max_seconds: number; source_run_id: string | null;
};
export type Inputs = { revision: number; program: BenchmarkPlan; corpus: string; queries: string };
export type Quote = {
  judged_multiple?: number; protocol?: string; quote_id: string; program: BenchmarkPlan; model_version: string; baseline: string;
  documents: number; questions: number; routed: number; corpus_sha256: string; queries_sha256: string;
  budget: { max_calls: number; max_tokens: number; max_cost_microusd: number; usd_per_million: string | null };
};
export type Caps = { allow_external: boolean; max_cost_microusd: number; max_tokens: number };
export type PairedResult = {
  audit?: ErrorAudit; discovery?: Discovery;
  count: number; baseline_correct: number; candidate_correct: number; wins: number; losses: number;
  both_correct: number; both_wrong: number; delta_pp: number; ci_low_pp: number; ci_high_pp: number;
  p_value: number; confidence_method: string; baseline_p95_ms: number; candidate_p95_ms: number;
  latency_change_pct: number | null; verdict: 'supported' | 'missed' | 'inconclusive'; reasons: string[];
  hypothesis: { question: string; change: string; control: string; falsifier: string };
};
export type Benchmark = {
  id: string; created_at: string; updated_at: string; revision: number;
  status: 'running' | 'completed' | 'stopped' | 'failed' | 'expired';
  details: Quote & {
    result: PairedResult | null; recorded: boolean; completed_pairs: number; reason: string; setup_ms?: number;
    usage: { calls: number; tokens: number; cost_microusd: number; pending: null | { tokens: number; cost_microusd: number } };
  };
};
export type Providers = { hybrid?: boolean; e5?: boolean; minilm: boolean; embedding: { enabled: boolean; model: string; usd_per_million: string | null } };
const path = (id: string) => '/api/me/research-projects/' + encodeURIComponent(id) + '/workspace/agent/benchmarks';
export async function listBenchmarks(id: string, signal: AbortSignal) {
  return (await api.get<{ providers: Providers; benchmarks: Benchmark[] }>(path(id), { signal })).data;
}
export async function quoteBenchmark(id: string, input: Inputs) {
  return (await api.post<Quote>(path(id) + '/quote', input)).data;
}
export async function startBenchmark(id: string, input: Inputs, quoteId: string, caps: Caps) {
  return (await api.post<Benchmark>(path(id) + '/start', { ...input, quote_id: quoteId, confirm: true, ...caps })).data;
}
export async function resolveBenchmark(id: string, revision: number, key: string, action: 'record' | 'stop') {
  return (await api.post<{ benchmark: Benchmark; workspace?: Notebook }>(
    path(id) + '/' + encodeURIComponent(key) + '/' + action, { revision, confirm: true },
  )).data;
}

export async function getBenchmarkCases(id: string, benchmark: string) {
  return (await api.get<{ cases: CaseReview[] }>(
    path(id) + '/' + encodeURIComponent(benchmark) + '/cases',
  )).data.cases;
}
