import { Suspense, useEffect } from 'react';
import type { ReactElement } from 'react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../App';
import BlogPage from '../components/BlogPage';
import SharedView from '../components/SharedView';
import SharedCurriculumView from '../components/SharedCurriculumView';
import { AuthProvider } from '../contexts/AuthContext';
import { fetchBlogPost, fetchBlogPosts, getSharedBookmark, getSharedCurriculum } from '../api/client';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    fetchBlogPosts: vi.fn().mockResolvedValue({ data: { posts: [], page: 1, pages: 1 } }),
    fetchBlogPost: vi.fn(),
    getSharedBookmark: vi.fn(),
    getSharedCurriculum: vi.fn(),
    verifyToken: vi.fn().mockResolvedValue({ role: 'user' }),
  };
});

const blogPost = {
  id: 'post-1',
  slug: 'direct-slug',
  title: 'Direct Slug Post',
  excerpt: 'Direct slug excerpt',
  content: 'Loaded from the direct slug route.',
  author: 'Jiphyeonjeon Team',
  tags: ['SEO'],
  reading_time_min: 3,
  created_at: '2026-06-14T00:00:00.000Z',
  updated_at: '2026-06-14T00:00:00.000Z',
};

const blogPostResponse = { data: blogPost } as unknown as Awaited<ReturnType<typeof fetchBlogPost>>;

function installStorageShim(): void {
  const store: Record<string, string> = {};
  const shim: Storage = {
    getItem: (key) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null),
    setItem: (key, value) => { store[key] = String(value); },
    removeItem: (key) => { delete store[key]; },
    clear: () => { for (const key of Object.keys(store)) delete store[key]; },
    key: (index) => Object.keys(store)[index] ?? null,
    get length() { return Object.keys(store).length; },
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: shim });
  Object.defineProperty(window, 'localStorage', { configurable: true, writable: true, value: shim });
}

function renderWithAuth(path: string, ui: ReactElement) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>{ui}</AuthProvider>
    </MemoryRouter>,
  );
}

describe('SEO-sensitive routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.scrollTo = vi.fn();
    installStorageShim();
    localStorage.clear();
    document.head.innerHTML = '';
    document.title = '';
    document.documentElement.setAttribute('data-theme', 'dark');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the preloaded article mounted when switching reading views', async () => {
    let mounts = 0;
    function PreloadedBlog({ slug }: { isAdmin: boolean; slug?: string }) {
      const location = useLocation();
      useEffect(() => { mounts += 1; }, []);
      return <>
        <p>{slug}{location.search}</p>
        <Link to={`/blog/${slug}?view=deep`}>Read details</Link>
      </>;
    }
    renderWithAuth('/blog/direct-slug', <App initialBlogPage={PreloadedBlog} />);
    expect(await screen.findByText('direct-slug')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Read details' }));
    expect(await screen.findByText('direct-slug?view=deep')).toBeInTheDocument();
    expect(mounts).toBe(1);
  });

  // Only the routes that use App's shared header. /blog and /admin ship their
  // own headers and have no About link at all — from /blog the single route to
  // the intro is the footer, which SiteFooter.test.tsx covers.
  it.each([
    ['/', '/ko/introduce/', '소개'],
    ['/ko/introduce/', '/ko/introduce/', '소개'],
    ['/introduce/', '/introduce/', 'About'],
  ])(
    'on %s the header About link points at %s labelled %s',
    async (entry, href, label) => {
      renderWithAuth(entry, <App />);

      // The Korean intro used to be unreachable from anywhere but itself: the
      // href keyed off a path check that is false on "/" and on /blog, so the
      // only Korean landing page on the site sat behind an English one. The
      // label and the destination now move together, so an English label can
      // never point at a Korean page or the reverse.
      const link = await screen.findByRole('link', { name: label });
      expect(link).toHaveAttribute('href', href);
    },
  );

  it('labels the theme toggle in the language of the route', async () => {
    // ThemeToggle also serves the blog headers, so the English label is an
    // opt-in prop rather than a default — every route but /introduce/ is Korean.
    renderWithAuth('/', <App />);
    expect(await screen.findByRole('button', { name: '라이트 모드로 전환' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Switch to/ })).toBeNull();
  });

  it('gives the page landmarks and a way past the header', async () => {
    renderWithAuth('/', <App />);
    await screen.findByRole('heading', { level: 1 });

    // Exactly one <main>. IntroducePage renders its own, but never on "/".
    expect(document.querySelectorAll('main')).toHaveLength(1);
    expect(document.querySelector('main')?.id).toBe('main');
    expect(document.querySelector('header.ws-home-top')).toBeTruthy();
    expect(screen.getByRole('banner')).toBeTruthy();
    expect(screen.getByRole('main')).toBeTruthy();

    // The skip link must be the first focusable element on the page — ahead of
    // the consent banner, which used to hold that position — and it must point
    // at the <main> that now exists.
    const focusable = document.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    expect(focusable[0].getAttribute('href')).toBe('#main');
    expect(focusable[0].textContent).toBe('본문 바로가기');
  });

  it('keeps the existing search experience on the root route', async () => {
    renderWithAuth('/', <App />);

    expect(await screen.findByRole('heading', {
      level: 1,
      name: /오늘은 어떤 논문부터 볼까요/,
    })).toBeInTheDocument();
    // The guest home introduces itself next to the mascot, as body text rather than a heading.
    expect(screen.getByText('질문을 적거나, 공개 예시에서 답변과 근거를 먼저 살펴보세요.')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toBeInTheDocument();
    // Guest sign-in and theme controls are part of the workspace navigation.
    expect(within(screen.getByRole('navigation', { name: '내 기록' })).getByRole('button', { name: '로그인' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '마이페이지' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', {
      name: /집현전이 여러 소스에서 찾아 근거까지 읽어 드려요\./,
    })).not.toBeInTheDocument();

    await waitFor(() => {
      expect(document.title).toBe('AI 논문 검색·리뷰 도구 | 집현전');
    });
    expect(document.head.querySelector('meta[name="description"]')).toHaveAttribute(
      'content',
      expect.stringContaining('원문 근거'),
    );
    expect(document.head.querySelector('meta[property="og:locale"]')).toHaveAttribute(
      'content',
      'ko_KR',
    );
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
      'content',
      'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
    );

    const themeToggle = screen.getByRole('button', { name: '라이트 모드로 전환' });
    const navigation = screen.getByRole('navigation', { name: '내 기록' });
    expect(within(screen.getByRole('banner')).getByRole('link', { name: '소개' })).toHaveAttribute('href', '/ko/introduce/');
    expect(within(navigation).getByRole('link', { name: '블로그' })).toHaveAttribute('href', '/blog');
    expect(within(navigation).getByRole('button', { name: '라이트 모드로 전환' })).toBe(themeToggle);
    fireEvent.click(themeToggle);
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(localStorage.getItem('theme')).toBe('light');
    expect(themeToggle).toHaveAccessibleName('다크 모드로 전환');
  });

  it('routes /blog/:slug directly to BlogPage and fetches the slug detail', async () => {
    vi.mocked(fetchBlogPost).mockResolvedValue(blogPostResponse);

    renderWithAuth('/blog/direct-slug', <App />);

    await waitFor(() => {
      expect(fetchBlogPost).toHaveBeenCalledWith('direct-slug', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });
    expect(await screen.findByRole('heading', { name: 'Direct Slug Post' })).toBeInTheDocument();
    expect(screen.getByText('Loaded from the direct slug route.')).toBeInTheDocument();
  });

  it('keeps indented display math from swallowing later blog content', async () => {
    vi.mocked(fetchBlogPost).mockResolvedValue({
      data: {
        ...blogPost,
        content: String.raw`- formula:
  \[
  \mathcal{U}(s)=x
  \]
  explanation

- $\mathcal{P}:2^V\to V$

![scheduler figure](/api/blog/figures/scheduler.png)

Content after the formula.`,
      },
    } as unknown as Awaited<ReturnType<typeof fetchBlogPost>>);

    const { container } = renderWithAuth(
      '/blog/direct-slug',
      <Routes>
        <Route path="/blog/:slug" element={<BlogPage isAdmin={false} slug="direct-slug" />} />
      </Routes>,
    );

    expect(await screen.findByText('Content after the formula.')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'scheduler figure' })).toBeInTheDocument();
    expect(container.querySelector('.katex-error')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);
  });

  it('hides urban spatial sociology from the blog series index only', async () => {
    vi.mocked(fetchBlogPosts).mockResolvedValue({
      data: {
        posts: [{ ...blogPost, category: 'paper-review', published: true }],
        page: 1,
        pages: 1,
      },
    } as unknown as Awaited<ReturnType<typeof fetchBlogPosts>>);

    renderWithAuth(
      '/blog',
      <Routes>
        <Route path="/blog" element={<BlogPage isAdmin={false} />} />
      </Routes>,
    );

    const index = await screen.findByRole('region', { name: '아티클 시리즈' });
    // Titles can overlap. Match an entire heading and check its own destination.
    for (const [title, id] of [['GNN 논문 리뷰 시리즈', 'gnn'], ['GraphRAG 논문 리뷰 시리즈', 'graphrag']]) {
      const heading = within(index).getByRole('heading', { name: title });
      expect(heading.closest('a')).toHaveAttribute('href', `/blog/series/${id}`);
    }
    expect(within(index).queryByRole('link', {
      name: /도시공간 사회학 논문 리뷰 시리즈/,
    })).not.toBeInTheDocument();
  });

  it('serves the public introduction route with English-first metadata', async () => {
    renderWithAuth('/introduce', <App />);

    expect(await screen.findByRole('heading', {
      name: /Find the papers.*Read the evidence/i,
    })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'About' })).toHaveAttribute('href', '/introduce/');
    expect(screen.getByText('What kind of AI paper search tool is Jiphyeonjeon?')).toBeInTheDocument();
    const languageTabs = screen.getByRole('navigation', { name: 'Introduction language' });
    expect(within(languageTabs).getByRole('link', { name: '한국어' })).toHaveAttribute('href', '/ko/introduce/');
    expect(within(languageTabs).getByRole('link', { name: '한국어' })).not.toHaveAttribute('aria-current');
    expect(within(languageTabs).getByRole('link', { name: 'English' })).toHaveAttribute('aria-current', 'page');

    await waitFor(() => {
      expect(document.title).toBe('AI Paper Search & Review | About Jiphyeonjeon');
    });
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
      'href',
      'https://jiphyeonjeon.kr/introduce/',
    );
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
      'content',
      'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
    );
    expect(document.head.querySelector('meta[property="og:image"]')).toHaveAttribute(
      'content',
      'https://jiphyeonjeon.kr/og-default.jpg',
    );
    expect(document.head.querySelector('meta[property="og:locale"]')).toHaveAttribute(
      'content',
      'en_US',
    );
    expect(document.documentElement).toHaveAttribute('lang', 'en');
    expect(document.head.querySelector('link[rel="alternate"][hreflang="ko"]')).toHaveAttribute(
      'href',
      'https://jiphyeonjeon.kr/ko/introduce/',
    );
    expect(document.head.querySelectorAll('link[rel="alternate"]')).toHaveLength(3);
    const graph = JSON.parse(document.querySelector('script#seo-json-ld')?.textContent || '{}');
    expect(graph['@graph'].some((node: Record<string, unknown>) => node['@type'] === 'AboutPage')).toBe(true);
    expect(graph['@graph'].some((node: Record<string, unknown>) => node['@type'] === 'FAQPage')).toBe(true);
    expect(document.querySelectorAll('main')).toHaveLength(1);
    expect(document.getElementById('claude')).not.toBeNull();
    expect(screen.getByText('How are claims in an AI paper review verified?')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'View sample in Korean' })[0]).toHaveAttribute('href', '/samples/graphrag-vs-rag');
  });

  it('serves a separately indexable Korean introduction route', async () => {
    renderWithAuth('/ko/introduce', <App />);

    expect(await screen.findByRole('heading', {
      name: /논문을 찾은 뒤.*근거까지 읽습니다/,
    })).toBeInTheDocument();
    expect(screen.getByText('집현전은 어떤 AI 논문 검색 도구인가요?')).toBeInTheDocument();
    const languageTabs = screen.getByRole('navigation', { name: '소개 페이지 언어' });
    expect(within(languageTabs).getByRole('link', { name: '한국어' })).toHaveAttribute('aria-current', 'page');
    expect(within(languageTabs).getByRole('link', { name: 'English' })).toHaveAttribute('href', '/introduce/');
    expect(within(languageTabs).getByRole('link', { name: 'English' })).not.toHaveAttribute('aria-current');

    await waitFor(() => {
      expect(document.title).toBe('AI 논문 검색·리뷰 도구 | 집현전 소개');
    });
    expect(document.documentElement).toHaveAttribute('lang', 'ko');
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
      'href',
      'https://jiphyeonjeon.kr/ko/introduce/',
    );
    expect(document.head.querySelector('meta[property="og:locale"]')).toHaveAttribute(
      'content',
      'ko_KR',
    );
    const graph = JSON.parse(document.querySelector('script#seo-json-ld')?.textContent || '{}');
    const about = graph['@graph'].find((node: Record<string, unknown>) => node['@type'] === 'AboutPage');
    expect(about.inLanguage).toBe('ko');
    expect(graph['@graph'].some((node: Record<string, unknown>) => node['@type'] === 'FAQPage')).toBe(true);
    // One <main>, the #claude anchor llms.txt links to, the truthful FAQ, and the two CTAs.
    expect(document.querySelectorAll('main')).toHaveLength(1);
    expect(document.getElementById('claude')).not.toBeNull();
    expect(screen.getByText(/^정밀 리뷰에서 검증합니다\./)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: '내 질문 작성하기' })[0]).toHaveAttribute('href', '/');
    expect(screen.getAllByRole('link', { name: '샘플 답변 보기' })[0]).toHaveAttribute('href', '/samples/graphrag-vs-rag');
    expect(screen.queryByText(/검색은 바로 시작할 수 있습니다/)).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '집현전 샘플 답변' })).toHaveTextContent('GraphRAG가 기존 RAG보다 나은 경우는 언제야?');
  });

  it.each(['/ko/introduce/', '/introduce/'])('lets guests inspect each cited source and skip to content on %s', async path => {
    renderWithAuth(path, <App />);
    const main = await screen.findByRole('main');
    const skip = screen.getByRole('link', { name: /본문 바로가기|Skip to (?:main )?content/i });
    expect(skip).toHaveAttribute('href', '#main');
    expect(main).toHaveAttribute('id', 'main');
    expect(main).toHaveAttribute('tabindex', '-1');
    const references = within(main).getByRole('group', { name: /인용 논문|Cited papers/i });
    const [third, eighth] = within(references).getAllByRole('button');
    expect(third).toHaveAccessibleName(/3/);
    expect(eighth).toHaveAccessibleName(/8/);
    const paper = document.getElementById(third.getAttribute('aria-controls')!)!;
    expect(paper).toHaveAttribute('aria-live', 'polite');
    expect(eighth).toHaveAttribute('aria-pressed', 'true');
    expect(paper).toHaveTextContent('M. Berkan Sesen');
    expect(within(paper).getByRole('link')).toHaveAttribute('href', 'https://doi.org/10.1101/2025.11.25.25341010');
    fireEvent.click(third);
    expect(third).toHaveAttribute('aria-pressed', 'true');
    expect(eighth).toHaveAttribute('aria-pressed', 'false');
    expect(paper).toHaveTextContent('Structured Knowledge for Multi-hop QA');
    expect(within(paper).getByRole('link')).toHaveAttribute('href', 'https://doi.org/10.21203/rs.3.rs-8283065/v1');
    fireEvent.click(eighth);
    expect(paper).toHaveTextContent('complex clinical cases');
    expect(main.querySelector('a[href="#outputs"]')).toBeTruthy();
    expect(main.querySelector('a[href="#faq"]')).toBeTruthy();
    expect(main.querySelector('#outputs a[href="https://arxiv.org/pdf/2602.05143v2#page=4"]')).toBeTruthy();
    expect(main.querySelector('#outputs')!.compareDocumentPosition(main.querySelector('#workflow')!))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(main.querySelectorAll('a[href="/samples/graphrag-vs-rag"]')).toHaveLength(3);
  });

  it('supports BlogPage slug mode without first loading the list', async () => {
    vi.mocked(fetchBlogPost).mockResolvedValue(blogPostResponse);

    renderWithAuth(
      '/blog/direct-slug',
      <Routes>
        <Route path="/blog/:slug" element={<BlogPage isAdmin={false} slug="direct-slug" />} />
      </Routes>,
    );

    await waitFor(() => expect(fetchBlogPost).toHaveBeenCalledWith(
      'direct-slug', expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ));
    expect(fetchBlogPosts).not.toHaveBeenCalled();
    expect(await screen.findByRole('heading', { name: 'Direct Slug Post' })).toBeInTheDocument();
  });

  it('marks 404 blog slug loads noindex,nofollow instead of indexing a soft 404', async () => {
    const notFound = Object.assign(new Error('missing'), { response: { status: 404 } });
    vi.mocked(fetchBlogPost).mockRejectedValue(notFound);

    renderWithAuth(
      '/blog/missing-slug',
      <Routes>
        <Route path="/blog/:slug" element={<BlogPage isAdmin={false} slug="missing-slug" />} />
      </Routes>,
    );

    expect(await screen.findByText('이 글은 공개되지 않았거나 삭제되었습니다.')).toBeInTheDocument();
    await waitFor(() => {
      expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
        'content',
        'noindex,nofollow',
      );
    });
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
      'href',
      'https://jiphyeonjeon.kr/blog',
    );
  });

  it.each(['', '?view=deep'])('preserves the SSR indexable head on a network failure (%s)', async suffix => {
    // Google's Web Rendering Service blocks robots-disallowed XHRs, which
    // surfaces as a network-style failure with no HTTP status. That must not
    // override the server-rendered "index, follow" for a real post.
    // Seed the real SSR contract; the client must not guess a canonical when
    // it has not loaded the post's reading-view indexing policy.
    const canonical = document.createElement('link');
    canonical.rel = 'canonical';
    canonical.href = `https://jiphyeonjeon.kr/blog/real-post-slug${suffix}`;
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'index, follow';
    document.head.append(canonical, robots);
    vi.mocked(fetchBlogPost).mockRejectedValue(new Error('Network Error'));

    renderWithAuth(
      `/blog/real-post-slug${suffix}`,
      <Routes>
        <Route path="/blog/:slug" element={<BlogPage isAdmin={false} slug="real-post-slug" />} />
      </Routes>,
    );

    expect(await screen.findByText('글을 불러오지 못했습니다. 다시 시도해 주세요.')).toBeInTheDocument();
    await waitFor(() => {
      const robots = document.head.querySelector('meta[name="robots"]');
      expect(robots?.getAttribute('content') ?? '').not.toContain('noindex');
    });
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `https://jiphyeonjeon.kr/blog/real-post-slug${suffix}`,
    );
    expect(document.head.querySelector('link[rel="canonical"]')).toBe(canonical);
    expect(document.head.querySelector('meta[name="robots"]')).toBe(robots);
  });

  it('marks shared report token routes noindex,nofollow', async () => {
    vi.mocked(getSharedBookmark).mockResolvedValue({
      id: 'shared-1',
      title: 'Private Shared Report',
      query: 'private query',
      papers: [],
      num_papers: 1,
      report_markdown: 'Private report body',
      created_at: '2026-06-14T00:00:00.000Z',
      tags: [],
      topic: 'private topic',
      highlights: [],
    });

    renderWithAuth(
      '/share/token-123',
      <Routes>
        <Route
          path="/share/:token"
          element={
            <Suspense fallback={<div>Loading...</div>}>
              <SharedView />
            </Suspense>
          }
        />
      </Routes>,
    );

    expect(await screen.findByRole('heading', { name: 'Private Shared Report' })).toBeInTheDocument();
    await waitFor(() => {
      expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
        'content',
        'noindex,nofollow',
      );
    });
  });

  it('marks shared curriculum token routes noindex,nofollow', async () => {
    vi.mocked(getSharedCurriculum).mockResolvedValue({
      summary: {
        id: 'curriculum-1',
        name: 'Private Curriculum',
        description: 'Private curriculum body',
        difficulty: 'beginner',
        university: 'Jiphyeonjeon',
        instructor: 'Instructor',
        prerequisites: [],
        total_papers: 0,
        total_modules: 1,
      },
      course: {
        modules: [
          {
            id: 'module-1',
            title: 'Module 1',
            week: 1,
            description: 'Module description',
            topics: [],
          },
        ],
      },
    });

    renderWithAuth(
      '/share/curriculum/token-123',
      <Routes>
        <Route
          path="/share/curriculum/:token"
          element={
            <Suspense fallback={<div>Loading...</div>}>
              <SharedCurriculumView />
            </Suspense>
          }
        />
      </Routes>,
    );

    expect(await screen.findByRole('heading', { name: 'Private Curriculum' })).toBeInTheDocument();
    await waitFor(() => {
      expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
        'content',
        'noindex,nofollow',
      );
    });
  });

  it('resets private route robots metadata to indexable on the public home route', async () => {
    vi.mocked(getSharedBookmark).mockResolvedValue({
      id: 'shared-1',
      title: 'Private Shared Report',
      query: 'private query',
      papers: [],
      num_papers: 1,
      report_markdown: 'Private report body',
      created_at: '2026-06-14T00:00:00.000Z',
      tags: [],
      topic: 'private topic',
      highlights: [],
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/share/token-123']}>
        <AuthProvider>
          <Routes>
            <Route
              path="/share/:token"
              element={
                <Suspense fallback={<div>Loading...</div>}>
                  <SharedView />
                </Suspense>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
        'content',
        'noindex,nofollow',
      );
    });

    unmount();

    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
        'content',
        'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      );
      expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
        'href',
        'https://jiphyeonjeon.kr/',
      );
    });
  });
});
