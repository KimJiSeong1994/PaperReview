import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { TrialContext } from '../../contexts/trialContext';
import { groups, type TrialKey } from './labTools';
import { Mark } from './EvidenceArt';
import { useModalDialog } from './useModalDialog';
import LabComparison, { type ComparisonDraft } from './LabComparison';
import LabEvidenceTrial, { type EvidenceDraft } from './LabEvidenceTrial';
import LabDataTrial, { type DataDraft } from './LabDataTrial';
import LabLogicTrial, { type LogicDraft } from './LabLogicTrial';
import './LabTrial.css';

export type TrialPlan = { minimum: string; repetitions: number };
export type Changes = {
  comparison?: ComparisonDraft;
  evidence?: EvidenceDraft;
  predictions?: DataDraft;
  logic?: LogicDraft;
};
type Props = {
  onDirty?: () => void;
  onClear?: () => void;
  onPlan?: (template: TrialPlan) => void;
  hasProject?: boolean;
};

const topics: Record<TrialKey, string> = {
  plan: '검색 방식별 정답률', review: '비교 조건 점검', runs: '임계값별 검색 결과',
  sources: '실험 기록에서 찾기', notes: '원문과 수치 비교', claim: '가설과 반례 대조',
  logic: '전제와 반례', benchmarks: '가상 문헌의 검색 순위', replay: '정답과 예측 대조',
};

function download(changes: Changes) {
  const payload = { format: 'lab-trial-v1', scope: '예제 노트 · 임시 편집 내용', ...changes };
  const file = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = '예제-노트-편집내용.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function ClearTrial({ cancel, clear }: { cancel: () => void; clear: () => void }) {
  const ref = useModalDialog();
  return <dialog ref={ref} className="trial-clear" aria-labelledby="clear-title"
    onCancel={e => { e.preventDefault(); cancel(); }}>
    <h3 id="clear-title">임시 작업을 모두 지울까요?</h3>
    <p>바꾼 수치, 붙여넣은 표, 메모와 판단이 사라집니다. 프로젝트 기록은 유지됩니다.</p>
    <div className="trial-row">
      <button type="button" data-autofocus onClick={cancel}>계속 편집</button>
      <button type="button" onClick={clear}>모두 지우기</button>
    </div>
  </dialog>;
}

export default function LabTrial({ onDirty, onClear, onPlan, hasProject }: Props = {}) {
  const session = useContext(TrialContext);
  const [initial] = useState(session?.snapshot);
  const [tool, setTool] = useState<TrialKey>(initial?.tool ?? 'plan');
  const [changes, setChanges] = useState<Changes>(initial?.changes ?? {});
  const [clearing, setClearing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);
  const changed = Object.keys(changes).length > 0;
  const active = groups.flatMap(g => g.tools).find(item => item.id === tool)!;
  const evidence = tool === 'notes' || tool === 'sources' || tool === 'claim';
  const data = tool === 'replay' || tool === 'benchmarks' || tool === 'runs';
  const comparison = tool === 'plan' || tool === 'review';
  const minimum = changes.comparison?.minimum ?? '2';
  const validMinimum = /^\d{1,3}(\.\d{1,2})?$/.test(minimum) && Number(minimum) <= 100;
  function change(patch: Changes) {
    const next = { ...changes, ...patch };
    setChanges(next);
    session?.update({ tool, changes: next });
    onDirty?.();
  }
  function go(next: TrialKey) {
    setExpanded(false);
    if (tool === next) { heading.current?.focus(); return; }
    moveFocus.current = true;
    setTool(next);
  }
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    if (changed) session?.update({ tool, changes });
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: 'nearest' });
  }, [tool, changed, changes, session]);

  return <section className="lab-trial" aria-label="예제 노트">
    <button className="trial-switch" type="button" aria-expanded={expanded} aria-controls="trial-navigation"
      onClick={event => {
        if (!expanded) event.currentTarget.closest('section')?.scrollIntoView?.({ block: 'start' });
        setExpanded(!expanded);
      }}><strong>{active.label}</strong><span>도구 9개 <Mark name="down" size={16} /></span></button>
    <nav className="trial-nav" id="trial-navigation" data-expanded={expanded} aria-label="예제 도구">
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
        <small>{changed ? '임시 편집 중 · 새로고침하거나 로그아웃하면 지워집니다.' : '입력은 이 화면에서만 처리합니다.'}</small>
        {changed && <div className="trial-backup">
          <button type="button" title="수정한 예제 입력과 임시 판단을 JSON으로 내려받습니다" onClick={() => download(changes)}>편집 내용 받기</button>
          {onClear && <button type="button" onClick={() => setClearing(true)}>임시 작업 지우기</button>}
        </div>}
      </div>
      <h2 ref={heading} tabIndex={-1}><span>{active.label}</span>{topics[tool]}</h2>
      <div hidden={!comparison}>
        <LabComparison initialDraft={initial?.changes.comparison} tool={tool === 'review' ? 'review' : 'plan'} onNavigate={go} onDraft={d => change({ comparison: d })} />
        {onPlan && <div className="trial-transfer">
          <p>계획만 가져옵니다. 예제 수치와 판정은 제외됩니다.</p>
          <button type="button" disabled={!validMinimum}
            onClick={() => onPlan({ minimum, repetitions: changes.comparison?.runs.length ?? 3 })}>
            {hasProject ? '프로젝트에서 설계 검토' : '새 프로젝트에서 설계 검토'} <Mark name="next" size={15} />
          </button>
        </div>}
      </div>
      <div hidden={!evidence}><LabEvidenceTrial initialDraft={initial?.changes.evidence} tool={evidence ? tool : 'sources'} onNavigate={go} onDraft={d => change({ evidence: d })} /></div>
      <div hidden={!data}><LabDataTrial initialDraft={initial?.changes.predictions} tool={data ? tool : 'runs'} onNavigate={go} onDraft={d => change({ predictions: d })} /></div>
      <div hidden={tool !== 'logic'}><LabLogicTrial initialDraft={initial?.changes.logic} onDraft={d => change({ logic: d })} /></div>
      {clearing && onClear && <ClearTrial cancel={() => setClearing(false)} clear={onClear} />}
    </div>
  </section>;
}
