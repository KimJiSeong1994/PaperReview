import { useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchAdminContent, type AdminContentKind, type AdminContentSummary, type AdminWindowDays } from '../api/client';
import { fmt, useBlock } from './adminShared';
import AdminIcon from './AdminIcon';
import { AdminTabHeader, BlockBody } from './AdminUi';
import './AdminContentTab.css';

type Item = AdminContentSummary['items'][number];
const labels = { all: '전체', sample: '샘플 대화', review: '논문 리뷰', blog: '블로그', course: '커리큘럼' };
const icons = { blog: 'article', review: 'review', sample: 'conversations', course: 'course' } as const;
const kinds = Object.keys(labels) as (AdminContentKind | 'all')[];

function destination(item: Item) {
  const id = encodeURIComponent(item.slug);
  if (item.kind === 'course') return '/curriculum?course=' + id;
  return (item.kind === 'sample' ? '/samples/' : '/blog/') + id;
}

function Catalog({ report }: { report: AdminContentSummary }) {
  const [filter, setFilter] = useState<AdminContentKind | 'all'>('all');
  const [query, setQuery] = useState('');
  const [popular, setPopular] = useState(false);
  const [size, setSize] = useState(20);
  const needle = query.trim().toLocaleLowerCase();
  const matching = report.items.filter(item => (item.title + ' ' + item.slug).toLocaleLowerCase().includes(needle));
  const rows = matching.filter(item => filter === 'all' || item.kind === filter);
  if (popular) rows.sort((a, b) => (b.views ?? -1) - (a.views ?? -1));
  const warnings = Object.entries(report.issues).filter(([, count]) => count > 0);
  return <>
    <nav className="ops-choice" aria-label="콘텐츠 종류">
      {kinds.map(kind => <button type="button" key={kind} aria-pressed={filter === kind}
        onClick={() => { setFilter(kind); setSize(20); }}>
        {labels[kind]} <span>{fmt(kind === 'all' ? matching.length : matching.filter(item => item.kind === kind).length)}</span>
      </button>)}
    </nav>
    {!!warnings.length && <div role="alert" className="admin-inline-error">
      읽을 수 없는 자료가 있습니다. {warnings.map(([kind, count]) =>
        (kind === 'blog' ? '블로그·논문 리뷰' : labels[kind as AdminContentKind]) + ' ' + fmt(count) + '건').join(' · ')}
    </div>}
    <div className="ops-catalog-sheet">
      <div className="ops-catalog-tools">
        <label><AdminIcon name="search" size={18} />
        <input type="search" aria-label="콘텐츠 검색" placeholder="제목 또는 주소" value={query}
          onChange={e => { setQuery(e.target.value); setSize(20); }} /></label>
        <select aria-label="콘텐츠 정렬" value={popular ? 'views' : 'default'} onChange={e => setPopular(e.target.value === 'views')}>
          <option value="default">기본 순서</option><option value="views">조회 많은 순</option>
        </select>
      </div>
      {rows.length > 0 ? <ol className="ops-catalog">
        {rows.slice(0, size).map(item => (
          <li key={item.kind + ':' + item.slug}>
            <span className="catalog-symbol" data-kind={item.kind}><AdminIcon name={icons[item.kind]} size={19} /></span>
            <div className="catalog-title">
              <small>{labels[item.kind]} · {item.published ? '공개' : '비공개'}
                {item.date && ' · ' + item.date.slice(0, 10)}
                {item.count != null && (item.kind === 'sample' ? ' · ' + fmt(item.count) + '턴' : ' · 논문 ' + fmt(item.count) + '편')}
              </small>
              {item.published ? <Link to={destination(item)}>{item.title}</Link> : <strong>{item.title}</strong>}
            </div>
            <div className="ops-views">조회 <b>{item.views == null ? '—' : fmt(item.views)}</b>
              {item.kind === 'sample' && item.clicks != null && <small>이어서 묻기 {fmt(item.clicks)}회</small>}
            </div>
            {item.published && <AdminIcon name="more" size={16} />}
          </li>
        ))}
      </ol> : <p className="admin-empty">{query ? '조건에 맞는 콘텐츠가 없습니다.' : warnings.length
        ? '현재 읽을 수 있는 항목이 없습니다. 자료 상태를 확인하세요.' : '등록된 콘텐츠가 없습니다.'}</p>}
      {size < rows.length && <button className="ops-load-more" onClick={() => setSize(size + 20)}>더 보기 · {size} / {fmt(rows.length)}</button>}
    </div>
    <div className="catalog-scope">
      {report.measured ? <details className="ops-definitions"><summary><AdminIcon name="info" size={15} />조회 수 집계 기준</summary>
        <p>분석에 동의한 브라우저의 페이지 조회 수입니다. 샘플은 이어서 묻기 클릭도 집계합니다. 비공개 글과 개별 집계가 없는 기본 강의는 —로 표시합니다.</p>
      </details> : <p className="admin-note" role="status">방문 기록을 읽을 수 없어 조회 수와 클릭 수를 표시하지 않습니다.</p>}
      <Link className="ops-related" to="/admin?tab=growth#research">연구 전환 지표 보기 <AdminIcon name="arrow" size={15} /></Link>
    </div>
  </>;
}

export default function AdminContentTab({ days, onDays }: { days: AdminWindowDays; onDays: (days: AdminWindowDays) => void }) {
  const report = useBlock(fetchAdminContent, days);
  return <article className="admin-dashboard visits-report admin-tabview admin-catalog" aria-labelledby="admin-content-title">
    <AdminTabHeader id="admin-content-title" title="콘텐츠" days={days}
      range={report.data ? report.data.window.start_date + ' — ' + report.data.window.end_date + ' · 한국 시간' : null} onDays={onDays} />
    <BlockBody block={report} label="콘텐츠 목록">{data => <Catalog report={data} />}</BlockBody>
  </article>;
}
