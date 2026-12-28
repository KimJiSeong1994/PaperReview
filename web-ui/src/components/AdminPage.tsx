import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAdminWindow } from './adminShared';
import { Icon, type IconName } from './home/HomeRow';
import './AdminPage.css';
import './AdminConsole.css';

const Overview = lazy(() => import('./AdminOverviewTab'));
const Conversations = lazy(() => import('./AdminConversationsTab'));
const Growth = lazy(() => import('./AdminVisitsReport'));
const Members = lazy(() => import('./AdminMembersWorkspace'));
const Content = lazy(() => import('./AdminContentTab'));
const System = lazy(() => import('./AdminSystemTab'));

const sections = {
  overview: ['대시보드', 'panel'], conversations: ['대화', 'chat'], growth: ['성장', 'compare'],
  members: ['회원', 'user'], content: ['콘텐츠', 'book'], system: ['시스템', 'clock'],
} satisfies Record<string, [string, IconName]>;
type Tab = keyof typeof sections;

function resolveTab(value: string | null): Tab {
  if (value === 'visits') return 'growth';
  if (value === 'mcp') return 'system';
  return value && Object.hasOwn(sections, value) ? value as Tab : 'overview';
}

export default function AdminPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const tab = resolveTab(params.get('tab'));
  const { hash } = useLocation();
  const [days, onDays] = useAdminWindow();
  const [compact, setCompact] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    if (main.current) main.current.scrollTop = 0;
  }, [tab, hash]);

  function open(next: Tab) {
    navigate(next === 'overview' ? '/admin' : '/admin?tab=' + next);
    main.current?.focus({ preventScroll: true });
  }

  return (
    <div className={'admin admin-console' + (compact ? ' is-compact' : '')}>
      <aside className="ops-rail">
        <div className="ops-brand">
          <img src="/Jiphyeonjeon_llama.webp" width="36" height="36" alt="" />
          <strong>집현전 <small>관리자</small></strong>
        </div>
        <nav aria-label="관리자 메뉴" className="admin-tabs">
          {(Object.keys(sections) as Tab[]).map(key => (
            <button key={key} type="button" className="admin-tab" aria-current={tab === key ? 'page' : undefined}
              aria-label={sections[key][0]} title={sections[key][0]} onClick={() => open(key)}>
              <Icon name={sections[key][1]} /><span>{sections[key][0]}</span>
            </button>
          ))}
        </nav>
        <div className="ops-return">
          <Link to="/" aria-label="서비스 홈" title="서비스 홈"><Icon name="share" /><span>서비스 홈</span></Link>
          <Link to="/mypage?library=history" aria-label="내 연구" title="내 연구"><Icon name="library" /><span>내 연구</span></Link>
        </div>
      </aside>
      <div className="ops-work">
        <header className="ops-bar">
          <button className="ops-collapse" type="button" onClick={() => setCompact(v => !v)}
            aria-expanded={!compact} aria-label={compact ? '메뉴 펼치기' : '메뉴 접기'}><Icon name="panel" /></button>
          <span>운영 관리</span><span aria-hidden="true">/</span><strong>{sections[tab][0]}</strong>
          {tab !== 'members' && <button className="ops-refresh" type="button" onClick={() => setRefresh(v => v + 1)}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M16 8a6.5 6.5 0 1 0 0 5M16 3v5h-5" />
            </svg>새로고침
          </button>}
        </header>
        <main className="admin-content" id="main" tabIndex={-1} ref={main}>
          <Suspense key={refresh} fallback={<p className="admin-loading" role="status">{sections[tab][0]} 불러오는 중…</p>}>
            {tab === 'overview' && <Overview days={days} onDays={onDays} operations />}
            {tab === 'conversations' && <Conversations key={hash} days={days} onDays={onDays} />}
            {tab === 'growth' && <Growth days={days} onDays={onDays} />}
            {tab === 'members' && <Members days={days} />}
            {tab === 'content' && <Content days={days} onDays={onDays} />}
            {tab === 'system' && <System days={days} onDays={onDays} />}
          </Suspense>
        </main>
      </div>
    </div>
  );
}
