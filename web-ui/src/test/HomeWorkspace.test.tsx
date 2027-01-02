import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HomeWorkspace from '../components/home/HomeWorkspace';
import { getBookmarks } from '../api/bookmarks';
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

    expect(await screen.findByRole('link', { name: /딥리뷰 · 진행 중\s*GRAG/ })).toBeTruthy();
    // The sidebar reuses the home's review list instead of requesting it again.
    expect(fetchMyReviewSessions).toHaveBeenCalledTimes(1);
    expect(screen.getByText('jiseong')).toBeTruthy();

    expect(screen.getByRole('heading', { name: '이어서 하기' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /같은 질문으로 새 검색/ }));
    expect(onSearch).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: '논문 검색' })).toHaveValue('graph retrieval augmented generation');

    expect(await screen.findByText('Dynamic Graph RAG with Event-Centric Reasoning')).toBeTruthy();
    expect(screen.getByText('북마크한 GRAG와 제목 유사도가 높아요')).toBeTruthy();
    expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeTruthy();
    expect(screen.getByText(/오늘 추천 7편/)).toBeTruthy();
    // Beginner examples give way to the reader's own work.
    expect(screen.queryByRole('heading', { name: '집현전에 이런 걸 맡겨 보세요' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '질문 작성' }));
    expect(screen.getByRole('textbox', { name: '논문 검색' })).toHaveValue('graph retrieval augmented generation');
    fireEvent.click(screen.getByRole('button', { name: '현재 초안에 추가' }));
    expect(screen.getByRole('textbox', { name: '논문 검색' }))
      .toHaveValue('graph retrieval augmented generation 「Dynamic Graph RAG with Event-Centric Reasoning」 논문을 찾아서 연구 방법과 한계를 설명해 줘.');
    expect(onSearch).not.toHaveBeenCalled();
  });

  it('sets the draft aside on 새 질문 and swaps it back with what was written since', async () => {
    renderHome();
    const box = () => screen.getByRole('textbox', { name: '논문 검색' });
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    press('새 질문');
    expect(screen.queryByRole('complementary', { name: '보관한 초안' })).toBeNull();
    fireEvent.change(box(), { target: { value: '첫 질문' } });
    press('새 질문');
    expect(box()).toHaveValue('');
    // A second press has nothing to keep and must not wipe the shelf.
    press('새 질문');
    fireEvent.change(box(), { target: { value: '둘째 질문' } });
    expect(screen.getByRole('complementary', { name: '보관한 초안' })).toHaveTextContent('첫 질문');
    press('이어서 작성');
    expect(box()).toHaveValue('첫 질문');
    expect(screen.getByRole('complementary', { name: '보관한 초안' })).toHaveTextContent('둘째 질문');
  });

  it('keeps every draft, and restores one with its own source after another offer', () => {
    const source = { kind: 'bookmark', id: 'selected', title: '연구 근거' };
    render(<MemoryRouter initialEntries={[{ pathname: '/', state: { researchDraft: '첫 질문', researchRef: source } }]}>
      <HomeWorkspace attemptedQuery="" onSearch={vi.fn()} guidanceMessage={null} guidanceSticky={false} onQueryChange={vi.fn()} />
    </MemoryRouter>);
    const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
    const box = () => screen.getByRole('textbox', { name: '논문 검색' });
    const shelf = () => screen.queryByRole('complementary', { name: '보관한 초안' });
    press('새 질문');
    fireEvent.change(box(), { target: { value: '둘째 질문' } });
    press(/같은 질문으로 새 검색/);
    expect(shelf()).toBeNull(); // one offer at a time
    press('새 질문');
    expect(shelf()).toHaveTextContent('보관한 초안 3개둘째 질문');
    press('이어서 작성');
    press('새 질문');
    press('보관한 초안 삭제');
    expect(shelf()).toHaveTextContent('보관한 초안 2개graph retrieval');
    press('보관한 초안 삭제');
    press('이어서 작성');
    expect(box()).toHaveValue('첫 질문');
    expect(screen.getByRole('group', { name: '이번 질문의 근거' })).toHaveTextContent('연구 근거');
    expect(shelf()).toBeNull();
  });

  it('keeps a replaced draft with its source across a remount, for this account only', () => {
    const source = { kind: 'bookmark', id: 'selected', title: '연구 근거' };
    const view = <MemoryRouter initialEntries={[{ pathname: '/', state: { researchDraft: '연구 요약', researchRef: source } }]}>
      <HomeWorkspace attemptedQuery="" onSearch={vi.fn()} guidanceMessage={null} guidanceSticky={false} onQueryChange={vi.fn()} />
    </MemoryRouter>;
    const first = render(view);
    fireEvent.click(screen.getByRole('button', { name: /같은 질문으로 새 검색/ }));
    fireEvent.click(screen.getByRole('button', { name: '가져온 질문으로 교체' }));
    expect(screen.queryByRole('group', { name: '이번 질문의 근거' })).toBeNull();
    first.unmount();

    localStorage.setItem('username', 'someone-else');
    const other = render(<MemoryRouter><HomeWorkspace attemptedQuery="" onSearch={vi.fn()} guidanceMessage={null}
      guidanceSticky={false} onQueryChange={vi.fn()} /></MemoryRouter>);
    expect(screen.queryByRole('complementary', { name: '보관한 초안' })).toBeNull();
    other.unmount();

    localStorage.setItem('username', 'jiseong');
    renderHome();
    fireEvent.click(screen.getByRole('button', { name: '이어서 작성' }));
    expect(screen.getByRole('textbox')).toHaveValue('연구 요약');
    expect(screen.getByRole('group', { name: '이번 질문의 근거' })).toHaveTextContent('연구 근거');
  });

  it('opens the drawer on 닫기 and shuts out everything behind it, skip link included', () => {
    render(<><a href="#main">본문 바로가기</a><MemoryRouter><HomeWorkspace attemptedQuery="" onSearch={vi.fn()}
      guidanceMessage={null} guidanceSticky={false} onQueryChange={vi.fn()} /></MemoryRouter></>);
    const skip = screen.getByText('본문 바로가기');
    // Vitest loads the CSS, which hides the drawer button at desktop width; include hidden elements.
    const menu = screen.getByLabelText('메뉴 열기');
    fireEvent.click(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    // Not 새 질문: a second Enter must not touch the draft.
    expect(screen.getByLabelText('메뉴 닫기')).toHaveFocus();
    expect(skip.inert).toBe(true);
    expect(document.querySelector<HTMLElement>('main')!.inert).toBe(true);
    expect(document.querySelector<HTMLElement>('#home-sidebar')!.inert).toBeFalsy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(skip.inert).toBe(false);
  });

  it('gives guests the research navigation and a direct sample home without account blocks', async () => {
    authState.isAuthenticated = false;
    renderHome();

    expect(screen.getByRole('navigation', { name: '주요 메뉴' })).toBeTruthy();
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

    expect(await screen.findByRole('link', { name: /딥리뷰 · 진행 중/ })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '논문 검색' })).toBeTruthy();
    expect(screen.queryByText('Dynamic Graph RAG with Event-Centric Reasoning')).toBeNull();
  });

  it('lists saved conversations in the sidebar instead of device searches', async () => {
    vi.mocked(fetchMyConversations).mockResolvedValueOnce([
      { id: 'conv-9', title: 'LightRAG 비교', updated_at: new Date().toISOString(), turn_count: 2, last_intent: 'search' },
    ]);
    renderHome();
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    const link = await within(nav).findByRole('link', { name: /LightRAG 비교/ });
    expect(link.getAttribute('href')).toBe('/c/conv-9');
    expect(within(nav).queryByText('graph retrieval augmented generation')).toBeNull();
  });

  it('continues the actual conversation and opens the saved papers', async () => {
    vi.mocked(fetchMyConversations).mockClear().mockResolvedValueOnce([
      { id: 'd9', title: '실험 범위', last_intent: 'search', updated_at: new Date().toISOString(), turn_count: 3 },
    ]);
    sessionStorage.setItem('jh.composerDraft:reply:jiseong:/c/d9', '조건별 차이는?');
    renderHome();
    const main = within(screen.getByRole('main'));
    expect(await main.findByRole('link', { name: /실험 범위.*조건별 차이는/ })).toHaveAttribute('href', '/c/d9');
    expect(main.getByRole('link', { name: /저장한 논문 열기/ })).toHaveAttribute('href', '/mypage?library=saved');
    expect(fetchMyConversations).toHaveBeenCalledTimes(1);
  });

  it('shows the starter examples only once an empty history is confirmed', async () => {
    const heading = () => screen.queryByRole('heading', { name: '집현전에 이런 걸 맡겨 보세요' });
    const empty = () => {
      localStorage.removeItem('jh.recentSearches:jiseong');
      vi.mocked(getBookmarks).mockResolvedValueOnce({ bookmarks: [] });
      vi.mocked(fetchMyReviewSessions).mockResolvedValueOnce({ sessions: [], total: 0 });
    };
    empty();
    renderHome();
    expect(heading()).toBeNull(); // still loading
    expect(await screen.findByRole('heading', { name: '집현전에 이런 걸 맡겨 보세요' })).toBeVisible();
    cleanup();

    empty();
    vi.mocked(fetchMyConversations).mockRejectedValueOnce(new Error('unavailable'));
    renderHome();
    expect(await screen.findByText('대화 기록을 불러오지 못했어요.')).toBeVisible();
    expect(heading()).toBeNull();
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
    fireEvent.click(screen.getByRole('button', { name: /같은 질문으로 새 검색/ }));
    fireEvent.click(screen.getByRole('button', { name: '현재 초안에 추가' }));
    expect(screen.getByRole('group', { name: '이번 질문의 근거' })).toHaveTextContent('연구 근거');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(onSearch).toHaveBeenCalledWith(expect.stringContaining('graph retrieval'), source);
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

  it('scrolls the history between a fixed 새 질문 button and a pinned account footer', async () => {
    renderHome();
    const nav = screen.getByRole('navigation', { name: '주요 메뉴' });
    await within(nav).findByText('GRAG');
    const children = [...nav.children];
    const scroll = nav.querySelector('.home-sidebar-scroll')!;
    const account = nav.querySelector('.home-account')!;
    // Brand, new-research action, scrolling history, then account stay in focus order.
    expect(children.at(-1)?.className).toBe('home-account');
    expect(scroll.contains(within(nav).getByText('GRAG'))).toBe(true);
    expect(scroll.contains(account)).toBe(false);
    expect(getComputedStyle(scroll).overflowY).toBe('auto');
  });

  it('opens account actions from the user card and explains the token before copying it', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    localStorage.setItem('access_token', 'jwt');
    renderHome();
    const account = within(document.querySelector('.home-account') as HTMLElement);
    expect(document.querySelector('.home-account-avatar')!.textContent).toBe('JI');
    expect(account.getByText('연구자')).toBeTruthy();
    expect(account.queryByRole('button', { name: '로그아웃' })).toBeNull();
    fireEvent.click(account.getByRole('button', { name: /계정 메뉴/ }));
    expect(account.queryByRole('link', { name: '관리자 페이지' })).toBeNull();
    expect(account.getByRole('link', { name: '블로그' })).toHaveAttribute('href', '/blog');
    fireEvent.click(account.getByRole('button', { name: /에이전트 연결/ }));
    expect(writeText).not.toHaveBeenCalled();
    const dialog = within(screen.getByRole('dialog', { name: '에이전트 연결' }));
    expect(dialog.getByRole('button', { name: '닫기' })).toHaveFocus();
    fireEvent.click(dialog.getByRole('button', { name: '로그인 토큰 복사' }));
    expect(writeText).toHaveBeenCalledWith('jwt');
    fireEvent.click(dialog.getByRole('button', { name: '닫기' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(account.getByRole('button', { name: '로그아웃' }));
    expect(authState.logout).toHaveBeenCalled();
  });

  it('labels an admin account 관리자', () => {
    authState.userRole = 'admin';
    renderHome();
    const account = within(document.querySelector('.home-account') as HTMLElement);
    expect(account.getByText('관리자')).toBeTruthy();
    fireEvent.click(account.getByRole('button', { name: /계정 메뉴/ }));
    expect(account.getByRole('link', { name: '관리자 페이지' })).toHaveAttribute('href', '/admin');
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
