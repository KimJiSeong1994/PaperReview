import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import MyPage from '../components/MyPage';
import { createConversation } from '../api/conversations';

// MyPage is wiring; every panel and hook is replaced so the test sees only the
// wiring: which tab renders, what the URL says, what the report is handed.
const bm = {
  bookmarks: [], filteredBookmarks: [], topicGroups: {}, allTopics: [],
  selectedBookmark: null, bookmarkDetail: null, loadingBookmarks: false, loadingDetail: false,
  selectedIds: new Set<string>(), searchQuery: '', allNotesMode: false, topicAccordionOpen: {},
  loadBookmarks: vi.fn(), setBookmarks: vi.fn(), setBookmarkDetail: vi.fn(), handleSelectBookmark: vi.fn(),
};
const hl = { initFromDetail: vi.fn(), setHighlightPopover: vi.fn(), userHighlights: [], sortedHighlights: [] };
const reportSpy = vi.hoisted(() => vi.fn());

vi.mock('../hooks/useBookmarks', () => ({ useBookmarks: () => bm }));
vi.mock('../hooks/useHighlights', () => ({ useHighlights: () => hl }));
vi.mock('../hooks/useExploration', () => ({ useExploration: () => ({}) }));
vi.mock('../components/mypage/BookmarkSidebar', () => ({ default: () => <div data-testid="sidebar" /> }));
vi.mock('../components/mypage/ReportViewer', () => ({
  default: (props: Record<string, unknown>) => { reportSpy(props); return <div data-testid="report" />; },
}));
vi.mock('../components/conversation/ReviewTab', () => ({
  default: ({ sessionId }: { sessionId: string }) => <div data-testid="direct-review">{sessionId}</div>,
}));
vi.mock('../components/AgentKeyButton', () => ({ default: () => null }));
vi.mock('../api/conversations', () => ({ createConversation: vi.fn() }));

function Probe() {
  const location = useLocation();
  return <output data-testid="probe">{location.pathname}{location.search}|{location.state === null ? 'null' : 'state'}</output>;
}

function StateProbe() {
  const location = useLocation();
  return <output data-testid="state-probe">{JSON.stringify({ pathname: location.pathname, state: location.state })}</output>;
}

const renderAt = (entry: string | { pathname: string; search?: string; state: unknown }) => render(
  <MemoryRouter initialEntries={[entry]}>
    <MyPage onBack={() => {}} />
    <Probe />
  </MemoryRouter>,
);

beforeEach(() => { vi.clearAllMocks(); });

describe('MyPage 대화에서 열기', () => {
  it('starts a conversation about the selected bookmark and opens it with the run flag and its review', async () => {
    Object.assign(bm, {
      selectedBookmark: { id: 'bm_1', title: 'GraphRAG 서베이', session_id: 'rev-bm' },
      bookmarkDetail: { id: 'bm_1', title: 'GraphRAG 서베이', papers: [] },
    });
    vi.mocked(createConversation).mockResolvedValue({ id: 'conv-9', title: 't', turn_id: 'u' });
    try {
      render(
        <MemoryRouter initialEntries={['/mypage']}>
          <Routes>
            <Route path="/mypage" element={<MyPage onBack={() => {}} />} />
            <Route path="/c/:id" element={<StateProbe />} />
          </Routes>
        </MemoryRouter>,
      );
      await screen.findByTestId('report');
      const props = reportSpy.mock.calls.at(-1)![0] as { onOpenInConversation: () => Promise<void> };
      await act(async () => { await props.onOpenInConversation(); });
      expect(createConversation).toHaveBeenCalledWith('북마크 "GraphRAG 서베이"의 리포트를 바탕으로 이야기해 줘', { kind: 'bookmark', id: 'bm_1' });
      const handed = JSON.parse(screen.getByTestId('state-probe').textContent!);
      expect(handed).toEqual({ pathname: '/c/conv-9', state: { run: true, openReview: 'rev-bm', openReviewTitle: 'GraphRAG 서베이' } });
    } finally {
      Object.assign(bm, { selectedBookmark: null, bookmarkDetail: null });
    }
  });

  it('hands the report an inline error when the conversation cannot be created', async () => {
    Object.assign(bm, {
      selectedBookmark: { id: 'bm_1', title: 'GraphRAG 서베이' },
      bookmarkDetail: { id: 'bm_1', title: 'GraphRAG 서베이', papers: [] },
    });
    vi.mocked(createConversation).mockRejectedValue(new Error('503'));
    try {
      renderAt('/mypage');
      await screen.findByTestId('report');
      const props = reportSpy.mock.calls.at(-1)![0] as { onOpenInConversation: () => Promise<void> };
      await act(async () => { await props.onOpenInConversation(); });
      expect(reportSpy.mock.calls.at(-1)![0]).toMatchObject({
        conversationError: '대화를 시작하지 못했어요. 잠시 후 다시 시도해 주세요.',
        openingConversation: false,
      });
    } finally {
      Object.assign(bm, { selectedBookmark: null, bookmarkDetail: null });
    }
  });
});

describe('MyPage view wiring', () => {
  it('sends the old ?tab=curriculum link on to the curriculum route without fetching first', async () => {
    // Rendered through routes, as in the app: the redirect swaps the page out,
    // so MyPage must not have asked for bookmarks on its way to the exit.
    render(
      <MemoryRouter initialEntries={['/mypage?tab=curriculum']}>
        <Routes>
          <Route path="/mypage" element={<MyPage onBack={() => {}} />} />
          <Route path="/curriculum" element={<div data-testid="curriculum-route" />} />
        </Routes>
        <Probe />
      </MemoryRouter>,
    );
    await screen.findByTestId('curriculum-route');
    expect(screen.getByTestId('probe')).toHaveTextContent('/curriculum|null');
    expect(bm.loadBookmarks).not.toHaveBeenCalled();
  });

  it('shows the bookmark view without a tablist, keeping the 커리큘럼 link', async () => {
    renderAt('/mypage');
    await screen.findByTestId('report');
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByText('기억')).toBeNull();
    expect(screen.getByRole('link', { name: '커리큘럼' })).toHaveAttribute('href', '/curriculum');
    expect(screen.getByRole('link', { name: '내 연구로' })).toHaveAttribute('href', '/mypage?library=history');
    const view = screen.getByRole('region', { name: '북마크' });
    expect(view).toContainElement(screen.getByTestId('sidebar'));
    expect(view).toContainElement(screen.getByTestId('report'));
    expect(bm.loadBookmarks).toHaveBeenCalledTimes(1);
  });

  it.each(['/mypage?tab=memory', '/mypage?tab=papers'])('opens the bookmark view for an old %s link', async (entry) => {
    renderAt(entry);
    expect(await screen.findByTestId('report')).toBeVisible();
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '집현전이 기억하는 것' })).toBeNull();
  });

  it('resolves an exact review session to its bookmark and canonical bookmark URL', async () => {
    const reviewBookmark = { id: 'bm-review', title: 'Review', session_id: 'rev-2' };
    Object.assign(bm, { bookmarks: [reviewBookmark] });
    bm.handleSelectBookmark.mockResolvedValue({ detail: {}, notes: '', highlights: [] });
    try {
      renderAt('/mypage?review=rev-2');
      await waitFor(() => expect(bm.handleSelectBookmark).toHaveBeenCalledWith(reviewBookmark));
      expect(screen.getByTestId('probe')).toHaveTextContent('/mypage?bookmark=bm-review|');
      expect(screen.getByRole('link', { name: '딥리뷰로' })).toHaveAttribute('href', '/mypage?library=reviews');
    } finally {
      Object.assign(bm, { bookmarks: [] });
    }
  });

  it('opens an exact review even when it has no bookmark yet', async () => {
    Object.assign(bm, { bookmarks: [], loadingBookmarks: false });
    renderAt('/mypage?review=review-only');
    expect(await screen.findByTestId('direct-review')).toHaveTextContent('review-only');
    expect(screen.queryByTestId('sidebar')).toBeNull();
    expect(screen.getByRole('link', { name: '딥리뷰로' })).toHaveAttribute('href', '/mypage?library=reviews');
  });

  it('offers the same collapsed list on a direct link to a saved paper', async () => {
    const paper = { id: 'direct', title: '논문' };
    Object.assign(bm, { bookmarks: [paper], selectedBookmark: paper });
    bm.handleSelectBookmark.mockResolvedValue({ detail: {}, notes: '', highlights: [] });
    try {
      renderAt('/mypage?bookmark=direct');
      // CSS reveals this control only at mobile widths. jsdom uses desktop media rules.
      const toggle = await screen.findByText('저장 목록 펼치기');
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
    } finally {
      Object.assign(bm, { bookmarks: [], selectedBookmark: null });
    }
  });

  it('returns a library bookmark to saved materials without storing the search query', async () => {
    renderAt({
      pathname: '/mypage',
      search: '?bookmark=bm-1',
      state: { fromLibrary: 'saved' },
    });
    expect(await screen.findByRole('link', { name: '저장 자료로' })).toHaveAttribute(
      'href',
      '/mypage?library=saved',
    );
    expect(screen.getByTestId('probe')).toHaveTextContent('/mypage?bookmark=bm-1|state');
  });

  it('opens one bookmark memo once and keeps the library return context', async () => {
    Object.assign(bm, {
      selectedBookmark: { id: 'bm-1', title: 'Saved', session_id: '' },
      bookmarkDetail: { id: 'bm-1', title: 'Saved', papers: [] },
    });
    try {
      renderAt({
        pathname: '/mypage',
        search: '?bookmark=bm-1',
        state: { fromLibrary: 'saved', libraryContext: { threadId: 'c1' }, openNotes: true },
      });
      await screen.findByTestId('report');
      const props = reportSpy.mock.calls.at(-1)![0] as { openNotes: boolean; onOpenNotesConsumed: () => void };
      expect(props.openNotes).toBe(true);
      act(() => props.onOpenNotesConsumed());
      await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('/mypage?bookmark=bm-1|state'));
      expect(screen.getByRole('link', { name: '저장 자료로' })).toHaveAttribute('href', '/mypage?library=saved');
      expect(reportSpy.mock.calls.at(-1)![0]).toMatchObject({ openNotes: false });
    } finally {
      Object.assign(bm, { selectedBookmark: null, bookmarkDetail: null });
    }
  });

  it('hands the report the real popover setter instead of a no-op', async () => {
    renderAt('/mypage');
    await screen.findByTestId('report');
    expect(reportSpy.mock.lastCall![0].setHighlightPopover).toBe(hl.setHighlightPopover);
  });
});
