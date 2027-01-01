import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  listBenchmarks, quoteBenchmark, resolveBenchmark, startBenchmark,
  type Benchmark, type BenchmarkPlan, type Caps, type Inputs, type Mode, type Providers, type Quote,
} from '../../api/researchBenchmarks';
import type { Notebook } from '../../api/projectWorkspace';
import { message, readFile } from '../../utils/researchInputs';
import corpus from '../../data/retrieval-corpus.csv?raw';
import queries from '../../data/retrieval-queries.csv?raw';
import RetrievalAudit from './RetrievalAudit';
import { Mark } from './EvidenceArt';
import './ResearchBenchmarks.css';

const methods = { hybrid: '통합 검색 · 다국어 E5', e5: '다국어 E5 · 로컬', tfidf: '문자 TF-IDF', minilm: 'MiniLM · 로컬', embedding: 'OpenAI 임베딩' };
const statuses = { running: '실측 중', completed: '실측 완료', stopped: '중단됨', expired: '기한 만료', failed: '실측 실패' };
const outcomes = { supported: '목표 지지', missed: '기준 미달', inconclusive: '근거 부족' };
const demo = { corpus, queries };
const labels = { corpus: '문서 파일', queries: '질문 파일' };
const fileKeys = ['corpus', 'queries'] as const;
const zero: Caps = { allow_external: false, max_tokens: 0, max_cost_microusd: 0 };
const usd = (micro: number) => '$' + (micro / 1e6).toFixed(6);
const pct = (x: number) => (x > 0 ? '+' : '') + x.toFixed(2);
const ms = (x: number) => x < 0.001 ? '0.001ms 미만' : x.toFixed(3) + 'ms';
export type Transfer = { id: string; threshold: string; title: string };
type Props = {
  id: string; book: Notebook; dirty: boolean; bar: HTMLElement | null; rail: HTMLElement | null;
  onBusy: (v: boolean) => void; updated: (b: Notebook, feedback: string) => void;
  initialId?: string; logic?: (item: Benchmark) => void; parent: Transfer | null; openPlan: () => void;
};

function available(mode: string, providers?: Providers) {
  if (mode === 'embedding') return !!providers?.embedding.enabled;
  if (mode === 'e5' || mode === 'minilm' || mode === 'hybrid') return !!providers?.[mode];
  return mode === 'tfidf';
}

function Summary({ quote: q }: { quote: Quote }) {
  const hybrid = q.program.mode === 'hybrid';
  return <dl className="ra-spec">
    <div><dt>검색 방식</dt><dd>BM25+와 {methods[q.program.mode]} · 상위 {q.program.top_k}건 {hybrid ? '비교' : '재정렬'}</dd></div>
    <div><dt>입력</dt><dd>문서 {q.documents}건 · 질문 {q.questions}건 중 최대 {q.routed}건 {hybrid ? '통합 검색' : '재정렬'}</dd></div>
    {hybrid && <div><dt>평가 기준</dt><dd>지정 정답 1건씩 · 추가 관련 문헌 {q.judged_multiple ?? 0}문항은 별도 집계</dd></div>}
    <div><dt>실행 한도</dt><dd>{q.program.max_seconds}초 · 임계값 {q.program.threshold} 이상</dd></div>
    <div><dt>목표</dt><dd>정확도 개선 {q.program.minimum_gain}%p 이상 · p95 증가 {q.program.max_latency_increase}% 이내</dd></div>
    <div><dt>모델 판본</dt><dd>{q.model_version}</dd></div>
    {q.program.source_run_id && <div><dt>이전 탐색</dt><dd>{q.program.source_run_id}</dd></div>}
  </dl>;
}

function Approval({ quote: q, disabled, approve, back, bar }: {
  quote: Quote; disabled: boolean; approve: (caps: Caps) => void; back: () => void; bar: HTMLElement | null;
}) {
  const remote = q.program.mode === 'embedding';
  const [limits, setLimits] = useState({ ...zero, max_tokens: q.budget.max_tokens, max_cost_microusd: q.budget.max_cost_microusd });
  const [amount, setAmount] = useState((q.budget.max_cost_microusd / 1e6).toFixed(6));
  const valid = !remote || (limits.allow_external && limits.max_tokens >= q.budget.max_tokens
    && /^\d+(\.\d{1,6})?$/.test(amount) && Math.round(Number(amount) * 1e6) >= q.budget.max_cost_microusd);
  return <>
    <p className="ra-eyebrow">실측 전 확인</p><h3 className="ew-title">{q.program.title}</h3>
    <Summary quote={q} />
    {q.program.mode === 'hybrid' && <p className="ew-caption">1·2위가 근접한 문항은 한국어 표현으로 순위를 바꿨을 때의 결과도 따로 비교합니다. 공식 판정은 통합 검색의 원래 순위로 계산합니다.</p>}
    {q.program.case_review && <p className="ew-caption">문항별 진단을 선택했습니다. 행 번호와 정오·검색 단계{q.program.mode === 'hybrid' && '·경로별 순위'}를 프로젝트에 저장합니다. 질문 내용과 정답 ID는 저장하지 않습니다.</p>}
    {remote ? <div className="rb-budget">
      <b>최대 {q.budget.max_calls}회 · {q.budget.max_tokens.toLocaleString()}토큰 · {usd(q.budget.max_cost_microusd)}</b>
      <p className="ew-caption">서버 설정 단가는 100만 입력 토큰당 USD {q.budget.usd_per_million}입니다. UTF-8 바이트 수로 상한을 계산하고 호출별로 올림합니다. 실제 청구액은 공급자 명세를 확인하세요.</p>
      <div className="ra-fields">
        <label>토큰 한도<input type="text" inputMode="numeric" maxLength={8} value={limits.max_tokens || ''}
          onChange={e => { if (/^\d*$/.test(e.target.value)) setLimits({ ...limits, max_tokens: Number(e.target.value) }); }} /></label>
        <label>비용 한도 (USD)<input type="text" inputMode="decimal" value={amount} maxLength={14} onChange={e => setAmount(e.target.value)} /></label>
      </div>
      <p className="ew-caption">어휘가 일치하는 문서만 보냅니다. 전송 이후에는 중단해도 비용이 발생할 수 있습니다. 사용량 응답이 없으면 비용 예약을 유지하고 자동 재시도하지 않습니다.</p>
      <label className="ew-check"><input type="checkbox" checked={limits.allow_external}
        onChange={e => setLimits({ ...limits, allow_external: e.target.checked })} />OpenAI에 해당 질문과 상위 문서 본문을 보내는 데 동의합니다.</label>
    </div> : <p className="rb-local"><Mark name="lock" size={16} />서버 안에서만 계산합니다. 외부 API 비용은 없습니다.</p>}
    <p className="ew-caption">실행이 시작되면 중단하더라도 이 프로젝트에서 같은 검증 질문을 다시 사용할 수 없습니다. 새 질문으로만 재검증하세요.</p>
    {bar && createPortal(<>
      <div className="ew-state">{remote ? '외부 전송 · 유료' : '로컬 실행'}</div>
      <button type="button" disabled={disabled} onClick={back}>조건 수정</button>
      <button type="button" disabled={disabled || !valid} className="ew-primary"
        onClick={() => approve(remote ? { ...limits, max_cost_microusd: Math.round(Number(amount) * 1e6) } : zero)}>승인하고 실측</button>
    </>, bar)}
  </>;
}

function Result({ id, item, next, logic }: { id: string; logic?: (item: Benchmark) => void; item: Benchmark; next: (plan: BenchmarkPlan) => void }) {
  const d = item.details;
  const r = d.result;
  const usage = d.usage;
  return <>
    <div className="ew-row ra-heading"><span>{methods[d.program.mode]} · {d.completed_pairs} / {d.questions}문항</span>
      <span className="xp-status" role="status">{statuses[item.status]}</span></div>
    <h3 className="ew-title">{d.program.title}</h3>
    {item.status === 'running' && <><progress value={d.completed_pairs} max={d.questions} />
      <p className="ew-caption">{d.completed_pairs ? '문항별로 두 방식을 교대로 실행합니다.' : '모델과 검색 색인을 준비하고 있습니다.'} 창을 닫아도 측정은 계속됩니다.</p></>}
    {d.reason && <p className="ra-warning">{d.reason}</p>}
    {r && <>
      <div className="ra-metric rb-metric">
        <div><span>1위 정확도 차이</span><strong>{pct(r.delta_pp)}%p</strong></div>
        <div><span>짝지은 95% 신뢰구간</span><b>{pct(r.ci_low_pp)} ~ {pct(r.ci_high_pp)}%p</b></div>
        <span className="xp-status" data-verdict={r.verdict === 'supported' ? 'met' : 'missed'}>{outcomes[r.verdict]}</span>
      </div>
      <div className="ra-table rb-table"><table aria-label="검색 성능 실측"><thead><tr>
        <th>방식</th><th>정답</th><th>정확도</th><th>검색 p95</th></tr></thead>
        <tbody>{[r.baseline_correct, r.candidate_correct].map((n, i) => <tr key={i}>
          <th scope="row">{i ? '후보 경로' : 'BM25+'}</th><td>{n} / {r.count}</td>
          <td>{(100 * n / r.count).toFixed(1)}%</td><td>{ms(i ? r.candidate_p95_ms : r.baseline_p95_ms)}</td>
        </tr>)}</tbody></table></div>
      <p className="ew-caption">후보만 정답 {r.wins} · 기준만 정답 {r.losses} · 모두 정답 {r.both_correct} · 모두 오답 {r.both_wrong}</p>
      <p className="ew-caption">양측 McNemar p = {r.p_value.toPrecision(3)} · p95 변화 {pct(r.candidate_p95_ms - r.baseline_p95_ms)}ms
        {r.latency_change_pct !== null && ' (' + pct(r.latency_change_pct) + '%)'}</p>
      <div className="rb-explain">{r.reasons.map(s => <p key={s}>{s}</p>)}</div>
      {logic && <button className="ew-secondary" type="button" onClick={() => logic(item)}>
        <Mark name="notebook" size={15} />실측 기준을 Lean으로 검증</button>}
      <RetrievalAudit id={id} item={item} />
      <div className="rb-next">
        <div className="ew-row"><b>후속 가설</b><Mark name="spark" /></div>
        <p>{r.hypothesis.question}</p>
        <dl className="ra-spec">
          <div><dt>바꿀 조건</dt><dd>{r.hypothesis.change}</dd></div>
          <div><dt>통제 조건</dt><dd>{r.hypothesis.control}</dd></div>
          <div><dt>보류 기준</dt><dd>{r.hypothesis.falsifier}</dd></div>
        </dl>
        <button className="ew-secondary" type="button" onClick={() => next({
          ...d.program, case_review: false, title: r.hypothesis.question.slice(0, 140), source_run_id: null,
        })}>후속 실측 준비<Mark name="next" size={15} /></button>
      </div>
    </>}
    {usage.pending && <p className="ra-warning">외부 요청의 사용량 확인 대기 · 최대 예약액 {usd(d.budget.max_cost_microusd)} 유지</p>}
    {d.program.mode === 'embedding' && <p className="ew-caption">API 요청 {usage.calls}회 · 확인된 사용량 {usage.tokens}토큰 · 단가 기준 {usd(usage.cost_microusd)}</p>}
    <details className="ra-guide"><summary>측정 방법과 원본 식별값 <Mark name="down" size={15} /></summary>
      <Summary quote={d} />
      <p>같은 질문에서 첫 검색 문서 ID가 지정된 정답과 일치하는지 평가합니다. 사용자 제공 분류 점수가 임계값 미만이면 기준 결과를 사용합니다. p95는 각 방식의 검색과 재정렬 시간이며, 분류 점수 생성 및 답변 생성 시간은 제외합니다.</p>
      {d.program.mode === 'embedding' && <p>외부 경로의 p95에는 전송, 응답 대기, 비용 기록 시간이 포함됩니다. 어휘가 일치하지 않으면 외부 요청을 보내지 않습니다.</p>}
      {d.program.mode === 'hybrid' && <p>모든 문서의 의미 유사도에 어휘·문자 순위와 기술명 일치를 반영합니다. 같은 질문 벡터로 기존 E5의 후보 5개와 설정한 개수의 순위도 함께 계산합니다. 후보 p95에 이 비교 계산이 포함됩니다.</p>}
      {d.program.mode !== 'hybrid' && d.program.mode !== 'embedding' && <p>{d.protocol === 'paired-top1-v2'
        ? '어휘와 문자 단위 검색에서 점수가 있는 후보를 결합합니다. 두 검색에서 모두 후보가 없으면 응답을 보류하고 오답으로 셉니다.'
        : '이전 방식에서는 어휘 점수 동점일 때 문서 ID 순으로 후보를 채웠습니다.'}</p>}
      {r && <p>독립적인 질문에 대한 사전 지정 비교 한 건을 가정합니다. 후보만 맞힌 비율과 기준만 맞힌 비율의 정확 구간을 결합합니다. 여러 후보를 검증한 뒤 가장 좋은 결과만 보고하면 해석이 달라집니다. 모델과 색인 준비 시간 {d.setup_ms}ms는 별도입니다.</p>}
      <p>문서 SHA-256 · {d.corpus_sha256}</p><p>질문 SHA-256 · {d.queries_sha256}</p>
    </details>
  </>;
}

function initialPlan(parent: Transfer | null): BenchmarkPlan {
  return {
    title: parent ? (parent.title + ' · 독립 검증').slice(0, 140) : '', mode: 'tfidf', top_k: 5,
    threshold: parent?.threshold ?? '0', minimum_gain: '1', max_latency_increase: '10', max_seconds: 120,
    source_run_id: parent?.id ?? null,
  };
}

export default function ResearchBenchmarks({ id, book, dirty, bar, rail, onBusy, updated, openPlan, parent, logic, initialId }: Props) {
  const [providers, setProviders] = useState<Providers>();
  const [items, setItems] = useState<Benchmark[]>([]);
  const [selected, setSelected] = useState<string | undefined>(parent ? '' : initialId);
  const [files, setFiles] = useState<Partial<Record<'corpus' | 'queries', File>>>({});
  const [plan, setPlan] = useState(() => initialPlan(parent));
  const [preview, setPreview] = useState<{ input: Inputs; quote: Quote }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const railList = useRef<HTMLDetailsElement>(null);
  const busy = useRef(false);
  const item = items.find(b => b.id === selected);
  const running = items.find(b => b.status === 'running');
  useEffect(() => {
    if (pending) return;
    let timer: number;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await listBenchmarks(id, controller.signal);
        if (controller.signal.aborted) return;
        setProviders(response.providers);
        setItems(response.benchmarks);
        setSelected(old => old ?? response.benchmarks[0]?.id ?? '');
        setFailed(false);
        if (response.benchmarks.some(r => r.status === 'running')) timer = window.setTimeout(load, 950);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [id, pending, refresh]);

  function focus() {
    const scroller = top.current?.closest(window.innerWidth <= 820 ? '.ew-body' : '.ew-main');
    if (scroller) scroller.scrollTop = 0;
    if (window.innerWidth <= 820) railList.current?.removeAttribute('open');
    top.current?.focus({ preventScroll: true });
  }
  function show(key: string, next = initialPlan(null)) {
    setFiles({}); setPreview(undefined); setError(''); setSelected(key); setPlan(next); focus();
  }
  async function perform(action: () => Promise<Benchmark | void>) {
    if (busy.current) return;
    busy.current = true;
    onBusy(true); setPending(true); setError('');
    try {
      const result = await action();
      if (result) {
        setItems(old => [result, ...old.filter(r => r.id !== result.id)]);
        show(result.id);
      }
    } catch (err) {
      setError(err instanceof Error && !('response' in err) && !('config' in err) ? err.message : message(err));
    } finally {
      busy.current = false; onBusy(false); setPending(false); focus();
    }
  }
  function review() {
    if (!files.corpus || !files.queries || dirty) return;
    const docs = files.corpus, questions = files.queries;
    void perform(async () => {
      const input = { revision: book.revision, program: plan, corpus: await readFile(docs), queries: await readFile(questions) };
      const quote = await quoteBenchmark(id, input);
      setPreview({ input, quote });
    });
  }
  function command(action: 'record' | 'stop') {
    if (!item) return;
    void perform(async () => {
      const result = await resolveBenchmark(id, book.revision, item.id, action);
      if (result.workspace) updated(result.workspace, '검색 실측과 후속 가설을 기록했습니다.');
      return result.benchmark;
    });
  }
  const controls = item?.status === 'running'
    ? <button type="button" className="ew-secondary" disabled={pending} onClick={() => command('stop')}>실측 중단</button>
    : item?.status === 'completed' && (item.details.recorded
      ? <button type="button" className="ew-secondary" onClick={openPlan}>판단 이력 보기</button>
      : <button type="button" className="ew-primary" disabled={pending || dirty || item.revision !== book.revision}
        onClick={() => command('record')}>결과와 가설 기록</button>);
  const hybrid = plan.mode === 'hybrid';
  const ready = plan.title.trim() && files.corpus && files.queries && available(plan.mode, providers)
    && plan.top_k >= (hybrid ? 5 : 2) && plan.top_k <= 10
    && plan.max_seconds >= 5 && plan.max_seconds <= 300 && plan.threshold && plan.minimum_gain && plan.max_latency_increase;
  function sample() {
    setFiles({ corpus: new File([corpus], 'retrieval-corpus.csv'), queries: new File([queries], 'retrieval-queries.csv') });
    setPlan(p => ({ ...p, top_k: Math.min(p.top_k, 8), title: p.title || '문서 검색 정확도 비교 · 예시' }));
  }
  function field(key: 'top_k' | 'threshold' | 'minimum_gain' | 'max_latency_increase' | 'max_seconds', label: string) {
    const integer = key === 'top_k' || key === 'max_seconds';
    return <label>{label}<input type="text" aria-label={label} inputMode={integer ? 'numeric' : 'decimal'}
      maxLength={integer ? 3 : 20} disabled={key === 'threshold' && !!plan.source_run_id}
      value={plan[key] || ''} onChange={e => {
        const value = e.target.value;
        if (!integer || /^\d*$/.test(value)) setPlan({ ...plan, [key]: integer ? Number(value) : value });
      }} /></label>;
  }
  return <div className="rs-shell rb-screen" ref={top} tabIndex={-1}>
    {rail && createPortal(<>
      <div className="ew-row rs-rail">
        <button type="button" disabled={pending} onClick={() => show('')}><Mark name="add" size={15} />새 실측</button>
        <button type="button" disabled={pending} aria-label="실측 기록 새로고침" onClick={() => setRefresh(n => n + 1)}><Mark name="refresh" /></button>
      </div>
      <details ref={railList} className="ra-history rs-history" open={window.matchMedia?.('(min-width:821px)').matches ?? true}>
        <summary>실측 기록 <span className="ew-total">{items.length}</span><Mark name="down" size={16} /></summary>
        {!items.length && <p className="ew-caption">승인한 실측의 진행 상황과 결과를 여기서 확인합니다.</p>}
        {items.map(b => <button type="button" key={b.id} aria-pressed={b.id === selected} disabled={pending} onClick={() => show(b.id)}>
          <span>{b.details.program.title}</span><small>{statuses[b.status]} · {methods[b.details.program.mode]}</small>
        </button>)}
      </details>
    </>, rail)}
    {!preview && bar && createPortal(<>
      <div className="ew-state"><span role="status"><Mark name="lock" size={15} />{pending ? '처리 중…' : item?.details.recorded ? '기록 완료' : '프로젝트 전용'}</span></div>
      {controls}
      {!item && <button type="button" className="ew-primary" onClick={review} disabled={!ready || !!running || pending || dirty}>
        전송 범위와 비용 확인<Mark name="next" size={15} /></button>}
    </>, bar)}
    {failed && <p className="ra-warning">기록을 불러오지 못했습니다. 새로고침 후 실행 상태를 확인하세요.</p>}
    {error && <p role="alert">{error}</p>}
    {item?.details.usage.pending && item.status !== 'running' &&
      <p className="ra-warning">사용량이 미확인된 호출은 재시도하지 않습니다. 공급자 명세에서 확인하세요.</p>}
    {running && item !== running && <button type="button" onClick={() => show(running.id)}>진행 중인 실측 보기</button>}
    {item?.status === 'completed' && !item.details.recorded && book.revision !== item.revision &&
      <p className="ra-warning">근거표가 변경되어 이 결과를 자동으로 추가할 수 없습니다. 실측 기록에서 다시 검토하세요.</p>}
    {item ? <>
      <Result key={item.id} id={id} item={item} logic={logic} next={p => {
        const unavailable = !available(p.mode, providers);
        show('', unavailable ? { ...p, mode: 'tfidf' } : p);
        if (unavailable) setError('이전 모델을 사용할 수 없습니다. 로컬 TF-IDF로 바꿨으니 실행 전에 모델을 검토하세요.');
      }} />
      {!bar && item.status === 'running' && controls}
    </> : preview ? <Approval quote={preview.quote} disabled={pending || dirty || !!running}
      approve={caps => perform(() => startBenchmark(id, preview.input, preview.quote.quote_id, caps))}
      back={() => setPreview(undefined)} bar={bar} /> : <>
      <div className="ew-row rs-heading"><h3 className="ew-title">검색 성능 실측</h3>
        <button type="button" className="ew-secondary" disabled={!!files.corpus || !!files.queries} onClick={sample}>예시 채우기</button>
      </div>
      <p className="ra-intro">같은 질문을 두 번 검색해 첫 번째 문서가 정답인지 비교하고, 각 경로의 소요 시간을 잽니다.</p>
      {plan.source_run_id && <p className="rb-local">이전 실험의 임계값 {plan.threshold}만 고정했습니다. 새 질문과 문서로 검증하세요.</p>}
      <div className="rs-group"><label>실측 이름<input type="text" value={plan.title} maxLength={140}
        placeholder="예시 · 유사한 문서가 많은 질문에서 검색 정확도 비교" onChange={e => setPlan({ ...plan, title: e.target.value })} /></label></div>
      <div className="ra-fields">
        <label>후보 재정렬 모델<select aria-label="후보 재정렬 모델" value={plan.mode} onChange={e => {
          const mode = e.target.value as Mode;
          setPlan({ ...plan, mode, top_k: mode === 'hybrid' ? Math.max(5, plan.top_k) : plan.top_k });
        }}>
          {Object.entries(methods).map(([k, label]) => <option key={k} value={k}
            disabled={!available(k, providers)}>{label}</option>)}
        </select></label>
        {field('top_k', hybrid ? '상위 문서 수 (5~10)' : '상위 문서 수 (2~10)')}
      </div>
      <p className="ew-caption">{plan.mode === 'embedding'
        ? '승인한 질문과 문서 본문을 외부 API로 보내며 비용이 발생할 수 있습니다.'
        : hybrid ? '로컬 실행 · 전체 문서에서 의미와 표현을 함께 검색합니다. 기존 E5와 후보 수를 맞춰 정답 순위를 비교합니다.'
        : '로컬 실행 · 외부 호출 없음. 서버에 준비된 모델만 선택할 수 있습니다.'}</p>
      <details className="ra-guide"><summary>파일 형식과 예시 받기<Mark name="down" size={15} /></summary>
        <p>문서는 doc_id, text를, 질문은 query_id, query, expected_id, route_score를 포함해야 합니다. expected_id는 정답 문서 ID이며 route_score는 0~1 사이의 분류 점수입니다.</p>
        {hybrid && <p>선택 열 relevant_ids에는 지정 정답을 제외한 관련 문서 ID를 최대 9개까지 적습니다. CSV에서는 A|B처럼 구분하고 JSON에서는 문자열 배열을 씁니다. 관련 문헌까지 포함한 적중 수는 별도로 집계하며 판정에는 지정 정답만 씁니다.</p>}
        <p>CSV 또는 JSON 배열 · 파일당 2~100행, UTF-8, 최대 1 MiB. 문서는 상위 문서 수 이상이어야 합니다. 문서 본문은 2,000자, 질문은 300자까지입니다. 검증에 사용한 질문 ID나 같은 질문을 재사용할 수 없습니다.</p>
        <div className="ew-actions">{fileKeys.map(k => <a key={k} download={'retrieval-' + k + '.csv'}
          href={'data:text/csv;charset=utf-8,' + encodeURIComponent('\uFEFF' + demo[k])}><Mark name="save" size={15} />{labels[k]} 예시</a>)}</div>
      </details>
      <div className="ra-fields">{fileKeys.map(k => <label key={k} className="ra-file">
        <Mark name="upload" /><b>{labels[k]}</b><span>{files[k]?.name || 'CSV 또는 JSON 선택'}</span>
        <input type="file" aria-label={labels[k]} accept=".csv,.json,text/csv,application/json"
          onChange={e => setFiles({ ...files, [k]: e.target.files?.[0] })} />
      </label>)}</div>
      <div className="ra-fields ra-trio">{field('threshold', '분류 임계값 (0~1)')}{field('minimum_gain', '최소 개선 폭 (%p)')}{field('max_latency_increase', 'p95 증가 한도 (%)')}</div>
      <div className="ra-opt"><label className="ew-check">
        <input type="checkbox" checked={!!plan.case_review}
          onChange={e => setPlan({ ...plan, case_review: e.target.checked })} />문항별 진단 저장
      </label>
      <p className="ew-caption">행 번호와 정오·검색 단계{hybrid && '·경로별 순위'}만 저장합니다. 오답을 읽으려면 실측 후 원본 질문 파일을 브라우저에서 연결하세요.</p></div>
      <details className="ra-guide"><summary>시간 한도 · {plan.max_seconds}초<Mark name="down" size={15} /></summary>
        <div className="ra-fields">{field('max_seconds', '제한 시간 (5~300초)')}</div>
      </details>
      <p className="ew-caption">파일은 조건 확인과 실행 시 집현전 서버로 전송합니다. 원문은 저장하지 않고 집계와 재사용 방지용 식별값만 보관합니다.</p>
    </>}
  </div>;
}
