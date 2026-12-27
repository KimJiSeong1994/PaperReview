import { useEffect, useState } from 'react';
import { getBookmarks, setBookmarkConversation } from '../../api/bookmarks';
import { fetchMyConversations } from '../../api/conversations';
import { fetchMyReviewSessions } from '../../api/me';
import type { Bookmark } from '../mypage/types';

const history = (signal: AbortSignal) => fetchMyConversations(100, signal, true);
const saved = async (signal: AbortSignal): Promise<Bookmark[]> => (await getBookmarks(signal, true)).bookmarks;
const reviews = (signal: AbortSignal) => fetchMyReviewSessions(20, signal);

// A slow or failed source must not delay the others or force them to refetch.
function useSource<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    load(signal).then(result => {
      if (signal.aborted) return;
      setData(result);
      setStatus('ready');
    }).catch(() => {
      if (!signal.aborted) setStatus('error');
    });
    return () => controller.abort();
  }, [attempt, load]);

  function reload() {
    setStatus('loading');
    setAttempt(value => value + 1);
  }

  return { data, status, reload, setData };
}

export function useResearchLibrary() {
  const bookmarks = useSource(saved);
  async function linkBookmark(bookmarkId: string, conversationId: string | null) {
    await setBookmarkConversation(bookmarkId, conversationId);
    bookmarks.setData(list => list?.map(item => item.id === bookmarkId
      ? { ...item, manual_conversation_id: conversationId } : item));
  }
  return { history: useSource(history), saved: bookmarks, reviews: useSource(reviews), linkBookmark };
}
