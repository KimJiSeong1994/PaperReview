import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HomeWorkspace from '../components/home/HomeWorkspace';
import { fetchRecommendationNotifications, mutateRecommendation } from '../api/recommendations';
import { fetchMyConversations } from '../api/conversations';
import { fetchMyReviewSessions } from '../api/me';
import { relativeLabel } from '../components/home/homeTime';
import { userInitials } from '../components/home/userInitials';

// jsdom's default localStorage is broken in this setup (see AdminPage.members.test);
// use the same in-memory shim the analytics tests rely on.
const storage = new Map<string, string>();
const storageShim = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, String(value)); },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => storage.clear(),
  key: (index: number) => [...storage.keys()][index] ?? null,
  get length() { return storage.size; },
};
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storageShim });
Object.defineProperty(window, 'localStorage', { configurable: true, writable: true, value: storageShim });

const authState = vi.hoisted(() => ({
  isAuthenticated: true,
  userRole: 'user',
  setShowLoginModal: vi.fn(),
  logout: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('../api/recommendations', () => ({
  mutateRecommendation: vi.fn().mockResolvedValue({ tracked: true }),
  fetchRecommendationNotifications: vi.fn().mockResolvedValue({
    items: [{
      canonical_key: 'rec-1', final_rank: 1, display_position: 1, seen: false,
      title: 'Dynamic Graph RAG with Event-Centric Reasoning', abstract: null, authors: [],
      year: 2026, publication_date: null, venue: 'arXiv', url: 'https://arxiv.org/abs/1', pdf_url: null,
      doi: null, arxiv_id: null, openalex_id: null, semantic_scholar_id: null, pmid: null,
      score: 0.9, reason: '북마크한 GRAG와 제목 유사도가 높아요', candidate_sources: ['arxiv'], score_breakdown: {},
    }],
    unread_count: 1, total_count: 7, latest_run_at: new Date().toISOString(), run_id: 'run-1',
    scoring_mode: null, state: 'ready', freshness: 'fresh', source_statuses: {},
    degraded_reasons: ['Semantic Scholar 응답이 늦어 2편은 제외됐어요.'],
  }),
}));
vi.mock('../api/bookmarks', () => ({
  getBookmarks: vi.fn().mockResolvedValue({ bookmarks: [{ id: 'b1', title: 'GRAG', session_id: 's', query: 'q', num_papers: 2, created_at: '', tags: [], topic: 'graphrag' }] }),
}));
vi.mock('../api/curriculum', () => ({
  fetchCurricula: vi.fn().mockResolvedValue({ curricula: [{ id: 'c1', name: 'GraphRAG 입문', university: '', instructor: '', difficulty: 'beginner', prerequisites: [], description: '', url: '', total_papers: 12, total_modules: 6 }] }),
}));
vi.mock('../api/me', () => ({
  fetchMyReviewSessions: vi.fn().mockResolvedValue({
    sessions: [{ session_id: 'review_1', status: 'processing', progress: '검증 2/3', num_papers: 2, created_at: new Date().toISOString(), title: 'GRAG' }],
    total: 1,
  }),
}));
vi.mock('../api/conversations', () => ({
  fetchMyConversations: vi.fn().mockResolvedValue([]),
}));
const samplesApi = vi.hoisted(() => ({
  fetchSampleConversations: vi.fn(),
  fetchSampleConversation: vi.fn(),
}));
vi.mock('../api/samples', () => samplesApi);
const events = vi.hoisted(() => ({ trackSampleView: vi.fn() }));
vi.mock('../analytics/events', () => events);
vi.mock('../api/blog', () => ({
  fetchBlogPosts: vi.fn().mockResolvedValue({ data: { posts: [{ slug: 'kronlstm', title: 'KronLSTM 페어 리뷰' }] } }),
}));

function renderHome(onSearch = vi.fn()) {
  render(
    <MemoryRouter>
      <HomeWorkspace
        attemptedQuery=""
        onSearch={onSearch}
        guidanceMessage={null}
        guidanceSticky={false}
        onQueryChange={vi.fn()}
      />
    </MemoryRouter>,
  );
  return onSearch;
}

describe('HomeWorkspace', () => {
  beforeEach(() => {
    samplesApi.fetchSampleConversations.mockReset().mockResolvedValue([]);
    samplesApi.fetchSampleConversation.mockReset();
    vi.mocked(fetchMyReviewSessions).mockClear();
    authState.isAuthenticated = true;
    authState.userRole = 'user';
    sessionStorage.clear();
    localStorage.clear();
    localStorage.setItem('username', 'jiseong');
    localStorage.setItem('jh.recentSearches:jiseong', JSON.stringify([
      { query: 'graph retrieval augmented generation', at: new Date().toISOString() },
    ]));
  });

  it('shows the member workspace: history, continue rows, picks, and account', async () => {
    const onSearch = renderHome();

    expect(await screen.findByText('GRAG 딥리뷰')).toBeTruthy();
    expect(screen.getByText('진행 중')).toBeTruthy();
    // The sidebar reuses the home's review list instead of requesting it again.
    expect(fetchMyReviewSessions).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: /GraphRAG 입문/ })).toBeTruthy();
    expect(screen.getByText('jiseong')).toBeTruthy();

    expect(screen.getByRole('heading', { name: '이어서 하기' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /같은 질문으로 새 검색/ }));
    expect(onSearch).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: '논문 검색' })).toHaveValue('graph retrieval augmented generation');

    expect(await screen.findByText('Dynamic Graph RAG with Event-Centric Reasoning')).toBeTruthy();
    expect(screen.getByText('북마크한 GRAG와 제목 유사도가 높아요')).toBeTruthy();
    expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeTruthy();
    expect(screen.getByText(/오늘 추천 7편/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /최근 장기 대화 기억 논문을 찾아서 핵심 내용 설명해줘/ }));
    expect(screen.getByRole('textbox', { name: '논문 검색' })).toHaveValue('graph retrieval augmented generation');
    fireEvent.click(screen.getByRole('button', { name: '현재 초안에 추가' }));
    expect(screen.getByRole('textbox', { name: '논문 검색' }))
      .toHaveValue('graph retrieval augmented generation 최근 장기 대화 기억 논문을 찾아서 핵심 내용 설명해줘');
    expect(onSearch).not.toHaveBeenCalled();
  });

  it('clears the composer on 새 연구 시작 and toggles the drawer accessibly', async () => {
    renderHome();
    const box = screen.getByRole('textbox', { name: '논문 검색' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'draft' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '새 연구 시작' }));
    });
    // 새 연구 시작 remounts the composer, so query the fresh box.
    expect((screen.getByRole('textbox', { name: '논문 검색' }) as HTMLTextAreaElement).value).toBe('');

    // Vitest loads the CSS, which hides the drawer button at desktop width; include hidden elements.
    const menu = screen.getByLabelText('기록 열기');
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(menu.getAttribute('aria-expanded')).toBe('false');
  });

  it('gives guests the research navigation and a direct sample home without account blocks', async () => {
    authState.isAuthenticated = false;
    renderHome();

    expect(screen.getByRole('navigation', { name: '내 기록' })).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: '오늘의 추천' })).toBeNull();
    expect(screen.queryByRole('heading', { name: '이어서 하기' })).toBeNull();
    expect(screen.getByText('질문을 적거나, 공개 예시에서 답변과 근거를 먼저 살펴보세요.')).toBeTruthy();
    expect(document.querySelector('picture.research-home-mascot img')!.getAttribute('width')).toBe('76');
    expect(screen.queryByRole('heading', { name: '공개 리뷰 읽어보기' })).toBeNull();
    expect(screen.queryByText('KronLSTM 페어 리뷰')).toBeNull();
  });

  it('keeps the workspace up when the recommendation response has no items', async () => {
    vi.mocked(fetchRecommendationNotifications).mockResolvedValueOnce(
      {} as Awaited<ReturnType<typeof fetchRecommendationNotifications>>,
    );
    renderHome();

    expect(await screen.findByText('GRAG 딥리뷰')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '논문 검색' })).toBeTruthy();
    expect(screen.queryByText('Dynamic Graph RAG with Event-Centric Reasoning')).toBeNull();
  });

  it('lists saved conversations in the sidebar instead of device searches', async () => {
    vi.mocked(fetchMyConversations).mockResolvedValueOnce([
      { id: 'conv-9', title: 'LightRAG 비교', updated_at: new Date().toISOString(), turn_count: 2, last_intent: 'search' },
    ]);
    renderHome();
    const nav = screen.getByRole('navigation', { name: '내 기록' });
    const link = await within(nav).findByRole('link', { name: /LightRAG 비교/ });
    expect(link.getAttribute('href')).toBe('/c/conv-9');
    expect(within(nav).queryByText('graph retrieval augmented generation')).toBeNull();
  });

  it('continues the actual conversation and sends a course directly to its own page', async () => {
    vi.mocked(fetchMyConversations).mockClear().mockResolvedValueOnce([
      { id: 'd9', title: '실험 범위', last_intent: 'search', updated_at: new Date().toISOString(), turn_count: 3 },
    ]);
    sessionStorage.setItem('jh.composerDraft:reply:jiseong:/c/d9', '조건별 차이는?');
    renderHome();
    const main = within(screen.getByRole('main'));
    expect(await main.findByRole('link', { name: /실험 범위.*조건별 차이는/ })).toHaveAttribute('href', '/c/d9');
    expect(main.getByRole('link', { name: /저장한 논문 열기/ })).toHaveAttribute('href', '/mypage?library=saved');
    expect(screen.getByRole('link', { name: /GraphRAG 입문/ })).toHaveAttribute('href', '/curriculum?course=c1');
    expect(fetchMyConversations).toHaveBeenCalledTimes(1);
  });

  it('keeps the working lists when history fails and offers recovery', async () => {
    vi.mocked(fetchMyConversations).mockRejectedValueOnce(new Error('unavailable'));
    renderHome();
    expect(await screen.findByText('대화 기록을 불러오지 못했어요.')).toBeVisible();
    expect(screen.getByRole('link', { name: /저장한 논문 열기/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '기록 다시 불러오기' }));
    expect(screen.queryByText('대화 기록을 불러오지 못했어요.')).toBeNull();
  });

  it('opens the reserve, drafts a question and lets the reader undo recommendation feedback', async () => {
    const onSearch = renderHome();
    fireEvent.click(await screen.findByRole('button', { name: '추천 전체 보기' }));
    expect(fetchRecommendationNotifications).toHaveBeenCalledWith(12, expect.anything());
    fireEvent.click(screen.getByRole('button', { name: '질문 작성' }));
    expect(screen.getByRole('textbox')).toHaveValue('「Dynamic Graph RAG with Event-Centric Reasoning」 논문을 찾아서 연구 방법과 한계를 설명해 줘.');
    expect(onSearch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('추천 조정'));
    fireEvent.click(screen.getByRole('button', { name: '숨기기' }));
    fireEvent.click(await screen.findByRole('button', { name: '실행 취소' }));
    expect(mutateRecommendation).toHaveBeenLastCalledWith(expect.objectContaining({
      canonical_key: 'rec-1', run_id: 'run-1', action: 'undo', undo_action: 'hide',
    }));
  });

  it('does not expose recommendations from a previous account after a failed sign-in refresh', async () => {
    const view = () => <MemoryRouter><HomeWorkspace attemptedQuery="" onSearch={vi.fn()}
      guidanceMessage={null} guidanceSticky={false} onQueryChange={vi.fn()} /></MemoryRouter>;
    const { rerender } = render(view());
    expect(await screen.findByText('Dynamic Graph RAG with Event-Centric Reasoning')).toBeVisible();
    authState.isAuthenticated = false;
    rerender(view());
    vi.mocked(fetchRecommendationNotifications).mockRejectedValueOnce(new Error('unavailable'));
    localStorage.setItem('username', 'new-user');
    authState.isAuthenticated = true;
    rerender(view());
    expect(await screen.findByText('추천을 불러오지 못했어요.')).toBeVisible();
    expect(screen.queryByText('Dynamic Graph RAG with Event-Centric Reasoning')).toBeNull();
  });

  it('retains the active source when adding an example to a library draft', async () => {
    const onSearch = vi.fn();
    const source = { kind: 'bookmark', id: 'selected', title: '연구 근거' };
    render(<MemoryRouter initialEntries={[{ pathname: '/', state: { researchDraft: '연구 요약', researchRef: source } }]}>
      <HomeWorkspace attemptedQuery="" onSearch={onSearch} guidanceMessage={null} guidanceSticky={false} onQueryChange={vi.fn()} />
    </MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /GraphRAG가 기존/ }));
    fireEvent.click(screen.getByRole('button', { name: '현재 초안에 추가' }));
    expect(screen.getByRole('group', { name: '이번 질문의 근거' })).toHaveTextContent('연구 근거');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(onSearch).toHaveBeenCalledWith(expect.stringContaining('GraphRAG'), source);
  });

  it('shows the hero face close-up next to the eyebrow', () => {
    renderHome();
    const eyebrow = document.querySelector('.home-eyebrow')!;
    const img = eyebrow.parentElement!.querySelector('picture.mascot-face img')!;
    expect(img.getAttribute('src')).toBe('/jiphyeonjeon-face.png');
    expect(img.getAttribute('srcset')).toBe('/jiphyeonjeon-face.png 1x, /jiphyeonjeon-face@2x.png 2x');
    expect(img.getAttribute('width')).toBe('28');
    expect(img.getAttribute('alt')).toBe('');
  });

  it('scrolls the history between a fixed 새 대화 button and a pinned account footer', async () => {
    renderHome();
    const nav = screen.getByRole('navigation', { name: '내 기록' });
    await within(nav).findByText('GRAG 딥리뷰');
    const children = [...nav.children];
    const scroll = nav.querySelector('.home-sidebar-scroll')!;
    const account = nav.querySelector('.home-account')!;
    // Brand, new-research action, scrolling history, then account stay in focus order.
    expect(children.at(-1)?.className).toBe('home-account');
    expect(scroll.contains(within(nav).getByText('GRAG 딥리뷰'))).toBe(true);
    expect(scroll.contains(account)).toBe(false);
    expect(getComputedStyle(scroll).overflowY).toBe('auto');
  });

  it('shows a user card with initials, name and role, then Agent Key and 로그아웃', () => {
    renderHome();
    const account = document.querySelector('.home-account') as HTMLElement;
    expect(account.querySelector('.home-account-avatar')!.textContent).toBe('JI');
    expect(within(account).getByText('jiseong')).toBeTruthy();
    expect(within(account).getByText('연구자')).toBeTruthy();
    expect(within(account).getByRole('button', { name: /Agent Key/ })).toBeTruthy();
    expect(document.querySelector('.ws-links a[href="/curriculum"]')).toHaveTextContent('커리큘럼');
    fireEvent.click(within(account).getByRole('button', { name: '로그아웃' }));
    expect(authState.logout).toHaveBeenCalled();
  });

  it('labels an admin account 관리자', () => {
    authState.userRole = 'admin';
    renderHome();
    expect(within(document.querySelector('.home-account') as HTMLElement).getByText('관리자')).toBeTruthy();
  });

  it('derives avatar initials', () => {
    expect(userInitials('jiseong')).toBe('JI');
    expect(userInitials('home_demo')).toBe('HO');
    expect(userInitials('한지성')).toBe('한');
    expect(userInitials('_x')).toBe('X');
    expect(userInitials('')).toBe('?');
  });

  describe('guest home with samples', () => {
    const summaries = [
      { id: 's1', slug: 'graphrag-vs-rag', title: 'GraphRAG vs RAG', question: 'GraphRAG가 RAG보다 나은 경우는?', asof: '2026-10-25', turn_count: 2 },
      { id: 's2', slug: 'graphrag-core-explained', title: 'GraphRAG 핵심', question: 'GraphRAG 핵심을 설명해줘', asof: '2026-10-25', turn_count: 2 },
      { id: 's3', slug: 'long-term-agent-memory', title: '장기 기억', question: '장기 대화 기억 논문 보여줘', asof: '2026-10-25', turn_count: 2 },
    ];
    beforeEach(() => {
      authState.isAuthenticated = false;
      samplesApi.fetchSampleConversations.mockResolvedValue(summaries);
    });

    it('shows the guest composer and three direct sample links', async () => {
      renderHome();
      expect(screen.getByRole('button', { name: '무료로 물어보기' })).toBeTruthy();
      const note = screen.getByText('내 질문은 로그인 후 무료로 검색·대화해요. PDF는 이 기기에서만 열립니다.');
      // The note sits under the composer card, not inside it.
      expect(note.closest('form')).toBeNull();
      expect(screen.queryByRole('heading', { name: '집현전에 이런 걸 맡겨 보세요' })).toBeNull();

      const section = (await screen.findByRole('heading', { name: '샘플 질문' })).closest('section')!;
      expect(within(section).getByText('로그인 없이 바로 보기')).toBeTruthy();
      const links = within(section).getAllByRole('link');
      expect(links).toHaveLength(3);
      expect(links[0]).toHaveAttribute('href', '/samples/graphrag-vs-rag');
      expect(links[0].textContent).toContain('GraphRAG가 RAG보다 나은 경우는?');
      expect((screen.getByRole('textbox', { name: '논문 검색' }) as HTMLTextAreaElement).placeholder)
        .toBe('예) GraphRAG가 RAG보다 나은 경우는?');
    });

    it('keeps the draft and records only a deliberate sample selection', async () => {
      events.trackSampleView.mockClear();
      const onSearch = renderHome();
      const sampleLink = await screen.findByRole('link', { name: /장기 대화 기억 논문/ });
      const field = screen.getByRole('textbox', { name: '논문 검색' });
      fireEvent.change(field, { target: { value: '저장할 검색 조건' } });
      expect(events.trackSampleView).not.toHaveBeenCalled();
      expect(samplesApi.fetchSampleConversation).not.toHaveBeenCalled();
      fireEvent.click(sampleLink);
      expect(events.trackSampleView).toHaveBeenCalledTimes(1);
      expect(events.trackSampleView).toHaveBeenCalledWith('home_card', 'long-term-agent-memory');
      expect(field).toHaveValue('저장할 검색 조건');
      expect(onSearch).not.toHaveBeenCalled();
    });
  });

  it('labels time relative to now', () => {
    const now = new Date('2026-10-31T12:00:00Z');
    expect(relativeLabel('2026-10-31T11:59:40Z', now)).toBe('방금');
    expect(relativeLabel('2026-10-31T11:30:00Z', now)).toBe('30분 전');
    expect(relativeLabel('2026-10-30T12:00:00Z', now)).toBe('어제');
    expect(relativeLabel('2026-10-27T12:00:00Z', now)).toBe('4일 전');
    expect(relativeLabel('not a date', now)).toBe('');
  });
});
