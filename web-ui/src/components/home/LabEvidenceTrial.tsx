import { useState } from 'react';
import { plainMarkdown } from '../../utils/plainMarkdown';
import { trialRuns } from './labTools';
import './LabEvidenceTrial.css';

type Tool = 'sources' | 'notes' | 'claim';
type Props = {
  initialDraft?: EvidenceDraft;
  tool: Tool;
  onNavigate?: (tool: Tool) => void;
  onDraft?: (draft: EvidenceDraft) => void;
};
type Excerpt = { id: string; label: string; text: string; counts?: [number, number] };
type Judgment = { claim: string; stance: string; rationale: string; citations: Excerpt[] };

export type EvidenceDraft = Judgment & { notes: Excerpt[]; memo: string; judgment: Judgment | null };

const excerpts: Excerpt[] = [
  { id: '1', label: '방법', text: '회차마다 같은 질문 100개로 두 검색 방식의 첫 번째 결과를 채점했다.' },
  ...trialRuns.map((counts, index) => ({
    id: '2.' + (index + 1), label: index + 1 + '차 결과', counts,
    text: '제목만 검색해 ' + counts[0] + '건, 초록까지 검색해 ' + counts[1] + '건을 맞혔다.',
  })),
  { id: '3', label: '한계', text: '질문을 정보검색 분야에서만 골라 다른 분야에서도 효과가 같은지는 알 수 없다.' },
];

function difference([a, b]: [number, number]) {
  return (b < a ? '−' : b > a ? '+' : '') + Math.abs(b - a) + '%p';
}

function download(draft: EvidenceDraft, editing: boolean) {
  const quotes = (rows: Excerpt[]) => rows.map(e => `- ${e.id} · ${e.label} — “${plainMarkdown(e.text)}”`);
  const section = (name: string, value: Judgment) => [
    '## ' + name, '', '가설 · ' + plainMarkdown(value.claim), '', '판단 · ' + (value.stance || '미선택'), '',
    '판단 근거와 한계 · ' + plainMarkdown(value.rationale), '', '### 인용 원문', '', ...quotes(value.citations), '',
  ];
  const lines = [
    '# 예제 노트 · 가상 실험', '', '제목 검색과 제목·초록 검색을 비교한 원문입니다. 편집한 실험 표는 포함하지 않습니다.', '',
    '## 노트에 담은 원문', '', ...quotes(draft.notes), '', '## 비교 메모', '', plainMarkdown(draft.memo), '',
    ...(draft.judgment ? section('임시 판단', draft.judgment) : []),
    ...(!draft.judgment || editing ? section('작성 중인 판단', draft) : []),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = '예제-근거-노트.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function LabEvidenceTrial({ initialDraft, tool, onNavigate, onDraft }: Props) {
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<EvidenceDraft>(initialDraft ?? {
    notes: excerpts.filter(e => e.id === '2.1' || e.id === '2.2'),
    memo: '', claim: '초록을 함께 검색하면 세 회차 모두 정답률이 높아진다.',
    citations: [], stance: '', rationale: '', judgment: null,
  });
  const { notes, claim, memo, stance, rationale, citations, judgment: record } = draft;
  const words = query.trim().split(/\s+/);
  const matches = excerpts.filter(e => words.every(w => (e.label + ' ' + e.text).includes(w)));
  const missing = citations.filter(e => !notes.includes(e));

  function update(patch: Partial<EvidenceDraft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    onDraft?.(next);
  }

  function toggle(e: Excerpt) {
    update({ notes: excerpts.filter(item => item === e ? !notes.includes(item) : notes.includes(item)) });
  }

  function unquote(e: Excerpt) {
    update({ citations: citations.filter(item => item.id !== e.id) });
  }

  function noteButton(e: Excerpt) {
    const included = notes.includes(e);
    return <button type="button" className="let-action" aria-label={e.label + (included ? ' 빼기' : ' 담기')}
      onClick={() => toggle(e)}>{included ? '빼기' : '+ 담기'}</button>;
  }

  const caption = <p className="trial-caption">가상 실험 원문 · 3회 측정값은 실험 표를 수정해도 바뀌지 않습니다.</p>;
  const downloadButton = <button type="button" onClick={() => download(draft, editing)}>노트 내려받기 (.md)</button>;
  const removed = missing.length > 0 && <div className="let-removed">
    <p role="status">노트에서 뺀 원문도 인용에 남아 있습니다.</p>
    {missing.map(e => <div key={e.id} className="trial-row">
      <span>{e.label}</span>
      <button type="button" aria-label={e.label + ' 다시 담기'} onClick={() => toggle(e)}>다시 담기</button>
      {(!record || editing) && <button type="button" aria-label={e.label + ' 인용 해제'} onClick={() => unquote(e)}>인용 해제</button>}
    </div>)}
  </div>;
  const empty = <div>
    <p>노트에 담은 문장이 없습니다.</p>
    {onNavigate && <button type="button" onClick={() => onNavigate('sources')}>원문 선택하기</button>}
  </div>;

  if (tool === 'sources') return <div className="lab-evidence-trial">
    {caption}
    <div className="trial-row">
      <input type="search" aria-label="원문 검색" value={query} onChange={e => setQuery(e.target.value)}
        placeholder="원문에서 찾기 · 2차, 80건, 한계" />
      {onNavigate && <button type="button" onClick={() => onNavigate('notes')}>노트 보기 ({notes.length})</button>}
    </div>
    <ul className="let-sources">
      {matches.map(e => <li key={e.id}><b>{e.label}</b><q>{e.text}</q>{noteButton(e)}</li>)}
    </ul>
    {!matches.length && <p role="status">일치하는 문장이 없습니다. 검색어를 줄여 보세요.</p>}
  </div>;

  if (tool === 'notes') return <div className="lab-evidence-trial">
    {caption}
    {!notes.length ? empty : <>
      <p>질문 100개 중 맞힌 건수입니다. 회차를 펼치면 원문을 볼 수 있습니다.</p>
      <div className="trial-scroll"><table aria-label="회차별 정답 비교">
        <thead><tr><th>원문</th><th>제목</th><th>제목·초록</th><th>차이</th><th aria-label="노트 편집" /></tr></thead>
        <tbody>{notes.map(e => <tr key={e.id}>
          <th scope="row"><details><summary>{e.label}</summary><q>{e.text}</q></details></th>
          {e.counts ? <>
            <td>{e.counts[0]}</td><td>{e.counts[1]}</td><td>{difference(e.counts)}</td>
          </> : <td colSpan={3}>측정값 없음</td>}
          <td>{noteButton(e)}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
    {removed}
    <label>비교 메모<textarea rows={2} maxLength={1000} value={memo} onChange={e => update({ memo: e.target.value })}
      placeholder="어느 회차에서 결과가 달랐나요?" /></label>
    <div className="trial-row">
      {onNavigate && !!notes.length && <>
        <button type="button" onClick={() => onNavigate('sources')}>원문 더 담기</button>
        <button type="button" className="trial-primary" onClick={() => onNavigate('claim')}>가설과 대조하기</button>
      </>}
      {downloadButton}
    </div>
  </div>;

  if (record && !editing) return <section className="lab-evidence-trial" aria-label="임시 판단">
    <p className="trial-caption" role="status">임시 판단 · 이 예제의 판단은 프로젝트에 저장되지 않습니다.</p>
    <h3>{record.claim}</h3>
    <p className="trial-output"><b>{record.stance}</b> · {record.rationale}</p>
    <ul className="let-sources">{record.citations.map(e => <li key={e.id}><b>{e.label}</b><q>{e.text}</q></li>)}</ul>
    {removed}
    <div className="trial-row">
      <button type="button" onClick={() => setEditing(true)}>판단 수정</button>
      {downloadButton}
    </div>
  </section>;

  const ready = !missing.length && citations.length > 0 && !!claim.trim() && !!rationale.trim() && !!stance;
  return <div className="lab-evidence-trial">
    {caption}
    {removed}
    {record && <details>
      <summary>이전 임시 판단 보기</summary>
      <p>{record.claim}</p>
      <p className="trial-output"><b>{record.stance}</b> · {record.rationale}</p>
      {record.citations.map(e => <p key={e.id}>{e.label} · <q>{e.text}</q></p>)}
    </details>}
    <label>검토할 가설<input type="text" maxLength={500} value={claim} onChange={e => update({ claim: e.target.value })} /></label>
    {!notes.length ? empty : <>
      <fieldset>
        <legend>인용할 원문</legend>
        {notes.map(e => <label className="let-choice" key={e.id}>
          <input type="checkbox" checked={citations.includes(e)} onChange={event => event.target.checked
            ? update({ citations: [...citations, e] }) : unquote(e)} />
          <span><b>{e.label}</b> {e.text}</span>
        </label>)}
      </fieldset>
      <fieldset><legend>가설에 대한 판단</legend>
        <div className="trial-row">{['지지', '반박', '판단 보류'].map(value => <label className="let-choice" key={value}>
          <input type="radio" name="example-stance" checked={value === stance} onChange={() => update({ stance: value })} />{value}
        </label>)}</div>
      </fieldset>
      <label>판단 근거와 한계<textarea rows={2} value={rationale} maxLength={1000} onChange={e => update({ rationale: e.target.value })}
        placeholder="선택한 문장으로 어디까지 말할 수 있나요?" /></label>
      <div className="trial-row">
        <button type="button" className="trial-primary" disabled={!ready}
          onClick={() => {
            update({ judgment: { claim: claim.trim(), stance, rationale: rationale.trim(), citations } });
            setEditing(false);
          }}>임시 판단 만들기</button>
        {onNavigate && <button type="button" onClick={() => onNavigate('notes')}>노트 보기</button>}
      </div>
    </>}
    <div className="trial-row">{downloadButton}</div>
  </div>;
}
