import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { blankExperiment, summarizeRuns, type Experiment } from '../../utils/experimentMath';
import { decimalScale, displayAmount, parseAmount } from '../../utils/projectEvidence';
import { groups, trialRuns, type TrialKey } from './labTools';
import { Mark } from './EvidenceArt';
import LabDataTrial from './LabDataTrial';
import LabEvidenceTrial from './LabEvidenceTrial';
import LabLogicTrial from './LabLogicTrial';
import './LabTrial.css';

type Run = Experiment['runs'][number];
const sample = trialRuns.map(([a, b]) => ({ baseline: String(a), candidate: String(b) }));
const blank = { baseline: '', candidate: '' };

function difference(row: Run) {
  const a = parseAmount(row.baseline), b = parseAmount(row.candidate);
  if (a === null || b === null || a < 0n || b < 0n || a > decimalScale * 100n || b > decimalScale * 100n) return null;
  return b - a;
}

function exportRuns(rows: Run[]) {
  const data = rows.map(({ baseline, candidate }, i) => [i + 1, baseline, candidate].join(','));
  const file = new Blob(['\uFEFF회차,제목만(%),제목과 초록(%)\r\n', data.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = '검색-정답률-비교.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function Comparison({ minimum, change, review }: { minimum: string; change: (s: string) => void; review: () => void }) {
  const [runs, setRuns] = useState(sample);
  const [reset, setReset] = useState(false);
  const summary = summarizeRuns({ ...blankExperiment(), metric: '정답률', unit: '%', direction: 'higher',
    minimum_gain: minimum, runs, repetitions: runs.length });
  const complete = summary.completed === runs.length && !summary.error;
  const values = runs.map(difference);
  const scale = Math.max(Number(decimalScale), ...values.map(v => Math.abs(Number(v))));
  function update(rows: Run[]) {
    setReset(false);
    setRuns(rows);
  }
  return <div className="trial-compare">
    <p>회차마다 질문 100개에 대해 첫 결과가 맞은 비율입니다. 표를 수정해도 예제 원문은 유지됩니다.</p>
    <div className="trial-summary">
      <div><span>평균 차이</span>
        <output aria-label="평균 차이">{complete ? summary.delta : '—'}</output>
        {complete && <span>{summary.baseline} → {summary.candidate}</span>}
      </div>
      <label>최소 개선 폭
        <span><input inputMode="decimal" aria-label="최소 개선 폭" maxLength={16} value={minimum}
          onChange={e => change(e.target.value)} /> %p</span>
      </label>
    </div>
    <table aria-label="회차별 검색 정답률">
      <thead><tr><th scope="col">회차</th><th scope="col">제목만</th><th scope="col">제목과 초록</th><th scope="col">차이</th></tr></thead>
      <tbody>{runs.map((row, i) => {
        const delta = values[i];
        const width = Math.abs(Number(delta)) * 49 / scale;
        return <tr key={i}>
          <th scope="row">{i + 1}회</th>
          {(['baseline', 'candidate'] as const).map(key => <td key={key}>
            <label><input inputMode="decimal" value={row[key]} maxLength={16}
              aria-label={(i + 1) + '회 ' + (key === 'baseline' ? '제목만' : '제목과 초록')}
              onChange={e => update(runs.map((r, n) => i === n ? { ...r, [key]: e.target.value } : r))} />
              <span aria-hidden="true">%</span></label>
          </td>)}
          <td><div className="trial-delta" data-loss={delta !== null && delta < 0n}>
            <span aria-hidden="true" style={{ '--bar': width + '%' } as CSSProperties} />
            {delta === null ? '—' : displayAmount(delta, true) + '%p'}
          </div></td>
        </tr>;
      })}</tbody>
    </table>
    <div className="trial-row trial-edit">
      <button type="button" disabled={runs.length >= 30} onClick={() => update([...runs, blank])}>+ 회차 추가</button>
      {runs.length > 1 && <button type="button" onClick={() => update(runs.slice(0, -1))}>마지막 행 빼기</button>}
      <button type="button" disabled={!complete} onClick={() => exportRuns(runs)}>CSV 내려받기</button>
    </div>
    {summary.error ? <p role="alert">{summary.error}</p> : <div className="trial-output" role="status">
      {summary.verdict === 'pending' ? '모든 회차와 최소 개선 폭을 입력하면 평균 차이를 비교합니다.' : <>
        <strong>{summary.verdict === 'met' ? '기준 충족' : '기준 미달'}</strong>
        평균 차이가 {minimum}%p {summary.verdict === 'met' ? '이상입니다.' : '미만입니다.'} 회차별로는 {runs.length}회 중 {summary.hits}회가 기준을 충족했습니다.
      </>}
    </div>}
    <div className="trial-row trial-bottom">
    {reset ? <div className="trial-row">
      <span>입력한 값과 기준을 예제로 되돌릴까요?</span>
      <button type="button" onClick={() => setReset(false)}>취소</button>
      <button type="button" onClick={() => { update(sample); change('2'); }}>되돌리기</button>
    </div> : <button className="trial-revert" type="button" onClick={() => setReset(true)}>예제 값 복원</button>}
    {!reset && <button type="button" className="trial-next" onClick={review}>비교 조건 점검 <Mark name="next" size={15} /></button>}
    </div>
  </div>;
}

const controls = [
  ['질문과 정답', '두 방식에 같은 질문과 정답 문헌을 사용했나요?', '같은 질문 목록과 정답 문헌을 두 방식에 적용하세요.'],
  ['자료 범위', '검색하는 논문 목록과 수집 날짜가 같나요?', '동일한 날짜에 수집한 논문 목록으로 맞추세요.'],
  ['평가 기준', '두 방식 모두 첫 결과를 기준으로 채점하나요?', '두 방식 모두 첫 결과만 정답 문헌과 비교하세요.'],
] as const;

function TrialDesign({ minimum, compare }: { minimum: string; compare: () => void }) {
  const [answers, setAnswers] = useState([true, false, true]);
  const gaps = controls.filter((_, i) => !answers[i]);
  const threshold = parseAmount(minimum);
  return <div className="trial-design">
    <p>초록을 추가한 효과만 비교하려면 다른 조건은 같아야 합니다. 확인한 항목을 표시하세요.</p>
    {controls.map(([name, label], i) => <label key={name}>
      <input type="checkbox" checked={answers[i]} onChange={() => setAnswers(answers.map((a, n) => n === i ? !a : a))} />
      <span><b>{name}</b>{label}</span>
    </label>)}
    <div className="trial-output" role="status">
      <strong>{gaps.length ? '확인할 조건 ' + gaps.length + '개' : '비교 조건 확인 완료'}</strong>
      {gaps.length ? gaps.map(g => g[2]).join(' ') : '각 질문에서 제목만 사용한 결과와 초록을 추가한 결과를 같은 순서로 기록하세요.'}
    </div>
    <button type="button" onClick={compare}>정답률 비교{threshold !== null && threshold >= 0n && threshold <= 100n * decimalScale ? ' · 기준 ' + minimum + '%p' : ''}</button>
  </div>;
}

const titles: Record<TrialKey, string> = {
  plan: '검색 방식별 정답률', review: '비교 조건 점검', runs: '임계값에 따른 검색 결과',
  sources: '실험 기록에서 찾기', notes: '원문과 수치 비교', claim: '가설에 맞지 않는 결과 찾기',
  logic: '전제와 반례', benchmarks: '검색어와 문헌 순위', replay: '정답과 예측 대조',
};

export default function LabTrial() {
  const [tool, setTool] = useState<TrialKey>('plan');
  const [minimum, setMinimum] = useState('2');
  const heading = useRef<HTMLHeadingElement>(null);
  const evidence = tool === 'notes' || tool === 'sources' || tool === 'claim';
  const data = tool === 'replay' || tool === 'benchmarks' || tool === 'runs';
  const moveFocus = useRef(false);
  function go(key: TrialKey) {
    if (key === tool) return;
    moveFocus.current = true;
    setTool(key);
  }
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: 'nearest' });
  }, [tool]);
  return <section className="lab-trial" aria-label="예제 노트">
    <nav className="trial-nav" aria-label="예제 도구">
      {groups.map(group => <section key={group.title}>
        <h2>{group.title}</h2>
        {group.tools.map(item => <button type="button" key={item.id} aria-pressed={tool === item.id} onClick={() => go(item.id)}>
          {item.label}
        </button>)}
      </section>)}
    </nav>
    <div className="trial-work">
      <div className="trial-top">
        <span>예제 노트</span>
        <small>이 화면을 나가면 입력한 값이 사라집니다.</small>
      </div>
      <label className="trial-picker">도구 선택
        <select aria-label="예제 도구 선택" value={tool} onChange={e => setTool(e.target.value as TrialKey)}>
          {groups.map(group => <optgroup key={group.title} label={group.title}>
            {group.tools.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
          </optgroup>)}
        </select><Mark name="down" />
      </label>
      <h2 ref={heading} tabIndex={-1}>{titles[tool]}</h2>
      <div hidden={tool !== 'plan'}><Comparison minimum={minimum} change={setMinimum} review={() => go('review')} /></div>
      <div hidden={tool !== 'review'}><TrialDesign minimum={minimum} compare={() => go('plan')} /></div>
      <div hidden={!evidence}><LabEvidenceTrial tool={evidence ? tool : 'sources'} onNavigate={go} /></div>
      <div hidden={!data}><LabDataTrial tool={data ? tool : 'runs'} /></div>
      <div hidden={tool !== 'logic'}><LabLogicTrial /></div>
    </div>
  </section>;
}
