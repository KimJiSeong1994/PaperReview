import ArgumentReview from './ArgumentReview';
import type { Benchmark } from '../../api/researchBenchmarks';
import { message } from '../../utils/researchInputs';
import ResearchRuns from './ResearchRuns';
import ResearchBenchmarks, { type Transfer } from './ResearchBenchmarks';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Notebook } from '../../api/projectWorkspace';
import {
  getProposals, propose, resolveProposal, type Proposal, type ReplayInput, type Review, type ReviewInput,
} from '../../api/researchAgent';
import { armName, directionLabels, hasRuns } from '../../utils/experimentPlan';
import { Mark } from './EvidenceArt';
import { ReplayForm, ReplayResult } from './ResearchReplay';
import './ResearchAgent.css';

const statuses = { pending: '검토 대기', approved: '승인됨', rejected: '반려됨' };
const modes = { model: 'AI 검토', rules: '규칙 검토', fallback: 'AI 응답 확인 불가 · 규칙 검토로 전환' };

function ReviewForm({ book, question, blocked, openNotes, submit }: {
  book: Notebook; question: string; blocked: boolean; openNotes: () => void; submit: (input: ReviewInput) => Promise<void>;
}) {
  const [goal, setGoal] = useState(question.slice(0, 500));
  const [direction, setDirection] = useState<ReviewInput['direction']>('');
  const [target, setTarget] = useState('');
  const [repetitions, setRepetitions] = useState(3);
  const [ai, setAi] = useState(false);
  const [choice, setChoice] = useState<string[]>([]);
  const choices = book.cards.filter(c => c.passage);
  const keys = [...new Set([...choice, ...book.comparison, ...choices.map(c => c.key)])]
    .filter(key => choices.some(c => c.key === key)).slice(0, 2);
  const ready = keys.length === 2;
  const tablePair = ready && keys.every(k => choices.some(c => c.key === k && c.passage?.type === 'table_cell'));
  function change(i: number, key: string) {
    setChoice(keys[1 - i] === key ? [...keys].reverse() : keys.map((k, n) => n === i ? key : k));
    setAi(false);
  }
  return <>
    <h3 className="ew-title">근거로 실험 설계하기</h3>
    <p className="ra-intro">비교 조건을 확인하고 가설과 반증 기준을 제안합니다. 승인 전에는 현재 계획을 바꾸지 않습니다.</p>
    {!ready ? <div className="ra-empty">
      <Mark name="notebook" size={30} />
      <h4>노트에 근거 두 건을 담아 주세요</h4>
      <p>같은 논문 표의 서로 다른 두 행을 선택하면 수치 차이까지 대조할 수 있습니다.</p>
      <button type="button" className="ew-primary" onClick={openNotes}>근거 찾기<Mark name="next" size={16} /></button>
    </div> : <>
      <label className="ra-goal">연구 질문
        <textarea rows={2} maxLength={500} placeholder="어떤 조건에서 두 방법의 차이를 확인할까요?"
          value={goal} onChange={e => setGoal(e.target.value)} />
      </label>
      <div className="ra-fields">{keys.map((key, i) => <label key={i}>
        {i === 0 ? '기준 근거' : '후보 근거'}
        <select aria-label={i === 0 ? '검토할 기준 근거' : '검토할 후보 근거'} value={key} onChange={e => change(i, e.target.value)}>
          {choices.map((c, n) => <option value={c.key} key={c.key}>{n + 1}. {armName(c)}{c.passage?.column && ' · ' + c.passage.column}</option>)}
        </select>
      </label>)}</div>
      {!tablePair && <p className="ra-warning">표가 아닌 근거는 검토와 보류 이유만 확인할 수 있습니다.</p>}
      <div className="ra-fields ra-trio">
        <label>목표 방향<select aria-label="제안 목표 방향" value={direction}
          onChange={e => setDirection(e.target.value as ReviewInput['direction'])}>
          {Object.entries(directionLabels).map(([k, s]) => <option key={k} value={k}>{s}</option>)}
        </select></label>
        <label>최소 개선 폭<input type="text" inputMode="decimal" aria-label="제안 최소 개선 폭"
          maxLength={29} placeholder="미설정" value={target} onChange={e => setTarget(e.target.value)} /></label>
        <label>반복 횟수<select aria-label="제안 반복 횟수" value={repetitions} onChange={e => setRepetitions(Number(e.target.value))}>
          {Array.from({ length: 30 }, (_, n) => <option key={n} value={n + 1}>{n + 1}회</option>)}
        </select></label>
      </div>
      <p className="ew-caption">백분율은 %p, 그 외는 지표의 원래 단위로 입력하세요. 비교를 보류하면 목표는 직접 지정합니다.</p>
      <div className="ra-opt">
        <label className="ew-check"><input type="checkbox" checked={ai && tablePair} disabled={!tablePair}
          onChange={e => setAi(e.target.checked)} /><Mark name="spark" size={16} />AI로 가설과 반례 검토</label>
        <p className="ew-caption">선택하면 연구 질문과 검증한 두 행의 표·행·열 이름, 조건, 비교 상태를 AI에 보냅니다. 기본 검토는 서버 규칙만 사용합니다.</p>
      </div>
      <div className="ra-end"><button className="ew-primary" type="button"
        onClick={() => submit({ goal, source_keys: keys, direction, minimum_gain: target, repetitions, use_ai: ai && tablePair })}
        disabled={blocked || !goal.trim()}><Mark name="spark" size={16} />비교와 설계 검토</button></div>
    </>}
  </>;
}

function ReviewResult({ review, book, pending }: { review: Review; book: Notebook; pending: boolean }) {
  const { pair, advice, plan } = review;
  const held = pair.status === 'hold';
  const exp = plan.experiment;
  const previous = [book.hypothesis, book.baseline, book.experiment?.candidate, book.controls, book.success_criteria].filter(Boolean);
  return <>
    <p className="ra-eyebrow">{modes[advice.mode]}</p>
    <h3 className="ew-title">{review.goal}</h3>
    <p className="ra-intro">{review.locations.map((l, i) => {
      const card = book.cards.find(c => c.key === review.source_keys[i]);
      return <span key={i}>[{i + 1}] {[l.row || card?.title || '당시 근거', l.page && l.page + '쪽', l.table, l.column].filter(Boolean).join(' · ')}</span>;
    })}</p>
    {held ? <p className="ra-warning"><b>직접 비교 보류</b> · {pair.reason}</p> :
      <div className="ra-metric">
        <div><span>논문 보고값 · {pair.metric}</span><b>{pair.baseline} → {pair.candidate}</b></div>
        <div><span>차이</span><strong>{pair.delta}</strong></div>
        <div><span>상대 변화</span><b>{pair.relative ?? '—'}</b></div>
      </div>}
    <dl className="ra-spec">
      {held && pair.verified && pair.controlRows.filter(c => c.status !== 'match').map(c =>
        <div key={c.key}><dt>{c.label}</dt><dd>기준 {c.left} · 후보 {c.right}</dd></div>)}
      {review.can_apply && <>
        <div><dt>가설</dt><dd>{plan.hypothesis}</dd></div>
        <div><dt>설계</dt><dd>{plan.baseline} → {exp.candidate} · {exp.repetitions}회 반복
          {exp.direction && ' · ' + directionLabels[exp.direction]}</dd></div>
      </>}
      <div><dt>주의할 점</dt><dd>{advice.risk}</dd></div>
      <div><dt>다음 행동</dt><dd>{advice.next_step}</dd></div>
      {review.can_apply && <>
        <div><dt>판단 기준</dt><dd>{plan.success_criteria}</dd></div>
        <div><dt>통제 조건</dt><dd>{plan.controls}</dd></div>
      </>}
    </dl>
    {pending && review.can_apply && !!previous.length && <details className="ra-guide" open>
      <summary>교체할 현재 계획<Mark name="down" size={15} /></summary>
      {previous.map((s, i) => <p key={i}>{s}</p>)}
    </details>}
  </>;
}

function ProposalDetail({ proposal, book, bar, busy, resolve, openPlan, logic }: {
  logic: (seed: string, criterion: string) => void; proposal: Proposal; book: Notebook; bar: HTMLElement | null; busy: boolean; resolve: (p: Proposal, approve: boolean) => void; openPlan: () => void;
}) {
  const review = proposal.kind === 'review';
  const pending = proposal.status === 'pending';
  const replacing = review && !!(book.baseline || book.hypothesis || book.controls || book.success_criteria || book.experiment);
  const blocked = proposal.revision !== book.revision ? '저장된 근거표가 변경됐습니다. 새 검토를 시작하세요.'
    : review && !proposal.details.can_apply ? proposal.details.pair.reason || '원문에서 대조된 서로 다른 두 행이 있어야 설계를 적용할 수 있습니다.'
      : review && book.experiment && hasRuns(book.experiment) ? '기존 측정값이 있어 적용할 수 없습니다. 먼저 판단 이력에 보관한 뒤 측정값을 비우고 다시 검토하세요.' : '';
  return <>
    <div className="ew-row ra-heading"><span>{review ? '실험 설계 제안' : '파일 재평가'} · {new Date(proposal.created_at).toLocaleDateString('ko-KR')}</span>
      <span role="status" className="xp-status" data-verdict={pending ? 'pending' : proposal.status === 'rejected' ? 'missed' : 'met'}>{statuses[proposal.status]}</span></div>
    <p className="ew-caption">제안 번호 · {proposal.id}</p>
    {review ? <ReviewResult review={proposal.details} book={book} pending={pending} /> : <ReplayResult details={proposal.details} />}
    {review && proposal.details.can_apply && <button type="button" className="ew-secondary"
      onClick={() => logic(proposal.details.plan.hypothesis, proposal.details.plan.success_criteria)}>가설을 논증으로 검토<Mark name="next" size={16} /></button>}
    {pending ? <>
      <p className={blocked ? 'ra-warning' : 'ew-caption'}>{blocked || (review
        ? '승인하면 제안한 계획을 적용하고 판단 이력에 추가합니다. 논문 보고값은 측정값으로 사용하지 않습니다.'
        : '기록하면 이 재평가 요약이 판단 이력에 추가됩니다. 현재 실험 계획과 측정값은 유지됩니다.')}</p>
      {bar && createPortal(<>
        <div className="ew-state"><span><Mark name="lock" size={15} />{blocked ? '승인 보류' : replacing ? '현재 계획 교체' : '승인 전'}</span></div>
        <button type="button" disabled={busy} className="ew-secondary" onClick={() => resolve(proposal, false)}>반려</button>
        <button type="button" disabled={busy || !!blocked} className="ew-primary" onClick={() => resolve(proposal, true)}>
          <Mark name="check" size={16} />{review ? '승인하고 계획 적용' : '승인하고 결과 기록'}
        </button>
      </>, bar)}
    </> : bar && createPortal(<>
      <div className="ew-state"><span role="status"><Mark name="check" size={15} />
        {proposal.status === 'approved' ? '판단 이력에 저장됨' : '반려됨 · 계획 유지'}</span></div>
      <button className="ew-secondary" type="button" onClick={openPlan}>실험과 판단 보기 <Mark name="next" size={16} /></button>
    </>, bar)}
  </>;
}

export type AgentPanel = 'review' | 'replay' | 'runs' | 'benchmarks' | 'logic';

export default function ResearchAgent({ start, proposalId, benchmark, id, book, question, dirty, onBusy, updated, go, bar }: {
  start: AgentPanel; proposalId?: string; benchmark?: Benchmark; id: string; book: Notebook; bar: HTMLElement | null; question: string; dirty: boolean; onBusy: (busy: boolean) => void;
  updated: (book: Notebook, feedback: string) => void; go: (n: number) => void;
}) {
  const requested = useRef(proposalId);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [panel, setPanel] = useState<AgentPanel | Proposal>(start);
  const [argument, setArgument] = useState<{ item: Benchmark | null; seed: string; criterion?: string }>({ item: start === 'logic' ? benchmark ?? null : null, seed: '' });
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [runRail, setRunRail] = useState<HTMLDivElement | null>(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const main = useRef<HTMLDivElement>(null);
  const [refresh, setRefresh] = useState(0);
  const history = useRef<HTMLDetailsElement>(null);
  const fetching = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    fetching.current = controller;
    getProposals(id, controller.signal).then(rows => {
      if (controller.signal.aborted) return;
      setProposals(rows);
      if (requested.current) {
        const created = rows.find(p => p.kind === 'review' && p.id === requested.current);
        if (created) {
          setPanel(created);
          requested.current = undefined;
        } else setError('만든 제안을 확인하지 못했습니다. 검토 기록을 새로고침하세요.');
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError('검토 기록을 불러올 수 없습니다. 다시 불러오세요.');
    });
    return () => controller.abort();
  }, [id, refresh]);
  function show(next: typeof panel) {
    requested.current = undefined;
    setPanel(next);
    setError('');
    if (main.current) {
      main.current.scrollTop = 0;
      main.current.focus({ preventScroll: true });
      const body = main.current.closest('.ew-body');
      if (body) body.scrollTop = 0;
    }
  }
  async function perform(label: string, action: () => Promise<Proposal>) {
    if (submitting.current || dirty) return;
    submitting.current = true;
    onBusy(true);
    setError('');
    setProgress(label);
    try {
      const proposal = await action();
      fetching.current?.abort();
      setRefresh(n => n + 1);
      setProposals(old => [proposal, ...old.filter(p => p.id !== proposal.id)]);
      show(proposal);
    } catch (e) { setError(message(e)); }
    finally {
      submitting.current = false;
      setProgress('');
      onBusy(false);
    }
  }
  function submit(input: ReviewInput | ReplayInput) {
    return perform('goal' in input ? '근거와 실험 조건을 검토하고 있습니다…' : '파일과 질문별 결과를 대조하고 있습니다…',
      () => propose(id, book.revision, input));
  }
  function resolve(item: Proposal, approve: boolean) {
    return perform('검토 기록을 저장하고 있습니다…', async () => {
      const result = await resolveProposal(id, book.revision, item, approve);
      updated(result.workspace, approve ? '승인한 내용을 판단 이력에 저장했습니다.' : '제안을 반려했습니다.');
      return result.proposal;
    });
  }
  return <section className="ew-split ra-panel" aria-label="연구 에이전트">
    {bar && typeof panel === 'string' && panel !== 'runs' && panel !== 'benchmarks' && panel !== 'logic' && createPortal(<>
      <div className="ew-state"><span role="status"><Mark name="lock" size={15} />검토 기록은 내 프로젝트에만 저장됩니다.</span></div>
      <button className="ew-reload" disabled={!!progress} type="button" aria-label="검토 기록 새로고침"
        onClick={() => { setError(''); setRefresh(n => n + 1); }}><Mark name="refresh" size={16} /><span>기록 새로고침</span></button>
    </>, bar)}
    <aside className="ew-rail">
      <div className="ra-options">{(['review', 'replay', 'runs', 'benchmarks', 'logic'] as const).map(key =>
        <button type="button" key={key} aria-pressed={panel === key} onClick={() => { if (key !== panel) { setTransfer(null); setArgument({ item: null, seed: '' }); show(key); } }}>
          <Mark name={key === 'review' ? 'spark' : key === 'runs' ? 'flask' : key === 'benchmarks' ? 'check' : key === 'logic' ? 'notebook' : 'grid'} />{key === 'review' ? '설계 제안' : key === 'runs' ? '반복 실험' : key === 'benchmarks' ? '검색 실측' : key === 'logic' ? '논증 검증' : '파일 재평가'}
        </button>)}</div>
      {panel === 'runs' || panel === 'benchmarks' || panel === 'logic' ? <div ref={setRunRail} /> : <details className="ra-history" ref={history} open={window.matchMedia?.('(min-width:821px)').matches ?? true}>
        <summary>검토 기록 <span className="ew-total">{proposals.length}</span><Mark name="down" size={16} /></summary>
        {!proposals.length && <p className="ew-caption">제안과 파일 재평가 결과가 여기에 남습니다.</p>}
        {proposals.map(p => <button type="button" key={p.id} aria-pressed={typeof panel !== 'string' && panel.id === p.id}
          onClick={() => { if (window.innerWidth <= 820) history.current?.removeAttribute('open'); show(p); }}>
          <span>{p.kind === 'review' ? p.details.goal : p.details.baseline + ' → ' + p.details.candidate}</span>
          <small>{statuses[p.status]} · {new Date(p.created_at).toLocaleDateString('ko-KR')}</small>
        </button>)}
      </details>}
    </aside>
    <div ref={main} tabIndex={-1} className="ew-main">
      {dirty && <p className="ra-warning">먼저 하단에서 변경한 근거표를 저장하세요. 저장된 내용만 검토합니다.</p>}
      {panel === 'logic' ? <ArgumentReview id={id} book={book} bar={bar} rail={runRail} dirty={dirty}
        selected={argument.item} seed={argument.seed} criterion={argument.criterion} onBusy={onBusy} updated={updated} openPlan={() => go(2)} /> :
        panel === 'benchmarks' ? <ResearchBenchmarks logic={item => { setArgument({ item, seed: '' }); show('logic'); }} id={id} book={book} bar={bar} rail={runRail} dirty={dirty}
        initialId={start === 'benchmarks' ? benchmark?.id : undefined} parent={transfer} onBusy={onBusy} updated={updated} openPlan={() => go(2)} /> :
        panel === 'runs' ? <ResearchRuns measure={source => { setTransfer(source); show('benchmarks'); }} id={id} book={book} bar={bar} rail={runRail} dirty={dirty}
        onBusy={onBusy} updated={updated} openPlan={() => go(2)} /> :
        panel === 'review' ? <ReviewForm book={book} question={question} blocked={dirty} submit={submit}
        openNotes={() => go(0)} /> : panel === 'replay' ? <ReplayForm book={book} blocked={dirty} submit={submit} /> :
        <ProposalDetail logic={(seed, criterion) => { setArgument({ seed, criterion, item: null }); show('logic'); }} proposal={panel} book={book} bar={bar} busy={!!progress} resolve={resolve} openPlan={() => go(2)} />}
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </section>;
}
