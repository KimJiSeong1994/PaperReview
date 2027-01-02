import {
  answers, replies, type CheckItem, type Finding, type Manuscript, type Reply, type Round, type Team,
} from '../../api/projectManuscript';
import {
  bases, EXTERNAL, GONE, isExternal, openFindings, roleLabel, tally, teams, unchanged,
} from '../../utils/manuscriptRecord';
import { Mark } from './EvidenceArt';
import { BySeverity } from './ManuscriptDraft';

function FindingCard({ finding, n, role, round, reply }: {
  finding: Finding; n: number; role: string; round: Round; reply: (next: Reply) => void;
}) {
  const { response } = finding;
  return <article className="ew-card md-stack" aria-label={'지적 ' + n}>
    <div className="ew-provenance md-tags">
      <strong>지적 {n}</strong>
      <b>{role}</b>{finding.check && <b>{finding.check}</b>}
      {!isExternal(finding) && <b className="ew-tag">{bases[finding.basis]}</b>}
      {finding.present === false && <b className="ew-tag" data-status="deferred">{GONE}</b>}
      {unchanged(finding) && <b className="ew-tag" data-status="deferred">반영으로 답했으나 인용문이 원고에 그대로 있습니다 — 다시 확인하세요</b>}
    </div>
    {finding.quote && <p className="ew-quote">{finding.quote}
      {finding.page && <small> {round.current ? '' : '검토 당시 '}p.{finding.page}</small>}</p>}
    <p>{finding.comment}</p>
    {finding.suggestion && <p><strong>제안</strong> · {finding.suggestion}</p>}
    <div className="md-reply">
      <label className="md-field">답변 상태
        <select value={response.status} onChange={e => reply({ ...response, status: e.target.value as Reply['status'] })}>
          {Object.entries(replies).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
      <label className="md-field">답변 메모
        <textarea rows={2} maxLength={1500} value={response.note} placeholder="고친 내용이나 반박 이유를 적으세요."
          onChange={e => reply({ ...response, note: e.target.value })} /></label>
    </div>
  </article>;
}

export default function ManuscriptReview({ team, project, record, readable, reply, remove, copy }: {
  team: Team; project: string; record: Manuscript; readable: boolean;
  reply: (findingId: string, next: Reply) => void; remove: (round: Round) => void; copy: (text: string) => void;
}) {
  const rounds = record.rounds.filter(round => round.team === team).reverse();
  const prompt = `집현전 프로젝트 "${project}"의 원고를 ${team === 'advisor' ? '지도교수 팀으로 검토해줘' : '동료 심사 팀으로 심사해줘'}. 결과를 먼저 보여 주고, 저장은 내가 확인한 뒤에 해줘.`;
  if (!rounds.length) return <section className="ew-main md-page">
    <div className="ew-welcome">
      <h3>저장된 {teams[team]} 기록이 없습니다</h3>
      <p>집현전 에이전트를 연결한 Claude Code나 Codex에서 <code>{team === 'advisor' ? 'jh-advisor-review' : 'jh-peer-review'}</code> 스킬을 실행하고 결과를 확인해 저장하면 검토 회차가 여기에 표시됩니다.</p>
      <p className="ew-quote">{prompt}</p>
      <button type="button" className="ew-secondary" onClick={() => copy(prompt)}>요청 문장 복사</button>
    </div>
  </section>;
  const findings = rounds.flatMap(round => round.findings);
  return <section className="ew-main md-page">
    <h3 className="ew-title">{teams[team]}</h3>
    <p className="ew-caption">미처리 지적 · {tally(openFindings(rounds))}</p>
    {rounds.map((round, i) => <details key={round.id} className="md-round" open={i === 0}>
      <summary>
        <strong>{round.label || '이름 없는 회차'}</strong>
        {!round.findings.every(isExternal) && <span className="ew-tag">{teams[team]}</span>}
        {round.findings.some(isExternal) && <span className="ew-tag">{EXTERNAL}</span>}
        <time dateTime={round.created_at}>{new Date(round.created_at).toLocaleDateString('ko-KR')}</time>
        <span className="ew-tag" data-status={readable && round.current ? undefined : 'deferred'}>
          {!readable ? '판본 확인 불가' : round.current ? '현재 판본' : '이전 판본 검토'}</span>
        <span>지적 {round.findings.length}건</span>
        <Mark name="down" size={16} />
      </summary>
      {round.summary && <p className="ew-quote">{round.summary}</p>}
      <BySeverity items={round.findings}>{(finding, index) => <FindingCard key={finding.id} finding={finding} n={index + 1}
        role={roleLabel(record, team, finding.role)} round={round} reply={next => reply(finding.id, next)} />}</BySeverity>
      <button type="button" onClick={() => remove(round)}><Mark name="trash" size={16} />회차 삭제</button>
    </details>)}
    {!findings.every(isExternal) && <p className="ew-caption md-origin">AI 에이전트 팀이 작성한 검토입니다. 사람이 한 심사가 아니며, ‘에이전트가 대조함’은 에이전트의 표시입니다. 서버는 인용문이 원고에 있는지만 확인합니다.</p>}
    {findings.some(isExternal) && <p className="ew-caption md-origin">‘{EXTERNAL}’으로 표시한 지적은 투고처의 심사 의견을 옮긴 것입니다.</p>}
  </section>;
}

export function SubmissionCheck({ record, readable, dirty, answer, save, saveLetter }: {
  record: Manuscript; readable: boolean; dirty: boolean;
  answer: (id: string, next: Pick<CheckItem, 'answer' | 'note'>) => void; save: () => void; saveLetter: () => void;
}) {
  const { checklist, lint, rounds } = record;
  const findings = rounds.flatMap(round => round.findings);
  const recheck = findings.filter(unchanged).length;
  return <section className="ew-main md-page">
    <div className="ew-row">
      <h3 className="ew-title">남은 일</h3>
      <div className="ew-actions">
        <button type="button" className="ew-secondary" disabled={dirty} onClick={save}><Mark name="save" size={15} />검토 기록 내보내기</button>
        {findings.some(isExternal) && <button type="button" className="ew-secondary" disabled={dirty} onClick={saveLetter}><Mark name="save" size={15} />심사 답변서 내보내기</button>}
      </div>
    </div>
    {dirty && <p className="ew-caption">변경 사항을 저장한 뒤 내보낼 수 있습니다.</p>}
    <dl className="md-summary">
      <dt>미처리 지적</dt><dd>{rounds.length ? tally(openFindings(rounds)) : '저장된 검토 회차가 없습니다.'}</dd>
      {recheck > 0 && <><dt>다시 확인할 지적</dt><dd>{recheck}건</dd></>}
      {!!checklist.length && <><dt>답하지 않은 점검 항목</dt><dd>{checklist.filter(item => !item.answer).length}건</dd></>}
      <dt>자동 점검 항목</dt><dd>{tally(lint)}{!readable && ' · 연결된 본문이 없어 원고는 점검하지 않았습니다.'}</dd>
    </dl>
    {checklist.map(item => <article key={item.id} className="ew-card md-stack md-check" aria-label={item.text}>
      <strong>{item.text}</strong>
      <p className="ew-caption">{item.why}{item.source && <> 출처 · {/^https?:\/\//.test(item.url)
        ? <a href={item.url} target="_blank" rel="noreferrer">{item.source}</a> : item.source}</>}</p>
      <div className="md-reply">
        <label className="md-field">답
          <select value={item.answer} onChange={e => answer(item.id, { answer: e.target.value as CheckItem['answer'], note: item.note })}>
            <option value="">미답변</option>
            {Object.entries(answers).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
        <label className="md-field">메모
          <textarea rows={1} maxLength={300} value={item.note} onChange={e => answer(item.id, { answer: item.answer, note: e.target.value })} /></label>
      </div>
    </article>)}
  </section>;
}
