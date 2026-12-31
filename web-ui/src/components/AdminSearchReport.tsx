import { useState } from 'react';
import {
  fetchSearchGrowth, importSearchPages, type AdminWindowDays, type ImportReceipt,
  type PagePerformance, type ReadingMode, type SearchGrowth, type SearchProvider,
} from '../api/client';
import { fmt, kstDay, pct, ratio, useBlock } from './adminShared';
import { AdminSection, AdminTable, BlockBody, KpiTile } from './AdminUi';
import './AdminSearchReport.css';

const labels: Record<SearchProvider, string> = {
  google: 'Google 검색', google_ai: 'Google 생성형 검색', bing_ai: 'Bing AI', naver: '네이버',
};
const providers = Object.keys(labels) as SearchProvider[];
const readLabel = { easy: '쉬운 읽기', deep: '상세 읽기' };
const syncLabels = { connected: '연결됨', failed: '동기화 실패', pending: '자료 대기', never_run: '실행 기록 없음' };
const number = (value?: number | null) => value == null ? '—' : fmt(value);
const ctr = (data?: PagePerformance | null) =>
  data?.clicks == null || !data.impressions ? '—' : pct(ratio(data.clicks, data.impressions));
const href = (slug: string, mode?: ReadingMode) => '/blog/' + slug + (mode === 'deep' ? '?view=deep' : '');

function ImportPanel({ days, onSaved }: { days: AdminWindowDays; onSaved: () => void }) {
  const [provider, setProvider] = useState<SearchProvider>('google');
  const [end, setEnd] = useState('');
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<ImportReceipt>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit() {
    if (!file || !end || busy) return;
    if (file.size > 1_000_000) {
      setError('파일 크기는 1 MB까지 지원합니다.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const response = await importSearchPages({ provider, days, end, csv_text: await file.text(), preview: !preview });
      if (response.data.saved) onSaved();
      else setPreview(response.data);
    } catch (reason) {
      const detail = (reason as { response?: { data?: { detail?: unknown } } }).response?.data?.detail;
      setError(typeof detail === 'string' ? detail : '가져오지 못했습니다. 파일 형식과 집계 기간을 확인해 주세요.');
    } finally { setBusy(false); }
  }
  return <details className="sg-import">
    <summary>검색 보고서 가져오기</summary>
    <p>선택한 {days}일의 페이지별 UTF-8 CSV를 사용하세요. 종료일은 원본 보고서 기준입니다.
      검색어와 개인정보가 들어간 파일은 업로드하지 마세요.</p>
    <fieldset disabled={busy} onChange={() => { setPreview(undefined); setError(''); }}>
      <label>보고서<select value={provider} onChange={e => setProvider(e.target.value as SearchProvider)}>
        {providers.map(id => <option key={id} value={id}>{labels[id]}</option>)}
      </select></label>
      <label>집계 종료일<input type="date" max={kstDay(new Date().toISOString()) ?? undefined} value={end} onChange={e => setEnd(e.target.value)} /></label>
      <label>CSV 파일<input type="file" accept=".csv,text/csv" onChange={e => setFile(e.target.files?.[0])} /></label>
      <button className="admin-action-btn" disabled={!end || !file} onClick={submit} type="button">
        {busy ? '확인 중…' : preview ? (preview.replaces ? '같은 기간 교체' : '보고서 저장') : '파일 확인'}
      </button>
    </fieldset>
    <p>열 이름 <code>{provider === 'bing_ai' ? 'page,citations' : provider === 'google'
      ? 'page,clicks,impressions,position' : 'page,clicks,impressions'}</code> · 발행된 논문 리뷰 URL만 저장합니다.</p>
    {preview && <p role="status">{preview.start} ~ {preview.end} · {fmt(preview.count)}개 URL 반영 예정 · 대상 밖 {fmt(preview.skipped)}행 제외
      {preview.replaces && ' · 같은 출처와 기간의 기존 자료를 교체합니다.'}</p>}
    {error && <p role="alert">{error}</p>}
  </details>;
}

function ArticleTable({ report }: { report: SearchGrowth }) {
  const [term, setTerm] = useState('');
  const [pilot, setPilot] = useState(false);
  const [mode, setMode] = useState<ReadingMode>('easy');
  const [source, setSource] = useState<SearchProvider>('google');
  const [limit, setLimit] = useState(10);
  const bing = source === 'bing_ai';
  const rows = report.articles.filter(a => (!pilot || a.pilot)
    && (a.title + ' ' + a.slug).toLowerCase().includes(term.trim().toLowerCase()))
    .map(a => ({ ...a, metrics: a.sources[source]?.pages.find(p => p.mode === mode), sessions: a.reading[mode] }))
    .sort((a, b) => (b.metrics?.impressions ?? b.metrics?.citations ?? -1) - (a.metrics?.impressions ?? a.metrics?.citations ?? -1)
      || (b.sessions?.reads ?? 0) - (a.sessions?.reads ?? 0) || b.published.localeCompare(a.published));
  const snapshot = report.sources[source];
  return <AdminSection title="논문별 검색과 연구 대화" aside={fmt(rows.length) + '편'}>
    <div className="sg-controls" onChange={() => setLimit(10)}>
      <input type="search" aria-label="논문 검색" placeholder="논문 제목 또는 주소 검색" value={term} onChange={e => setTerm(e.target.value)} />
      <select aria-label="검색 출처" value={source} onChange={e => setSource(e.target.value as SearchProvider)}>
        {providers.map(id => <option key={id} value={id}>{labels[id]}</option>)}
      </select>
      <select aria-label="읽기 방식" value={mode} onChange={e => setMode(e.target.value as ReadingMode)}>
        <option value="easy">쉬운 읽기</option><option value="deep">상세 읽기</option>
      </select>
      <label><input type="checkbox" checked={pilot} onChange={e => setPilot(e.target.checked)} /> GraphRAG 실험 5편만</label>
    </div>
    <p className="sg-note">{snapshot ? labels[source] + ' ' + snapshot.start + ' ~ ' + snapshot.end : labels[source] + ' 보고서 미등록'}
      {' · '}방문과 대화는 분석에 동의한 탭 기준입니다. 검색 클릭과 대화는 서로 다른 집계입니다.</p>
    {rows.length ? <AdminTable label="논문별 검색 성과" headings={[
      '논문 리뷰', ...(bing ? ['인용'] : ['노출', '클릭', 'CTR', ...(source === 'google' ? ['평균 순위'] : [])]),
      '열기', '질문 작성', '대화 생성', '전환율',
    ]}>
      {rows.slice(0, limit).map(a => <tr key={a.slug}>
        <th scope="row"><a href={href(a.slug, mode)} target="_blank" rel="noreferrer">{a.title}</a></th>
        {bing ? <td>{number(a.metrics?.citations)}</td> : <>
          <td>{number(a.metrics?.impressions)}</td><td>{number(a.metrics?.clicks)}</td>
          <td>{ctr(a.metrics)}</td>{source === 'google' && <td>{a.metrics?.position?.toFixed(1) ?? '—'}</td>}
        </>}
        <td>{number(a.sessions?.reads)}</td><td>{number(a.sessions?.clicks)}</td>
        <td>{number(a.sessions?.starts)}</td><td>{a.sessions ? pct(ratio(a.sessions.starts, a.sessions.reads)) : '—'}</td>
      </tr>)}
    </AdminTable> : <p>조건에 맞는 리뷰가 없습니다.</p>}
    {rows.length > limit && <button className="admin-action-btn sg-more" type="button" onClick={() => setLimit(n => n + 20)}>더 보기</button>}
    <p className="growth-footnote">전환율은 같은 탭·논문·읽기 방식에서 열기 → 질문 작성 → 대화 생성 순서를 마친 비율입니다.
      ‘—’는 자료가 없거나 비율을 계산할 수 없는 경우입니다. 검색엔진이 기본 주소에 합산한 노출은 상세 읽기에 나눠 넣지 않습니다.</p>
  </AdminSection>;
}

function Results({ report, refresh }: { report: SearchGrowth; refresh: () => void }) {
  const { sources, window, logs } = report;
  const [expanded, setExpanded] = useState(false);
  const [linkLimit, setLinkLimit] = useState(5);
  const titles = new Map(report.articles.map(a => [a.slug, a.title]));
  const actions = report.opportunities;
  return <>
    <div className="growth-range"><span>방문 집계 {window.start} ~ {window.end} · 한국 시간</span>
      <span>{report.first_read ? '리뷰 계측 시작 ' + kstDay(report.first_read) : '리뷰 열기 기록 대기'} · GA4 {syncLabels[report.ga4_state]}</span></div>
    <AdminSection title="검색 노출과 AI 인용" aside="등록한 보고서별 최근 기간">
      <div className="admin-kpis admin-kpis--4">
        {providers.map(key => {
          const data = sources[key];
          return <KpiTile key={key} label={labels[key] + (key === 'bing_ai' ? ' 인용' : ' 클릭')}
            value={number(key === 'bing_ai' ? data?.citations : data?.clicks)}
            hint={data ? <>{data.delta != null && <>직전 동기간 대비 {data.delta > 0 ? '+' : ''}{fmt(data.delta)}건<br /></>}{data.position != null && <>평균 {data.position.toFixed(1)}위 · </>}{key !== 'bing_ai' && <>노출 {number(data.impressions)} · CTR {ctr(data)}<br /></>}
              {fmt(data.urls)}개 URL · {data.end} 종료{data.stale && ' · 갱신 필요'}</> : window.days + '일 보고서 미등록'} />;
        })}
      </div>
      <ImportPanel days={window.days} onSaved={refresh} />
    </AdminSection>
    <div className="growth-table-pair">
      <AdminSection title="개선 후보" aside="실험 중인 5편 제외">
        {actions.length ? <ol className="sg-list">{actions.slice(0, expanded ? undefined : 4).map(a =>
          <li key={a.slug + a.mode + a.reason}><a href={href(a.slug, a.mode)} target="_blank" rel="noreferrer">{titles.get(a.slug)}</a>
            <span>{readLabel[a.mode]} · {a.reason === 'no_question' ? '열기 ' + a.reads + '회, 질문 작성 없음'
              : a.reason === 'near_top' ? '평균 ' + a.position?.toFixed(1) + '위 · 관련 글 연결 검토'
                : '노출 ' + number(a.impressions) + '회 · CTR ' + ctr(a) + ' · 제목 검토'}</span></li>
        )}</ol> : <p className="sg-note">현재 기준을 충족한 글이 없습니다. Google 보고서와 리뷰 열기 기록이 쌓이면 후보가 표시됩니다.</p>}
        {actions.length > 4 && <button type="button" className="admin-action-btn" onClick={() => setExpanded(v => !v)}>{expanded ? '접기' : '전체 보기'}</button>}
        <p className="growth-footnote">Google 노출 100회 이상에서 리뷰 평균보다 낮은 CTR 또는 평균 4~20위인 글, 열기 20회 이상에서 질문 작성이 없는 글을 제안합니다. 종료 후 7일이 지난 검색 자료는 제외합니다.</p>
      </AdminSection>
      <AdminSection title="검색·AI 추천 유입" aside="접근 로그">
        {logs?.days ? <>
          <dl className="growth-breakdown">
            {logs.search.map(row => <div key={row.channel}><dt>{row.channel}</dt><dd>{fmt(row.hits)}건</dd></div>)}
            <div><dt>AI 추천 요청</dt><dd>{number(logs.ai_hits)}건</dd></div>
            {logs.sources.map(row => <div key={row.source}><dt>{row.source}</dt><dd>{fmt(row.hits)}건</dd></div>)}
          </dl>
          <p className="growth-footnote">확인된 색인 봇 요청 {number(logs.verified_hits)}건 · 콘텐츠 오류 {number(logs.errors)}건
            {logs.partial && ' · 일부 봇 검증 불가'}<br />최근 {window.days}일 중 로그 범위 {logs.days}일 · 요청 수는 인용 수와 다릅니다.</p>
        </> : <p className="sg-note">이 기간의 접근 로그를 확인할 수 없습니다.</p>}
      </AdminSection>
    </div>
    <ArticleTable report={report} />
    <AdminSection title="관련 리뷰 연결 후보" aside={fmt(report.links.length) + '편'}>
      <details className="sg-links">
        <summary>본문에 연결되지 않은 관련 글 보기</summary>
        <p className="sg-note">두 가지 이상 태그가 겹치는 공개 리뷰 중 글마다 한 편을 골랐습니다. 반대 방향 링크가 있으면 우선합니다. 실험 글은 양쪽에서 제외하며 본문을 자동으로 바꾸지 않습니다.</p>
        {report.links.length > 0 && <AdminTable label="관련 글 제안" headings={['기준 글', '연결 후보', '공통 태그']}>
          {report.links.slice(0, linkLimit).map(row => <tr key={row.slug}>
            <th scope="row"><a href={href(row.slug)} target="_blank" rel="noreferrer">{titles.get(row.slug)}</a></th>
            <td><a href={href(row.target)} target="_blank" rel="noreferrer">{titles.get(row.target)}</a>
              {row.reverse_link && <small>이 글에서 기준 글을 이미 연결함</small>}</td>
            <td>{row.tags.join(', ')}</td>
          </tr>)}
        </AdminTable>}
        {report.links.length > linkLimit && <button className="admin-action-btn sg-more" type="button" onClick={() => setLinkLimit(n => n + 20)}>후보 더 보기</button>}
      </details>
    </AdminSection>
  </>;
}

export default function AdminSearchReport({ days }: { days: AdminWindowDays }) {
  const block = useBlock(fetchSearchGrowth, days);
  const [saved, setSaved] = useState(false);
  return <section className="admin-growth-metrics sg-report" aria-label="검색 성과" aria-busy={block.loading}>
    {saved && <p role="status" className="growth-footnote">보고서를 저장했습니다. 출처별로 종료일이 가장 최근인 자료가 표시됩니다.</p>}
    <BlockBody block={block} label="검색 성과">{report => <Results report={report} refresh={() => { setSaved(true); block.retry(); }} />}</BlockBody>
  </section>;
}
