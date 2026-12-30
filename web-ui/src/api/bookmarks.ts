import { api } from './base';
import type { HighlightItem } from './base';

export const saveBookmark = async (request: {
  session_id: string;
  curriculum_origin?: { course: string; module?: string; paper?: string };
  title: string;
  query: string;
  papers: any[];
  report_markdown: string;
  tags?: string[];
  topic?: string;
}) => {
  const response = await api.post('/api/bookmarks', request);
  return response.data;
};

export const saveBookmarkFromPaper = async (request: {
  conversation_id?: string;
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string | null;
  arxiv_id?: string | null;
  openalex_id?: string | null;
  semantic_scholar_id?: string | null;
  pmid?: string | null;
  url?: string | null;
  pdf_url?: string | null;
  context?: string;
  source_curriculum?: string;
  topic?: string;
  tags?: string[];
}) => {
  const response = await api.post('/api/bookmarks/from-paper', request);
  return response.data;
};

export const setBookmarkConversation = async (
  bookmarkId: string, conversationId: string | null, source: 'manual' | 'save' = 'manual',
): Promise<void> => {
  await api.patch(`/api/bookmarks/${encodeURIComponent(bookmarkId)}/conversation`, {
    conversation_id: conversationId, source,
  });
};

export const getBookmarks = async (signal?: AbortSignal, includeLinks = false) => {
  const response = await api.get('/api/bookmarks', {
    signal, params: includeLinks ? { include_links: true } : undefined,
  });
  return response.data;
};

export const getBookmarkDetail = async (bookmarkId: string, signal?: AbortSignal) => {
  const response = await api.get(`/api/bookmarks/${encodeURIComponent(bookmarkId)}`, { signal });
  return response.data;
};

export const deleteBookmark = async (bookmarkId: string) => {
  const response = await api.delete(`/api/bookmarks/${bookmarkId}`);
  return response.data;
};

export const updateBookmarkTitle = async (bookmarkId: string, title: string) => {
  const response = await api.patch(`/api/bookmarks/${bookmarkId}/title`, { title });
  return response.data;
};

export const updateBookmarkTopic = async (bookmarkId: string, topic: string) => {
  const response = await api.patch(`/api/bookmarks/${bookmarkId}/topic`, { topic });
  return response.data;
};

export const updateBookmarkNotes = async (
  bookmarkId: string,
  notes?: string,
  highlights?: HighlightItem[],
  expectedNotes?: string,
  expectedHighlightIds?: string[],
) => {
  const body: Record<string, unknown> = {};
  if (notes !== undefined) body.notes = notes;
  if (highlights !== undefined) body.highlights = highlights;
  if (expectedNotes !== undefined) body.expected_notes = expectedNotes;
  if (expectedHighlightIds !== undefined) body.expected_highlight_ids = expectedHighlightIds;
  const response = await api.patch(`/api/bookmarks/${encodeURIComponent(bookmarkId)}/notes`, body);
  return response.data;
};

// Auto Highlight (LLM-based)
export const autoHighlightBookmark = async (bookmarkId: string): Promise<{ highlights: HighlightItem[] }> => {
  const response = await api.post<{ highlights: HighlightItem[] }>(`/api/bookmarks/${bookmarkId}/auto-highlight`);
  return response.data;
};

// Bulk bookmark operations
export const bulkDeleteBookmarks = async (bookmarkIds: string[]) => {
  const response = await api.post('/api/bookmarks/bulk-delete', { bookmark_ids: bookmarkIds });
  return response.data;
};

export const bulkMoveBookmarks = async (bookmarkIds: string[], topic: string) => {
  const response = await api.post('/api/bookmarks/bulk-move', { bookmark_ids: bookmarkIds, topic });
  return response.data;
};
