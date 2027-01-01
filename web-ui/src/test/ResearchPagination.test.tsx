import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBookmarks } from '../api/bookmarks';
import { fetchMyConversations } from '../api/conversations';
import { fetchMyReviewSessions } from '../api/me';
import { useResearchLibrary } from '../components/home/useResearchLibrary';

vi.mock('../api/bookmarks', () => ({
  getBookmarks: vi.fn(), setBookmarkConversation: vi.fn(),
}));
vi.mock('../api/conversations', () => ({ fetchMyConversations: vi.fn() }));
vi.mock('../api/me', () => ({ fetchMyReviewSessions: vi.fn() }));

const thread = (id: number) => ({
  id: `thread-${id}`, title: `Thread ${id}`, updated_at: '2026-12-28', turn_count: 2, last_intent: null,
});
const review = (id: number) => ({
  session_id: `review-${id}`, title: `Review ${id}`, status: 'completed', progress: null,
  num_papers: 1, created_at: '2026-12-28',
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [] });
  vi.mocked(fetchMyReviewSessions).mockResolvedValue({ sessions: [], total: 0 });
});

describe('research library pagination', () => {
  it('defers older conversations until project management opens in the lab', async () => {
    vi.mocked(fetchMyConversations).mockImplementation(async (_limit, _signal, _links, offset = 0) =>
      offset ? [thread(100)] : Array.from({ length: 100 }, (_, i) => thread(i)));
    vi.mocked(fetchMyReviewSessions).mockImplementation(async (_limit, _signal, offset = 0) => ({
      sessions: offset ? [review(1)] : [review(0)], total: 2,
    }));
    const { result, rerender } = renderHook((recent: boolean) => useResearchLibrary(true, recent), { initialProps: true });
    await waitFor(() => expect(result.current.reviews.data?.sessions).toHaveLength(2));
    expect(result.current.history.data).toHaveLength(100);
    expect(fetchMyConversations).toHaveBeenCalledTimes(1);
    rerender(false);
    await waitFor(() => expect(result.current.history.data).toHaveLength(101));
    expect(fetchMyReviewSessions).toHaveBeenCalledTimes(2);
  });

  it('advances by raw conversation page length across a duplicate boundary', async () => {
    vi.mocked(fetchMyConversations).mockImplementation(async (_limit, _signal, _links, offset = 0) => {
      if (offset === 0) return Array.from({ length: 100 }, (_, id) => thread(id));
      if (offset === 100) return Array.from({ length: 100 }, (_, index) => thread(index + 99));
      if (offset === 200) return [thread(199)];
      return [];
    });
    const { result } = renderHook(() => useResearchLibrary(true));
    await waitFor(() => expect(result.current.history.status).toBe('ready'));
    expect(result.current.history.data).toHaveLength(200);
    expect(new Set(result.current.history.data?.map(item => item.id)).size).toBe(200);
    expect(vi.mocked(fetchMyConversations).mock.calls.map(call => call[3] ?? 0)).toEqual([0, 100, 200]);
  });

  it('stops when a server ignores the conversation offset', async () => {
    const page = Array.from({ length: 100 }, (_, id) => thread(id));
    vi.mocked(fetchMyConversations).mockResolvedValue(page);
    const { result } = renderHook(() => useResearchLibrary(true));
    await waitFor(() => expect(result.current.history.status).toBe('ready'));
    expect(result.current.history.data).toHaveLength(100);
    expect(fetchMyConversations).toHaveBeenCalledTimes(2);
  });

  it('advances review offsets independently of duplicate sessions', async () => {
    vi.mocked(fetchMyConversations).mockResolvedValue([]);
    vi.mocked(fetchMyReviewSessions).mockImplementation(async (_limit, _signal, offset = 0) => {
      if (offset === 0) return { sessions: Array.from({ length: 20 }, (_, id) => review(id)), total: 41 };
      if (offset === 20) return { sessions: Array.from({ length: 20 }, (_, index) => review(index + 19)), total: 41 };
      return { sessions: [review(39), review(40)], total: 41 };
    });
    const { result } = renderHook(() => useResearchLibrary(true));
    await waitFor(() => expect(result.current.reviews.status).toBe('ready'));
    expect(result.current.reviews.data?.sessions).toHaveLength(41);
    expect(vi.mocked(fetchMyReviewSessions).mock.calls.map(call => call[2] ?? 0)).toEqual([0, 20, 40]);
  });

  it('continues after a short review page while the authoritative total has more', async () => {
    vi.mocked(fetchMyConversations).mockResolvedValue([]);
    vi.mocked(fetchMyReviewSessions).mockImplementation(async (_limit, _signal, offset = 0) => (
      offset === 0
        ? { sessions: [review(0)], total: 2 }
        : { sessions: [review(1)], total: 2 }
    ));
    const { result } = renderHook(() => useResearchLibrary(true));
    await waitFor(() => expect(result.current.reviews.status).toBe('ready'));
    expect(result.current.reviews.data?.sessions.map(item => item.session_id)).toEqual(['review-0', 'review-1']);
    expect(vi.mocked(fetchMyReviewSessions).mock.calls.map(call => call[2] ?? 0)).toEqual([0, 1]);
  });

  it('reports a failed source and retries only that source', async () => {
    vi.mocked(fetchMyConversations).mockRejectedValueOnce(new Error('temporary')).mockResolvedValueOnce([thread(1)]);
    const { result } = renderHook(() => useResearchLibrary(true));
    await waitFor(() => expect(result.current.history.status).toBe('error'));
    expect(result.current.saved.status).toBe('ready');
    expect(result.current.reviews.status).toBe('ready');
    act(() => result.current.history.reload());
    await waitFor(() => expect(result.current.history.status).toBe('ready'));
    expect(result.current.history.data?.map(item => item.id)).toEqual(['thread-1']);
    expect(fetchMyConversations).toHaveBeenCalledTimes(2);
    expect(getBookmarks).toHaveBeenCalledTimes(1);
    expect(fetchMyReviewSessions).toHaveBeenCalledTimes(1);
  });
});
