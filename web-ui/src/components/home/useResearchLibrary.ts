import { useEffect, useMemo, useState } from 'react';
import { getBookmarks, setBookmarkConversation } from '../../api/bookmarks';
import { fetchMyConversations } from '../../api/conversations';
import { fetchMyReviewSessions, type ReviewSessionSummary } from '../../api/me';
import type { ConversationSummary } from '../../types';
import type { Bookmark } from '../mypage/types';

async function history(signal: AbortSignal, full: boolean, initial: ConversationSummary[] = [], targets?: Set<string>) {
  const rows = [...initial];
  const ids = new Set(rows.map(item => item.id));
  let offset = rows.length;
  while (!signal.aborted) {
    const page = await fetchMyConversations(100, signal, true, offset);
    const more = page.filter(row => !ids.has(row.id));
    more.forEach(row => {
      ids.add(row.id);
      targets?.delete(row.id);
    });
    rows.push(...more);
    offset += page.length; // Advance by the raw page, not the de-duplicated result.
    if (!full || !more.length || page.length < 100 || targets?.size === 0) break;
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

// Resolve explicit bookmark links against the authenticated active list. A name or
// stale id alone is insufficient to link a paper to a thread. Stop after the last match.
function useLinkedHistory(full: boolean, bookmarks?: Bookmark[]) {
  const recent = useSource(history, full);
  const first = recent.data;
  const targets = useMemo(() => {
    if (full || first?.length !== 100 || !bookmarks) return null;
    const missing = new Set<string>();
    for (const bookmark of bookmarks) {
      if (bookmark.manual_conversation_id) missing.add(bookmark.manual_conversation_id);
      for (const id of bookmark.source_conversation_ids ?? []) missing.add(id);
    }
    first.forEach(thread => missing.delete(thread.id));
    return missing.size ? missing : null;
  }, [first, full, bookmarks]);
  const [result, setResult] = useState<{
    first: ConversationSummary[]; targets: Set<string>; rows?: ConversationSummary[];
  }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!first || !targets || recent.status !== 'ready') return;
    const controller = new AbortController();
    history(controller.signal, true, first, new Set(targets)).then(rows => {
      if (!controller.signal.aborted) setResult({ first, targets, rows });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ first, targets });
    });
    return () => controller.abort();
  }, [first, targets, recent.status, attempt]);

  const match = result?.first === first && result?.targets === targets ? result : undefined;
  const linkStatus = !targets || match?.rows ? 'ready' : match ? 'error' : 'loading';
  const retryLinks = () => { setResult(undefined); setAttempt(n => n + 1); };
  return { ...recent, data: match?.rows ?? first, linkStatus, retryLinks };
}

export function useResearchLibrary(full = false, recentOnly = false) {
  const bookmarks = useSource(saved);
  const threads = useLinkedHistory(full && !recentOnly, recentOnly ? undefined : bookmarks.data);
  async function linkBookmark(bookmarkId: string, conversationId: string | null) {
    await setBookmarkConversation(bookmarkId, conversationId);
    bookmarks.setData(list => list?.map(item => item.id === bookmarkId
      ? { ...item, manual_conversation_id: conversationId } : item));
  }
  return { history: threads, saved: bookmarks, reviews: useSource(reviews, full), linkBookmark };
}
