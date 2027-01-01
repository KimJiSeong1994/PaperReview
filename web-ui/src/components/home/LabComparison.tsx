import { useId, useLayoutEffect, useRef, useState } from 'react';
import { blankExperiment, summarizeRuns, type Experiment } from '../../utils/experimentMath';
import { trialRuns } from './labTools';
import './LabComparison.css';

type Run = Experiment['runs'][number];
export type ComparisonDraft = { runs: Run[]; minimum: string; checks: boolean[] };
type Props = {
  initialDraft?: ComparisonDraft;
  tool: 'plan' | 'review';
  onNavigate: (tool: 'plan' | 'review') => void;
  onDraft: (draft: ComparisonDraft) => void;
};

const controls = [
  ['질문과 정답', '두 방식에 같은 질문과 정답 문헌을 사용했나요?', '같은 질문 목록과 정답 문헌을 두 방식에 적용하세요.'],
  ['자료 범위', '검색하는 논문 목록과 수집 날짜가 같나요?', '동일한 날짜에 수집한 논문 목록으로 맞추세요.'],
  ['평가 기준', '두 방식 모두 첫 결과를 기준으로 채점하나요?', '두 방식 모두 첫 결과만 정답 문헌과 비교하세요.'],
] as const;
const sample: ComparisonDraft = {
  runs: trialRuns.map(([a, b]) => ({ baseline: String(a), candidate: String(b) })),
  minimum: '2', checks: [true, false, true],
};
const validCount = (raw: string) => /^\d{1,3}$/.test(raw) && Number(raw) <= 100;
const validLimit = (raw: string) => /^\d{1,3}(\.\d{1,2})?$/.test(raw) && Number(raw) <= 100;
const signed = (value: number) => (value > 0 ? '+' : '') + value + '%p';

function mean(sum: number, count: number, unit: '%' | '%p', minimum = '') {
  const value = sum / count;
  const short = Number(value.toFixed(2));
  // Integer counts over ≤30 runs and a two-place threshold need at most
  // four places to display which side of the threshold the exact mean is on.
  const nearLimit = minimum && short === Number(minimum) && short !== value;
  const visible = nearLimit ? Number(value.toFixed(4)) : short;
  return (visible === value ? '' : '≈ ') + (unit === '%' ? visible + '%' : signed(visible));
}

function exportRuns({ runs, minimum, checks }: ComparisonDraft) {
  const fields = ['회차', '제목만(%)', '제목과 초록(%)', '차이(%p)', '질문 수', '최소 개선 폭(%p)',
    ...controls.map(([field]) => field), '통계적 유의성'];
  const rows = runs.map(({ baseline, candidate }, i) => [i + 1, baseline, candidate, Number(candidate) - Number(baseline),
    100, minimum, ...checks.map(ok => ok ? '확인' : '미확인'), '미검정'].join(','));
  const file = new Blob(['\uFEFF', [fields.join(','), ...rows].join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = '예제-회차별-집계.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export default function LabComparison({ initialDraft, tool, onNavigate, onDraft }: Props) {
  const [draft, setDraft] = useState(initialDraft ?? sample);
  const [removed, setRemoved] = useState<Run>();
  const [reset, setReset] = useState(false);
  const [scale, setScale] = useState(5);
  const { runs, checks, minimum } = draft;
  const id = useId();
  const last = useRef<HTMLInputElement>(null);
  const focusLast = useRef(false);
  useLayoutEffect(() => {
    if (focusLast.current) last.current?.focus();
    focusLast.current = false;
  }, [runs.length]);

  function change(next: Partial<ComparisonDraft>) {
    const updated = { ...draft, ...next };
    setReset(false);
    setDraft(updated);
    onDraft(updated);
  }
  function append(run: Run) {
    focusLast.current = true;
    setRemoved(undefined);
    change({ runs: [...runs, run] });
  }

  const firstInvalid = runs.findIndex(r => !validCount(r.baseline) || !validCount(r.candidate));
  const gaps = controls.filter((_, i) => !checks[i]);
  const limitOK = validLimit(minimum);
  if (tool === 'review') return <div className="lc-design">
    <p>초록을 추가한 효과를 비교하려면 아래 조건이 같아야 합니다. 확인한 항목만 표시하세요.</p>
    {controls.map(([name, label], i) => <label key={name}>
      <input type="checkbox" checked={checks[i]} onChange={() => change({ checks: checks.map((v, n) => n === i ? !v : v) })} />
      <span><b>{name}</b>{label}</span>
    </label>)}
    <div className="trial-output" role="status">
      <strong>{gaps.length ? '확인할 조건 ' + gaps.length + '개' : '비교 조건 확인 완료'}</strong>
      {gaps.length ? gaps.map(g => g[2]).join(' ') : '두 검색 방식의 첫 결과를 같은 순서로 기록하세요.'}
    </div>
    <button type="button" onClick={() => onNavigate('plan')}>정답률 비교{limitOK ? ' · 기준 ' + minimum + '%p' : ''}</button>
  </div>;

  const deltas = runs.map(row => validCount(row.baseline) && validCount(row.candidate)
    ? Number(row.candidate) - Number(row.baseline) : null);
  const complete = !deltas.includes(null);
  const base = runs.reduce((sum, row) => sum + Number(row.baseline), 0);
  const other = runs.reduce((sum, row) => sum + Number(row.candidate), 0);
  const summary = complete && limitOK ? summarizeRuns({ ...blankExperiment(), runs, repetitions: runs.length,
    minimum_gain: minimum, metric: '정답률', direction: 'higher', unit: '%' }) : null;
  const up = deltas.filter(n => n !== null && n > 0).length;
  const down = deltas.filter(n => n !== null && n < 0).length;

  return <div className="lc-sheet">
    <p>회차별 질문 100개 중 첫 결과가 맞은 건수를 입력하세요. 1건은 정답률 1%에 해당합니다.</p>
    <div className="lc-summary">
      <div>
        <span>평균 차이</span>
        <output aria-label="평균 차이">{complete ? mean(other - base, runs.length, '%p', minimum) : '—'}</output>
        {complete && <span>제목만 {mean(base, runs.length, '%')} → 제목과 초록 {mean(other, runs.length, '%')}</span>}
      </div>
      <label>최소 개선 폭
        <span><input inputMode="decimal" aria-label="최소 개선 폭" value={minimum} aria-invalid={!limitOK}
          aria-describedby={limitOK ? id + 'unit' : id + 'limit'} onChange={e => change({ minimum: e.target.value })} />
          <span id={id + 'unit'}>%p</span></span>
        {!limitOK && <small id={id + 'limit'} role="alert">0~100%p, 소수 두 자리까지</small>}
      </label>
    </div>
    <div className="lc-judgment" role="status">
      <div>평균 개선 폭 <strong>{!summary ? '입력 대기' : summary.verdict === 'met' ? '기준 충족' : '기준 미달'}</strong>
        {complete && <span>상승 {up}회 · 하락 {down}회 · 동일 {runs.length - up - down}회</span>}</div>
      <div><span data-gap={!!gaps.length}>{gaps.length ? '해석 보류 · ' + gaps.map(g => g[0]).join(' · ') + ' 미확인' : '비교 조건 3개 확인'}</span>
        <span>통계적 유의성 미검정</span></div>
    </div>
    {firstInvalid >= 0 && <button type="button" className="lc-jump" onClick={() => {
      const key = validCount(runs[firstInvalid].baseline) ? 'candidate' : 'baseline';
      document.getElementById(id + firstInvalid + key + '-input')?.focus();
    }}>{firstInvalid + 1}회 입력 확인</button>}
    <div className="lc-tools">
      <button type="button" onClick={() => onNavigate('review')}>비교 조건 점검</button>
      <label>그래프 범위<select value={scale} onChange={e => setScale(Number(e.target.value))}>
        {[5, 10, 25, 50, 100].map(x => <option value={x} key={x}>±{x}%p</option>)}
      </select></label>
    </div>
    <table aria-label="회차별 검색 정답률">
      <thead><tr><th scope="col">회차</th><th scope="col">제목만</th><th scope="col">제목과 초록</th>
        <th scope="col" className="lc-plot" aria-hidden="true"><span><span>−{scale}</span><span>0</span><span>+{scale}</span></span></th>
        <th scope="col">차이</th></tr></thead>
      <tbody>{runs.map((row, i) => {
        const delta = deltas[i];
        return <tr key={i}>
          <th scope="row">{i + 1}회</th>
          {(['baseline', 'candidate'] as const).map(key => {
            const value = row[key];
            const bad = value !== '' && !validCount(value);
            const field = id + i + key;
            return <td key={key}>
              <input id={field + '-input'} inputMode="numeric" maxLength={16} value={value} aria-invalid={bad} aria-describedby={bad ? field : id + 'counts'}
                ref={key === 'baseline' && i === runs.length - 1 ? last : undefined}
                aria-label={(i + 1) + '회 ' + (key === 'baseline' ? '제목만' : '제목과 초록')}
                onChange={e => change({ runs: runs.map((r, n) => i === n ? { ...r, [key]: e.target.value } : r) })} />
              {bad && <small id={field} role="alert">0~100 정수</small>}
            </td>;
          })}
          <td className="lc-plot" aria-hidden="true">{delta !== null && Math.abs(delta) > scale ? <small>범위 밖</small> :
            <div>{delta !== null && <i data-testid={'delta-' + (i + 1)} data-side={delta < 0 ? 'left' : 'right'}
              style={{ width: Math.abs(delta) * 50 / scale + '%' }} />}</div>}</td>
          <td data-down={delta ? delta < 0 : undefined}>{delta === null ? '—' : signed(delta)}</td>
        </tr>;
      })}</tbody>
    </table>
    <p className="trial-caption" id={id + 'counts'}>정답 수 0~100건 · 차이는 제목과 초록의 정답률에서 제목만의 정답률을 뺀 값입니다.</p>
    <div className="lc-actions">
      <button type="button" disabled={runs.length >= 30} onClick={() => append({ baseline: '', candidate: '' })}>+ 회차 추가</button>
      {runs.length > 1 && <button type="button" onClick={() => { setRemoved(runs.at(-1)); change({ runs: runs.slice(0, -1) }); }}>마지막 행 빼기</button>}
      {removed && <button type="button" onClick={() => append(removed)}>행 복구</button>}
      <button type="button" disabled={!summary} onClick={() => exportRuns(draft)}>CSV 내려받기</button>
    </div>
    <p className="trial-caption">CSV에는 회차별 집계와 비교 조건을 담습니다. 문항별 재평가에는 원본 예측값이 필요합니다.</p>
    {reset ? <div className="trial-row">
      <span>입력한 값과 비교 조건을 예제로 되돌릴까요?</span>
      <button type="button" onClick={() => setReset(false)}>취소</button>
      <button type="button" onClick={() => { setRemoved(undefined); change(sample); }}>되돌리기</button>
    </div> : <button type="button" onClick={() => setReset(true)}>예제 값 복원</button>}
  </div>;
}
