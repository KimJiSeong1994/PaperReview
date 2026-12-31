import { useState, useRef, useCallback, useEffect } from 'react';
import { getBookmarks, getBookmarkDetail, updateBookmarkTitle } from '../api/client';
import type { HighlightItem } from '../api/client';
import type { Bookmark } from '../components/mypage/types';

export interface BookmarkSelectResult {
  detail: any;
  notes: string;
  highlights: HighlightItem[];
}

/** The saved list behind the reader, and the one item it has open. */
export function useBookmarks() {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [selectedBookmark, setSelectedBookmark] = useState<Bookmark | null>(null);
  const [bookmarkDetail, setBookmarkDetail] = useState<any>(null);
  const [loadingBookmarks, setLoadingBookmarks] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  // A failed change used to reach only the console: the list just did not move.
  const [actionError, setActionError] = useState('');

  // Two responses in flight would race into setBookmarks.
  const loadInFlight = useRef(false);
  const loadBookmarks = async () => {
    if (loadInFlight.current) return;
    loadInFlight.current = true;
    try {
      setLoadError(false);
      if (bookmarks.length === 0) setLoadingBookmarks(true);
      const data = await getBookmarks();
      setBookmarks(data.bookmarks || []);
    } catch (error: any) {
      console.error('Failed to load bookmarks:', error);
      setLoadError(true);
    } finally {
      loadInFlight.current = false;
      setLoadingBookmarks(false);
    }
  };

  const pendingDetail = useRef<AbortController | null>(null);
  useEffect(() => () => pendingDetail.current?.abort(), []);

  const handleSelectBookmark = useCallback(async (bookmark: Bookmark): Promise<BookmarkSelectResult | null> => {
    pendingDetail.current?.abort();
    const controller = new AbortController();
    pendingDetail.current = controller;
    setSelectedBookmark(bookmark);
    setBookmarkDetail(null);
    setLoadingDetail(true);
    try {
      const detail = await getBookmarkDetail(bookmark.id, controller.signal);
      // The caller also initializes the notes editor from this return value.
      if (controller.signal.aborted || detail?.id !== bookmark.id) return null;
      setBookmarkDetail(detail);
      return {
        detail,
        notes: detail.notes || '',
        highlights: detail.highlights || [],
      };
    } catch {
      return null;
    } finally {
      if (!controller.signal.aborted) {
        pendingDetail.current = null;
        setLoadingDetail(false);
      }
    }
  }, []);

  const handleRenameBookmark = useCallback(async (bookmarkId: string, newTitle: string) => {
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    // Optimistic update: reflect immediately in UI
    const rollback = { bookmarks: bookmarks.slice() };
    setBookmarks(prev => prev.map(bm =>
      bm.id === bookmarkId ? { ...bm, title: trimmed } : bm
    ));
    setSelectedBookmark(prev => prev?.id === bookmarkId ? { ...prev, title: trimmed } : prev);
    setBookmarkDetail((prev: any) => prev?.id === bookmarkId ? { ...prev, title: trimmed } : prev);
    try {
      setActionError('');
      await updateBookmarkTitle(bookmarkId, trimmed);
    } catch (error: any) {
      console.error('Failed to rename bookmark:', error);
      setActionError('이름을 바꾸지 못했습니다. 잠시 후 다시 시도해 주세요.');
      // Rollback on failure
      setBookmarks(rollback.bookmarks);
      setSelectedBookmark(prev => {
        const original = rollback.bookmarks.find(bm => bm.id === prev?.id);
        return original ? { ...prev!, title: original.title } : prev;
      });
      setBookmarkDetail((prev: any) => {
        const original = rollback.bookmarks.find(bm => bm.id === prev?.id);
        return original ? { ...prev, title: original.title } : prev;
      });
    }
  }, [bookmarks]);

  const handleExportReport = useCallback(() => {
    if (!bookmarkDetail?.report_markdown) return;
    const blob = new Blob([bookmarkDetail.report_markdown], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(bookmarkDetail.title || 'report').replace(/[^a-zA-Z0-9]/g, '_')}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [bookmarkDetail]);

  return {
    bookmarks, setBookmarks,
    selectedBookmark, bookmarkDetail, setBookmarkDetail,
    loadingBookmarks, loadError, loadingDetail,
    actionError, setActionError,
    handleSelectBookmark, handleRenameBookmark, handleExportReport,
    loadBookmarks,
  };
}
