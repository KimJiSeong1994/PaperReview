import { lazy, Suspense, useEffect, type ComponentProps, type ComponentType } from 'react';
import { Link, Routes, Route, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import './App.css';
import { GraphResearchProvider } from './components/GraphResearch';
import LoginModal from './components/LoginPage';
import MascotFace from './components/home/MascotFace';
import AnalyticsConsentBanner from './components/AnalyticsConsentBanner';
import SEOHead from './components/SEOHead';
import SiteFooter from './components/SiteFooter';
import ThemeToggle from './components/ThemeToggle';
import NotFoundPage from './components/StatusPage';
import { useAuth } from './contexts/AuthContext';
import { INTRODUCE_KO_URL, INTRODUCE_META, INTRODUCE_URL, OG_DEFAULT_IMAGE, introduceGraph } from './seo/structuredData';
import { preloadBlogPage } from './utils/blogPageLoader';

const ResearchLibrary = lazy(() => import('./components/home/ResearchLibrary'));
const MyPage = lazy(() => import('./components/MyPage'));
const MemoryPage = lazy(() => import('./components/MemoryPage'));
const CurriculumPage = lazy(() => import('./components/CurriculumPage'));
const TrendsPage = lazy(() => import('./components/TrendsPage'));
const AdminPage = lazy(() => import('./components/AdminPage'));
const SharedView = lazy(() => import('./components/SharedView'));
const SharedCurriculumView = lazy(() => import('./components/SharedCurriculumView'));
const LazyBlogPage = lazy(preloadBlogPage);
const BlogTagsPage = lazy(() => import('./components/BlogTagsPage'));
const SearchPage = lazy(() => import('./components/SearchPage'));
const PaperViewerRoute = lazy(() => import('./components/PaperViewerRoute'));
const SeriesPage = lazy(() => import('./components/SeriesPage'));
const IntroducePage = lazy(() => import('./components/IntroducePage'));
const ConversationPage = lazy(() => import('./components/conversation/ConversationPage'));
const SampleConversationPage = lazy(() => import('./components/conversation/SampleConversationPage'));
// A viewport tall, so the shared footer waits below the fold instead of being
// pushed down when the page replaces this line.
const BLOG_FALLBACK = <div className="app-loading" style={{ minHeight: '100vh' }}>불러오는 중...</div>;

const HOME_TITLE = 'AI 논문 검색·리뷰 도구 | 집현전';
const HOME_DESCRIPTION = '집현전은 여러 학술 소스의 AI 논문 검색, 다중 논문 비교·딥리뷰, 원문 근거 검증, 인용 그래프와 다음 읽기를 한곳에서 잇는 연구 도구입니다.';
// One copy of the introduce pages' title and description, shared with the AboutPage JSON-LD.
const { title: INTRODUCE_TITLE, description: INTRODUCE_DESCRIPTION } = INTRODUCE_META.en;
const { title: INTRODUCE_KO_TITLE, description: INTRODUCE_KO_DESCRIPTION } = INTRODUCE_META.ko;
const SITE_URL = 'https://jiphyeonjeon.kr';
const INTRODUCE_JSON_LD = introduceGraph();
const INTRODUCE_KO_JSON_LD = introduceGraph('ko');
const INTRODUCE_ALTERNATES = { en: INTRODUCE_URL, ko: INTRODUCE_KO_URL, 'x-default': INTRODUCE_URL };
const INDEX_ROBOTS = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

type BlogComponent = ComponentType<ComponentProps<typeof LazyBlogPage>>;

function BlogPostRoute({ isAdmin, Page }: { isAdmin: boolean; Page: BlogComponent }) {
  const { slug } = useParams<{ slug: string }>();
  return <Page isAdmin={isAdmin} slug={slug} />;
}

function ConversationRoute() {
  const { id = '' } = useParams<{ id: string }>();
  // One mount per conversation, so its state never leaks into the next one.
  return <ConversationPage key={id} id={id} />;
}

function SampleRoute() {
  const { slug = '' } = useParams<{ slug: string }>();
  return <SampleConversationPage key={slug} slug={slug} />;
}

/** Signed-in screens are not search results; the head carries only their tab title. */
function PrivateHead({ title }: { title: string }) {
  return <SEOHead title={`${title} | 집현전`} description={HOME_DESCRIPTION} locale="ko_KR" robots="noindex,follow" />;
}

/** Stay at the requested URL without mounting another account's private content. */
function SignInRequired() {
  const { setShowLoginModal } = useAuth();
  useEffect(() => {
    setShowLoginModal(true);
    return () => setShowLoginModal(false);
  }, [setShowLoginModal]);
  return (
    <main id="main" className="auth-required">
      <PrivateHead title="로그인이 필요해요" />
      <MascotFace size={48} />
      <h1>로그인하면 이어서 볼 수 있어요</h1>
      <p>이 연구를 저장한 계정으로 로그인해 주세요.</p>
      <button className="login-submit-btn" type="button" onClick={() => setShowLoginModal(true)}>로그인</button>
      <Link to="/">홈으로 돌아가기</Link>
    </main>
  );
}

function BlogSeriesRoute() {
  const { seriesId } = useParams<{ seriesId: string }>();
  return <SeriesPage seriesId={seriesId ?? ''} />;
}

function BlogCategoryRoute({ isAdmin, Page }: { isAdmin: boolean; Page: BlogComponent }) {
  const { category } = useParams<{ category: string }>();
  if (category !== 'paper-review' && category !== 'engineering') {
    return <Navigate to="/blog" replace />;
  }
  return <Page isAdmin={isAdmin} initialCategory={category} />;
}

function App({ initialBlogPage: BlogPage = LazyBlogPage }: { initialBlogPage?: BlogComponent } = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, userRole, showLoginModal, setShowLoginModal, login, logout,
    verificationError, retryVerification, sessionExpired } = useAuth();
  const library = location.pathname.replace(/\/$/, '') === '/mypage' ? new URLSearchParams(location.search).get('library') : null;
  const isLibrary = library !== null;
  const isKoreanIntroduce = location.pathname === '/ko/introduce' || location.pathname === '/ko/introduce/';
  const isIntroduceRoute = isKoreanIntroduce || location.pathname === '/introduce' || location.pathname === '/introduce/';
  // The site is Korean-first everywhere except the separately-indexed English
  // /introduce/ page, which keeps its own locale — SEOHead sets
  // documentElement.lang to match, so English chrome there is correct rather
  // than untagged English inside lang="ko".
  //
  // Everywhere else, including "/" and /blog, the chrome is Korean. These
  // labels used to key off isKoreanIntroduce, a path check that is false on
  // "/", so the homepage of a Korean product greeted Korean readers with
  // About / Blog / My Page / Logout.
  const englishChrome = isIntroduceRoute && !isKoreanIntroduce;

  const handleMyPageClick = () => {
    if (isAuthenticated) {
      navigate('/mypage?library=history');
    } else {
      setShowLoginModal(true);
    }
  };

  // Shared by the root route and /introduce. The other routes ship their own
  // headers (BlogPage, AdminPage, ...), so this stays a plain element rather
  // than a component — no remount of header children on App re-render.
  const header = (
    <header className="app-header">
      <div className="header-nav">
        <a
          className="logo"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate('/');
          }}
          style={{ cursor: 'pointer', textDecoration: 'none' }}
        >
          <picture>
            <source srcSet="/Jiphyeonjeon_llama.webp" type="image/webp" />
            <img
              src="/Jiphyeonjeon_llama.png"
              alt="Jiphyeonjeon"
              className="logo-icon"
              width={128}
              height={128}
              loading="eager"
              fetchPriority="high"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
          </picture>
          <span className="brand-name">Jiphyeonjeon</span>
        </a>
        <div className="header-right">
        <nav className="header-actions" aria-label={englishChrome ? 'Main navigation' : '주요 메뉴'}>
          {isAuthenticated && userRole === 'admin' && (
            <button className="nav-btn" onClick={() => navigate('/admin')}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" style={{ marginRight: '6px', verticalAlign: 'middle' }}>
                <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path>
                <circle cx="12" cy="12" r="3"></circle>
              </svg>
              Admin
            </button>
          )}
          <Link className="nav-btn" aria-current={isIntroduceRoute ? 'page' : undefined} to={englishChrome ? '/introduce/' : '/ko/introduce/'}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" style={{ marginRight: '6px', verticalAlign: 'middle' }}>
              <circle cx="12" cy="12" r="10"></circle>
              <line x1="12" y1="16" x2="12" y2="12"></line>
              <line x1="12" y1="8" x2="12.01" y2="8"></line>
            </svg>
            {englishChrome ? 'About' : '소개'}
          </Link>
          <Link className="nav-btn" to="/blog">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" style={{ marginRight: '6px', verticalAlign: 'middle' }}>
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
              <polyline points="14 2 14 8 20 8"></polyline>
              <line x1="16" y1="13" x2="8" y2="13"></line>
              <line x1="16" y1="17" x2="8" y2="17"></line>
              <polyline points="10 9 9 9 8 9"></polyline>
            </svg>
            {englishChrome ? 'Blog' : '블로그'}
          </Link>
          <button className="nav-btn" onClick={handleMyPageClick}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" style={{ marginRight: '6px', verticalAlign: 'middle' }}>
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
              <circle cx="12" cy="7" r="4"></circle>
            </svg>
            {/* Guests get the login dialog from this button, so it says so. */}
            {isAuthenticated
              ? (englishChrome ? 'My research' : '내 연구')
              : (englishChrome ? 'Log in' : '로그인')}
          </button>
          {isAuthenticated && (
            <button className="nav-btn" onClick={logout}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" style={{ marginRight: '6px', verticalAlign: 'middle' }}>
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
                <polyline points="16 17 21 12 16 7"></polyline>
                <line x1="21" y1="12" x2="9" y2="12"></line>
              </svg>
              {englishChrome ? 'Logout' : '로그아웃'}
            </button>
          )}
        </nav>
        <div className="header-utilities" role="group" aria-label={englishChrome ? 'Display settings' : '화면 설정'}>
          {isIntroduceRoute && (
            <nav
              className="language-tabs"
              aria-label={englishChrome ? 'Introduction language' : '소개 페이지 언어'}
            >
              <Link
                className={`language-tab${isKoreanIntroduce ? ' language-tab-active' : ''}`}
                to="/ko/introduce/"
                lang="ko"
                hrefLang="ko"
                aria-current={isKoreanIntroduce ? 'page' : undefined}
              >
                한국어
              </Link>
              <Link
                className={`language-tab${isKoreanIntroduce ? '' : ' language-tab-active'}`}
                to="/introduce/"
                lang="en"
                hrefLang="en"
                aria-current={isKoreanIntroduce ? undefined : 'page'}
              >
                English
              </Link>
            </nav>
          )}
          <ThemeToggle english={englishChrome} />
        </div>
        </div>
      </div>
    </header>
  );

  return (
    <div className={isIntroduceRoute ? 'app app-introduce' : 'app'}>
      {/* First focusable thing on the page. Without it a keyboard or screen
          reader user walks the consent banner, the logo and every nav button
          before reaching the search field — the one control the page exists
          for. Visually hidden until focused. */}
      <a href="#main" className="skip-link">
        {englishChrome ? 'Skip to main content' : '본문 바로가기'}
      </a>
      {!isIntroduceRoute && <AnalyticsConsentBanner />}
      {verificationError && (
        <div role="status" className="auth-verification-notice">
          로그인 상태를 확인하지 못했어요.
          <button type="button" onClick={retryVerification}>다시 확인</button>
        </div>
      )}
      {/* Global login modal overlay */}
      {showLoginModal && !isAuthenticated && (
        <LoginModal
          expired={sessionExpired}
          onLoginSuccess={login}
          onClose={() => setShowLoginModal(false)}
        />
      )}

      <Routes>
        <Route
          path="/share/:token"
          element={
            <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
              <SharedView />
            </Suspense>
          }
        />
        <Route
          path="/share/curriculum/:token"
          element={
            <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
              <SharedCurriculumView />
            </Suspense>
          }
        />
        <Route
          path="/mypage"
          element={
            isAuthenticated ? (
              <>
                {isLibrary && <PrivateHead title={library === 'lab' ? 'AI 연구실' : '내 연구'} />}
                <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
                  {isLibrary ? <ResearchLibrary /> : <MyPage />}
                </Suspense>
              </>
            ) : (
              <SignInRequired />
            )
          }
        />
        <Route
          path="/mypage/memory"
          element={
            isAuthenticated ? (
              <>
                <PrivateHead title="내 기억" />
                <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
                  <MemoryPage />
                </Suspense>
              </>
            ) : (
              <SignInRequired />
            )
          }
        />
        <Route
          path="/curriculum"
          element={
            isAuthenticated ? (
              <>
                <PrivateHead title="커리큘럼" />
                <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
                  <CurriculumPage />
                </Suspense>
              </>
            ) : (
              <SignInRequired />
            )
          }
        />
        {/* Public. Not indexed: a list of other people's titles, replaced every day. */}
        <Route
          path="/trends"
          element={
            <>
              <SEOHead title="연구 동향 | 집현전" description="arXiv에 새로 올라온 AI 논문을 분야별로 훑고 질문이나 저장으로 이어 가세요."
                locale="ko_KR" robots="noindex,follow" />
              <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
                {/* The page stays through a sign-out, so one account's sidebar must not wait for the next. */}
                <TrendsPage key={String(isAuthenticated)} />
              </Suspense>
            </>
          }
        />
        <Route
          path="/paper-viewer"
          element={
            <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
              <PaperViewerRoute />
            </Suspense>
          }
        />
        <Route
          path="/admin"
          element={
            isAuthenticated && userRole === 'admin' ? (
              <>
                <PrivateHead title="관리자" />
                <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
                  <AdminPage />
                </Suspense>
              </>
            ) : (
              isAuthenticated ? <Navigate to="/" replace /> : <SignInRequired />
            )
          }
        />
        <Route
          path="/blog"
          element={
            <Suspense fallback={BLOG_FALLBACK}>
              <BlogPage isAdmin={userRole === 'admin'} />
            </Suspense>
          }
        />
        <Route
          path="/blog/category/:category"
          element={
            <Suspense fallback={BLOG_FALLBACK}>
              <BlogCategoryRoute isAdmin={userRole === 'admin'} Page={BlogPage} />
            </Suspense>
          }
        />
        <Route
          path="/blog/series/:seriesId"
          element={
            <Suspense fallback={BLOG_FALLBACK}>
              <BlogSeriesRoute />
            </Suspense>
          }
        />
        {/* Before /blog/:slug so "tags" is not swallowed as a post slug. */}
        <Route
          path="/blog/tags"
          element={
            <Suspense fallback={BLOG_FALLBACK}>
              <BlogTagsPage />
            </Suspense>
          }
        />
        <Route
          path="/blog/:slug"
          element={
            <Suspense fallback={BLOG_FALLBACK}>
              <BlogPostRoute isAdmin={userRole === 'admin'} Page={BlogPage} />
            </Suspense>
          }
        />
        <Route
          path="/c/:id"
          element={
            isAuthenticated ? (
              <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
                <GraphResearchProvider active={isAuthenticated && !verificationError}>
                  <ConversationRoute />
                </GraphResearchProvider>
              </Suspense>
            ) : (
              <SignInRequired />
            )
          }
        />
        {/* Read-only sample conversations: public, for guests to see an answer before signing in. */}
        <Route
          path="/samples/:slug"
          element={
            <>
              <SEOHead
                title="상담 예시 | 집현전"
                description="집현전에 논문 질문을 하면 어떻게 답하는지 보여 주는 상담 예시입니다."
                canonical={`${SITE_URL}${location.pathname}`}
                locale="ko_KR"
                robots="noindex,follow"
              />
              <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
                <SampleRoute />
              </Suspense>
            </>
          }
        />
        <Route
          path="/introduce"
          element={
            <>
              <SEOHead
                title={INTRODUCE_TITLE}
                description={INTRODUCE_DESCRIPTION}
                canonical={INTRODUCE_URL}
                locale="en_US"
                image={OG_DEFAULT_IMAGE}
                robots={INDEX_ROBOTS}
                jsonLd={INTRODUCE_JSON_LD}
                alternates={INTRODUCE_ALTERNATES}
              />
              {header}
              <AnalyticsConsentBanner locale={englishChrome ? 'en' : 'ko'} />
              <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
                <IntroducePage locale="en" />
              </Suspense>
            </>
          }
        />
        <Route
          path="/ko/introduce"
          element={
            <>
              <SEOHead
                title={INTRODUCE_KO_TITLE}
                description={INTRODUCE_KO_DESCRIPTION}
                canonical={INTRODUCE_KO_URL}
                locale="ko_KR"
                image={OG_DEFAULT_IMAGE}
                robots={INDEX_ROBOTS}
                jsonLd={INTRODUCE_KO_JSON_LD}
                alternates={INTRODUCE_ALTERNATES}
              />
              {header}
              <AnalyticsConsentBanner locale={englishChrome ? 'en' : 'ko'} />
              <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
                <IntroducePage locale="ko" />
              </Suspense>
            </>
          }
        />
        <Route
          path="/"
          element={
            <>
              {/* No jsonLd here: web-ui/index.html already ships the identical
                  home @graph statically, and SEOHead does not remove it. Passing
                  it again emitted a second, byte-identical graph after hydration
                  — the same @id nodes twice. The static copy is the one to keep;
                  it is the only one non-JS crawlers ever see. */}
              <SEOHead
                title={HOME_TITLE}
                description={HOME_DESCRIPTION}
                canonical={`${SITE_URL}/`}
                locale="ko_KR"
                robots={INDEX_ROBOTS}
              />
              <Suspense fallback={<div className="app-loading">불러오는 중...</div>}>
                <GraphResearchProvider active={isAuthenticated && !verificationError}>
                  <SearchPage header={header} />
                </GraphResearchProvider>
              </Suspense>
            </>
          }
        />
        {/* nginx serves this file name too, and it used to show the home. */}
        <Route path="/index.html" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      {/* The home/search workspace, conversations, the library and curricula are app surfaces; the site footer lives on the introduce, blog and other reading pages. */}
      {!['/', '/admin', '/mypage', '/mypage/memory', '/curriculum', '/trends'].includes(location.pathname.replace(/(.)\/$/, '$1')) && !location.pathname.startsWith('/c/') && !location.pathname.startsWith('/samples/') && (
        <SiteFooter locale={englishChrome ? 'en' : 'ko'} />
      )}
    </div>
  );
}

export default App;
