import type { ReviewSessionSummary } from '../../api/me';
import type { ConversationSummary } from '../../types';
import type { Bookmark } from '../mypage/types';

export const categories = ['history', 'saved', 'reviews'] as const;
export type Category = typeof categories[number];

function related() {
  return { history: new Set<string>(), saved: new Set<string>(), reviews: new Set<string>() };
}

// Intersect every edge with the three lists returned for this account.
// A manual link attaches one bookmark, never every review of the same paper.
export function indexLibrary(threads: ConversationSummary[], saved: Bookmark[], reviews: ReviewSessionSummary[]) {
  const byType = {
    history: new Map(threads.map(t => [t.id, related()])),
    saved: new Map(saved.map(b => [b.id, related()])),
    reviews: new Map(reviews.map(r => [r.session_id, related()])),
  };
  const byPaper = new Map<string, string[]>();
  const reports = new Map<string, string[]>();
  function add(index: Map<string, string[]>, key: string, id: string) {
    const ids = index.get(key) ?? [];
    ids.push(id);
    index.set(key, ids);
  }
  function connect(a: Category, id: string, b: Category, target?: string | null) {
    if (!id || !target) return;
    const first = byType[a].get(id);
    const second = byType[b].get(target);
    if (!first || !second) return;
    first[b].add(target);
    second[a].add(id);
  }

  for (const item of saved) {
    connect('saved', item.id, 'reviews', item.session_id);
    if (item.session_id) add(reports, item.session_id, item.id);
    connect('saved', item.id, 'history', item.manual_conversation_id);
    for (const id of item.source_conversation_ids ?? []) connect('saved', item.id, 'history', id);
    if (item.paper_key && /^(doi|arxiv|provider):.+/.test(item.paper_key)) {
      add(byPaper, item.paper_key, item.id);
    }
  }

  for (const thread of threads) {
    for (const id of thread.bookmark_ids ?? []) connect('history', thread.id, 'saved', id);
    for (const link of thread.review_links ?? []) {
      connect('history', thread.id, 'reviews', link.session_id);
      connect('history', thread.id, 'saved', link.bookmark_id);
      connect('reviews', link.session_id, 'saved', link.bookmark_id);
      // A saved report can outlive its in-memory review session. Keep the
      // conversation-to-bookmark edge without inventing a current review.
      for (const id of reports.get(link.session_id) ?? []) connect('history', thread.id, 'saved', id);
      if (link.paper_key) {
        for (const id of byPaper.get(link.paper_key) ?? []) {
          connect('history', thread.id, 'saved', id);
          connect('reviews', link.session_id, 'saved', id);
        }
      }
    }
  }

  const none = related();
  return (type: Category, id: string) => byType[type].get(id) ?? none;
}
