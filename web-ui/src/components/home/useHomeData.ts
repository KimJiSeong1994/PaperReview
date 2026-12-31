import { useCallback, useEffect, useState } from 'react';
import { fetchBlogPosts } from '../../api/blog';
import { getBookmarks } from '../../api/bookmarks';
import { fetchMyReviewSessions, type ReviewSessionSummary } from '../../api/me';
import { fetchSampleConversations } from '../../api/samples';
import { fetchMyConversations } from '../../api/conversations';
import type { ConversationSummary, SampleSummary } from '../../types';
import {
  fetchRecommendationNotifications,
  type RecommendationNotificationResponse,
} from '../../api/recommendations';
import type { Bookmark } from '../mypage/types';

export interface HomeBlogPost {
  slug: string;
  title: string;
  updated_at?: string | null;
}

export interface HomeData {
  recommendations: RecommendationNotificationResponse | null;
  recommendationsFailed: boolean;
  conversations: ConversationSummary[];
  historyLoading: boolean;
  failedSections: string[];
  reloadHistory: () => void;
  expanded: boolean;
  expand: (expanded: boolean) => void;
  bookmarks: Bookmark[];
  reviewSessions: ReviewSessionSummary[];
  posts: HomeBlogPost[];
  /** Guests only: sample conversations they can read without signing in. */
  samples: SampleSummary[];
  reloadRecommendations: () => void;
}

const asBookmarks = (raw: unknown): Bookmark[] => {
  if (Array.isArray(raw)) return raw as Bookmark[];
  const list = (raw as { bookmarks?: unknown } | null)?.bookmarks;
  return Array.isArray(list) ? (list as Bookmark[]) : [];
};

const asPosts = (raw: unknown): HomeBlogPost[] => {
  const list = Array.isArray(raw) ? raw : (raw as { posts?: unknown } | null)?.posts;
  return Array.isArray(list)
    ? list.filter((post): post is HomeBlogPost => (
      typeof post === 'object' && post !== null
      && typeof (post as HomeBlogPost).slug === 'string'
      && typeof (post as HomeBlogPost).title === 'string'
    ))
    : [];
};

const loadThreads = (signal: AbortSignal) => fetchMyConversations(20, signal);
const loadReviews = async (signal: AbortSignal) => (await fetchMyReviewSessions(5, signal)).sessions ?? [];
const loadBookmarks = async () => asBookmarks(await getBookmarks());

function useMemberList<T>(owner: string | null, load: (signal: AbortSignal) => Promise<T[]>, retry: number) {
  const [result, setResult] = useState<{ owner: string; items: T[]; failed: boolean; retry: number }>();
  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    load(controller.signal).then(items => {
      if (!controller.signal.aborted) setResult({ owner, items, failed: false, retry });
    }).catch(() => {
      if (!controller.signal.aborted) setResult(old => ({
        owner, items: old?.owner === owner ? old.items : [], failed: true, retry,
      }));
    });
    return () => controller.abort();
  }, [owner, load, retry]);
  const current = result?.owner === owner ? result : undefined;
  return { items: current?.items ?? [], loading: !!owner && current?.retry !== retry, failed: current?.failed };
}

/**
 * Everything the home needs beyond the search box. Each request fails on its
 * own: a missing block renders its empty state instead of hiding the page.
 */
export function useHomeData(isAuthenticated: boolean, owner: string | null): HomeData {
  const [picks, setPicks] = useState<{
    owner: string; data: RecommendationNotificationResponse | null; failed: boolean;
  }>();
  const [historyKey, setHistoryKey] = useState(0);
  const [expanded, expand] = useState(false);
  const member = isAuthenticated ? owner : null;
  const threads = useMemberList(member, loadThreads, historyKey);
  const reviews = useMemberList(member, loadReviews, historyKey);
  const saved = useMemberList(member, loadBookmarks, historyKey);
  const [posts, setPosts] = useState<HomeBlogPost[]>([]);
  const [samples, setSamples] = useState<SampleSummary[]>([]);
  const [recommendationKey, setRecommendationKey] = useState(0);

  const reloadRecommendations = useCallback(() => setRecommendationKey(key => key + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    fetchBlogPosts(undefined, 'paper-review', 1, 2)
      .then(response => { if (!controller.signal.aborted) setPosts(asPosts(response.data)); })
      .catch(() => { /* public block stays empty */ });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (isAuthenticated) return undefined;
    const controller = new AbortController();
    fetchSampleConversations(controller.signal)
      .then(list => { if (!controller.signal.aborted) setSamples(list); })
      .catch(() => { /* the sample block stays empty */ });
    return () => controller.abort();
  }, [isAuthenticated]);

  useEffect(() => {
    if (!member) return undefined;
    const controller = new AbortController();
    fetchRecommendationNotifications(expanded ? 12 : 5, controller.signal)
      .then(response => {
        if (controller.signal.aborted) return;
        setPicks({ owner: member, data: response, failed: false });
      })
      .catch(() => {
        if (!controller.signal.aborted) setPicks(prev => ({
          owner: member, failed: true, data: prev?.owner === member ? prev.data : null,
        }));
      });
    return () => controller.abort();
  }, [recommendationKey, expanded, member]);

  return {
    recommendations: picks?.owner === member ? picks.data : null,
    recommendationsFailed: picks?.owner === member && picks.failed,
    conversations: threads.items,
    historyLoading: threads.loading || reviews.loading || saved.loading,
    failedSections: [threads.failed ? '대화' : '', reviews.failed ? '딥리뷰' : '', saved.failed ? '저장 자료' : ''].filter(Boolean),
    reloadHistory: () => setHistoryKey(key => key + 1),
    bookmarks: saved.items,
    reviewSessions: reviews.items,
    expanded, expand,
    posts,
    samples: isAuthenticated ? [] : samples,
    reloadRecommendations,
  };
}
