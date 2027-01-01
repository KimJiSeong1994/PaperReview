import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Notebook } from '../../api/projectWorkspace';
import { analyzePair, blankExperiment, inputError, summarizeRuns, targetVerdict, type Experiment } from '../../utils/experimentMath';
import { armName, assessExperiment, changeUnit, consistency, directionLabels, hasRuns, linkedPair, units, verdictLabels } from '../../utils/experimentPlan';
import { Mark } from './EvidenceArt';

type Edit = (book: Notebook) => void;
type Run = Experiment['runs'][number];
const emptyRun = { baseline: '', candidate: '' };
const steps = ['실험 설계', '측정 결과', '판단 기록'];
const fieldUnit = (unit: Experiment['unit']) => unit === 'score' ? '점' : unit;
const gainUnit = (unit: Experiment['unit']) => fieldUnit(changeUnit(unit));
function valueLabel(value: string | null) {
  return value ?? '—';
}

export function PlanEvidence({ book, edit, revisit }: { book: Notebook; edit: Edit; revisit: (keys: string[]) => void }) {
  const exp = book.experiment;
  const [disconnect, setDisconnect] = useState(false);
  const [base, candidate] = linkedPair(book);
  if (!exp?.source_keys.length) return null;
  const pair = base && candidate ? analyzePair(base, candidate) : null;
  const same = pair && base && candidate && book.baseline === armName(base)
    && exp.candidate === armName(candidate) && exp.unit === pair.unit && exp.metric === pair.metric;
  const target = same ? targetVerdict(base, candidate, exp.direction, exp.minimum_gain) : 'pending';
  const current = exp.source_keys.every(key => book.comparison.includes(key));
  return <section className="xp-linked">
    <div className="xp-row"><h3>설계에 연결한 근거</h3><Mark name="notebook" /></div>
    {base && candidate && <p>{armName(base)} → {armName(candidate)}</p>}
    {pair?.status === 'conditional' ? <>
      <div className="xp-linked-value"><span>논문 보고값 · {pair.metric}</span><b>{pair.delta}</b></div>
      {target !== 'pending' && <div className="xp-caption">보고값 기준 · {verdictLabels[target]}</div>}
    </> : <p className="xp-warning">{pair?.reason || '근거를 다시 확인하세요.'}</p>}
    {!current && <p className="xp-warning">노트의 선택과 다릅니다. 판단을 저장하려면 두 근거를 다시 선택하거나 연결을 해제하세요.</p>}
    <div className="xp-row">
      <button type="button" onClick={() => revisit(exp.source_keys)}>근거 다시 보기</button>
      <button type="button" onClick={() => setDisconnect(!disconnect)}>연결 해제</button>
    </div>
    {disconnect && <div className="xp-confirm">
      <p>계획과 측정값은 그대로 두고 출처 연결만 해제합니다.</p>
      <button type="button" onClick={() => setDisconnect(false)}>취소</button>
      <button type="button" onClick={() => edit({ ...book, experiment: { ...exp, source_keys: [] } })}>출처 연결 해제</button>
    </div>}
  </section>;
}

export function HistoricExperiment({ value, baseline }: { value: Experiment; baseline: string }) {
  const result = assessExperiment(value, baseline);
  return <dl className="xp-frozen">
    {value.candidate && <div><dt>후보 방법</dt><dd>{value.candidate}</dd></div>}
    {value.metric && <div><dt>평가 지표</dt><dd>{value.metric} {fieldUnit(value.unit)}</dd></div>}
    {value.direction && <div><dt>목표 방향</dt><dd>{directionLabels[value.direction]}</dd></div>}
    {value.minimum_gain && <div><dt>최소 개선 폭</dt><dd>{value.minimum_gain}{gainUnit(value.unit)}</dd></div>}
    <div><dt>자체 측정 · {result.completed} / {value.repetitions}쌍</dt>
      <dd>{result.delta != null && <>평균 차이 {result.delta} · </>}{verdictLabels[result.verdict]}</dd>
    </div>
    {result.range && <div><dt>회차별 결과</dt><dd>{consistency(result)}</dd></div>}
    {value.runs.map((r, i) => (r.baseline || r.candidate) && <div key={i}>
      <dt>{i + 1}회 · 기준 / 후보</dt><dd>{r.baseline || '—'} / {r.candidate || '—'}</dd>
    </div>)}
  </dl>;
}

function Measurements({ exp, update, baseline, replay }: {
  exp: Experiment; update: (patch: Partial<Experiment>) => void; baseline: string; replay: () => void;
}) {
  const [reset, setReset] = useState(false);
  const result = assessExperiment(exp, baseline);
  const { ready, verdict } = result;
  const recorded = hasRuns(exp);
  function changeRun(index: number, key: keyof Run, value: string) {
    const runs = Array.from({ length: Math.max(index + 1, exp.runs.length) }, (_, n) => exp.runs[n] ?? emptyRun);
    runs[index] = { ...runs[index], [key]: value };
    while (runs.length && !runs.at(-1)?.baseline && !runs.at(-1)?.candidate) runs.pop();
    update({ runs });
  }
  return <section className="xp-measurements" id="xp-step-1" tabIndex={-1} aria-label="직접 측정한 결과">
    <div className="xp-row">
      <h3>자체 측정 <span className="ew-total">{result.completed} / {exp.repetitions}쌍</span></h3>
      <div className="ew-actions xp-replay">
        <button type="button" onClick={replay}><Mark name="upload" size={15} />파일 재평가</button>
        {recorded && <button type="button" onClick={() => setReset(true)}>측정값 비우기</button>}
      </div>
    </div>
    {reset && <div className="xp-confirm" role="alert">
      현재 측정값을 모두 비울까요? 저장된 판단 이력은 유지됩니다.
      <div className="ew-actions">
        <button type="button" onClick={() => setReset(false)}>취소</button>
        <button type="button" onClick={() => { update({ runs: [] }); setReset(false); }}>모두 비우기</button>
      </div>
    </div>}
    <p className="xp-caption">각 회차에 같은 조건에서 얻은 기준과 후보 값을 입력하세요. 빈칸은 평균에서 제외합니다.</p>
    <div className="xp-run-grid">
      <div className="xp-run"><span>회차</span><b>{baseline || '기준'}</b><b>{exp.candidate || '후보'}</b><span>차이</span></div>
      {Array.from({ length: exp.repetitions }, (_, i) => {
        const row = exp.runs[i] ?? emptyRun;
        const one = summarizeRuns({ ...exp, repetitions: 1, runs: [row] });
        return <div className="xp-run" key={i}>
          <span>{i + 1}</span>
          {(['baseline', 'candidate'] as const).map(key => <input key={key}
            type="text" inputMode="decimal" maxLength={29} disabled={!ready && !recorded} placeholder="—" autoComplete="off"
            aria-label={`${i + 1}회차 ${key === 'baseline' ? '기준' : '후보'} 값`}
            value={row[key]} onChange={e => changeRun(i, key, e.target.value)} />)}
          <span>{ready && !result.error ? valueLabel(one.delta) : '—'}</span>
        </div>;
      })}
    </div>
    <div className="xp-outcome" aria-live="polite">
      <div className="xp-row"><b>직접 측정한 결과</b>
        <span className="xp-status" data-verdict={verdict}>{verdictLabels[verdict]}</span>
      </div>
      <dl>{[
        ['기준 평균', result.baseline], ['후보 평균', result.candidate], ['평균 차이', result.delta],
        ['상대 변화', result.relative],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{valueLabel(value)}</dd></div>)}</dl>
      {result.range && <p className="xp-spread">{consistency(result)}</p>}
      <p className="xp-caption">{result.error || (!ready ? '서로 다른 기준과 후보, 평가 지표와 단위를 지정하세요.'
        : verdict === 'pending' ? '계획한 모든 쌍을 입력하고 방향과 최소 개선 폭을 정하면 판정합니다.'
          : `${directionLabels[exp.direction]} · 최소 ${exp.minimum_gain}${gainUnit(exp.unit)} · 통계적 유의성은 별도 확인이 필요합니다.`)}</p>
    </div>
  </section>;
}

export default function ExperimentEditor({ book, edit, children, replay, openClaim }: {
  book: Notebook; edit: Edit; children: ReactNode; replay: () => void; openClaim: () => void;
}) {
  const exp = book.experiment ?? blankExperiment();
  function update(patch: Partial<Experiment>) {
    if (patch.runs?.length === 0) setAllowRename(false);
    edit({ ...book, experiment: { ...exp, ...patch } });
  }
  const locked = hasRuns(exp);
  const [step, setStep] = useState(0);
  const [allowRename, setAllowRename] = useState(false);
  const readOnly = locked && !allowRename;
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const editor = container.current;
    const body = editor?.closest('.ew-body');
    if (!editor || !body) return;
    const panels = editor.querySelectorAll(':scope > section');
    function trackStep() {
      if (!editor || !body) return;
      const parent = editor.scrollHeight > editor.clientHeight ? editor : body;
      const area = parent.getBoundingClientRect();
      let index = 0;
      panels.forEach((panel, i) => {
        const rect = panel.getBoundingClientRect();
        if (rect.top < area.top + 95 || (i === 2 && rect.bottom <= area.bottom + 1)) index = i;
      });
      setStep(index);
    }
    editor.addEventListener('scroll', trackStep);
    body.addEventListener('scroll', trackStep);
    return () => {
      editor.removeEventListener('scroll', trackStep);
      body.removeEventListener('scroll', trackStep);
    };
  }, []);
  function jump(i: number) {
    setStep(i);
    const panel = container.current?.querySelector<HTMLElement>('#xp-step-' + i);
    panel?.scrollIntoView?.({ block: 'start' });
    panel?.focus({ preventScroll: true });
  }
  return <div className="ew-main xp-editor" ref={container}>
    <nav className="xp-steps" aria-label="실험 구성">
      {steps.map((name, i) => <button type="button" key={name} onClick={() => jump(i)} aria-current={i === step ? 'step' : undefined}>
        <span>{i + 1}</span>{name}
      </button>)}
    </nav>
    <section id="xp-step-0" tabIndex={-1}>
      <div className="xp-row"><h3 className="ew-title">실험 설계</h3>
        <button type="button" className="ew-secondary" onClick={openClaim}>가설과 원문 대조</button>
        <span className="xp-caption">{exp.source_keys.length === 2 ? '근거 2건 연결됨' : '직접 작성'}</span>
      </div>
      <label className="ew-field">연구 가설
        <textarea aria-label="연구 가설" rows={2} value={book.hypothesis} maxLength={2000} placeholder="어떤 조건에서 무엇이 얼마나 달라질까요?"
          onChange={e => edit({ ...book, hypothesis: e.target.value })} /></label>
      <div className="xp-grid">
        <label className="ew-field">비교 기준선
          <textarea aria-label="비교 기준선" readOnly={readOnly} rows={1} placeholder="기존 방법" value={book.baseline} maxLength={2000}
            onChange={e => edit({ ...book, baseline: e.target.value })} /></label>
        <label className="ew-field">후보 방법
          <input aria-label="후보 방법" readOnly={readOnly} type="text" placeholder="검토하는 방법" value={exp.candidate} maxLength={250}
            onChange={e => update({ candidate: e.target.value })} /></label>
      </div>
      <label className="ew-field">통제할 조건
        <textarea aria-label="통제할 조건" rows={Math.max(2, Math.min(6, book.controls.split('\n').length))} placeholder="데이터셋 · 분할 · 모델 · 예산 · 평가 절차" value={book.controls} maxLength={2000}
          onChange={e => edit({ ...book, controls: e.target.value })} /></label>
      <div className="xp-grid xp-measure-spec">
        <label className="ew-field">평가 지표<input aria-label="평가 지표" readOnly={readOnly} type="text" maxLength={120} placeholder="예: Recall@5" value={exp.metric}
          onChange={e => update({ metric: e.target.value })} /></label>
        <label className="ew-field">단위<select aria-label="단위" value={exp.unit} disabled={locked && !!exp.unit}
          onChange={e => update({ unit: e.target.value as Experiment['unit'] })}>
          {units.map(unit => <option key={unit} value={unit}>{fieldUnit(unit) || '선택'}</option>)}
        </select></label>
        <label className="ew-field">반복 횟수<select aria-label="반복 횟수" value={exp.repetitions} onChange={e => update({ repetitions: Number(e.target.value) })}>
          {Array.from({ length: 30 }, (_, i) => <option key={i} disabled={exp.runs.length > i + 1} value={i + 1}>{i + 1}회</option>)}
        </select></label>
      </div>
      {locked && <p className="xp-caption">
        {allowRename ? '이름을 바꿔도 기존 측정값은 유지됩니다.' : '측정값을 비우면 단위를 변경할 수 있습니다.'}
        <button type="button" className="xp-rename" onClick={() => setAllowRename(!allowRename)}>
          {allowRename ? '이름 수정 완료' : '기준·후보·지표 이름 수정'}
        </button>
      </p>}
      <div className="xp-grid">
        <label className="ew-field">목표 방향<select aria-label="목표 방향" value={exp.direction} onChange={e => update({ direction: e.target.value as Experiment['direction'] })}>
          {Object.entries(directionLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label className="ew-field">최소 개선 폭
          <span className="xp-with-unit"><input type="text" aria-label="최소 개선 폭" inputMode="decimal" maxLength={29}
            autoComplete="off" value={exp.minimum_gain} placeholder="미설정"
            onChange={e => update({ minimum_gain: e.target.value })} /><span>{gainUnit(exp.unit)}</span></span></label>
      </div>
      <label className="ew-field">성공 기준
        <textarea aria-label="성공 기준" rows={2} placeholder="예산과 지연 시간 등 추가로 확인할 사항" value={book.success_criteria} maxLength={2000}
          onChange={e => edit({ ...book, success_criteria: e.target.value })} /></label>
      <p className="xp-caption">자동 판정은 목표 방향과 최소 개선 폭만 사용합니다. 서술한 조건은 직접 검토하세요.</p>
      {inputError(exp) && <p role="alert">{inputError(exp)}</p>}
    </section>
    <Measurements exp={exp} update={update} baseline={book.baseline} replay={replay} />
    <section id="xp-step-2" tabIndex={-1}>{children}</section>
  </div>;
}
