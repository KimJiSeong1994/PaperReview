import { useRef, useState } from 'react';
import { getBenchmarkCases, type Benchmark, type CaseReview, type Discovery } from '../../api/researchBenchmarks';
import { auditMarkdown, checkedCases, localQuestions, paths, pathTitle, thresholdNote, validDiscovery } from '../../utils/retrievalAudit';
import { Mark } from './EvidenceArt';
import './RetrievalAudit.css';

const outcomes = { both: '모두 정답', win: '후보만 정답', loss: '기준만 정답', neither: '모두 오답' };
const filters = { miss: '오답', win: '개선', all: '전체' };
type Filter = keyof typeof filters;

function download(item: Benchmark) {
  const blob = new Blob([auditMarkdown(item)], { type: 'text/markdown;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = '검색-실측-검토.md';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}

function cause(row: CaseReview) {
  if (row.outcome === 'both' || row.outcome === 'win') return row.reranked ? '재정렬 후 정답' : '기준 결과 유지';
  if (!row.eligible) return '임계값 미만 · 기준 오답';
  if (!row.shortlist_hit) return row.candidate_abstained ? '후보 누락 · 결과 없음' : '후보 누락';
  return '후보에 포함됐으나 1위 선택 실패';
}

const signed = (v: number) => (v > 0 ? '+' : '') + v.toFixed(2);

function DiscoveryReview({ summary, count, routed }: { summary: Discovery; count: number; routed: number }) {
  const { k, judged_multiple: multiple, paired } = summary;
  const trial = summary.near_ties;
  return <section className="audit-paths" aria-label="검색 경로 비교">
    <b>검색 경로별 정답 순위</b>
    <p className="ew-caption">전체 {count}문항 중 지정 정답을 찾은 문항 수입니다. 후보 포함은 각 경로의 상위 문서 수까지 셉니다.</p>
    <div className="ra-table rb-table"><table aria-label="검색 경로별 정답 순위">
      <thead><tr><th>경로</th><th>1위</th><th>5위 이내</th><th>후보 포함</th><th>MRR</th></tr></thead>
      <tbody>{paths.map(name => {
        const p = summary.paths[name];
        return <tr key={name}>
          <th scope="row">{pathTitle(name, k)}</th><td>{p.top1}</td><td>{p.top5}</td><td>{p.topk}</td><td>{p.mrr.toFixed(3)}</td>
        </tr>;
      })}</tbody>
    </table></div>
    <p className="ew-caption">BM25+와 통합 검색은 상위 {k}개까지 비교합니다. MRR은 정답 순위 역수의 평균으로, 누락은 0점입니다.</p>
    {routed < count && <p className="ew-caption">{thresholdNote}</p>}
    <p className="audit-paired">기존 E5 후보 5개 대비 통합 검색 1위 정확도 <b>{signed(paired.delta_pp)}%p</b></p>
    <p className="ew-caption">통합만 정답 {paired.wins}건 · 기존만 정답 {paired.losses}건 · 탐색 비교 95% 신뢰구간 {signed(paired.ci_low_pp)} ~ {signed(paired.ci_high_pp)}%p · 양측 McNemar p = {paired.p_value.toPrecision(3)}</p>
    {trial && <details className="ra-guide">
      <summary>한국어 근접 순위 실험 · 1위 정답 {summary.paths.hybrid.top1}건 → {trial.top1}건<Mark name="down" size={15} /></summary>
      <p>1·2위가 바뀐 {trial.swaps}건 중 정답으로 바뀐 문항은 {trial.wins}건, 오답으로 바뀐 문항은 {trial.losses}건입니다.</p>
      <p>두 점수의 차이가 0.005 이하일 때 질문과 겹치는 한국어 두 글자 표현을 비교합니다. 다른 문서에 드문 표현에 더 큰 비중을 둡니다.</p>
      <p>같은 문항을 이용한 탐색 결과입니다. 검색 결과와 지연 시간, 채택 판정에는 반영하지 않습니다.</p>
    </details>}
    {multiple > 0 && <details className="ra-guide">
      <summary>추가 관련 문헌 포함 · {multiple}문항에 지정<Mark name="down" size={15} /></summary>
      <p>지정 정답 또는 추가 관련 문헌을 찾은 전체 문항 수입니다. 실측 판정에는 지정 정답만 사용합니다.</p>
      <div className="ra-table rb-table"><table aria-label="관련 문헌 포함 문항 수">
        <thead><tr><th>경로</th><th>1위</th><th>5위 이내</th><th>후보 포함</th></tr></thead>
        <tbody>{paths.map(name => {
          const p = summary.paths[name];
          return <tr key={name}><th scope="row">{pathTitle(name, k)}</th>
            <td>{p.any1}</td><td>{p.any5}</td><td>{p.anyk}</td></tr>;
        })}</tbody>
      </table></div>
    </details>}
  </section>;
}

function CaseRanks({ ranking, k }: { ranking: NonNullable<CaseReview['ranking']>; k: number }) {
  return <div className="audit-ranks">{paths.map(name => {
    const { rank, relevant_rank: inclusive } = ranking[name];
    return <span key={name}>{pathTitle(name, k)} {rank ? rank + '위' : '누락'}
      {inclusive !== rank && <small> (관련 문헌 포함 {inclusive}위)</small>}</span>;
  })}</div>;
}

type Props = { id: string; item: Benchmark };

function Cases({ id, item }: Props) {
  const result = item.details.result!;
  const [rows, setRows] = useState<CaseReview[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>(result.losses + result.both_wrong ? 'miss' : 'all');
  const [questions, setQuestions] = useState<string[]>();
  const request = useRef(0);
  const counts = { miss: result.losses + result.both_wrong, win: result.wins, all: result.count };
  const visible = rows?.filter(c => filter === 'all' || (filter === 'win'
    ? c.outcome === 'win' : c.outcome === 'loss' || c.outcome === 'neither'));

  async function inspect() {
    setError('');
    if (rows) {
      request.current++;
      setQuestions(undefined);
      setRows(undefined);
      return;
    }
    setBusy(true);
    try {
      setRows(checkedCases(await getBenchmarkCases(id, item.id), result));
    } catch {
      setError('문항 진단을 확인할 수 없습니다. 실측 기록을 다시 불러오세요.');
    } finally { setBusy(false); }
  }

  async function connect(file?: File) {
    const index = ++request.current;
    setQuestions(undefined);
    setError('');
    if (!file) return;
    try {
      const list = await localQuestions(file, item.details.queries_sha256, result.count);
      if (index === request.current) setQuestions(list);
    } catch (e) {
      if (index === request.current) setError(e instanceof Error ? e.message : '질문 파일을 확인하세요.');
    }
  }

  return <>
    <button className="ew-secondary" type="button" disabled={busy} aria-expanded={!!rows} onClick={inspect}>
      <Mark name="grid" size={15} />{busy ? '불러오는 중…' : rows ? '문항별 진단 접기' : '문항별 진단 보기'}
    </button>
    {error && <p role="alert">{error}</p>}
    {rows && <div className="audit-cases">
      <div className="ew-row">
        <div role="group" aria-label="질문 필터">{(Object.keys(filters) as Filter[]).map(key =>
          <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {filters[key]} {counts[key]}
          </button>)}</div>
        {questions ? <button type="button" onClick={() => connect()}>질문 연결 해제</button> :
          <label className="audit-connect"><Mark name="upload" size={14} />내 질문 파일 연결
            <input type="file" aria-label="내 질문 파일 연결" accept=".csv,.json,text/csv,application/json"
              onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; void connect(file); }} />
          </label>}
      </div>
      <p className="ew-caption">번호는 헤더를 제외한 데이터 순서입니다. 원본 파일 대조와 질문 표시는 이 브라우저 안에서만 처리합니다.</p>
      {!visible?.length && <p className="ew-caption">이 범주에 해당하는 질문이 없습니다.</p>}
      <ol aria-label="문항별 결과">{visible?.map(row => <li key={row.position}>
        <span className="ew-total">{row.position}번</span>
        <div>
          {questions && <p>{questions[row.position - 1]}</p>}
          <b>{outcomes[row.outcome]}</b> · {cause(row)}
          {row.near_tie_swap && row.ranking && <p className="ew-caption">근접 순위 실험에서 {
            row.ranking.hybrid.rank === 2 ? '2위 → 1위' : row.ranking.hybrid.rank === 1 ? '1위 → 2위' : '1·2위 교환 후에도 오답'
          }</p>}
          {row.ranking && <CaseRanks ranking={row.ranking} k={item.details.program.top_k} />}
        </div>
      </li>)}</ol>
    </div>}
  </>;
}

export default function RetrievalAudit({ id, item }: Props) {
  const r = item.details.result;
  if (!r || item.status !== 'completed') return null;
  if (!validDiscovery(item)) return <p role="alert">검색 경로별 집계를 확인할 수 없습니다. 실측 기록을 다시 불러오세요.</p>;
  const a = r.audit;
  return <section className="retrieval-audit" aria-label="검색 결과 검토">
    <div className="ew-row">
      <b>{a ? '검색 실패 분석' : '검색 실측 요약'}</b>
      <button type="button" onClick={() => download(item)} title="집계와 파일 식별값만 포함한 Markdown 보고서">
        <Mark name="save" size={15} />검토 보고서 받기
      </button>
    </div>
    {a && <>
      <dl>
        <div><dt>정답 문서 포함</dt><dd>{a.retrieved} / {r.count}</dd></div>
        <div><dt>후보 누락</dt><dd>{a.missed_shortlist}건</dd></div>
        <div><dt>후보 내 오답</dt><dd>{a.within_shortlist_misses}건</dd></div>
      </dl>
      <p className="ew-caption">재정렬 대상 {a.eligible}건 중 {a.reranked}건 실행 · 서로 다른 정답 문서 {a.distinct_targets}건</p>
      {a.warnings.map(w => <p key={w} className="ew-caption">{w}</p>)}
      {r.discovery && <DiscoveryReview summary={r.discovery} count={r.count} routed={item.details.routed} />}
      {item.details.program.case_review && <Cases key={item.id} id={id} item={item} />}
    </>}
  </section>;
}
