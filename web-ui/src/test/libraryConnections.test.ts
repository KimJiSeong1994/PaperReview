import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '../types';
import type { Bookmark } from '../components/mypage/types';
import type { ReviewSessionSummary } from '../api/me';
import { indexLibrary } from '../components/home/libraryConnections';

const conversation: ConversationSummary = {
  id: 'c', title: '같은 제목', updated_at: '', turn_count: 3, last_intent: 'review',
};
const bookmark: Bookmark = {
  id: 'b', title: '같은 제목', session_id: '', query: '', num_papers: 1, created_at: '', tags: [], topic: '연구',
};
const review: ReviewSessionSummary = {
  session_id: 'r', title: '같은 제목', status: 'completed', created_at: '', num_papers: 1, progress: null,
};

describe('research connections', () => {
  it('never infers connections from a title, an empty session, a weak key or an unavailable record', () => {
    const linked = indexLibrary([{
      ...conversation, bookmark_ids: ['missing'], review_links: [{ session_id: 'old', paper_key: 'metadata:abc' }],
    }], [{ ...bookmark, manual_conversation_id: 'other', paper_key: 'metadata:abc' }], [review]);
    expect(linked('history', 'c').saved.size).toBe(0);
    expect(linked('history', 'c').reviews.size).toBe(0);
    expect(linked('saved', 'b').history.size).toBe(0);
    expect(linked('reviews', 'r').saved.size).toBe(0);
  });

  it('joins a direct review to its saved report and exact source paper, with no duplicate ids', () => {
    const linked = indexLibrary([{
      ...conversation, bookmark_ids: ['b', 'b'], review_links: [
        { session_id: 'r', paper_key: 'doi:10.1/alpha' }, { session_id: 'r', bookmark_id: 'b' },
      ],
    }], [
      { ...bookmark, session_id: 'r', source_conversation_ids: ['c'] },
      { ...bookmark, id: 'source', paper_key: 'doi:10.1/alpha' },
      { ...bookmark, id: 'other', paper_key: 'doi:10.1/beta' },
    ], [review]);
    expect(linked('history', 'c').saved).toEqual(new Set(['b', 'source']));
    expect(linked('history', 'c').reviews).toEqual(new Set(['r']));
    expect(linked('reviews', 'r').saved).toEqual(new Set(['b', 'source']));
    expect(linked('saved', 'source').reviews).toEqual(new Set(['r']));
    expect(linked('saved', 'other').reviews.size).toBe(0);
  });

  it('can still open a saved report when the review is outside the session window', () => {
    const linked = indexLibrary([
      { ...conversation, review_links: [{ session_id: 'past' }] },
    ], [{ ...bookmark, session_id: 'past' }], []);
    expect(linked('history', 'c').saved).toEqual(new Set(['b']));
    expect(linked('history', 'c').reviews.size).toBe(0);
  });

  it('keeps direct associations distinct from references to the same paper elsewhere', () => {
    const linked = indexLibrary([
      { ...conversation, review_links: [{ session_id: 'r', bookmark_id: 'b' }] },
      { ...conversation, id: 'd' }, { ...conversation, id: 'e' },
    ], [{ ...bookmark, source_conversation_ids: ['d'], manual_conversation_id: 'e' }], [review]);
    expect(linked('saved', 'b').history).toEqual(new Set(['c', 'd', 'e']));
    expect(linked('reviews', 'r').history).toEqual(new Set(['c']));
    expect(linked('history', 'e').reviews.size).toBe(0);
    expect(linked('history', 'd').saved).toEqual(new Set(['b']));
  });
});
