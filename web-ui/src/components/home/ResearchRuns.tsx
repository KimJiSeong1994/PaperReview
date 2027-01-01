import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Notebook } from '../../api/projectWorkspace';
import { actOnRun, draftRun, listRuns, type SearchAction, type SearchProgram, type SearchRun } from '../../api/researchAgent';
import type { Transfer } from './ResearchBenchmarks';
import { message, readFile } from '../../utils/researchInputs';
import { Mark } from './EvidenceArt';
import './ResearchRuns.css';

const statusText = {
  draft: '승인 대기', queued: '실행 대기', running: '탐색 중', paused: '일시정지',
  completed: '평가 완료', expired: '만료', stopped: '중단됨', failed: '평가 실패',
};
const actions = { start: '승인하고 실행', pause: '일시정지', resume: '재개', stop: '중단', record: '판단 이력에 기록' };
const events: Record<string, string> = { ...actions, ...statusText, draft: '초안 생성' };
const active = (r: SearchRun) => ['queued', 'running', 'paused'].includes(r.status);
const when = (s: string) => new Date(s).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const labels = { reference: '정답 파일', predictions: '예측 파일' };
const fileKeys = ['reference', 'predictions'] as const;
type Files = Partial<Record<typeof fileKeys[number], File>>;
const sampleProgram: SearchProgram = {
  title: '시간 관계 질문의 검색 경로 최적화', baseline: 'Dense RAG', candidate: 'GraphRAG',
  model_version: 'demo-8B-v1', router_version: 'demo-router-v1',
  thresholds: ['0.50', '0.60', '0.70', '0.80', '0.90'], strategy: 'adaptive',
  minimum_gain: '1', max_null_drop: '1', max_latency_increase: '10',
  max_candidates: 5, patience: 2, max_seconds: 1800, max_evaluations: 112,
};

// Synthetic inputs use the same file validator and queue as user submissions.
function sampleFiles(): Files {
  const ref = ['query_id,dataset_version,split,question_type,reference'];
  const pred = ['query_id,dataset_version,split,baseline,candidate,route_score,baseline_ms,candidate_ms,router_ms'];
  for (const split of ['explore', 'confirm']) {
    const count = split === 'explore' ? 20 : 12;
    for (let i = 0; i < count; i++) {
      const id = split + '-' + i + ',example-v1,' + split;
      const missing = i % 5 === 0;
      const expected = missing ? 'NO_ANSWER' : 'A';
      const score = [0.75, 0.95, 0.85, 0.63, 0.39][i % 5];
      const left = !missing && i % 5 === 2 ? 'B' : expected;
      const right = missing || i % 5 === 3 ? 'B' : expected;
      ref.push([id, missing ? 'Null' : 'Temporal', expected].join(','));
      pred.push([id, left, right, score, 100, 104, 2].join(','));
    }
  }
  return { reference: new File([ref.join('\n')], 'example-reference.csv'),
    predictions: new File([pred.join('\n')], 'example-predictions.csv') };
}

type Props = {
  measure?: (source: Transfer) => void;
  id: string; book: Notebook; bar: HTMLElement | null; rail: HTMLElement | null; dirty: boolean;
  onBusy: (v: boolean) => void; updated: (b: Notebook, feedback: string) => void; openPlan: () => void;
};

function RunForm({ book, disabled, submit }: {
  book: Notebook; disabled: boolean; submit: (p: SearchProgram, files: Files) => void;
}) {
  const [files, setFiles] = useState<Files>({});
  const [form, setForm] = useState<SearchProgram>({
    ...sampleProgram, max_evaluations: 30000, title: '', baseline: book.baseline.slice(0, 140), candidate: book.experiment?.candidate.slice(0, 140) ?? '',
    router_version: '', model_version: '',
  });
  const [choices, setChoices] = useState(form.thresholds.join(', '));
  const [demo, setDemo] = useState(false);
  const [reset, setReset] = useState(0);
  const [replace, setReplace] = useState(false);
  const [edited, setEdited] = useState(false);
  function fillSample() {
    setFiles(sampleFiles());
    setForm(sampleProgram);
    setChoices(sampleProgram.thresholds.join(', '));
    setDemo(true);
    setReset(n => n + 1);
    setEdited(false);
    setReplace(false);
  }
  const field = (key: keyof Omit<SearchProgram, 'strategy' | 'thresholds'>, label: string, placeholder = '') => {
    const integer = typeof form[key] === 'number';
    return <label key={key}>{label}<input type="text" aria-label={label} maxLength={integer ? 5 : 140}
      inputMode={integer ? 'numeric' : 'text'} placeholder={placeholder} value={form[key] || ''}
      onChange={e => {
        if (integer && !/^\d*$/.test(e.target.value)) return;
        setEdited(true);
        setForm({ ...form, [key]: integer ? Number(e.target.value) : e.target.value });
      }} /></label>;
  };
  const thresholds = choices.split(',').map(s => s.trim());
  const ready = files.reference && files.predictions && thresholds.length >= 2 && thresholds.every(Boolean)
    && Object.values(form).every(v => typeof v === 'string' ? v.trim() : v);
  return <>
    <div className="ew-row rs-heading">
      <h3 className="ew-title">검색 경로 반복 실험</h3>
      <button type="button" className="ew-secondary" onClick={() => edited ? setReplace(true) : fillSample()}>예시 채우기</button>
    </div>
    {replace && <div className="ra-warning rs-overwrite">
      입력 중인 조건과 파일을 예시로 바꿀까요?
      <div className="ew-actions"><button type="button" onClick={() => setReplace(false)}>취소</button>
        <button type="button" onClick={fillSample}>예시로 교체</button></div>
    </div>}
    <p className="ra-intro">질문별 분류 점수가 임계값 이상이면 후보 경로를 사용합니다. 저장된 예측으로 후보를 탐색한 뒤 한 가지를 별도 표본으로 확인합니다.</p>
    <div className="rs-group">{field('title', '실험 이름', '어떤 검색 경로를 검증할까요?')}</div>
    <div className="ra-fields">{field('baseline', '기준 방법', 'Dense RAG')}{field('candidate', '후보 방법', 'GraphRAG')}</div>
    <div className="ra-fields">{field('model_version', '답변 모델 버전')}{field('router_version', '분류기 버전')}</div>
    <details className="ra-guide">
      <summary>입력 형식과 예시 파일<Mark name="down" size={15} /></summary>
      <p>CSV 또는 JSON 배열의 두 파일에 query_id, dataset_version, split을 공통으로 넣으세요. 하나의 판본에서 탐색용 explore와 확인용 confirm에 서로 다른 질문 ID를 배정하세요. 두 분할마다 Null 유형이 필요합니다.</p>
      <p>정답에는 question_type, reference를, 예측에는 baseline, candidate, route_score(0~1), baseline_ms, candidate_ms, router_ms를 추가합니다. 정답과 예측은 양 끝 공백을 제거한 뒤 대소문자를 구분합니다.</p>
      <div className="ew-actions">{fileKeys.map(key => <button type="button" key={key} onClick={() => {
        const f = sampleFiles()[key]!;
        const a = document.createElement('a');
        a.download = f.name; a.href = URL.createObjectURL(f); a.click();
        window.setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      }}><Mark name="save" size={15} />{labels[key]} 예시</button>)}</div>
    </details>
    <div className="ra-fields" key={reset}>{fileKeys.map(key =>
      <label key={key} className="ra-file"><Mark name="upload" /><b>{labels[key]}</b>
        <span>{files[key]?.name || 'CSV 또는 JSON 선택'}</span>
        <input type="file" accept=".csv,.json,application/json,text/csv" aria-label={labels[key]} onChange={e => {
          setFiles({ ...files, [key]: e.target.files?.[0] }); setDemo(false); setEdited(true);
        }} />
      </label>)}</div>
    <p className="ew-caption">{demo && '예시 데이터입니다. '}파일당 1 MiB · 5,000행까지. 원문과 개별 답변을 보관하지 않습니다. 종료 시 계산용 행을 지우고 재사용 검사에 필요한 ID 식별값은 프로젝트에 남깁니다.</p>
    <div className="ra-fields rs-method">
      <label>탐색 방식<select aria-label="탐색 방식" value={form.strategy}
        onChange={e => { setEdited(true); setForm({ ...form, strategy: e.target.value as SearchProgram['strategy'] }); }}>
        <option value="adaptive">결과에 따라 조정</option><option value="fixed">입력 순서대로</option>
      </select></label>
      <label>허용 임계값 · 쉼표로 구분<input type="text" maxLength={240} value={choices} onChange={e => { setEdited(true); setChoices(e.target.value); }} /></label>
    </div>
    <details className="ra-guide">
      <summary>목표와 실행 한도 조정 <Mark name="down" size={15} /></summary>
      <div className="ra-fields ra-trio">{field('minimum_gain', '최소 개선 폭 (%p)')}{field('max_null_drop', 'Null 하락 한도 (%p)')}{field('max_latency_increase', 'p95 증가 한도 (%)')}</div>
      <div className="ra-fields">{field('max_candidates', '최대 후보 수')}{field('patience', '연속 미개선 횟수')}{field('max_seconds', '전체 시간 (초)')}{field('max_evaluations', '최대 평가 문항 수')}</div>
      <p>후보 최대 15개, 최대 1,800초, 누적 75,000문항입니다. 임계값별로 탐색 표본 전체를 평가하고 최종 확인 1회 분량을 남깁니다.</p>
    </details>
    <div className="ra-end"><button type="button" className="ew-primary" disabled={!ready || disabled}
      onClick={() => submit({ ...form, thresholds }, files)}>실행 조건 검토 <Mark name="next" size={16} /></button></div>
  </>;
}

function RunSummary({ run }: { run: SearchRun }) {
  const d = run.details;
  const { program: p, manifest: m, confirmation: final } = d;
  const best = d.trials.find(t => t.threshold === d.best_threshold);
  const draft = run.status === 'draft';
  const cap = Math.min(p.max_candidates, Math.floor((p.max_evaluations - m.confirm_count) / m.explore_count));
  return <>
    <div className="ew-row ra-heading"><span>저장된 예측 기반 · {m.dataset_version}</span>
      <span className="xp-status" role="status" data-verdict={run.status === 'completed' ? 'met' : 'pending'}>
        {run.status === 'running' && d.phase === 'confirm' ? '최종 확인 대기' : statusText[run.status]}</span></div>
    <h3 className="ew-title">{p.title}</h3>
    <p className="ra-intro">{p.baseline} → {p.candidate} · {p.strategy === 'adaptive' ? '결과에 따라 조정' : '입력 순서대로'}</p>
    <div className="ra-metric rs-metrics">
      <div><span>탐색 후보</span><strong>{d.trials.length} / {p.max_candidates}</strong></div>
      <div><span>최선 임계값</span><strong>{d.best_threshold ?? '—'}</strong></div>
      <div><span>평가 문항</span><b>{d.evaluated_rows.toLocaleString()} / {p.max_evaluations.toLocaleString()}</b></div>
    </div>
    {draft ? <p className="ew-caption">승인하면 최대 {cap}개 후보와 최종 1개를 평가합니다. 외부 호출 비용은 없습니다. 초안은 {when(d.draft_expires_at)}까지 유효합니다.</p> : <>
      {active(run) && d.deadline_at && <p className="ew-caption">종료 한도 {when(d.deadline_at)} · 일시정지 시간 포함 · {run.status === 'paused' ? '재개 전까지 평가를 멈춥니다.' : '창을 닫아도 서버에서 계속됩니다.'}</p>}
      {final && <div className="rs-confirm" data-pass={final.verdict === 'met'}>
        <div className="ew-row"><b>최종 확인 · {final.count}문항</b><b>{final.verdict === 'met' ? '수치 기준 충족' : '판정 보류'}</b></div>
        <div>정확도 {final.delta} · Null {final.null_delta} · 추정 p95 {final.latency_change}</div>
        <p>기준 {final.baseline_correct}개 정답 → 선택 경로 {final.candidate_correct}개 정답 · {final.routed}개 후보 사용</p>
        {final.reasons.map(reason => <p key={reason}>{reason}</p>)}
      </div>}
      {d.reason && <p className="ew-caption rs-note" role="status">{d.reason}</p>}
      {!!d.trials.length && <div className="ra-table rs-table"><table aria-label="탐색 시도">
        <thead><tr><th>임계값</th><th>정확도 Δ</th><th>Null Δ</th><th>p95 Δ</th><th>선택</th></tr></thead>
        <tbody>{d.trials.map(t => <tr key={t.threshold} data-best={t === best}>
          <th scope="row">{t.threshold}</th><td>{t.delta}</td><td>{t.null_delta}</td><td>{t.latency_change}</td>
          <td>{t === best ? '최선' : t.kept ? '개선' : '제외'}</td>
        </tr>)}</tbody>
      </table></div>}
      {d.search_end && <p className="ew-caption">{d.search_end}</p>}
      {!!d.trials.length && <details className="ra-guide"><summary>후보 선택과 제외 이유 <Mark name="down" size={15} /></summary>
        {d.trials.map((t, i) => <div key={t.threshold} className="rs-explain">
          <b>{i + 1} · 임계값 {t.threshold} · 후보 경로 {t.routed}/{t.count}건</b>
          <p>{t.rationale} {t.reasons.join(' ') || (t.kept ? '제한 조건을 지키며 이전 성적을 개선했습니다.' : '이전 최선의 정확도를 넘지 못했습니다.')}</p>
          <p>정답 {t.baseline_correct} → {t.candidate_correct}개 · p95 {t.baseline_ms} → {t.candidate_ms}ms</p>
        </div>)}
      </details>}
    </>}
    <details open={draft} className="ra-guide">
      <summary>실험 조건과 한도 <Mark name="down" size={15} /></summary>
      <dl className="ra-spec">
        <div><dt>표본 분리</dt><dd>탐색 {m.explore_count}문항 · 최종 확인 {m.confirm_count}문항</dd></div>
        <div><dt>모델 버전</dt><dd>{p.model_version} · 분류기 {p.router_version}</dd></div>
        <div><dt>임계값</dt><dd>{p.thresholds.join(' · ')}</dd></div>
        <div><dt>판정 조건</dt><dd>정확도 개선 {p.minimum_gain}%p 이상 · Null 하락 {p.max_null_drop}%p 이내 · 추정 p95 증가 {p.max_latency_increase}% 이내</dd></div>
        <div><dt>중지 조건</dt><dd>후보 {p.max_candidates}개 · 연속 미개선 {p.patience}회 · {p.max_seconds}초 · 누적 {p.max_evaluations.toLocaleString()}문항</dd></div>
      </dl>
      <p>제한 조건을 지키며 정확도를 높인 최선 후보 하나만 확인합니다. 이 프로젝트의 반복 실험에서 확인에 사용한 질문 ID는 재사용할 수 없습니다.</p>
    </details>
    <details className="ra-guide"><summary>실행 기록과 파일 식별값 <Mark name="down" size={15} /></summary>
      {d.events.map((e, i) => <p key={i}>{when(e.at)} · {events[e.action] || e.action}</p>)}
      <p>{d.evaluator} · {run.id}</p><p>정답 SHA-256 · {m.reference_sha256}</p><p>예측 SHA-256 · {m.predictions_sha256}</p>
    </details>
    <p className="ew-caption">Δ는 최초 기준 대비 변화입니다. 정확도는 답변 완전 일치 기준입니다. p95는 선택한 경로와 분류기의 기록 시간을 더한 추정치입니다. 실제 응답 시간과 통계적 유의성은 별도로 검토하세요.</p>
  </>;
}

export default function ResearchRuns({ id, book, bar, rail, dirty, onBusy, updated, openPlan, measure }: Props) {
  const [runs, setRuns] = useState<SearchRun[]>([]);
  const [selection, setSelection] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [fetchError, setFetchError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [stop, setStop] = useState(false);
  const history = useRef<HTMLDetailsElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const run = runs.find(r => r.id === selection);
  const live = runs.find(active);

  useEffect(() => {
    if (pending) return;
    let timer: number;
    const controller = new AbortController();
    async function load() {
      try {
        const items = await listRuns(id, controller.signal);
        if (controller.signal.aborted) return;
        setRuns(items);
        setSelection(old => old ?? items.find(active)?.id ?? items[0]?.id ?? '');
        setFetchError(false);
        if (items.some(active)) timer = window.setTimeout(load, 1100);
      } catch {
        if (!controller.signal.aborted) setFetchError(true);
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [id, refresh, pending]);

  function select(key: string) {
    setSelection(key);
    setStop(false);
    setError('');
    if (window.innerWidth <= 820) history.current?.removeAttribute('open');
    const scroller = top.current?.closest(window.innerWidth <= 820 ? '.ew-body' : '.ew-main');
    if (scroller) scroller.scrollTop = 0;
    top.current?.focus({ preventScroll: true });
  }
  async function execute(fn: () => Promise<SearchRun>) {
    if (lock.current) return;
    lock.current = true;
    onBusy(true);
    setPending(true);
    setError('');
    try {
      const result = await fn();
      setRuns(prev => [result, ...prev.filter(r => r.id !== result.id)]);
      select(result.id);
    } catch (e) {
      setError(e instanceof DOMException ? e.message : message(e));
      const el = top.current?.closest(window.innerWidth <= 820 ? '.ew-body' : '.ew-main');
      if (el) el.scrollTop = 0;
    } finally {
      setStop(false);
      onBusy(false);
      lock.current = false;
      setPending(false);
    }
  }
  function submit(program: SearchProgram, files: Files) {
    if (dirty || !files.reference || !files.predictions) return;
    const { reference, predictions } = files;
    void execute(async () => {
      let data: string[];
      try {
        data = await Promise.all([readFile(reference), readFile(predictions)]);
      } catch (ex) {
        throw new DOMException((ex as Error).message, 'DataError');
      }
      return draftRun(id, book.revision, program, data[0], data[1]);
    });
  }
  function command(action: SearchAction) {
    if (!run) return;
    void execute(async () => {
      const result = await actOnRun(id, book.revision, run, action);
      if (result.workspace) updated(result.workspace, '반복 실험을 판단 이력에 기록했습니다.');
      return result.run;
    });
  }
  const stale = run && run.revision !== book.revision;
  const canStop = run && (active(run) || run.status === 'draft');
  const action = run && (run.status === 'draft' ? 'start' : run.status === 'paused' ? 'resume'
    : active(run) ? 'pause' : run.status === 'completed' && !run.details.recorded ? 'record' : null);
  const buttons = stop && canStop ? <>
    <div className="ew-state"><span>중단하면 재개할 수 없습니다.</span></div>
    <button type="button" disabled={pending} onClick={() => setStop(false)}>취소</button>
    <button type="button" disabled={pending} className="ew-secondary" onClick={() => command('stop')}>중단 확인</button>
  </> : <>
    <div className="ew-state"><span role="status"><Mark name="lock" size={15} />
      {pending ? '처리 중…' : run?.details.recorded ? '판단 이력에 기록됨' : '오프라인 평가 · 외부 호출 없음'}
    </span></div>
    {canStop && <button type="button" disabled={pending} onClick={() => setStop(true)}>중단</button>}
    {action && <button type="button" className="ew-primary" onClick={() => command(action)}
      disabled={pending || (action !== 'pause' && (dirty || stale)) || (action === 'start' && !!live)}>
      {actions[action]}</button>}
    {run?.details.recorded && <button type="button" className="ew-secondary" onClick={openPlan}>판단 이력 보기</button>}
  </>;
  return <div className="rs-shell" tabIndex={-1} ref={top}>
    {rail && createPortal(<>
      <div className="ew-row rs-rail">
        <button type="button" disabled={pending} onClick={() => select('')}><Mark name="add" size={15} />새 실험</button>
        <button type="button" disabled={pending} onClick={() => setRefresh(v => v + 1)} aria-label="실행 기록 새로고침"><Mark name="refresh" size={16} /></button>
      </div>
      <details ref={history} className="ra-history rs-history" open={window.matchMedia?.('(min-width:821px)').matches ?? true}>
        <summary>실행 기록 <span className="ew-total">{runs.length}</span><Mark name="down" size={16} /></summary>
        {!runs.length && <p className="ew-caption">실행 조건을 검토하면 초안이 여기에 저장됩니다.</p>}
        {runs.map(r => <button key={r.id} type="button" aria-pressed={r.id === selection} disabled={pending} onClick={() => select(r.id)}>
          <span>{r.details.program.title}</span>
          <small>{statusText[r.status]} · {when(r.created_at)}</small>
        </button>)}
      </details>
    </>, rail)}
    {fetchError && <p role="alert">실행 상태를 가져오지 못했습니다. 실행 기록을 새로고침하세요.</p>}
    {error && <p role="alert">{error}</p>}
    {run && stale && (action === 'start' || action === 'record' || action === 'resume') &&
      <p className="ra-warning">근거표가 변경되어 적용할 수 없습니다. 최신 계획으로 새 실험을 준비하세요.</p>}
    {live && live !== run && <button className="rs-live" type="button" onClick={() => select(live.id)}>
      진행 중인 실험 보기 · {statusText[live.status]}<Mark name="next" size={15} /></button>}
    {run ? <RunSummary key={run.id} run={run} /> : selection === undefined && !fetchError
      ? <p role="status">실행 기록을 불러오고 있습니다…</p>
      : <RunForm book={book} disabled={dirty || pending} submit={submit} />}
    {run?.status === 'completed' && run.details.best_threshold && measure && <div className="ra-end">
      <button type="button" className="ew-secondary" disabled={pending || dirty} onClick={() => measure({
        id: run.id, threshold: run.details.best_threshold!, title: run.details.program.title,
      })}>새 질문으로 검색 실측<Mark name="next" size={15} /></button>
    </div>}
    {bar ? createPortal(buttons, bar) : canStop && <div className="ra-end">{buttons}</div>}
  </div>;
}
