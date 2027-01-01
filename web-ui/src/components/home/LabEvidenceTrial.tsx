import { useState } from 'react';
import { trialRuns } from './labTools';
import './LabEvidenceTrial.css';

type Tool = 'sources' | 'notes' | 'claim';
type Props = { tool: Tool; onNavigate?: (tool: Tool) => void };
type Excerpt = { id: string; label: string; text: string; counts?: [number, number] };
type Judgment = { claim: string; stance: string; rationale: string; citations: Excerpt[] };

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

export default function LabEvidenceTrial({ tool, onNavigate }: Props) {
  const [query, setQuery] = useState('');
  const [saved, setSaved] = useState(['2.1', '2.2']);
  const [memo, setMemo] = useState('');
  const [claim, setClaim] = useState('초록을 함께 검색하면 세 회차 모두 정답률이 높아진다.');
  const [chosen, setChosen] = useState<string[]>([]);
  const [stance, setStance] = useState('');
  const [rationale, setRationale] = useState('');
  const [record, setRecord] = useState<Judgment>();
  const notes = excerpts.filter(e => saved.includes(e.id));
  const words = query.trim().split(/\s+/);
  const matches = excerpts.filter(e => words.every(w => (e.label + ' ' + e.text).includes(w)));
  const citations = notes.filter(e => chosen.includes(e.id));

  function toggle(id: string) {
    if (saved.includes(id)) {
      setSaved(saved.filter(key => key !== id));
      setChosen(chosen.filter(key => key !== id));
    } else setSaved([...saved, id]);
  }

  function noteButton(e: Excerpt) {
    const included = saved.includes(e.id);
    return <button type="button" className="let-action" aria-label={e.label + (included ? ' 빼기' : ' 담기')}
      onClick={() => toggle(e.id)}>{included ? '빼기' : '+ 담기'}</button>;
  }

  const caption = <p className="trial-caption">가상 실험 기록 · 제목 검색과 제목·초록 검색 비교</p>;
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
      <label>비교 메모<textarea rows={2} maxLength={1000} value={memo} onChange={e => setMemo(e.target.value)}
        placeholder="어느 회차에서 결과가 달랐나요?" /></label>
      {onNavigate && <div className="trial-row">
        <button type="button" onClick={() => onNavigate('sources')}>원문 더 담기</button>
        <button type="button" className="trial-primary" onClick={() => onNavigate('claim')}>가설과 대조하기</button>
      </div>}
    </>}
  </div>;

  if (record) return <section className="lab-evidence-trial" aria-label="기록한 판단">
    {caption}
    <h3>{record.claim}</h3>
    <p className="trial-output"><b>{record.stance}</b> · {record.rationale}</p>
    <ul className="let-sources">{record.citations.map(e => <li key={e.id}><b>{e.label}</b><q>{e.text}</q></li>)}</ul>
    <button type="button" onClick={() => setRecord(undefined)}>판단 수정</button>
  </section>;

  const ready = !!(citations.length && claim.trim() && rationale.trim() && stance);
  return <div className="lab-evidence-trial">
    {caption}
    <label>검토할 가설<input type="text" maxLength={500} value={claim} onChange={e => setClaim(e.target.value)} /></label>
    {!notes.length ? empty : <>
      <fieldset>
        <legend>인용할 원문</legend>
        {notes.map(e => <label className="let-choice" key={e.id}>
          <input type="checkbox" checked={chosen.includes(e.id)} onChange={event => setChosen(event.target.checked
            ? [...chosen, e.id] : chosen.filter(id => id !== e.id))} />
          <span><b>{e.label}</b> {e.text}</span>
        </label>)}
      </fieldset>
      <fieldset><legend>가설에 대한 판단</legend>
        <div className="trial-row">{['지지', '반박', '판단 보류'].map(value => <label className="let-choice" key={value}>
          <input type="radio" name="example-stance" checked={value === stance} onChange={() => setStance(value)} />{value}
        </label>)}</div>
      </fieldset>
      <label>판단 근거와 한계<textarea rows={2} value={rationale} maxLength={1000} onChange={e => setRationale(e.target.value)}
        placeholder="선택한 문장으로 어디까지 말할 수 있나요?" /></label>
      <div className="trial-row">
        <button type="button" className="trial-primary" disabled={!ready}
          onClick={() => setRecord({ claim: claim.trim(), stance, rationale: rationale.trim(), citations })}>판단 기록</button>
        {onNavigate && <button type="button" onClick={() => onNavigate('notes')}>노트 보기</button>}
      </div>
    </>}
  </div>;
}
