import { api } from './base';
import type { Notebook } from './projectWorkspace';

export type ArgumentInput = {
  revision: number; title: string; labels: Record<string, string>; premises: string[];
  conclusion: string; benchmark_id: string | null;
};
export type LogicStatus = 'entailed' | 'refuted' | 'undetermined' | 'inconsistent';
type Values = Record<string, boolean> | null;
export type CheckedArgument = ArgumentInput & {
  check_id: string; status: LogicStatus; lean_status: 'verified' | 'unavailable' | 'error'; lean_version: string | null;
  variables: string[]; witness: Values; counterexample: Values; used_premises: number[]; warnings: string[];
  facts: { symbol: string; op: 'ge' | 'le' | 'gt' | 'lt'; left: string; right: string }[];
  source: string; source_sha256: string;
};
export type LogicHistory = {
  available: boolean;
  checks: { id: string; title: string; status: LogicStatus; created_at: string }[];
};
const path = (project: string) => '/api/me/research-projects/' + encodeURIComponent(project) + '/workspace/agent/logic';
export async function logicHistory(id: string, signal: AbortSignal) {
  return (await api.get<LogicHistory>(path(id), { signal })).data;
}
export async function savedCheck(id: string, check: string) {
  return (await api.get<CheckedArgument>(path(id) + '/' + encodeURIComponent(check))).data;
}
export async function checkLogic(id: string, body: ArgumentInput) {
  return (await api.post<CheckedArgument>(path(id) + '/check', body)).data;
}
export async function recordLogic(id: string, body: ArgumentInput, check: string) {
  return (await api.post<{ check: CheckedArgument; workspace: Notebook }>(path(id) + '/record', {
    ...body, check_id: check, confirm: true,
  })).data;
}
