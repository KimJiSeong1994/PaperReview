import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import AgentConnectDialog from './AgentConnectDialog';
import ThemeToggle from '../ThemeToggle';
import { useTheme } from '../../theme';
import { useAuth } from '../../contexts/AuthContext';
import { fetchMyConversations } from '../../api/conversations';
import { fetchCurricula } from '../../api/curriculum';
import { fetchMyReviewSessions, type ReviewSessionSummary } from '../../api/me';
import type { ConversationSummary } from '../../types';
import type { CurriculumSummary } from '../curriculum/types';
import { Icon, Row, type IconName } from './HomeRow';
import { relativeLabel } from './homeTime';
import { readRecentSearches } from './recentSearches';
import { userInitials } from './userInitials';
import './HomeWorkspace.css';
import './Workspace.css';

type HistoryStatus = 'loading' | 'error' | 'ready';

interface HomeSidebarProps {
  /** "새 질문": the home sets its draft aside and empties the composer, other pages go home. */
  onNew: () => void;
  /** Offer a recent query for editing when the conversation list is empty. */
  onAsk: (query: string) => void;
  /** Conversation shown beside the sidebar, always present and highlighted in the list. */
  activeConversationId?: string;
  /** Latest title of that conversation (the first answer renames it), shown without a refetch. */
  activeConversationTitle?: string;
  /** Pages that already fetch these pass them, with their status; otherwise the sidebar asks itself. */
  reviewSessions?: ReviewSessionSummary[];
  conversationList?: ConversationSummary[];
  historyStatus?: HistoryStatus;
  onRetryHistory?: () => void;
  sampleLinks?: ReactNode;
  /** The curriculum page changes these itself; given here, the list follows a copy or a deletion. */
  ownCourses?: CurriculumSummary[];
}

interface HistoryItem {
  key: string;
  kind: '대화' | '검색' | '리뷰';
  label: string;
  at: string;
  status?: string;
  /** Raw review status, used only to tone the status line. */
  statusKey?: string;
  to?: string;
  onClick?: () => void;
}

const RECENT_LIMIT = 6;
const COURSE_LIMIT = 4;
const FOLD_KEY = 'jh.sidebarFolded';
const REVIEW_STATUS_LABEL: Record<string, string> = {
  analyzing: '진행 중',
  processing: '진행 중',
  completed: '완료',
  failed: '실패',
};
const reviewStatusKey = (status: string): string => (status === 'analyzing' ? 'processing' : status);
const KIND_ICON: Record<HistoryItem['kind'], IconName> = { 대화: 'chat', 검색: 'search', 리뷰: 'review' };
const time = (item: HistoryItem) => Date.parse(item.at) || 0;

function readUsername(): string {
  try {
    return localStorage.getItem('username') || '내 계정';
  } catch {
    return '내 계정';
  }
}

function readFolded(): boolean {
  try { return localStorage.getItem(FOLD_KEY) === '1'; } catch { return false; }
}

/** The project the reader chose, also while reading something opened from it. */
function projectOf(state: unknown): string | undefined {
  const from = state as { projectId?: string; libraryContext?: { projectId?: string } } | null;
  return from?.projectId ?? from?.libraryContext?.projectId;
}

/**
 * Navigation shared by every signed-in page: where to go stays put at the top,
 * the latest few conversations and reviews follow, the account closes it.
 * The full history lives in 내 연구. Below 860px it is a drawer behind 메뉴 열기.
 */
function HomeSidebar({
  onNew,
  onAsk,
  activeConversationId,
  activeConversationTitle,
  reviewSessions: givenSessions,
  conversationList,
  historyStatus,
  onRetryHistory,
  sampleLinks,
  ownCourses,
}: HomeSidebarProps) {
  const { isAuthenticated, userRole, setShowLoginModal, logout } = useAuth();
  const { theme, toggle: toggleTheme } = useTheme();
  const { pathname, search, state } = useLocation();
  const params = new URLSearchParams(search);
  const onLibrary = pathname.replace(/\/$/, '') === '/mypage';
  const library = !onLibrary ? null
    : params.get('library') ?? (params.has('bookmark') ? 'saved' : params.has('review') ? 'reviews' : null);
  // The same name must lead to the same scope as the tabs beside it: a chosen project stays chosen.
  const projectId = projectOf(state);
  const scope = projectId ? { projectId } : undefined;
  const username = readUsername();
  const [fetchedThreads, setConversations] = useState<ConversationSummary[]>([]);
  const conversations = conversationList ?? fetchedThreads;
  const [fetchedSessions, setFetchedSessions] = useState<ReviewSessionSummary[]>([]);
  const reviewSessions = givenSessions ?? fetchedSessions;
  const [fetchStatus, setFetchStatus] = useState<HistoryStatus>('loading');
  const [attempt, setAttempt] = useState(0);
  const status = historyStatus ?? fetchStatus;
  const retryHistory = onRetryHistory ?? (() => { setFetchStatus('loading'); setAttempt(n => n + 1); });
  const [fetchedCourses, setCourses] = useState<CurriculumSummary[] | 'error'>();
  const courses = ownCourses ?? fetchedCourses;
  const [coursesOpen, setCoursesOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [recentSearches] = useState(readRecentSearches);
  const [folded, setFolded] = useState(readFolded);
  const sidebarRef = useRef<HTMLElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const accountButtonRef = useRef<HTMLButtonElement | null>(null);
  const now = useMemo(() => new Date(), []);

  const fetchThreads = conversationList === undefined;
  const fetchSessions = givenSessions === undefined;
  useEffect(() => {
    if (!isAuthenticated || (!fetchThreads && !fetchSessions)) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.allSettled([
      fetchThreads && fetchMyConversations(20, signal).then(list => { if (!signal.aborted) setConversations(list); }),
      fetchSessions && fetchMyReviewSessions(5, signal).then(response => {
        if (!signal.aborted) setFetchedSessions(response.sessions ?? []);
      }),
    ]).then(results => {
      if (!signal.aborted) setFetchStatus(results.some(result => result.status === 'rejected') ? 'error' : 'ready');
    });
    return () => controller.abort();
  }, [isAuthenticated, fetchSessions, fetchThreads, attempt]);

  const fetchCourses = coursesOpen && isAuthenticated && courses === undefined;
  useEffect(() => {
    if (!fetchCourses) return undefined;
    let active = true;
    // Preset courses belong to everyone; the sidebar lists only the user's own.
    fetchCurricula()
      .then(response => { if (active) setCourses((response.curricula ?? []).filter(course => !course.is_preset)); })
      .catch(() => { if (active) setCourses('error'); });
    return () => { active = false; };
  }, [fetchCourses]);

  const toggleFold = () => {
    setFolded(!folded);
    try { localStorage.setItem(FOLD_KEY, folded ? '0' : '1'); } catch { /* Folds for this page only. */ }
  };
  const closeDrawer = () => {
    setDrawerOpen(false);
    menuButtonRef.current?.focus();
  };

  useEffect(() => {
    if (!drawerOpen) return undefined;
    const menuButton = menuButtonRef.current;
    // Everything outside the drawer, up to <body>: the skip link and notices sit above the shell.
    const background: HTMLElement[] = [];
    for (let node: HTMLElement | null = sidebarRef.current; node && node !== document.body; node = node.parentElement) {
      for (const other of node.parentElement?.children ?? []) {
        if (other instanceof HTMLElement && other !== node && !other.inert && !other.matches('.home-scrim')) background.push(other);
      }
    }
    background.forEach(el => { el.inert = true; });
    // Not on 새 질문: a second Enter on the menu button must be harmless.
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const desktop = window.matchMedia?.('(min-width: 861px)');
    const onChange = () => { if (desktop?.matches) setDrawerOpen(false); };
    desktop?.addEventListener?.('change', onChange);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      desktop?.removeEventListener?.('change', onChange);
      background.forEach(el => { el.inert = false; });
      if (!desktop?.matches) menuButton?.focus();
    };
  }, [drawerOpen]);

  // On a small screen the opened actions push the card, and the last of them, out of view.
  useEffect(() => { if (accountOpen) accountButtonRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [accountOpen]);

  const { recent, running } = useMemo(() => {
    const activeKey = `conversation:${activeConversationId}`;
    const threads: HistoryItem[] = conversations.map(item => ({
      key: `conversation:${item.id}`,
      kind: '대화',
      label: (item.id === activeConversationId && activeConversationTitle) || item.title || '제목 없는 대화',
      at: item.updated_at,
      to: `/c/${encodeURIComponent(item.id)}`,
    }));
    // This device's searches stand in until there is a first conversation.
    if (!threads.length && status !== 'loading') {
      threads.push(...recentSearches.map((item): HistoryItem => ({
        key: `search:${item.query}`,
        kind: '검색',
        label: item.query,
        at: item.at,
        onClick: () => onAsk(item.query),
      })));
    }
    const reviews = reviewSessions.map((session): HistoryItem => ({
      key: `review:${session.session_id}`,
      kind: '리뷰',
      label: session.title || `논문 ${session.num_papers}편`,
      at: session.created_at,
      status: REVIEW_STATUS_LABEL[session.status] ?? session.status,
      statusKey: reviewStatusKey(session.status),
      to: `/mypage?review=${encodeURIComponent(session.session_id)}`,
    }));
    const items = [...threads, ...reviews].sort((left, right) => time(right) - time(left));
    let shown = items.slice(0, RECENT_LIMIT);
    // The open conversation is always listed, however old. Samples are not the reader's own.
    if (activeConversationId && sampleLinks === undefined && !shown.some(item => item.key === activeKey)) {
      const active = items.find(item => item.key === activeKey) ?? (activeConversationTitle ? {
        key: activeKey, kind: '대화' as const, label: activeConversationTitle, at: '',
        to: `/c/${encodeURIComponent(activeConversationId)}`,
      } : undefined);
      if (active) shown = [active, ...shown.slice(0, RECENT_LIMIT - 1)];
    }
    return {
      recent: shown,
      running: items.filter(item => item.statusKey === 'processing' && !shown.includes(item)).length,
    };
  }, [activeConversationId, activeConversationTitle, conversations, onAsk, recentSearches, reviewSessions, sampleLinks, status]);

  const leave = () => setDrawerOpen(false);
  const courseList = Array.isArray(courses) ? courses : [];

  return (
    <>
      <button type="button" className="ws-fold" aria-label={folded ? '사이드바 열기' : '사이드바 접기'}
        aria-expanded={!folded} aria-controls="home-sidebar" onClick={toggleFold}>
        <Icon name="panel" />
      </button>
      <button
        type="button"
        className="home-menu-btn"
        ref={menuButtonRef}
        aria-label="메뉴 열기"
        aria-expanded={drawerOpen}
        aria-controls="home-sidebar"
        onClick={() => (drawerOpen ? closeDrawer() : setDrawerOpen(true))}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
          <path d="M2.5 4h11M2.5 8h11M2.5 12h7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      <div className="home-scrim" hidden={!drawerOpen} onClick={closeDrawer} />

      <nav ref={sidebarRef} className={`home-sidebar${drawerOpen ? ' is-open' : ''}`} id="home-sidebar" aria-label="주요 메뉴">
        <div className="ws-brand">
          <Link to="/" onClick={leave} aria-label="집현전 홈">
            <img src="/Jiphyeonjeon_llama.webp" alt="" width={36} height={36} />
            Jiphyeonjeon
          </Link>
          <button type="button" ref={closeButtonRef} aria-label="메뉴 닫기" onClick={closeDrawer}>×</button>
        </div>
        <button type="button" className="home-btn home-btn-outline" onClick={() => { leave(); onNew(); }}>
          <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14">
            <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          새 질문
        </button>

        <div className="ws-links">
          <Link to="/mypage?library=lab" state={scope} aria-current={library === 'lab' ? 'page' : undefined} onClick={leave}>
            <Icon name="lab" />AI 연구실
          </Link>
          {isAuthenticated && <>
            <Link to="/mypage?library=history" state={scope}
              aria-current={library && library !== 'saved' && library !== 'lab' ? 'page' : undefined} onClick={leave}>
              <Icon name="library" />내 연구
              {running > 0 && <span className="home-row-status is-processing">리뷰 {running}건 진행 중</span>}
            </Link>
            <Link to="/mypage?library=saved" state={scope} aria-current={library === 'saved' ? 'page' : undefined} onClick={leave}>
              <Icon name="bookmark" />저장한 논문
            </Link>
            <div className="ws-link-pair">
              <Link to="/curriculum" aria-current={pathname.startsWith('/curriculum') ? 'page' : undefined} onClick={leave}>
                <Icon name="course" />커리큘럼
              </Link>
              <button type="button" aria-label="내 강좌" aria-expanded={coursesOpen} aria-controls="home-courses"
                onClick={() => {
                  setCoursesOpen(!coursesOpen);
                  if (fetchedCourses === 'error') setCourses(undefined); // opening again retries
                }}><Icon name="chevron" /></button>
            </div>
            <div id="home-courses" hidden={!coursesOpen}>
              {courseList.length > 0 ? (
                <ul className="home-list">
                  {courseList.slice(0, COURSE_LIMIT).map(course => (
                    <Row key={course.id} label={course.name} meta={`커리큘럼 · ${course.total_papers}편`}
                      to={`/curriculum?course=${encodeURIComponent(course.id)}`} onClick={leave} arrow={false} />
                  ))}
                  {courseList.length > COURSE_LIMIT && (
                    <Row label={`내 강좌 ${courseList.length}개 모두 보기`} to="/curriculum" onClick={leave} arrow={false} />
                  )}
                </ul>
              ) : (
                <p className="home-empty" role="status">{courses === 'error' ? '강좌를 불러오지 못했어요. 닫았다가 다시 열어 주세요.'
                  : courses ? '아직 만든 강좌가 없어요.' : '강좌를 불러오는 중…'}</p>
              )}
            </div>
          </>}
        </div>

        {/* Only this part scrolls. On a short screen the whole menu scrolls instead (Workspace.css). */}
        <div className="home-sidebar-scroll">
          {sampleLinks}
          {isAuthenticated && (
            <section aria-labelledby="home-recent">
              <div className="ws-recent-head">
                <h2 id="home-recent" className="home-label">최근 기록</h2>
                <Link to="/mypage?library=history" aria-label="연구 기록 전체 보기" onClick={leave}>전체 보기</Link>
              </div>
              {status === 'error' && (
                <p className="home-empty" role="status">일부 기록을 불러오지 못했어요.{' '}
                  <button type="button" onClick={retryHistory}>다시 시도</button>
                </p>
              )}
              {recent.length === 0 && status !== 'error' && (
                <p className="home-empty">{status === 'loading' ? '기록을 불러오는 중…'
                  : <>아직 기록이 없어요. 첫 질문이 여기에 쌓입니다. <kbd>/</kbd> 키로 입력창에 바로 갈 수 있어요.</>}</p>
              )}
              <ul className="home-list">
                {recent.map(item => (
                  <Row
                    key={item.key}
                    lead={<Icon name={KIND_ICON[item.kind]} />}
                    label={item.label}
                    meta={[item.kind, relativeLabel(item.at, now)].filter(Boolean).join(' · ')}
                    status={item.status && <span className={`home-row-status is-${item.statusKey}`}>딥리뷰 · {item.status}</span>}
                    to={item.to}
                    onClick={() => { leave(); item.onClick?.(); }}
                    arrow={false}
                    current={item.key === `conversation:${activeConversationId}`}
                  />
                ))}
              </ul>
            </section>
          )}
          <img src="/research-landscape.svg" alt="" className="ws-landscape" />
        </div>

        <div className="ws-more-links">
          <Link to="/blog" onClick={leave}><Icon name="book" />블로그</Link>
          <Link to="/ko/introduce/" onClick={leave}><Icon name="info" />서비스 소개</Link>
        </div>

        {isAuthenticated ? (
          <div className="home-account" onKeyDown={event => {
            if (event.key !== 'Escape' || !accountOpen) return;
            event.stopPropagation(); // the drawer stays open
            setAccountOpen(false);
            accountButtonRef.current?.focus();
          }}>
            <button type="button" ref={accountButtonRef} className="home-account-card" aria-expanded={accountOpen}
              aria-controls="home-account-actions" onClick={() => setAccountOpen(!accountOpen)}>
              <span className="home-account-avatar" aria-hidden="true">{userInitials(username)}</span>
              <span className="home-account-text">
                <span className="home-account-name">{username}</span>
                <span className="home-account-role">{userRole === 'admin' ? '관리자' : '연구자'}</span>
              </span>
              <span className="home-sr-only">계정 메뉴</span>
              <Icon name="more" />
            </button>
            <div id="home-account-actions" className="home-account-actions" hidden={!accountOpen}>
              {userRole === 'admin' && <Link to="/admin" onClick={leave}><Icon name="user" />관리자 페이지</Link>}
              <button type="button" onClick={() => setConnecting(true)}><Icon name="key" />에이전트 연결 (Agent Key)</button>
              <button type="button" onClick={toggleTheme}><Icon name="theme" />{theme === 'dark' ? '라이트' : '다크'} 모드로 전환</button>
              <button type="button" onClick={logout}><Icon name="logout" />로그아웃</button>
            </div>
          </div>
        ) : (
          <div className="home-signin">
            <p>로그인하면 대화가 저장돼요</p>
            <div className="ws-signin-actions">
              <button type="button" className="home-btn" onClick={() => { leave(); setShowLoginModal(true); }}>로그인</button>
              <ThemeToggle />
            </div>
          </div>
        )}
      </nav>
      {connecting && <AgentConnectDialog onClose={() => setConnecting(false)} />}
    </>
  );
}

export default HomeSidebar;
