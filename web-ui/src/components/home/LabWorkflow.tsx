import { useEffect, useRef, useState } from 'react';
import type { Project } from '../../api/researchProjects';
import { readWorkspace, type Notebook } from '../../api/projectWorkspace';
import { listBenchmarks, type Benchmark } from '../../api/researchBenchmarks';
import { advanceWorkflow, runWorkflow, type WorkflowInput, type WorkflowReceipt } from '../../api/researchWorkflow';
import type { Material } from './WorkspaceSources';
import { groups, type Tool } from './labTools';
import { LabIcon } from './LabIcon';
import { Mark } from './EvidenceArt';
import './LabWorkflow.css';

type Props = {
  project: Project;
  conversationPapers?: string[];
  linked: Material[];
  launch: (tool: Tool, proposalId?: string, benchmark?: Benchmark) => void;
  onPin: () => void;
};

const tools = groups.flatMap(g => g.tools);
const stepLabels = {
  scope: '범위 확인', retrieve: '근거 탐색', compare: '수치 비교', design: '실험 설계',
  measure: '측정값 검토', verify: '논증 확인', decide: '다음 작업',
};
const statusLabels = { ready: '제안 가능', blocked: '진행 보류', review: '검토 필요' };
const kinds = { document: 'PDF', review: '딥리뷰', bookmark: '저장 자료' };
const coverage = { met: '수치 기준 충족', missed: '수치 기준 미달', pending: '판정 대기' };
const conclusions = { entailed: '성립', refuted: '반박됨', inconsistent: '전제 모순', undetermined: '전제 부족' };
const errStatus = (e: unknown) => (e as { response?: { status?: number } })?.response?.status;
const same = (a: WorkflowInput['sources'][number], b: Material) => a.kind === b.kind && a.id === b.id;

function Results({ receipt: r, advance, launch, busy, benchmark, experiment }: {
  benchmark?: Benchmark; experiment?: Notebook['experiment'];
  receipt: WorkflowReceipt; advance: () => void; launch: Props['launch']; busy: boolean;
}) {
  const { evidence, comparison: c, measurement: m, verification: v, design: d } = r;
  const next = tools.find(t => t.id === r.next.tool);
  const selected = v && benchmark?.id === v.benchmark_id ? benchmark : undefined;
  const held = r.steps.filter(s => s.status === 'held').length;
  const shown = new Set([r.summary, c?.reason, m?.reason, ...(v?.criteria.map(f => f.label) ?? [])]);
  const reason = !shown.has(r.next.reason) && r.next.reason;
  const blockers = [...new Set(r.blockers)].filter(note => !shown.has(note) && note !== reason);
  const classified = m && m.completed > 0 && experiment?.direction
    && m.improved + m.declined + m.tied === m.completed;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [r]);
  return <section className="wf-results" aria-label="에이전트 검토 결과">
    <h3 tabIndex={-1} ref={heading}>{statusLabels[r.status]}</h3>
    <p>{r.summary}</p>
    {r.search_info && <p className="wf-caption">
      {r.search_info.mode === 'hybrid' ? '서버 내 의미 검색' : '용어 검색'} · 후보 {r.search_info.candidate_count}건
      {r.search_info.reason !== 'ok' && ' · 의미 검색을 적용하지 못해 용어 검색 결과를 사용했습니다.'}
    </p>}
    {!!evidence.length && <div className="wf-evidence">{evidence.map((e, i) =>
      <article key={e.key}>
        <h4>{evidence.length === 2 ? (i ? '후보' : '기준') : '근거'} · {e.title}</h4>
        <p className="wf-caption">{[kinds[e.kind], e.page && e.page + '쪽', e.table, e.row, e.column,
          e.saved ? '노트에 있음' : '미저장'].filter(Boolean).join(' · ')}</p>
        {e.verification !== 'verified' && <p className="wf-unverified">{e.verification === 'contradicted'
          ? '원문과 불일치 · 직접 비교에 사용할 수 없습니다.' : '미검증 발췌 · 원문을 직접 확인하세요.'}</p>}
        <blockquote>{e.text}</blockquote>
      </article>)}</div>}
    {c && <section><h4>논문 보고값</h4>
      {c.status === 'conditional' ? <p>{c.metric} · {c.baseline} → {c.candidate}
        {c.delta != null && <> · 차이 <b>{c.delta}</b></>}{c.relative != null && <> · 상대 변화 {c.relative}</>}</p>
        : <p>직접 비교 보류 · {c.reason}</p>}
    </section>}
    {d && <section><h4>실험 설계 초안 · {d.repetitions}회</h4><dl>
      <div><dt>가설</dt><dd>{d.hypothesis}</dd></div>
      <div><dt>통제 조건</dt><dd>{d.controls}</dd></div>
      <div><dt>성공 기준</dt><dd>{d.success_criteria}</dd></div>
      <div><dt>위험</dt><dd>{d.risk}</dd></div>
      <div><dt>반증 조건</dt><dd>{d.falsifier}</dd></div>
    </dl></section>}
    {m && <section className="wf-finding"><h4>프로젝트 측정 · {coverage[m.status]}</h4>
      <p className="wf-caption">{experiment?.metric && experiment.metric + ' · '}저장된 실험의 산술 비교 · 통계적 유의성 미검정</p>
      <p>완료 {m.completed}/{m.planned}회{classified && <> · 개선 {m.improved}회 · 하락 {m.declined}회 · 동일 {m.tied}회</>}</p>
      {m.baseline_mean != null && m.candidate_mean != null && <p>평균 {m.baseline_mean} → {m.candidate_mean} · 차이 <b>{m.delta ?? '확인 필요'}</b></p>}
      {m.status === 'pending' && <p>{m.reason}</p>}
    </section>}
    {v && <section className="wf-finding"><h4>검색 실측 채택 조건 · {conclusions[v.status]}</h4>
      <p className="wf-caption">선택한 실측 · {selected?.details.program.title || v.benchmark_id}
        {selected && ' · ' + selected.details.questions + '문항'}</p>
      <p>{v.lean_status === 'verified' ? 'Lean ' + v.lean_version + ' 검증 완료'
        : '진리표 판정 · Lean 검증 ' + (v.lean_status === 'error' ? '실패' : '사용 불가')}
        {' · '}{v.criteria.filter(f => f.met).length}/{v.criteria.length}개 충족</p>
      <ul className="wf-criteria">{v.criteria.map(f =>
        <li key={f.symbol} data-met={f.met}><span>{f.symbol}. {f.label}</span><b> · {f.met ? '충족' : '미달'}</b></li>)}</ul>
      <p className="wf-caption">이 실측의 채택 조건에 한해 검증합니다. 프로젝트의 측정값과는 별도입니다.</p>
    </section>}
    {!!blockers.length && <section><h4>진행 전 확인</h4>
      <ul>{blockers.map(note => <li key={note}>{note}</li>)}</ul></section>}
    <section className="wf-next">
      <h4>{r.next.label}</h4>{reason && <p>{reason}</p>}
      {r.action !== 'none' && <p className="wf-caption">{r.action === 'pin'
        ? '승인하면 위 미저장 발췌를 근거 노트에 담고 같은 목표로 다시 검토합니다.'
        : '대기 중인 제안만 만듭니다. 계획을 적용하려면 제안 화면에서 다시 승인하세요.'}</p>}
      <div className="wf-actions">
        {r.action !== 'none' && <button type="button" disabled={busy} className="wf-primary" onClick={advance}>
          {r.action === 'pin' ? '선택 근거 저장 및 재검토' : '설계 제안 만들기'}
        </button>}
        {next && <button type="button" disabled={busy} onClick={() => {
          if (selected && (next.id === 'logic' || next.id === 'benchmarks')) launch(next, undefined, selected);
          else launch(next);
        }}>{next.label} 열기 <LabIcon name="arrow" size={16} /></button>}
      </div>
    </section>
    <details className="wf-trace">
      <summary>검토 과정 {r.steps.length}단계 · 보류 {held}단계</summary>
      <ol className="wf-steps">{r.steps.map((s, i) =>
        <li key={i} data-held={s.status === 'held'}>
          <b>{i + 1}. {stepLabels[s.tool]}</b><span>{s.status === 'held' ? '보류' : '완료'}</span>
          {!shown.has(s.message) && <p>{s.message}</p>}
        </li>)}</ol>
    </details>
    <p className="wf-caption">외부 모델 호출 {r.external_calls}회 · 검토 번호 {r.receipt_id.slice(0, 12)}</p>
  </section>;
}

function WorkflowForm({ project, linked, launch, onPin, conversationPapers }: Props) {
  const [book, setBook] = useState<Notebook>();
  const [draft, setDraft] = useState<WorkflowInput>({
    revision: 0, project_revision: project.revision,
    goal: (project.questions.trim() || project.goal.trim()).slice(0, 500),
    sources: (conversationPapers ?? []).map(id => ({ kind: 'bookmark', id })),
    source_keys: [], semantic: false, use_experiment: false,
    benchmark_id: null, minimum_gain: '', direction: '', repetitions: 3,
  });
  const [benchmarks, setBenchmarks] = useState<Benchmark[]>();
  const [review, setReview] = useState<{ input: WorkflowInput; receipt: WorkflowReceipt }>();
  const [retry, setRetry] = useState(0);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [outdated, setOutdated] = useState(false);
  const request = useRef<AbortController | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    readWorkspace(project.id, signal).then(value => {
      if (signal.aborted) return;
      setBook(value);
      setDraft(prev => ({ ...prev, revision: value.revision, goal: prev.goal || value.hypothesis.slice(0, 500) }));

    }).catch(() => { if (!signal.aborted) setMessage('근거 노트를 불러오지 못했습니다.'); });
    return () => { controller.abort(); request.current?.abort(); };
  }, [project.id, retry]);

  const focusOnLoad = useRef(true);
  useEffect(() => {
    if (book && focusOnLoad.current) {
      focusOnLoad.current = false;
      editor.current?.focus({ preventScroll: true });
      if (conversationPapers?.length) editor.current?.scrollIntoView?.({ block: 'center' });
    }
  }, [book, conversationPapers]);
  const candidates: Material[] = [...linked, ...(book?.documents ?? []).filter(d => d.available)
    .map(d => ({ kind: 'document' as const, id: d.id, title: d.title }))];
  const cards = book?.cards.filter(card => card.passage?.key === card.key) ?? [];
  const { sources, source_keys: keys } = draft;
  const detached = sources.some(ref => !candidates.some(item => same(ref, item)));
  const inputError = !Number.isInteger(draft.repetitions) || draft.repetitions < 1 || draft.repetitions > 30
    ? '반복 횟수를 1~30 사이의 정수로 입력하세요.'
    : !/^(?:\+?[0-9]{1,15}(?:\.[0-9]{1,12})?)?$/.test(draft.minimum_gain)
      ? '최소 개선 폭은 0 이상의 숫자로 입력하세요. 단위 기호는 제외합니다.' : '';

  function edit(patch: Partial<WorkflowInput>) {
    setReview(undefined);
    setNotice('');
    setMessage('');
    setDraft(current => ({ ...current, ...patch }));
  }

  function reload() {
    focusOnLoad.current = true;
    edit({ source_keys: [], sources: [], semantic: false, use_experiment: false, benchmark_id: null });
    setBenchmarks(undefined);
    setBook(undefined);
    setOutdated(false);
    setRetry(n => n + 1);
  }

  async function perform(action: 'run' | 'advance' | 'benchmarks') {
    if (request.current || !book || outdated || detached || (action !== 'benchmarks' && (inputError || !draft.goal.trim()))) return;
    const controller = new AbortController();
    const signal = controller.signal;
    request.current = controller;
    setBusy(action === 'benchmarks' ? '실측 기록 확인 중…' : action === 'run' ? '선택한 범위 검토 중…' : '승인한 작업을 확인하는 중…');
    setMessage('');
    setNotice('');
    try {
      if (action === 'benchmarks') {
        const result = await listBenchmarks(project.id, signal);
        if (!signal.aborted) setBenchmarks(result.benchmarks.filter(row => row.status === 'completed'));
        return;
      }
      let input = { ...draft, goal: draft.goal.trim() };
      setReview(undefined);
      if (action === 'advance') {
        if (!review) return;
        const { input: approved, receipt } = review;
        const saved = await advanceWorkflow(project.id, approved, receipt, signal);
        if (signal.aborted) return;
        if (saved.action === 'propose' && saved.proposal_id) {
          const next = tools.find(t => t.id === 'review')!;
          launch(next, saved.proposal_id);
          return;
        }
        onPin();
        setNotice('선택한 근거를 저장했습니다.');
        setBusy('저장한 근거로 다시 검토하는 중…');
        const updated = await readWorkspace(project.id, signal);
        if (signal.aborted) return;
        const picked = receipt.evidence.map(e => e.key);
        if (updated.revision !== saved.revision || picked.some(k => !updated.cards.some(c => c.key === k && c.passage?.key === k))) {
          setOutdated(true);
          setMessage('저장 이후 자료가 변경되었습니다. 최신 근거를 다시 확인하세요.');
          return;
        }
        input = { ...approved, revision: updated.revision, source_keys: picked, sources: [], semantic: false };
        setBook(updated);
        setDraft(input);
      }
      const receipt = await runWorkflow(project.id, input, signal);
      if (!signal.aborted) setReview({ input, receipt });
    } catch (error) {
      if (signal.aborted) return;
      const stale = action === 'advance' || [404, 409, 410].includes(errStatus(error) ?? 0);
      setOutdated(stale);
      setMessage(stale ? '저장 여부와 최신 자료를 확인한 뒤 다시 검토하세요. 프로젝트가 바뀌었다면 페이지를 새로고침하세요.'
        : '검토하지 못했습니다. 입력과 서버 연결을 확인하세요.');
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setBusy('');
      }
    }
  }

  if (!book) return message
    ? <div role="alert">{message} <button type="button" onClick={reload}>다시 시도</button></div>
    : <p role="status">근거 노트 불러오는 중…</p>;

  return <>
    <fieldset disabled={!!busy || outdated || detached}>
      <label className="wf-goal">연구 목표
        <textarea ref={editor} maxLength={500} value={draft.goal} rows={2}
          onChange={e => edit({ goal: e.target.value })} placeholder="어떤 조건에서 결과가 달라지는지 적어 주세요." />
      </label>
      <div className="wf-scope">
        <fieldset><legend>저장한 근거 · {keys.length}/6</legend>
          {!cards.length && <p className="wf-caption">확인 가능한 발췌가 없습니다.</p>}
          <div className="wf-picks">{cards.map(card => {
            const order = keys.indexOf(card.key);
            return <label key={card.key}>
              <input type="checkbox" checked={order !== -1} disabled={order === -1 && keys.length >= 6}
                onChange={() => edit({ source_keys: order === -1 ? [...keys, card.key] : keys.filter(k => k !== card.key) })} />
              <span>{card.title}<small>{card.passage?.text}</small></span>
              {order >= 0 && <b>{keys.length === 2 && !sources.length ? (order ? '후보' : '기준') : order + 1}</b>}
            </label>;
          })}</div>
          {keys.length === 2 && !sources.length && <button type="button" onClick={() => edit({ source_keys: [...keys].reverse() })}>기준과 후보 바꾸기</button>}
        </fieldset>
        <fieldset><legend>검색할 자료 · {sources.length}/4</legend>
          {!candidates.length && <p className="wf-caption">직접 연결한 저장 자료·완료 리뷰·PDF가 없습니다.</p>}
          <div className="wf-picks">{candidates.map(item => {
            const selected = sources.some(ref => same(ref, item));
            return <label key={item.kind + item.id}>
              <input type="checkbox" checked={selected} disabled={!selected && sources.length >= 4} onChange={() => {
                const next = selected ? sources.filter(ref => !same(ref, item)) : [...sources, { kind: item.kind, id: item.id }];
                edit({ sources: next, semantic: next.length > 0 && draft.semantic });
              }} />
              <span>{item.title}<small>{kinds[item.kind]}</small></span>
            </label>;
          })}</div>
          {!!sources.length && <label className="wf-check">
            <input type="checkbox" checked={draft.semantic} onChange={e => edit({ semantic: e.target.checked })} />의미 검색
          </label>}
        </fieldset>
      </div>
      <p className="wf-caption">저장한 근거 두 건만 선택하면 첫 번째가 기준입니다. 더 많은 자료를 선택하면 목표에 맞는 근거를 찾습니다.</p>
      <details className="wf-options">
        <summary>실험 조건과 검증 범위</summary>
        <div className="wf-settings">
          <label>개선 방향<select value={draft.direction} onChange={e => edit({ direction: e.target.value as WorkflowInput['direction'] })}>
            <option value="">미정</option><option value="higher">높을수록 좋음</option><option value="lower">낮을수록 좋음</option>
          </select></label>
          <label>최소 개선 폭<input type="text" inputMode="decimal" placeholder="예: 2" value={draft.minimum_gain}
            onChange={e => edit({ minimum_gain: e.target.value })} /></label>
          <label>반복 횟수<input type="number" min={1} max={30} value={draft.repetitions || ''}
            onChange={e => edit({ repetitions: Number(e.target.value) })} /></label>
        </div>
        <p className="wf-caption">저장한 측정값과 실측은 기존 기록의 조건으로 판정합니다. 포함하면 설계 제안과 근거 저장은 진행하지 않습니다.</p>
        <label className="wf-check"><input type="checkbox" checked={draft.use_experiment} onChange={e => edit({ use_experiment: e.target.checked })} />저장한 실험값 포함</label>
        {!benchmarks && <button type="button" onClick={() => void perform('benchmarks')}>실측 기록 불러오기</button>}
        {benchmarks && (benchmarks.length ? <label className="wf-record">실측 기록 선택
          <select value={draft.benchmark_id ?? ''} onChange={e => edit({ benchmark_id: e.target.value || null })}>
            <option value="">검증 안 함</option>
            {benchmarks.map(b => <option key={b.id} value={b.id}>{b.details.program.title} · {b.details.questions}문항</option>)}
          </select>
        </label> : <p className="wf-caption">완료한 검색 실측이 없습니다.</p>)}
      </details>
      <p className="wf-caption">선택한 자료만 서버에서 검토합니다. 원문 저장, 외부 모델 호출, 실험 실행과 계획 채택은 수행하지 않습니다.</p>
      {inputError && <p role="alert">{inputError}</p>}
      <button className="wf-primary" type="button" disabled={!draft.goal.trim() || !!inputError}
        onClick={() => void perform('run')}>연구 흐름 실행 <LabIcon name="arrow" size={16} /></button>
    </fieldset>
    {busy && <p role="status">{busy}</p>}
    {notice && <p role="status">{notice}</p>}
    {message && <div role="alert">{message}{outdated && <button type="button" onClick={reload}>최신 기록 불러오기</button>}</div>}
    {detached && <div role="alert">연결이 바뀐 자료가 있습니다. <button type="button" onClick={reload}>자료 다시 선택</button></div>}
    {!detached && review && <Results receipt={review.receipt} experiment={book.experiment}
      benchmark={benchmarks?.find(b => b.id === review.receipt.verification?.benchmark_id)} advance={() => void perform('advance')} launch={launch} busy={!!busy} />}
  </>;
}

export default function LabWorkflow(props: Props) {
  const [expanded, setExpanded] = useState(!!props.conversationPapers?.length);
  return <section aria-label="연구 에이전트" className="lab-workflow">
    <button className="wf-toggle" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <Mark name="spark" />{expanded ? '연구 에이전트 닫기' : '연구 에이전트 열기'}<Mark name="down" size={16} />
    </button>
    {!expanded && <p className="wf-caption">근거를 비교하고 실험 설계, 측정값과 논증을 한 번에 검토합니다.</p>}
    {expanded && <WorkflowForm {...props} />}
  </section>;
}
