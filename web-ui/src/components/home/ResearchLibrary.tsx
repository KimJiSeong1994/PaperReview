import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import HomeSidebar from './HomeSidebar';
import { Icon, Row, type IconName } from './HomeRow';
import { groupOf, HISTORY_GROUPS, relativeLabel } from './homeTime';
import { pinnedThreads, togglePin } from './pins';
import { useResearchLibrary } from './useResearchLibrary';
import './HomeWorkspace.css';
import './ResearchLibrary.css';

const categories = ['history', 'saved', 'reviews'] as const;
type Category = typeof categories[number];
const titles = { history: '이전 대화', saved: '저장한 논문', reviews: '딥리뷰' };
const empty = {
  history: '질문을 남기면 여기에서 대화를 이어갈 수 있어요.',
  saved: '검색 결과에서 논문을 저장하면 이곳에서 다시 읽을 수 있어요.',
  reviews: '대화에서 논문 리뷰를 요청하면 진행 상태와 결과가 여기에 표시됩니다.',
};
const reviewStates: Record<string, string> = {
  processing: '진행 중', analyzing: '진행 중', completed: '완료', failed: '실패', error: '실패', cancelled: '취소됨',
};

interface Entry {
  id: string;
  title: string;
  at: string;
  href: string;
  meta: string;
  icon: IconName;
  keywords?: string[];
  status?: string;
  pinned?: boolean;
}

const time = (item: Entry) => Date.parse(item.at) || 0;
const newest = (a: Entry, b: Entry) => time(b) - time(a);
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export default function ResearchLibrary() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const current = params.get('library');
  const view = current === 'saved' || current === 'reviews' ? current : 'history';
  const sources = useResearchLibrary();
  const { history, saved, reviews } = sources;
  const [query, setQuery] = useState('');
  const [pins, setPins] = useState(pinnedThreads);
  const [notice, setNotice] = useState('');
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 3000);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  const recent = useMemo(() => history.data?.slice(0, 20) ?? [], [history.data]);
  const sessions = useMemo(() => reviews.data?.sessions.slice(0, 5) ?? [], [reviews.data]);
  const now = new Date();
  const term = normalize(query);
  const lists: Record<Category, Entry[]> = {
    history: (history.data ?? []).map(item => ({
      id: item.id, title: item.title || '제목 없는 대화', at: item.updated_at,
      href: '/c/' + encodeURIComponent(item.id), icon: 'chat', pinned: pins.includes(item.id),
      meta: `메시지 ${item.turn_count}개`,
    })),
    saved: (saved.data ?? []).map(item => ({
      id: item.id, title: item.title || item.query || '저장 자료', at: item.created_at,
      href: '/mypage?bookmark=' + encodeURIComponent(item.id), icon: 'bookmark',
      meta: [item.topic && item.topic !== 'General' && item.topic, `논문 ${item.num_papers}편`,
        item.has_notes && '메모 또는 표시', item.has_citation_tree && '인용망 있음'].filter(Boolean).join(' · '),
      keywords: [...(item.tags ?? []).map(tag => '#' + tag), item.query].filter(Boolean),
    })),
    reviews: (reviews.data?.sessions ?? []).map(item => ({
      id: item.session_id, title: item.title || `딥리뷰 ${item.num_papers}편`, at: item.created_at,
      href: '/mypage?review=' + encodeURIComponent(item.session_id), icon: 'review',
      status: reviewStates[item.status] ?? '상태 확인',
      meta: reviewStates[item.status] === '진행 중' && item.progress
        ? item.progress : item.num_papers ? `논문 ${item.num_papers}편` : '',
    })),
  };
  for (const key of categories) {
    lists[key] = lists[key].filter(item => !term ||
      [item.title, item.meta, item.status, ...(item.keywords ?? [])].some(value => value && normalize(value).includes(term))
    ).sort(newest);
  }
  const total = categories.reduce((sum, key) => sum + lists[key].length, 0);
  const latest = !term && view === 'history' ? lists.history[0] : undefined;
  const incomplete = categories.filter(key => sources[key].status !== 'ready');
  const pending = lists.reviews.filter(item => item.status === '진행 중').length;

  function clearSearch() {
    setQuery('');
    search.current?.focus();
  }

  function pinButton(item: Entry) {
    const label = item.pinned ? '고정 해제' : '대화 고정';
    return (
      <button className="library-pin" type="button" title={label}
        aria-label={`${label} · ${item.title}`} aria-pressed={item.pinned}
        onClick={() => {
          if (!togglePin(item.id)) {
            setNotice('이 브라우저에서 고정 상태를 저장할 수 없어요.');
            return;
          }
          setPins(pinnedThreads());
          setNotice(item.pinned ? '대화 고정을 해제했습니다.' : '이 기기의 내 연구에 대화를 고정했습니다.');
        }}>
        <Icon name="pin" />
      </button>
    );
  }

  function details(item: Entry) {
    const match = term && !normalize(item.title).includes(term) && !normalize(item.meta).includes(term)
      ? item.keywords?.find(value => normalize(value).includes(term)) : undefined;
    return [item.meta, match, relativeLabel(item.at, now)].filter(Boolean).join(' · ');
  }

  function group(key: Category, items: Entry[], heading?: string) {
    if (!items.length) return null;
    return (
      <section className="library-group" key={heading ?? key}>
        {heading && <h2>{heading} <span>{items.length}</span></h2>}
        <ul className="home-list">
          {items.map(item => (
            <Row key={item.id} to={item.href} state={{ fromLibrary: term ? key : view }}
              lead={<Icon name={item.icon} />} label={item.title}
              meta={details(item)}
              chip={item.status && <span className="library-state" data-status={item.status}>{item.status}</span>}
              arrow={key !== 'history'} action={key === 'history' && pinButton(item)} />
          ))}
        </ul>
      </section>
    );
  }

  function renderList(key: Category) {
    const source = sources[key];
    const list = lists[key];
    const rest = list.filter(item => item !== latest);
    return (
      <div key={key}>
        {source.status === 'loading' && <p className="library-message" role="status">{titles[key]} 불러오는 중…</p>}
        {source.status === 'error' && (
          <div className="library-message" role="alert">
            {titles[key]} 목록을 불러오지 못했습니다.
            <button type="button" onClick={source.reload}>다시 시도</button>
          </div>
        )}
        {!term && source.status === 'ready' && !list.length && (
          <div className="library-empty"><p>{empty[key]}</p><Link to="/">논문 찾기 →</Link></div>
        )}
        {term ? group(key, list, titles[key]) : key !== 'history' ? group(key, list) : (
          <>
            {latest && (
              <div className="library-resume">
                <Link to={latest.href}>
                  <span className="library-label">
                    <Icon name="clock" />{['최근 대화', relativeLabel(latest.at, now), latest.pinned && '고정됨'].filter(Boolean).join(' · ')}
                  </span>
                  <strong>{latest.title}</strong>
                  <span className="library-continue">{latest.meta} <b>대화 이어가기 →</b></span>
                </Link>
                {pinButton(latest)}
              </div>
            )}
            {group(key, rest.filter(item => item.pinned), '고정한 대화')}
            {HISTORY_GROUPS.map(period => group(key, rest.filter(item =>
              !item.pinned && groupOf(item.at, now) === period), period === '이번 주' ? '최근 7일' : period))}
          </>
        )}
      </div>
    );
  }

  const reviewTotal = reviews.data?.total;
  return (
    <div className="home-shell">
      <HomeSidebar onNew={() => navigate('/')} onAsk={researchDraft => navigate('/', { state: { researchDraft } })}
        conversationList={recent} reviewSessions={sessions} />
      <main id="main" tabIndex={-1} className="ws-library">
        <div className="ws-library-inner">
          <header className="ws-library-head">
            <h1>내 연구</h1>
            <Link to="/mypage" state={{ fromLibrary: view }}><Icon name="bookmark" />북마크와 메모 관리</Link>
          </header>
          <div className="library-search" role="search" aria-label="내 연구">
            <Icon name="search" />
            <input type="search" ref={search} value={query} aria-label="내 연구 검색"
              placeholder="대화, 논문, 주제, 태그 검색" autoComplete="off"
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) clearSearch(); }} />
            {query && <button type="button" aria-label="검색 지우기" onClick={clearSearch}>×</button>}
          </div>
          <div className="library-notice" role="status">{notice}</div>
          {term ? (
            <>
              <div className="library-summary">
                <h2 aria-live="polite">검색 결과 {total}건</h2>
                <button type="button" onClick={clearSearch}>전체 목록으로</button>
              </div>
              {incomplete.length > 0 && (
                <p className="library-coverage" role="status">
                  {incomplete.map(key => titles[key]).join(' · ')} 목록은 아직 확인 중이거나 응답이 없어 결과가 일부만 보일 수 있어요.
                </p>
              )}
              {categories.map(renderList)}
              {!total && !incomplete.length && (
                <div className="library-empty"><p>일치하는 연구 기록이 없습니다.</p><button type="button" onClick={clearSearch}>다시 찾기</button></div>
              )}
            </>
          ) : (
            <>
              <nav aria-label="연구 자료 분류" className="ws-views">
                {categories.map(key => (
                  <Link key={key} to={`/mypage?library=${key}`} aria-current={key === view ? 'page' : undefined}>
                    {titles[key]} {sources[key].data && <span>{lists[key].length}</span>}
                  </Link>
                ))}
              </nav>
              {view === 'reviews' && reviews.data && (
                <div className="library-summary">
                  <span>{pending ? `진행 중인 딥리뷰 ${pending}건` : '최근 요청 순'}</span>
                  <button type="button" disabled={reviews.status === 'loading'} onClick={reviews.reload}>상태 새로고침</button>
                </div>
              )}
              {renderList(view)}
            </>
          )}
          <div className="ws-library-foot">
            <span>{term ? '최근 대화 100개, 딥리뷰 20개와 저장한 자료에서 검색합니다.'
              : view === 'reviews' ? (reviewTotal && reviewTotal > lists.reviews.length
                ? `전체 ${reviewTotal}건 중 최근 ${lists.reviews.length}건을 표시합니다.` : '최근 딥리뷰를 최대 20건까지 표시합니다.')
              : view === 'history' ? '최근 대화 100개까지 표시합니다. 고정은 이 기기에만 적용됩니다.'
              : '저장한 논문과 리포트를 포함합니다.'}</span>
            <Link to="/">논문 찾기 →</Link>
          </div>
        </div>
      </main>
    </div>
  );
}
