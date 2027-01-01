import { cardLink, type EvidenceDecision, type Notebook } from '../api/projectWorkspace';
import { verifiedCell, type EvidenceCard } from './projectEvidence';

export const stances = ['가설 지지', '반대 근거', '근거 부족'] as const;
export type ClaimDraft = {
  claim: string; basis: string; limit: string;
  stance: typeof stances[number] | ''; keys: string[];
};
export const blankClaim: ClaimDraft = { claim: '', basis: '', limit: '', stance: '', keys: [] };

function original(card: EvidenceCard) {
  const p = card.passage;
  if (!p?.text.trim() || p.key !== card.key) return false;
  if (card.kind === 'document') return p.type === 'document' && !!p.page && p.page > 0;
  return card.kind === 'review' && (verifiedCell(card, p)
    || (p.type === 'verbatim' && !!p.paper_id && p.verification_status === 'verified'));
}

export function claimReview(book: Notebook, saved: Notebook, draft: ClaimDraft) {
  const cards = book.cards.filter(c => original(c) && saved.cards.some(s =>
    s.kind === c.kind && s.id === c.id && s.key === c.key && original(s)));
  const selected = cards.filter(c => draft.keys.includes(c.key));
  const missing = selected.length !== draft.keys.length;
  const pair = book.experiment?.source_keys ?? [];
  const pairMissing = pair.some(key => !draft.keys.includes(key));
  const { claim, basis, limit, stance } = draft;
  // A researcher's reading of a source is a proposal, never an automatic adoption.
  const decision: EvidenceDecision = {
    status: stance === '근거 부족' ? 'deferred' : 'proposed',
    text: ['[원문 대조 · ' + stance + ']', '가설 · ' + claim.trim(),
      '판단 근거 · ' + basis.trim(), '해석의 한계 · ' + limit.trim()].join('\n'),
    evidence: selected.map(cardLink),
  };
  const ready = !missing && !pairMissing && selected.length > 0 && selected.length <= 4
    && !!stance && !!claim.trim() && !!basis.trim() && !!limit.trim() && decision.text.length <= 2000;
  return { cards, selected, missing, pairMissing, decision, ready };
}
