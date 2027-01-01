import { useEffect, useRef, useState } from 'react';
import type { Notebook } from '../../api/projectWorkspace';
import { analyzePair, targetVerdict } from '../../utils/experimentMath';
import { armName, changeUnit, draftPair, hasRuns, matchesPlan, verdictLabels } from '../../utils/experimentPlan';
import type { EvidenceCard } from '../../utils/projectEvidence';
import { Icon } from './HomeRow';
import { Mark } from './EvidenceArt';

type Pair = ReturnType<typeof analyzePair>;

function ConditionRows({ pair }: { pair: Pair }) {
  return <details className="xp-checks" open={pair.status === 'hold'}>
    <summary>
      <span>비교 조건</span>
      <span className="xp-muted">{pair.controlRows.filter(r => r.status === 'match').length} / {pair.controlRows.length} 일치</span>
      <Mark name="down" size={15} />
    </summary>
    <div className="xp-controls-grid">
      {pair.controlRows.map(row => <div key={row.key} className="xp-condition" data-state={row.status}>
        <b>{row.label}</b>
        <span>{row.status !== 'match' && '기준 '}{row.left}</span>
        {row.status !== 'match' && <span>후보 {row.right}</span>}
        <small>{row.status === 'match' ? '일치' : row.status === 'mismatch' ? '불일치' : '미확인'}</small>
      </div>)}
    </div>
  </details>;
}

function ArmSelect({ label, choices, value, onChange }: {
  label: string; choices: EvidenceCard[]; value: string; onChange: (key: string) => void;
}) {
  return <label className="xp-arm">
    <span>{label}</span>
    <select aria-label={label} value={value} onChange={e => onChange(e.target.value)}>
      {choices.map(card => <option value={card.key} key={card.key}>{armName(card)}</option>)}
    </select>
  </label>;
}

/** A zero-based scale for nonnegative measurements. Labels and differences keep their exact decimal strings. */
function ValueComparison({ pair }: { pair: Pair }) {
  const values = [pair.baseline, pair.candidate];
  const numbers = values.map(s => Number.parseFloat(s));
  const max = pair.unit === '%' ? 100 : Math.max(...numbers);
  const bars = max > 0 && numbers.every(n => Number.isFinite(n) && n >= 0 && n <= max);
  return <div className="xp-measures">
    <div className="xp-comparands">
      {values.map((v, i) => <div className="xp-measure" key={i}>
        <span>{i === 0 ? '기준' : '후보'}</span>
        {bars && <div aria-hidden="true" className="xp-track"><i style={{ width: (numbers[i] / max * 100) + '%' }} /></div>}
        <b>{v}</b>
      </div>)}
    </div>
    <div className="xp-delta">
      <small>후보 − 기준</small>
      <b>{pair.delta}</b>
      {pair.relative != null && <span>상대 변화 {pair.relative}</span>}
    </div>
  </div>;
}

export default function NumericComparison({ book, selected, edit, design, review, hasDecision }: {
  book: Notebook; selected: EvidenceCard[]; hasDecision: boolean; edit: (book: Notebook) => void; design: () => void; review: () => void;
}) {
  const [previewKeys, setPreview] = useState('');
  const previewPanel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!previewKeys) return;
    previewPanel.current?.focus({ preventScroll: true });
    previewPanel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [previewKeys]);
  const [base, ...others] = selected;
  const [candidate] = others;
  if (!base || !candidate) return null;
  const pair = analyzePair(base, candidate);
  const exp = book.experiment;
  const linked = matchesPlan(book, base, candidate);
  const ready = pair.status === 'conditional';
  const canUse = pair.verified;
  const pairKeys = base.key + candidate.key;
  const preview = previewKeys === pairKeys;
  const draft = draftPair(base, candidate);
  const target = exp && linked && exp.metric === pair.metric && exp.unit === pair.unit
    && exp.candidate === armName(candidate) && book.baseline === armName(base)
    ? targetVerdict(base, candidate, exp.direction, exp.minimum_gain) : 'pending';
  function choose(first: string, second: string) {
    const rest = book.comparison.filter(key => key !== first && key !== second);
    edit({ ...book, comparison: [first, second, ...rest] });
    setPreview('');
  }
  const initialized = !!(book.baseline || book.controls || book.hypothesis || book.success_criteria || exp);
  return <section className="xp-pair" aria-label="선택한 두 근거 비교">
    <div className="xp-selects">
      <ArmSelect label="기준 근거" choices={selected} value={base.key} onChange={key => choose(key, key === candidate.key ? base.key : candidate.key)} />
      <button type="button" className="xp-swap" title="기준과 후보 바꾸기" aria-label="기준과 후보 바꾸기"
        onClick={() => choose(candidate.key, base.key)}><Icon name="compare" /></button>
      <ArmSelect label="비교 후보" choices={others} value={candidate.key} onChange={key => choose(base.key, key)} />
    </div>
    <div className="xp-report" data-held={!ready}>
      <div className="xp-row">
        <strong>{ready ? pair.metric : '직접 비교 보류'}</strong>
        <span className="xp-status">{ready ? '원문 표 대조' : '조건 확인 필요'}</span>
      </div>
      {ready ? <>
        <ValueComparison pair={pair} />
        {target !== 'pending' && exp && <p className="xp-target">
          논문 보고값 기준 · 최소 개선 폭 {exp.minimum_gain}{changeUnit(exp.unit)} · {verdictLabels[target]}
        </p>}
      </> : <p className="xp-hold">{pair.reason} · {canUse ? '조건을 맞춘 뒤 다시 측정하세요.' : '원문 표에서 대조된 수치만 계산할 수 있습니다.'}</p>}
      {canUse && <ConditionRows key={base.key + candidate.key} pair={pair} />}
    </div>
    {canUse && <div className="xp-handoff">
      <span>{linked ? '이 두 근거로 설계한 실험입니다.' : '보고값과 실제 측정값은 분리합니다.'}</span>
      <div className="ew-actions">
        <button type="button" className="ew-secondary" onClick={review}><Mark name="spark" size={16} />에이전트 검토</button>
        <button type="button" className="ew-primary" aria-expanded={linked ? undefined : preview}
          onClick={() => linked ? design() : setPreview(preview ? '' : pairKeys)}>
          <Mark name="flask" size={16} />{linked ? '연결한 실험 열기' : '실험 설계로 가져오기'}
        </button>
      </div>
    </div>}
    {preview && canUse && !linked && <section className="xp-preview" aria-label="설계 초안 확인" ref={previewPanel} tabIndex={-1}>
      <h4>{draft.baseline} → {draft.experiment.candidate}</h4>
      <p>{ready ? draft.experiment.metric + ' · ' + pair.unit : '지표와 단위를 직접 지정하세요.'}</p>
      <p className="xp-lines">{draft.controls}</p>
      {initialized && <p role="alert">적용하면 편집 중인 실험 계획{exp && hasRuns(exp) ? '과 자체 측정값' : ''}을 교체합니다. 저장된 판단 이력은 유지됩니다.</p>}
      {hasDecision && <p role="alert">작성 중인 판단을 먼저 저장하거나 비워 주세요.</p>}
      <div className="ew-actions">
        <button type="button" className="ew-secondary" onClick={() => setPreview('')}>취소</button>
        <button type="button" className="ew-primary" disabled={hasDecision} onClick={() => {
          edit({ ...book, ...draft, hypothesis: '', success_criteria: '' });
          design();
        }}>{initialized ? '새 계획으로 교체' : '설계 초안 적용'}</button>
      </div>
    </section>}
  </section>;
}
