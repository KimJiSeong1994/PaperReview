import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import BlogPage from '../components/BlogPage';
import { trackBlogEvent } from '../analytics/events';

vi.mock('../analytics/events', async importOriginal => ({
  ...await importOriginal<typeof import('../analytics/events')>(),
  trackBlogEvent: vi.fn(),
}));
import { fetchBlogPost, fetchBlogPosts, updateBlogPost } from '../api/client';

vi.mock('../api/client', async () => ({
  ...await vi.importActual<typeof import('../api/client')>('../api/client'),
  fetchBlogPost: vi.fn(), fetchBlogPosts: vi.fn(), updateBlogPost: vi.fn(),
}));

const PAPER = '**Paper:** Example Author (2024). "Example paper". https://arxiv.org/abs/2404.19737v1 · arXiv:2404.19737v1';
const EASY = `${PAPER}\n\n## 쉬운 설명\n\nEASY_ONLY`;
const DEEP = `${PAPER}\n\n## 상세 방법\n\nDEEP_ONLY\n\n## 수식 분석\n\nDetailed evidence.`;
const POST = {
  id: 'paper-id', slug: 'example-paper', title: 'Example paper', excerpt: '논문의 핵심 요약.',
  content: EASY, deep_content: DEEP, deep_reading_time_min: 29,
  reading_time_min: 5, author: 'Jiphyeonjeon Team', tags: ['paper-review'],
  category: 'paper-review', created_at: '2026-09-20T10:00:00Z', updated_at: null,
};

function RoutePage({ admin }: { admin: boolean }) {
  const { slug } = useParams();
  return <BlogPage slug={slug} isAdmin={admin} />;
}

function LocationAndBack() {
  const location = useLocation();
  const navigate = useNavigate();
  return <>
    <output data-testid="draft">{location.state?.researchDraft}</output>
    <output data-testid="location">{location.pathname}{location.search}</output>
    <button onClick={() => navigate(-1)}>Browser back</button>
  </>;
}

function mount(url = '/blog/example-paper', admin = false) {
  return render(<MemoryRouter initialEntries={['/previous', url]}>
    <LocationAndBack />
    <Routes>
      <Route path="/blog/:slug" element={<RoutePage admin={admin} />} />
      <Route path="/" element={<p>HOME</p>} />
      <Route path="/previous" element={<p>PREVIOUS_PAGE</p>} />
      <Route path="/blog" element={<BlogPage isAdmin={admin} />} />
    </Routes>
  </MemoryRouter>);
}

function mockPost(extra: Record<string, unknown> = {}) {
  vi.mocked(fetchBlogPost).mockResolvedValue({ data: { ...POST, ...extra } } as never);
}

describe('blog reading levels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    mockPost();
    vi.mocked(fetchBlogPosts).mockResolvedValue({ data: { posts: [], page: 1, pages: 1 } } as never);
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it.each(['true', 'false'])('keeps the evidence prompt experiment optional (%s)', async enabled => {
    vi.stubEnv('VITE_BLOG_EVIDENCE_QUESTIONS', enabled);
    const slug = 'rag-vs-graphrag-systematic-evaluation';
    mockPost({ slug });
    mount('/blog/' + slug);
    await userEvent.click(await screen.findByRole('button', { name: '이 논문으로 질문 작성' }));
    await screen.findByText('HOME');
    expect(screen.getByTestId('draft')).toHaveTextContent(enabled === 'true' ? '표 32' : '연구 방법과 한계');
    expect(screen.getByTestId('draft')).toHaveTextContent('2404.19737v1');
  });

  it('tracks the rendered modes and public question action without the query, title or DOI', async () => {
    const user = userEvent.setup();
    mount('/blog/example-paper?view=deep&q=private');
    await screen.findByText('DEEP_ONLY');
    await user.click(screen.getByRole('link', { name: /쉬운 읽기/ }));
    await screen.findByText('EASY_ONLY');
    await user.click(screen.getByRole('button', { name: '이 논문으로 질문 작성' }));
    await screen.findByText('HOME');
    expect(vi.mocked(trackBlogEvent).mock.calls).toEqual([
      ['blog_read', { blog_slug: 'example-paper', reading_mode: 'deep' }],
      ['blog_read', { blog_slug: 'example-paper', reading_mode: 'easy' }],
      ['blog_question_click', { blog_slug: 'example-paper', reading_mode: 'easy' }],
    ]);
  });

  it('does not count a missing deep body as a deep read', async () => {
    mockPost({ deep_content: '' });
    mount('/blog/example-paper?view=deep');
    await screen.findByText('EASY_ONLY');
    // The text can become visible before the passive exposure effect runs.
    await waitFor(() => expect(trackBlogEvent).toHaveBeenCalledExactlyOnceWith('blog_read', {
      blog_slug: 'example-paper', reading_mode: 'easy',
    }));
  });

  it('counts only the current article once when consent is granted after arrival', async () => {
    vi.mocked(trackBlogEvent).mockReturnValueOnce(false).mockReturnValue(true);
    mount('/blog/example-paper?view=deep');
    await screen.findByText('DEEP_ONLY');
    const grant = () => window.dispatchEvent(new CustomEvent('analytics-consent-changed', {
      detail: { consent: 'granted' },
    }));
    grant();
    grant();
    expect(trackBlogEvent).toHaveBeenCalledTimes(2); // initial denied attempt, then one accepted view
    expect(trackBlogEvent).toHaveBeenLastCalledWith('blog_read', {
      blog_slug: 'example-paper', reading_mode: 'deep',
    });
  });

  it('keeps unpublished reviews out of the public funnel', async () => {
    mockPost({ published: false });
    mount('/blog/example-paper', true);
    await screen.findByText('EASY_ONLY');
    expect(trackBlogEvent).not.toHaveBeenCalled();
  });

  it.each(['browser', 'article'])('returns from a result with query, filter, both pages and scroll via %s', async method => {
    const results = Array.from({ length: 12 }, (_, i) => ({
      ...POST, id: 'p-' + i, slug: 'paper-' + i, title: '연구 결과 ' + i,
    }));
    vi.mocked(fetchBlogPosts).mockResolvedValue({ data: { posts: results, page: 1, pages: 1 } } as never);
    mockPost(results[5]);
    vi.stubGlobal('scrollY', 640);
    const user = userEvent.setup();
    mount('/blog?tag=graph&page=2');
    await user.click(await screen.findByRole('button', { name: '블로그 글 검색' }));
    await user.type(screen.getByRole('combobox'), 'graph');
    const dialog = screen.getByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: '2페이지' }));
    expect(fetchBlogPosts).toHaveBeenCalledWith('graph', undefined, 1, 20, 'graph');
    const overlay = dialog.closest<HTMLElement>('.blog-search-overlay')!;
    overlay.scrollTop = 145;
    await user.click(within(dialog).getByRole('option', { name: /연구 결과 5/ }));
    expect(await screen.findByRole('heading', { name: '연구 결과 5', level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('/blog/paper-5');
    expect(fetchBlogPost).toHaveBeenCalledOnce();
    if (method === 'article') {
      await user.click(screen.getByRole('link', { name: /상세 읽기/ }));
      await user.click(screen.getByRole('button', { name: '검색 결과로 돌아가기' }));
    } else {
      await user.click(screen.getByRole('button', { name: 'Browser back' }));
    }
    const restored = await screen.findByRole('dialog');
    expect(await within(restored).findByRole('option', { name: /연구 결과 5/ })).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('/blog?tag=graph&page=2&q=graph');
    expect(screen.getByRole('combobox')).toHaveValue('graph');
    expect(within(restored).getByRole('button', { name: '2페이지' })).toHaveAttribute('aria-current', 'page');
    expect(restored.closest<HTMLElement>('.blog-search-overlay')?.scrollTop).toBe(145);
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'auto' });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('location').textContent).toBe('/blog?tag=graph&page=2');
    expect(screen.getByRole('button', { name: '블로그 글 검색' })).toHaveFocus();
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
  });

  it('preserves the SSR detailed head while fetching and after an API failure', async () => {
    const canonical = document.createElement('link');
    canonical.rel = 'canonical';
    canonical.href = 'https://jiphyeonjeon.kr/blog/example-paper?view=deep';
    const og = document.createElement('meta');
    og.setAttribute('property', 'og:url');
    og.content = canonical.href;
    const script = document.createElement('script');
    script.id = 'seo-json-ld';
    script.type = 'application/ld+json';
    script.textContent = JSON.stringify({ '@type': 'BlogPosting', url: canonical.href });
    document.head.append(canonical, og, script);
    document.title = 'Server-rendered 상세 읽기';
    let reject!: (error: unknown) => void;
    vi.mocked(fetchBlogPost).mockReturnValue(new Promise((_, rejectPromise) => { reject = rejectPromise; }));
    try {
      mount('/blog/example-paper?view=deep');
      await waitFor(() => expect(fetchBlogPost).toHaveBeenCalled());
      expect(document.querySelector('link[rel="canonical"]')).toBe(canonical);
      expect(document.querySelector('#seo-json-ld')).toBe(script);
      expect(document.querySelector('meta[property="og:url"]')).toBe(og);
      await act(async () => reject({ response: { status: 500 }, message: 'Temporary API failure' }));
      await screen.findByText('글을 불러오지 못했습니다. 다시 시도해 주세요.');
      expect(document.title).toBe('Server-rendered 상세 읽기');
      expect(document.querySelector('link[rel="canonical"]')).toBe(canonical);
      expect(document.querySelector('#seo-json-ld')).toBe(script);
      expect(document.querySelector('meta[property="og:url"]')).toBe(og);
    } finally {
      canonical.remove();
      og.remove();
      script.remove();
    }
  });

  it('keeps opt-in canonical and structured URLs aligned on direct deep entry and reading switches', async () => {
    const user = userEvent.setup();
    mockPost({ index_deep_view: true });
    mount('/blog/example-paper?view=deep&utm_source=test');
    await screen.findByText('DEEP_ONLY');
    const verify = (deep: boolean) => {
      const url = `https://jiphyeonjeon.kr/blog/example-paper${deep ? '?view=deep' : ''}`;
      expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute('href', url);
      expect(document.querySelector('meta[property="og:url"]')).toHaveAttribute('content', url);
      expect(document.title).toContain(deep ? '상세 읽기' : '쉬운 읽기');
      const graph = JSON.parse(document.querySelector('#seo-json-ld')!.textContent!);
      const posting = graph['@graph'].find((node: Record<string, unknown>) => node['@type'] === 'BlogPosting');
      expect(posting.url).toBe(url);
      expect(posting.mainEntityOfPage['@id']).toBe(url);
      expect(posting.articleBody).toBe(deep ? DEEP : EASY);
      expect(posting.about['@id']).toBe('https://arxiv.org/abs/2404.19737v1');
    };
    await waitFor(() => verify(true));
    await user.click(screen.getByRole('link', { name: /쉬운 읽기/ }));
    await screen.findByText('EASY_ONLY');
    await waitFor(() => verify(false));
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    await screen.findByText('DEEP_ONLY');
    await waitFor(() => verify(true));
  });

  it.each([null, '', '  \n'])('does not index a missing detailed body (%s)', async deep => {
    mockPost({ index_deep_view: true, deep_content: deep });
    mount('/blog/example-paper?view=deep');
    await screen.findByText('EASY_ONLY');
    await waitFor(() => expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute('href', 'https://jiphyeonjeon.kr/blog/example-paper'));
    expect(document.title).not.toContain('상세 읽기');
    expect(screen.queryByRole('link', { name: /상세 읽기/ })).not.toBeInTheDocument();
  });

  it('renders single-tilde numeric ranges as text and only double tildes as strikethrough', async () => {
    mockPost({ content: `${PAPER}\n\nRANGES 깊이 8~48, 코사인 0.98~0.99 구간. ~~OLD~~ 값.` });
    mount();
    const paragraph = await screen.findByText(/RANGES/);
    expect(paragraph).toHaveTextContent('RANGES 깊이 8~48, 코사인 0.98~0.99 구간. OLD 값.');
    const deletions = paragraph.querySelectorAll('del');
    expect(deletions).toHaveLength(1);
    expect(deletions[0]).toHaveTextContent('OLD');
  });

  it('keeps source collections free of a fabricated PDF link in both views', async () => {
    const user = userEvent.setup();
    mockPost({ content: '**Sources:** [Program](https://example.com/program)\n\nEASY_COLLECTION',
      deep_content: `${PAPER}\n\nDEEP_COLLECTION` });
    mount();
    await screen.findByText('EASY_COLLECTION');
    expect(screen.queryByRole('link', { name: /PDF 보기/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: /상세 읽기/ }));
    await screen.findByText('DEEP_COLLECTION');
    expect(screen.queryByRole('link', { name: /PDF 보기/ })).not.toBeInTheDocument();
  });

  it('shows only the easy body by default with a detailed link beside PDF', async () => {
    mount();
    await screen.findByText('EASY_ONLY');
    expect(screen.queryByText('DEEP_ONLY')).not.toBeInTheDocument();
    const meta = document.querySelector('.blog-detail-meta')!;
    expect(within(meta as HTMLElement).getByRole('link', { name: /상세 읽기/ }))
      .toHaveAttribute('href', '/blog/example-paper?view=deep');
    expect(within(meta as HTMLElement).getByRole('link', { name: /PDF 보기/ })).toBeInTheDocument();
    expect(screen.getByText('읽는 시간 5분')).toBeInTheDocument();
  });

  it('switches body, reading time, TOC and structured data and preserves Back history', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText('EASY_ONLY');
    await user.click(screen.getByRole('link', { name: /상세 읽기/ }));
    await screen.findByText('DEEP_ONLY');
    expect(screen.queryByText('EASY_ONLY')).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('?view=deep');
    expect(screen.getByText('읽는 시간 29분')).toBeInTheDocument();
    const toc = await screen.findByRole('navigation', { name: '목차' });
    await waitFor(() => expect(within(toc).getByRole('link', { name: '상세 방법' })).toBeInTheDocument());
    expect(within(toc).queryByRole('link', { name: '쉬운 설명' })).not.toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute('href', 'https://jiphyeonjeon.kr/blog/example-paper'));
    expect(document.querySelector('script[type="application/ld+json"]')?.textContent).toContain('DEEP_ONLY');
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    await screen.findByText('EASY_ONLY');
    expect(screen.getByTestId('location')).not.toHaveTextContent('?view=deep');
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    await screen.findByText('PREVIOUS_PAGE');
  });

  it('opens a copied detailed URL directly and restores it on remount', async () => {
    const first = mount('/blog/example-paper?view=deep');
    await screen.findByText('DEEP_ONLY');
    first.unmount();
    mount('/blog/example-paper?view=deep');
    await screen.findByText('DEEP_ONLY');
    expect(screen.getByRole('link', { name: /쉬운 읽기/ })).toHaveAttribute('href', '/blog/example-paper');
  });

  it.each([null, '', '   \n'])('falls back without reading controls when detail is %j', async (deep) => {
    mockPost({ deep_content: deep, deep_reading_time_min: null });
    mount('/blog/example-paper?view=deep');
    await screen.findByText('EASY_ONLY');
    expect(screen.queryByRole('link', { name: /상세 읽기|쉬운 읽기/ })).not.toBeInTheDocument();
    expect(screen.getByText('읽는 시간 5분')).toBeInTheDocument();
  });

  it('treats an unknown view as default', async () => {
    mount('/blog/example-paper?view=unknown');
    await screen.findByText('EASY_ONLY');
    expect(screen.getByRole('link', { name: /상세 읽기/ })).toHaveAttribute('href', '/blog/example-paper?view=deep');
  });

  it('keeps reading time useful for an old cached response without the derived field', async () => {
    mockPost({ deep_content: 'Detailed analysis. '.repeat(300), deep_reading_time_min: undefined });
    mount('/blog/example-paper?view=deep');
    await screen.findByText('읽는 시간 3분');
    expect(screen.getByRole('link', { name: /쉬운 읽기/ })).toBeInTheDocument();
  });

  it('keeps canonical paper metadata and PDF navigation when detail has no Paper header', async () => {
    mockPost({ deep_content: '## 상세 방법\n\nHEADERLESS_DEEP' });
    mount('/blog/example-paper?view=deep');
    await screen.findByText('HEADERLESS_DEEP');
    expect(screen.getByRole('link', { name: /PDF 보기/ })).toHaveAttribute('href', expect.stringContaining('arxiv_id=2404.19737v1'));
    await waitFor(() => expect(document.title).toContain('2404.19737v1'));
    await waitFor(() => expect(document.querySelector('script[type="application/ld+json"]')).not.toBeNull());
    const graph = JSON.parse(document.querySelector('script[type="application/ld+json"]')!.textContent!);
    const posting = graph['@graph'].find((node: Record<string, unknown>) => node['@type'] === 'BlogPosting');
    expect(posting.articleBody).toContain('HEADERLESS_DEEP');
    expect(posting.about['@id']).toContain('2404.19737v1');
  });

  it('keeps both editable bodies and the stable slug when editing from detailed mode', async () => {
    const user = userEvent.setup();
    vi.mocked(updateBlogPost).mockResolvedValue({ data: POST } as never);
    mount('/blog/example-paper?view=deep', true);
    await screen.findByText('DEEP_ONLY');
    await user.click(screen.getByRole('button', { name: 'Edit Post' }));
    expect(screen.getByLabelText('Content (Markdown)')).toHaveValue(EASY);
    expect(screen.getByLabelText('상세 본문 (Markdown, 선택)')).toHaveValue(DEEP);
    await user.click(screen.getByRole('button', { name: 'Save Post' }));
    await waitFor(() => expect(updateBlogPost).toHaveBeenCalledWith('paper-id', expect.objectContaining({
      slug: 'example-paper', content: EASY, deep_content: DEEP,
    })));
    await screen.findByText('DEEP_ONLY');
  });

  it('fetches both bodies before editing a list summary', async () => {
    const user = userEvent.setup();
    const summary = Object.fromEntries(Object.entries(POST).filter(([key]) => !['content', 'deep_content'].includes(key)));
    vi.mocked(fetchBlogPosts).mockResolvedValue({ data: { posts: [summary], page: 1, pages: 1 } } as never);
    mount('/blog', true);
    await user.click(await screen.findByRole('button', { name: 'Edit post' }));
    await waitFor(() => expect(screen.getByLabelText('상세 본문 (Markdown, 선택)')).toHaveValue(DEEP));
    expect(screen.getByLabelText('Content (Markdown)')).toHaveValue(EASY);
  });

  it('ignores an older editor load that resolves after a newer selection', async () => {
    const user = userEvent.setup();
    const second = { ...POST, id: 'second', slug: 'second', title: 'Second post' };
    const summaries = [POST, second].map(p => Object.fromEntries(Object.entries(p).filter(([key]) => !['content', 'deep_content'].includes(key))));
    vi.mocked(fetchBlogPosts).mockResolvedValue({ data: { posts: summaries, page: 1, pages: 1 } } as never);
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    const firstPromise = new Promise(resolve => { resolveFirst = resolve; });
    const secondPromise = new Promise(resolve => { resolveSecond = resolve; });
    vi.mocked(fetchBlogPost).mockImplementation(slug => (slug === POST.slug ? firstPromise : secondPromise) as never);
    mount('/blog', true);
    const buttons = await screen.findAllByRole('button', { name: 'Edit post' });
    await user.click(buttons[0]);
    await user.click(buttons[1]);
    await act(async () => resolveSecond({ data: second }));
    expect(screen.getByLabelText('Title')).toHaveValue('Second post');
    await act(async () => resolveFirst({ data: POST }));
    expect(screen.getByLabelText('Title')).toHaveValue('Second post');
  });
});
