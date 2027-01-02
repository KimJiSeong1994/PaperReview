import { replies, severities, type Finding, type Manuscript, type Round, type Severity, type Team } from '../api/projectManuscript';
import { plainMarkdown } from './plainMarkdown';
import type { EvidenceCard } from './projectEvidence';

export const teams: Record<Team, string> = { advisor: 'AI 지도 검토', peer: 'AI 동료 심사' };
/** Comments of a venue's own reviewers, copied in by the author. Never labelled as AI work. */
export const EXTERNAL = '투고처 심사 의견';
export const isExternal = (finding: Finding) => finding.role === 'external';
export const bases = { verified: '에이전트가 대조함', inferred: '추론' };
export const GONE = '인용문이 현재 원고에 없음';
export const levels = Object.keys(severities) as Severity[];

export const tally = (items: { severity: Severity }[]) =>
  levels.map(level => `${severities[level]} ${items.filter(item => item.severity === level).length}건`).join(' · ');

export const openFindings = (rounds: Manuscript['rounds']) =>
  rounds.flatMap(round => round.findings).filter(finding => finding.response.status === 'open');

/** Answered as fixed although the quoted sentence is still in the draft. */
export const unchanged = (finding: Finding) => finding.response.status === 'fixed' && finding.present === true;

export const roleLabel = (record: Manuscript, team: Team, role: string) =>
  role === 'external' ? EXTERNAL : record.roles[team].find(item => item.id === role)?.label ?? role;

/** Several cards can come from one paper, so the title is followed by the place and the start of the excerpt. */
export function cardTitle(key: string, cards?: EvidenceCard[]): string {
  if (!cards) return '제목을 불러오지 못한 근거';
  const card = cards.find(item => item.key === key);
  if (!card) return '근거 노트에 없음';
  const passage = card.passage;
  return [card.title || '원문 확인 불가', passage?.page && `p.${passage.page}`,
    passage && Array.from(passage.text).slice(0, 40).join('')].filter(Boolean).join(' · ');
}

// Exported text comes from drafts, agents and pasted reviews, so a bare address must not become a link.
// Entities and escapes do not prevent it: a renderer decodes them first and links the result. Code is never linked,
// and the address stays readable and can be copied. An escape inside the address is undone, as code shows it as typed.
// The address ends at an escaped pipe or backslash: undone inside a table cell, either would close the cell.
const ADDRESS = /(?:https?:\/\/|www\.)(?:\\[^`\\|]|[^\s`\\])+|(?:\\_|[\w.+-])+@(?:\\_|[\w.-])+\.(?:\\_|[\w-])+/gi;
const code = (address: string) => '`' + address.replace(/\\([\\*_{}[\]()#!~$])/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') + '`';
// A line of "---" or "===" would turn the text above it into a heading, "- " or "1." would start a list,
// and ":-:" would start a table.
const plain = (text: string) => plainMarkdown(text).replace(/\$/g, () => '\\$').replace(ADDRESS, code)
  .replace(/^[-+=:]/, '\\$&').replace(/^(\d+)\./, '$1\\.');
const roundName = (round: Round) => plain(round.label) || '이름 없는 회차';

/** The whole record as Markdown. */
export function manuscriptMarkdown(project: string, record: Manuscript, evidence: (key: string) => string): string {
  const row = (cells: (string | number)[]) => '| ' + cells.map(cell => plain(String(cell)) || '—').join(' | ') + ' |';
  const page = (value: number | null) => value ? 'p.' + value : '';
  const external = record.rounds.filter(round => round.findings.some(isExternal));
  const lines = ['# 원고 검토 기록 · ' + plain(project), '',
    'AI 에이전트 팀의 검토 기록이며 사람이 한 심사가 아닙니다.'
      + (external.length ? ` ‘${EXTERNAL}’ 절은 투고처의 심사 의견을 옮긴 것입니다.` : ''), '',
    '- 원고 · ' + (plain(record.document?.title ?? '') || '본문 없음'),
    '- 핵심 메시지 · ' + (plain(record.message) || '미작성'), '', '## 핵심 주장', ''];
  record.claims.forEach((claim, i) => {
    lines.push(`${i + 1}. ${plain(claim.text)}`);
    if (claim.quote) lines.push(`   - 원고 문장 · ${plain(claim.quote)} (${page(claim.page) || '현재 원고에서 찾지 못함'})`);
    if (claim.support) lines.push('   - 내 자료의 근거 · ' + plain(claim.support));
    for (const key of claim.evidence) lines.push('   - 근거 · ' + plain(evidence(key)));
  });
  if (!record.claims.length) lines.push('기록한 주장이 없습니다.');
  function table(round: Round, include: (finding: Finding) => boolean) {
    const version = !record.document?.available ? '판본 확인 불가' : round.current ? '' : '이전 판본에서 검토';
    lines.push(row(['번호', '심각도', '역할', '대조', '쪽', '인용', '의견', '제안', '판본', '답변 상태', '답변']), '|' + ' --- |'.repeat(11));
    round.findings.forEach((f, i) => include(f) && lines.push(row([i + 1, severities[f.severity],
      roleLabel(record, round.team, f.role), isExternal(f) ? '' : bases[f.basis], page(f.page), f.quote, f.comment, f.suggestion,
      [version, f.present === false && GONE].filter(Boolean).join(' · '), replies[f.response.status], f.response.note])));
  }
  for (const round of record.rounds.filter(item => !item.findings.every(isExternal))) {
    lines.push('', `## ${teams[round.team]} · ${roundName(round)} · ${round.created_at.slice(0, 10)}`, '');
    if (round.summary) lines.push(plain(round.summary), '');
    table(round, finding => !isExternal(finding));
  }
  if (external.length) lines.push('', '## ' + EXTERNAL);
  for (const round of external) {
    lines.push('', `### ${roundName(round)} · ${round.created_at.slice(0, 10)}`, '');
    if (round.summary && round.findings.every(isExternal)) lines.push(plain(round.summary), '');
    table(round, isExternal);
  }
  return lines.join('\n') + '\n';
}

/** Answers to the venue's reviewers only, one section per round. Line breaks of comments and notes are kept. */
// A re-check by an agent starts its note with "반영 점검(". That is a verdict for the author, not part of the reply
// to the venue, so the letter stops at that line. Other spellings of the mark ("반영점검 (", "- 반영 점검:") count too.
const RECHECK = /^[^\p{L}\p{N}\r\n]*반영\s*점검[^\r\n]{0,12}?[(（:：]/mu;
const reply = (note: string) => note.normalize('NFC').split(RECHECK)[0].trim();

/** The venue comments whose answer lost text that way, so the desk can tell the author. */
export const cutReplies = (record: Manuscript) => record.rounds.flatMap(round => round.findings.filter(isExternal)
  .flatMap(({ response }, i) => reply(response.note) === response.note.normalize('NFC').trim() ? [] : [`${roundName(round)} 의견 ${i + 1}`]));

export function responseLetter(record: Manuscript): string {
  const broken = (text: string, prefix = '') => text.trim().split(/\r?\n/).map(line => prefix + plain(line)).join('  \n');
  const lines = ['# 심사 답변서'];
  const changes: string[] = [];
  for (const round of record.rounds) {
    const findings = round.findings.filter(isExternal);
    if (findings.length) lines.push('', '## ' + roundName(round));
    findings.forEach(({ comment, response }, i) => {
      const note = reply(response.note);
      lines.push('', `### 의견 ${i + 1}`, '', broken(comment, '> '), '', '답변: ' + replies[response.status], '',
        broken(note) || '아직 답변을 적지 않았습니다.');
      if (response.status === 'fixed' && note) changes.push('- ' + plain(note));
    });
  }
  lines.push('', '## 변경 사항', '', ...changes.length ? changes : ['기록한 변경 사항이 없습니다.']);
  return lines.join('\n') + '\n';
}
