import { api } from './base';
import type { Notebook } from './projectWorkspace';

export type Mode = 'tfidf' | 'minilm' | 'embedding';
export type BenchmarkPlan = {
  title: string; mode: Mode; top_k: number; threshold: string; minimum_gain: string;
  max_latency_increase: string; max_seconds: number; source_run_id: string | null;
};
export type Inputs = { revision: number; program: BenchmarkPlan; corpus: string; queries: string };
export type Quote = {
  quote_id: string; program: BenchmarkPlan; model_version: string; baseline: string;
  documents: number; questions: number; routed: number; corpus_sha256: string; queries_sha256: string;
  budget: { max_calls: number; max_tokens: number; max_cost_microusd: number; usd_per_million: string | null };
};
export type Caps = { allow_external: boolean; max_cost_microusd: number; max_tokens: number };
export type PairedResult = {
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
export type Providers = { minilm: boolean; embedding: { enabled: boolean; model: string; usd_per_million: string | null } };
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
