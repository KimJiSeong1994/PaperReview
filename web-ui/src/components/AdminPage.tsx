import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AdminRefresh, useAdminWindow } from './adminShared';
import AdminIcon from './AdminIcon';
import './AdminPage.css';
import './AdminConsole.css';

const Overview = lazy(() => import('./AdminOverviewTab'));
const Conversations = lazy(() => import('./AdminConversationsTab'));
const Growth = lazy(() => import('./AdminVisitsReport'));
const Members = lazy(() => import('./AdminMembersWorkspace'));
const Content = lazy(() => import('./AdminContentTab'));
const System = lazy(() => import('./AdminSystemTab'));

const sections = {
  overview: '대시보드', conversations: '대화', growth: '성장',
  members: '회원', content: '콘텐츠', system: '시스템',
};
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
          <div><img src="/Jiphyeonjeon_llama.webp" width="35" height="35" alt="" />
            <strong>집현전</strong><small>관리자</small>
          </div>
          <button className="ops-collapse" type="button" onClick={() => setCompact(v => !v)}
            aria-expanded={!compact} aria-label={compact ? '메뉴 펼치기' : '메뉴 접기'}><AdminIcon name="panel" /></button>
        </div>
        <nav aria-label="관리자 메뉴" className="admin-tabs">
          {([['overview', 'conversations', 'growth'], ['members', 'content', 'system']] as const).map((group, index) => (
            <div className="ops-menu-group" key={group[0]}>
              <div className="ops-menu-label">{index ? '관리' : '운영 현황'}</div>
              {group.map(key => (
                <button key={key} type="button" className="admin-tab" aria-current={tab === key ? 'page' : undefined}
                  aria-label={sections[key]} title={sections[key]} onClick={() => open(key)}>
                  <AdminIcon name={key} /><span>{sections[key]}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="ops-return">
          <Link to="/mypage?library=history" aria-label="내 연구" title="내 연구"><AdminIcon name="library" /><span>내 연구</span></Link>
          <Link to="/" aria-label="서비스 홈" title="서비스 홈"><AdminIcon name="home" /><span>서비스 홈</span></Link>
        </div>
      </aside>
      <div className="ops-work">
        <main className="admin-content" id="main" tabIndex={-1} ref={main}>
          <AdminRefresh.Provider value={tab === 'members' ? null : () => setRefresh(v => v + 1)}>
            <Suspense key={refresh} fallback={<p className="admin-loading" role="status">{sections[tab]} 불러오는 중…</p>}>
              {tab === 'overview' && <Overview days={days} onDays={onDays} operations />}
              {tab === 'conversations' && <Conversations key={hash} days={days} onDays={onDays} />}
              {tab === 'growth' && <Growth days={days} onDays={onDays} />}
              {tab === 'members' && <Members days={days} />}
              {tab === 'content' && <Content days={days} onDays={onDays} />}
              {tab === 'system' && <System days={days} onDays={onDays} />}
            </Suspense>
          </AdminRefresh.Provider>
        </main>
      </div>
    </div>
  );
}
