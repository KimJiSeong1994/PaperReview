import { api } from './base';

export const severities = { critical: '치명', major: '중요', minor: '경미' };
export const replies = { open: '미처리', fixed: '반영', rebutted: '반박', deferred: '보류' };
export const answers = { yes: '예', no: '아니오', na: '해당 없음' };
export type Severity = keyof typeof severities;
export type Team = 'advisor' | 'peer';
export interface Reply { status: keyof typeof replies; note: string }
export interface Claim {
  id: string; text: string; evidence: string[]; quote: string; page: number | null;
  /** The author's own evidence, in their words: a table, a result file, a condition. */
  support: string;
}
export interface LintItem { check: string; severity: Severity; comment: string; quote: string; page: number | null; claim?: string }
export interface Finding {
  id: string; role: string; check: string; severity: Severity; quote: string; comment: string; suggestion: string;
  basis: 'verified' | 'inferred'; page: number | null;
  /** null = no quote or no readable draft; false = the current draft no longer has the sentence. */
  present: boolean | null;
  response: Reply;
}
export interface Round {
  id: string; team: Team; label: string; summary: string; created_at: string;
  /** false = this round reviewed another version of the draft. */
  current: boolean;
  findings: Finding[];
}
export interface CheckItem {
  id: string; text: string; why: string; source: string; url: string; answer: '' | keyof typeof answers; note: string;
}
export interface Manuscript {
  revision: number;
  profile: string;
  profiles: { id: string; label: string; blind: boolean }[];
  /** '' follows the submission type. */
  blind: '' | 'yes' | 'no';
  /** What is in effect for the saved record. Read only. */
  blind_review: boolean;
  roles: Record<Team, { id: string; label: string }[]>;
  message: string;
  document: { id: string; title: string; available: boolean; page_count: number; char_count: number } | null;
  claims: Claim[];
  lint: LintItem[];
  rounds: Round[];
  checklist: CheckItem[];
}
export interface ManuscriptPatch {
  document_id?: string;
  profile?: string;
  blind?: Manuscript['blind'];
  message?: string;
  claims?: Omit<Claim, 'page'>[];
  checklist?: Record<string, Pick<CheckItem, 'answer' | 'note'>>;
  responses?: Record<string, Reply>;
}

const url = (id: string) => '/api/me/research-projects/' + encodeURIComponent(id) + '/manuscript';
export const readManuscript = async (id: string, signal: AbortSignal) =>
  (await api.get<Manuscript>(url(id), { signal })).data;
export const saveManuscript = async (id: string, revision: number, patch: ManuscriptPatch) =>
  (await api.put<Manuscript>(url(id), patch, { params: { revision } })).data;
export const removeRound = async (id: string, roundId: string, revision: number) =>
  (await api.delete<Manuscript>(url(id) + '/rounds/' + encodeURIComponent(roundId), { params: { revision } })).data;

const claimBody = ({ id, text, evidence, support, quote }: Claim) =>
  ({ id, text: text.trim(), evidence, support: support.trim(), quote: quote.trim() });
const answerBody = ({ answer, note }: CheckItem) => ({ answer, note: note.trim() });
const replyBody = ({ response }: Finding): Reply => ({ status: response.status, note: response.note.trim() });
const differ = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/** Only the fields an edited copy changed. The server keeps every omitted field. */
export function manuscriptPatch(saved: Manuscript, edited: Manuscript): ManuscriptPatch {
  const patch: ManuscriptPatch = {};
  const document = edited.document?.id ?? '';
  if (document !== (saved.document?.id ?? '')) patch.document_id = document;
  if (edited.profile !== saved.profile) patch.profile = edited.profile;
  if (edited.blind !== saved.blind) patch.blind = edited.blind;
  if (edited.message.trim() !== saved.message) patch.message = edited.message.trim();
  const claims = edited.claims.map(claimBody);
  if (differ(claims, saved.claims.map(claimBody))) patch.claims = claims;
  const answered = new Map(saved.checklist.map(item => [item.id, answerBody(item)]));
  const items = edited.checklist.filter(item => differ(answerBody(item), answered.get(item.id)));
  if (items.length) patch.checklist = Object.fromEntries(items.map(item => [item.id, answerBody(item)]));
  const before = new Map(saved.rounds.flatMap(r => r.findings).map(f => [f.id, replyBody(f)]));
  const changed = edited.rounds.flatMap(r => r.findings).filter(f => differ(replyBody(f), before.get(f.id)));
  if (changed.length) patch.responses = Object.fromEntries(changed.map(f => [f.id, replyBody(f)]));
  return patch;
}
