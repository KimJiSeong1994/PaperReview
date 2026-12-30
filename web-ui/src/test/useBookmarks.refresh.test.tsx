import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useBookmarks } from '../hooks/useBookmarks';
import { getBookmarks, getBookmarkDetail } from '../api/client';
import type { Bookmark } from '../components/mypage/types';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, getBookmarks: vi.fn(), getBookmarkDetail: vi.fn() };
});

const bookmark: Bookmark = {
  id: 'bm_1', title: 'Graph RAG', session_id: 's1', query: 'graph rag',
  num_papers: 3, created_at: '2026-09-01T00:00:00Z', tags: [], topic: 'RAG',
};
type ListResponse = Awaited<ReturnType<typeof getBookmarks>>;
const list = (bookmarks: Bookmark[]) => ({ bookmarks } as unknown as ListResponse);

beforeEach(() => vi.clearAllMocks());

describe('useBookmarks loading', () => {
  it('ignores a late detail and its memo after a newer selection', async () => {
    let finish!: (detail: { id: string; notes: string }) => void;
    vi.mocked(getBookmarkDetail)
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ id: 'next', notes: '두 번째 메모' });
    const { result } = renderHook(() => useBookmarks());
    let oldRequest!: ReturnType<typeof result.current.handleSelectBookmark>;
    act(() => { oldRequest = result.current.handleSelectBookmark(bookmark); });
    await act(async () => {
      const current = await result.current.handleSelectBookmark({ ...bookmark, id: 'next' });
      expect(current?.notes).toBe('두 번째 메모');
    });
    await act(async () => {
      finish({ id: bookmark.id, notes: '이전 메모' });
      expect(await oldRequest).toBeNull();
    });
    expect(result.current.bookmarkDetail.id).toBe('next');
    expect(result.current.loadingDetail).toBe(false);
  });

  it('clears the previous paper when opening the next paper fails', async () => {
    const { result } = renderHook(() => useBookmarks());
    vi.mocked(getBookmarkDetail).mockResolvedValueOnce({ id: 'bm_1' }).mockRejectedValueOnce(new Error('offline'));
    await act(async () => { await result.current.handleSelectBookmark(bookmark); });
    await act(async () => { await result.current.handleSelectBookmark({ ...bookmark, id: 'other' }); });
    expect(result.current.selectedBookmark?.id).toBe('other');
    expect(result.current.bookmarkDetail).toBeNull();
    expect(result.current.loadingDetail).toBe(false);
  });

  it('opens new topics by default while preserving a collapsed topic override', () => {
    const { result } = renderHook(() => useBookmarks());
    act(() => { result.current.setBookmarks([bookmark]); });
    expect(result.current.topicAccordionOpen.RAG).toBe(true);

    act(() => { result.current.toggleTopicAccordion('RAG'); });
    expect(result.current.topicAccordionOpen.RAG).toBe(false);

    act(() => {
      result.current.setBookmarks([
        bookmark,
        { ...bookmark, id: 'bm_2', topic: 'Memory' },
      ]);
    });
    expect(result.current.topicAccordionOpen).toMatchObject({ RAG: false, Memory: true });
  });

  it('leaves the first request to the page, and a refresh keeps the list on screen', async () => {
    vi.mocked(getBookmarks).mockResolvedValue(list([bookmark]));
    const { result } = renderHook(() => useBookmarks());
    // MyPage's tab effect is the one caller on mount; a second request here doubled it.
    expect(getBookmarks).not.toHaveBeenCalled();

    await act(async () => { await result.current.loadBookmarks(); });
    expect(result.current.bookmarks).toHaveLength(1);
    expect(result.current.loadingBookmarks).toBe(false);

    let resolve!: (value: ListResponse) => void;
    vi.mocked(getBookmarks).mockReturnValueOnce(new Promise<ListResponse>((r) => { resolve = r; }));
    act(() => { void result.current.loadBookmarks(); });
    // The list is still there while the refresh is in flight — no "Loading..." swap.
    expect(result.current.loadingBookmarks).toBe(false);
    expect(result.current.bookmarks).toHaveLength(1);

    await act(async () => { resolve(list([bookmark])); });
    expect(getBookmarks).toHaveBeenCalledTimes(2);
  });

  it('lets one request run at a time, so back-to-back callers cannot race', async () => {
    let resolve!: (value: ListResponse) => void;
    vi.mocked(getBookmarks).mockReturnValueOnce(new Promise<ListResponse>((r) => { resolve = r; }));
    const { result } = renderHook(() => useBookmarks());
    act(() => { void result.current.loadBookmarks(); void result.current.loadBookmarks(); });
    expect(getBookmarks).toHaveBeenCalledTimes(1);
    await act(async () => { resolve(list([bookmark])); });
    expect(result.current.bookmarks).toHaveLength(1);

    vi.mocked(getBookmarks).mockResolvedValueOnce(list([]));
    await act(async () => { await result.current.loadBookmarks(); });
    expect(getBookmarks).toHaveBeenCalledTimes(2);
  });

  it('still shows the loading state when there is nothing on screen yet', async () => {
    let resolve!: (value: ListResponse) => void;
    vi.mocked(getBookmarks).mockReturnValueOnce(new Promise<ListResponse>((r) => { resolve = r; }));
    const { result } = renderHook(() => useBookmarks());
    act(() => { void result.current.loadBookmarks(); });
    expect(result.current.loadingBookmarks).toBe(true);
    await act(async () => { resolve(list([])); });
    expect(result.current.loadingBookmarks).toBe(false);
  });
});
