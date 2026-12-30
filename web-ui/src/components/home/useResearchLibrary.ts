import { useEffect, useState } from 'react';
import { getBookmarks, setBookmarkConversation } from '../../api/bookmarks';
import { fetchMyConversations } from '../../api/conversations';
import { fetchMyReviewSessions, type ReviewSessionSummary } from '../../api/me';
import type { ConversationSummary } from '../../types';
import type { Bookmark } from '../mypage/types';

async function history(signal: AbortSignal, full: boolean) {
  const rows: ConversationSummary[] = [];
  const ids = new Set<string>();
  let offset = 0;
  while (!signal.aborted) {
    const page = await fetchMyConversations(100, signal, true, offset);
    const more = page.filter(row => !ids.has(row.id));
    more.forEach(row => ids.add(row.id));
    rows.push(...more);
    offset += page.length; // Advance by the raw page, not the de-duplicated result.
    if (!full || page.length < 100 || more.length === 0) break;
  }
  return rows;
}

const saved = async (signal: AbortSignal): Promise<Bookmark[]> => (await getBookmarks(signal, true)).bookmarks;

async function reviews(signal: AbortSignal, full: boolean) {
  const sessions = new Map<string, ReviewSessionSummary>();
  let offset = 0;
  let total = 0;
  while (!signal.aborted) {
    const page = await fetchMyReviewSessions(20, signal, offset);
    total = page.total;
    const previousSize = sessions.size;
    page.sessions.forEach(item => sessions.set(item.session_id, item));
    const added = sessions.size - previousSize;
    offset += page.sessions.length;
    // Review pages carry an authoritative total, so a short page is not an
    // end marker. Continue until total; stop only on empty/repeated pages.
    if (!full || offset >= total || page.sessions.length === 0 || added === 0) break;
  }
  return { sessions: Array.from(sessions.values()), total };
}

// A slow or failed source must not delay the others or force them to refetch.
function useSource<T>(load: (signal: AbortSignal, full: boolean) => Promise<T>, full = false) {
  const [data, setData] = useState<T>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [loadedFull, setLoadedFull] = useState(full);
  if (loadedFull !== full) {
    setLoadedFull(full);
    setStatus('loading');
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    load(signal, full).then(result => {
      if (signal.aborted) return;
      setData(result);
      setStatus('ready');
    }).catch(() => {
      if (!signal.aborted) setStatus('error');
    });
    return () => controller.abort();
  }, [attempt, load, full]);

  function reload() {
    setStatus('loading');
    setAttempt(value => value + 1);
  }

  return { data, status, reload, setData };
}

export function useResearchLibrary(full = false) {
  const bookmarks = useSource(saved);
  async function linkBookmark(bookmarkId: string, conversationId: string | null) {
    await setBookmarkConversation(bookmarkId, conversationId);
    bookmarks.setData(list => list?.map(item => item.id === bookmarkId
      ? { ...item, manual_conversation_id: conversationId } : item));
  }
  return { history: useSource(history, full), saved: bookmarks, reviews: useSource(reviews, full), linkBookmark };
}
