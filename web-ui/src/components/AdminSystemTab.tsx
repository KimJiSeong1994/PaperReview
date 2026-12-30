import { lazy, Suspense } from 'react';
import {
  fetchAdminDiagnostics,
  fetchModelEvaluations,
  fetchAdminLlmUsage,
  fetchAdminSearchRuns,
  type AdminDiagnostics,
  type AdminLlmUsage,
  type AdminSearchRuns,
  type AdminWindowDays,
} from '../api/client';
import { Link, useLocation } from 'react-router-dom';
import './AdminSystemTab.css';
import AdminIcon from './AdminIcon';
import { COLORS, STAGE_LABELS, fmt, kstDay, kstTime, pct, ratio, seconds, unavailableCopy, useBlock } from './adminShared';
import { AdminChart, AdminSection, AdminTable, AdminTabHeader, BlockBody, KpiTile } from './AdminUi';

const repository = 'https://github.com/KimJiSeong1994/PaperReview';
const AdminMcpReport = lazy(() => import('./AdminMcpReport'));

// The diagnostics endpoint takes no window.
const fetchDiagnostics = (_days: AdminWindowDays, signal: AbortSignal) => fetchAdminDiagnostics(signal);

const kib = (bytes: number) => (bytes < 1024 ? `${fmt(bytes)} B` : `${fmt(Math.round(bytes / 1024))} KB`);
const countCopy = (n: number) => (n === -1 ? '파일 없음' : n === -2 ? '읽기 실패' : fmt(n));

function LlmUsage({ usage }: { usage: AdminLlmUsage }) {
  const unrecorded = usage.coverage?.unrecorded_stages ?? [];
  const usd = (value?: number | null) => value == null ? '단가 미설정'
    : value > 0 && value < 0.0001 ? 'US$0.0001 미만' : 'US$' + value.toLocaleString('ko-KR', { maximumFractionDigits: 4 });
  return (
    <>
      {!usage.available && <p className="admin-inline-error" role="status">{unavailableCopy(usage)}</p>}

      {usage.available && (
        <>
          <div className="admin-kpis admin-kpis--4" role="group" aria-label="LLM 토큰 지표">
            <KpiTile label="호출" value={fmt(usage.totals.calls)} />
            <KpiTile label="입력 토큰" value={fmt(usage.totals.prompt_tokens)} hint={`캐시 ${fmt(usage.totals.cached_tokens)}`} />
            <KpiTile label="출력 토큰" value={fmt(usage.totals.completion_tokens)} />
            <KpiTile label="합계" value={fmt(usage.totals.prompt_tokens + usage.totals.completion_tokens)} hint={usage.totals.calls ? "예상 비용 · " + usd(usage.estimated_usd) : "기록된 호출 없음"} />
          </div>
          {unrecorded.length > 0 && (
            <p className="ops-coverage" role="note"><AdminIcon name="info" size={16} />
              {unrecorded.map(s => STAGE_LABELS[s] ?? s).join(' · ')} 단계의 사용량은 집계에서 제외됩니다.
            </p>
          )}
          {usage.by_model && usage.by_model.length > 0 && <AdminSection title="모델별 사용량" aside="기록된 토큰 기준">
            <AdminTable label="모델별 사용량과 예상 비용" headings={['모델', '호출', '입력', '캐시 입력', '출력', '예상 비용']}>
              {usage.by_model.map(row => <tr key={row.model}>
                <th scope="row">{row.model}</th>
                <td data-label="호출">{fmt(row.calls)}</td><td data-label="입력">{fmt(row.prompt_tokens)}</td>
                <td data-label="캐시 입력">{fmt(row.cached_tokens)}</td><td data-label="출력">{fmt(row.completion_tokens)}</td>
                <td data-label="예상 비용">{usd(row.estimated_usd)}</td>
              </tr>)}
            </AdminTable>
            <p className="admin-note">운영자가 등록한 단가와 사용량 기록으로 계산한 추정치입니다. 단가가 빠진 모델이 있으면 합계 비용을 표시하지 않습니다.</p>
          </AdminSection>}
          <div className="ops-usage-breakdown">
            <AdminSection title="단계별 호출">
            {usage.by_stage.length > 0 ? (
              <AdminTable label="단계별 토큰 표" headings={['단계', '모델', '호출', '입력', '출력']}>
                {usage.by_stage.map((row) => (
                  <tr key={`${row.stage}|${row.model}`}>
                    <th scope="row">{STAGE_LABELS[row.stage] ?? row.stage}</th>
                    <td data-label="모델">{row.model}</td>
                    <td data-label="호출">{fmt(row.calls)}</td>
                    <td data-label="입력">{fmt(row.prompt_tokens)}</td>
                    <td data-label="출력">{fmt(row.completion_tokens)}</td>
                  </tr>
                ))}
              </AdminTable>
            ) : <div className="admin-empty">아직 기록이 없습니다.</div>}
            </AdminSection>
            <AdminSection title="일별 사용량" aside="입력과 출력 토큰">
            {usage.daily.length > 0 ? (
              <AdminChart
                label="일별 입력·출력 토큰 누적 막대"
                height={200}
                barmode="stack"
                data={[
                  { type: 'bar', name: '입력', x: usage.daily.map((d) => d.date), y: usage.daily.map((d) => d.prompt_tokens), marker: { color: COLORS.bar } },
                  { type: 'bar', name: '출력', x: usage.daily.map((d) => d.date), y: usage.daily.map((d) => d.completion_tokens), marker: { color: COLORS.barSoft } },
                ]}
              />
            ) : <div className="admin-empty">아직 기록이 없습니다.</div>}
            </AdminSection>
          </div>
        </>
      )}
      <p className="admin-note">
        {usage.ledger.first_at ? `기록 ${kstDay(usage.ledger.first_at)} — ${kstDay(usage.ledger.last_at)}` : '기록 없음'}
        {usage.ledger.malformed_lines > 0 && ` · 읽지 못한 줄 ${fmt(usage.ledger.malformed_lines)}개 제외`}
        {' · 사용자·대화별 귀속 없음'}
      </p>
    </>
  );
}

function Diagnostics({ data }: { data: AdminDiagnostics }) {
  const files = Object.entries(data.files ?? {});
  const counts = Object.entries(data.counts ?? {});
  return (
    <div className="admin-split">
      <AdminTable label="데이터 파일 표" headings={['파일', '상태', '크기']}>
        {files.map(([name, info]) => (
          <tr key={name}>
            <th scope="row"><code>{name}</code></th>
            <td className={info.unreadable ? 'admin-bad' : info.exists ? 'ops-stored' : 'admin-muted'}>{info.unreadable ? '조회 실패' : info.exists ? '있음' : '없음'}</td>
            <td>{info.exists && !info.unreadable ? kib(info.size) : '—'}</td>
          </tr>
        ))}
      </AdminTable>
      <AdminTable label="테이블 행 수 표" headings={['테이블', '행 수']}>
        {counts.map(([name, n]) => (
          <tr key={name}>
            <th scope="row">{name}</th>
            <td className={n < 0 ? 'admin-bad' : undefined}>{countCopy(n)}</td>
          </tr>
        ))}
      </AdminTable>
    </div>
  );
}

function Usage({ days }: { days: AdminWindowDays }) {
  const llm = useBlock(fetchAdminLlmUsage, days);
  return <BlockBody block={llm} label="모델 사용량">{usage => <LlmUsage usage={usage} />}</BlockBody>;
}

function Stores() {
  const diagnostics = useBlock(fetchDiagnostics, 7);
  return <BlockBody block={diagnostics} label="시스템 진단">{data => <>
    <AdminSection title="실행 중인 서비스" aside={kstTime(data.checked_at) + ' · 한국 시간'}>
      <div className="ops-release">
        <dl>
          <div><dt>계정 서비스</dt><dd data-ready={String(data.account_ready)}>{data.account_ready == null ? '상태 미확인' : data.account_ready ? '준비 완료' : '초기화 미완료'}</dd></div>
          <div><dt>배포 버전</dt><dd>{data.revision && /^[0-9a-f]{40}$/.test(data.revision)
        ? <a href={repository + '/commit/' + data.revision} target="_blank" rel="noreferrer">{data.revision.slice(0, 8)} ↗</a>
        : '확인 불가'}</dd></div>
        </dl>
        <div className="ops-choice">
        <a href={repository + '/actions/workflows/ci.yml?query=branch%3Amain'} target="_blank" rel="noreferrer">배포 이력 ↗</a>
        <a href={repository + '/actions/workflows/ci.yml?query=conclusion%3Afailure'} target="_blank" rel="noreferrer">실패한 실행 ↗</a>
        </div>
      </div>
    </AdminSection>
    <AdminSection title="저장소 진단" aside="현재 데이터 디렉터리 기준">
      <Diagnostics data={data} />
      <p className="admin-note">일부 저장소는 첫 사용 시 생성됩니다. 파일 없음과 데이터 읽기 실패를 구분해 확인하세요.</p>
    </AdminSection>
  </>}</BlockBody>;
}

const loadEvaluations = (_days: AdminWindowDays, signal: AbortSignal) => fetchModelEvaluations(signal);
function Evaluation() {
  const evaluation = useBlock(loadEvaluations, 7);
  return <AdminSection title="모델 답변 평가" aside="합성 대화 · 사례당 3턴">
    <BlockBody block={evaluation} label="모델 평가">{result => <>
      {result.runs.length ? <AdminTable label="실제 모델 호출 평가" headings={['모델', '기록 시각 · 한국 시간', '사례', '유형', '답변 점수', '출처 귀속 점수']}>
        {result.runs.map((run, i) => <tr key={run.model + run.recorded_at + i}>
          <th scope="row">{run.model}</th><td data-label="기록 시각 · 한국 시간">{kstTime(run.recorded_at)}</td>
          <td data-label="사례">{fmt(run.cases)}</td><td data-label="유형">{fmt(run.families)}</td>
          <td data-label="답변 점수">{pct(run.output_score)}</td><td data-label="출처 귀속 점수">{pct(run.attribution_score)}</td></tr>)}
      </AdminTable> : <div className="ops-evaluation-empty"><AdminIcon name="review" size={26} />
        <strong>등록된 실제 모델 평가 결과가 없습니다.</strong>
        <span>실행 결과를 등록하면 모델별 답변 점수와 출처 귀속 점수를 비교할 수 있습니다.</span>
      </div>}
      {result.excluded > 0 && <p role="status">실측 형식에 맞지 않는 보고서 {fmt(result.excluded)}건을 제외했습니다.</p>}
      <p className="admin-note">실제 모델이 합성 자료로 생성한 마지막 답변의 필수 주장·수치와 출처를 자동 채점합니다.
        기준 답안 자체 검사와 실제 사용자의 만족도는 포함하지 않습니다. 동일한 평가 사례끼리 비교하세요.</p>
      <div className="ops-choice">
        <a href={repository + '/blob/main/docs/evaluation/research-continuity.md'} target="_blank" rel="noreferrer">평가 기준과 등록 방법 ↗</a>
        <Link to="/admin?tab=conversations#answer-quality">운영 대화의 근거 연결 보기 →</Link>
      </div>
    </>}</BlockBody>
  </AdminSection>;
}

const PROBLEM_LABELS: Record<string, string> = {
  search_expected_mode: '의도 해석 실패', search_named_mode: '논문·저자 확인 실패', query_analysis_mode: '검색어 분석 실패',
  source_search_mode: '출처 검색 시간 초과', ranking_mode: '순위 계산 실패', jev_mode: '재정렬 실패',
  graphrag_mode: '관련 논문 확장 실패', ranker_unavailable: '순위 계산기 미작동',
};
const SOURCE_LABELS: Record<string, string> = {
  arxiv: 'arXiv', connected_papers: 'Connected Papers', google_scholar: 'Google Scholar',
  openalex: 'OpenAlex', dblp: 'DBLP', openalex_korean: '국내 논문',
};
const problemLabel = (marker: string) => {
  const [step, mode = ''] = marker.split(':');
  if (SOURCE_LABELS[step]) return `${SOURCE_LABELS[step]} ${mode.startsWith('partial') ? '일부만 응답' : '응답 없음'}`;
  return PROBLEM_LABELS[step] ?? marker;
};

function SearchRuns({ runs }: { runs: AdminSearchRuns }) {
  const clicks = runs.clicks && <AdminSection title="실제 클릭" aside="사용 통계에 동의한 방문자만">
    <AdminTable label="검색 유형별 클릭" headings={['검색 유형', '검색', '1위 클릭률', '5위 이내 클릭률', 'MRR@10']}>
      {([['named', '확인한 논문을 앞에 둔 검색'], ['other', '그 외 검색']] as const).map(([key, label]) => {
        const group = runs.clicks![key];
        const rate = (value: number) => pct(group.impressions ? value : null);
        return <tr key={key}><th scope="row">{label}</th><td data-label="검색">{fmt(group.impressions)}</td>
          <td data-label="1위 클릭률">{rate(group.ctr_at_1)}</td><td data-label="5위 이내 클릭률">{rate(group.ctr_at_5)}</td>
          <td data-label="MRR@10">{group.impressions ? group.mrr_at_10.toFixed(3) : '—'}</td></tr>;
      })}
    </AdminTable>
  </AdminSection>;
  if (!runs.available) return <><p className="admin-empty">아직 검색 실행 기록이 없습니다. 첫 검색부터 쌓입니다.</p>{clicks}</>;
  const { searches, reading, lookup, outcomes, elapsed_ms: elapsed } = runs;
  const fresh = searches.total - searches.cached;
  const steps: [string, number, number, string][] = [
    ['검색 의도 해석', reading.run - reading.failed, reading.run, '실패하면 입력한 검색어만으로 찾습니다'],
    ['논문·저자 확인', lookup.run - lookup.failed, lookup.run, '출처가 요청을 거절하면 실패로 셉니다'],
    ['제안한 논문의 실재 확인', lookup.confirmed, lookup.titles, '출처가 응답한 검색 중 제목이 정확히 같은 논문을 찾은 비율'],
    ['지목한 저자의 논문 확보', lookup.authors_found, lookup.authors, '출처가 응답한 저자 검색 중 논문을 찾은 비율'],
    ['확인한 논문의 상위 배치', lookup.led, lookup.pinned, '확인한 논문이 결과 맨 앞에 놓인 비율'],
  ];
  return <>
    <div className="admin-kpis admin-kpis--4" role="group" aria-label="검색 실행 지표">
      <KpiTile label="완료한 검색" value={fmt(searches.total)} hint={`캐시 응답 ${fmt(searches.cached)} · 결과 없음 ${fmt(searches.empty)}`} />
      <KpiTile label="실패" value={fmt((outcomes.failed ?? 0) + (outcomes.busy ?? 0))} hint={`혼잡으로 거절 ${fmt(outcomes.busy ?? 0)} · 이용자 중단 ${fmt(outcomes.abandoned ?? 0)} · 잘못된 요청 ${fmt(outcomes.invalid ?? 0)}`} />
      <KpiTile label="단계 실패" value={pct(ratio(searches.degraded, fresh))} hint={`출처 오류 ${pct(ratio(searches.source_missing, fresh))}`} title="해석·확인·확장·순위 단계가 하나라도 실패한 검색의 비율. 캐시로 응답한 검색은 제외" />
      <KpiTile label="응답 시간 중앙값" value={seconds(elapsed.p50)} hint={`95%는 ${seconds(elapsed.p95)} 이내`} title="캐시로 응답한 검색은 제외" />
    </div>
    <AdminSection title="의도 해석과 확인" aside="단계별 성공 비율">
      <AdminTable label="검색 단계별 성공 비율" headings={['단계', '성공', '대상', '비율', '설명']}>
        {steps.map(([label, done, total, note]) => <tr key={label}><th scope="row">{label}</th>
          <td data-label="성공">{fmt(done)}</td><td data-label="대상">{fmt(total)}</td>
          <td data-label="비율">{pct(ratio(done, total))}</td><td data-label="설명">{note}</td></tr>)}
      </AdminTable>
    </AdminSection>
    {clicks}
    {runs.problems.length > 0 && <AdminSection title="실패 원인" aside="검색 한 건에 여러 원인이 있을 수 있음">
      <AdminTable label="실패 원인별 검색 수" headings={['원인', '상태값', '검색']}>
        {runs.problems.map(({ marker, searches: count }) => <tr key={marker}><th scope="row">{problemLabel(marker)}</th>
          <td data-label="상태값"><code>{marker}</code></td><td data-label="검색">{fmt(count)}</td></tr>)}
      </AdminTable>
    </AdminSection>}
    <p className="admin-note">
      {`웹 ${fmt(runs.channels.web ?? 0)} · 대화 ${fmt(runs.channels.conversation ?? 0)} · MCP ${fmt(runs.channels.mcp ?? 0)}`}
      {runs.malformed_lines > 0 && ` · 읽지 못한 줄 ${fmt(runs.malformed_lines)}개 제외`}
      {' · 검색어, 논문 제목, 사용자는 기록하지 않습니다. 해석이 의도에 맞았는지는 클릭으로만 간접 확인할 수 있습니다.'}
    </p>
  </>;
}

function Searches({ days }: { days: AdminWindowDays }) {
  const runs = useBlock(fetchAdminSearchRuns, days);
  return <BlockBody block={runs} label="검색 품질">{data => <SearchRuns runs={data} />}</BlockBody>;
}

const views = { usage: '모델 사용량', search: '검색 품질', evaluations: '모델 평가', mcp: 'MCP 작업', diagnostics: '진단·배포' };
export default function AdminSystemTab({ days, onDays }: { days: AdminWindowDays; onDays: (days: AdminWindowDays) => void }) {
  const location = useLocation();
  const current = location.hash.slice(1) || (new URLSearchParams(location.search).get('tab') === 'mcp' ? 'mcp' : 'usage');
  const view = Object.hasOwn(views, current) ? current : 'usage';
  const ranged = view === 'usage' || view === 'search' || view === 'mcp';
  return <div className="admin-tabstack">
    <article className="admin-dashboard visits-report admin-tabview ops-system" aria-labelledby="admin-system-title">
      <AdminTabHeader id="admin-system-title" title="시스템" days={ranged ? days : undefined} onDays={onDays} />
      <nav className="ops-choice" aria-label="시스템 보기">{Object.entries(views).map(([key, label]) =>
        <Link to={'/admin?tab=system#' + key} aria-current={view === key ? 'page' : undefined} key={key}>{label}</Link>)}</nav>
      {view === 'usage' && <Usage days={days} />}
      {view === 'search' && <Searches days={days} />}
      {view === 'diagnostics' && <Stores />}
      {view === 'evaluations' && <Evaluation />}
    </article>
    {view === 'mcp' && <Suspense fallback={<div className="admin-loading">MCP 사용 기록을 불러오는 중…</div>}>
      <AdminMcpReport days={days} />
    </Suspense>}
  </div>;
}
