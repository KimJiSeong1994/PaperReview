import { useState, useCallback, useEffect, useRef } from 'react';
import {
  generateCitationTree,
  getCitationTree,
  deleteCitationTree,
} from '../api/client';
import type { Bookmark, CitationTreeData } from '../components/mypage/types';

function skippedWarning(tree: CitationTreeData | null): string | null {
  const skipped = tree?.skipped_papers ?? [];
  if (!skipped.length) return null;
  if (tree?.nodes.length) return `${skipped.length} paper(s) could not be found and were excluded.`;
  const titles = skipped.slice(0, 3).join(', ') + (skipped.length > 3 ? ` and ${skipped.length - 3} more` : '');
  return `Could not find on Semantic Scholar: ${titles}`;
}

export function useExploration(
  selectedBookmark: Bookmark | null,
  setBookmarks: React.Dispatch<React.SetStateAction<Bookmark[]>>,
  bookmarkDetail: { id: string; citation_tree?: unknown } | null,
) {
  const [operation, setOperation] = useState<{
    bookmarkId: string;
    detailAnchor: unknown;
    data: CitationTreeData | null;
    error: string | null;
    warning: string | null;
    loading: boolean;
  } | null>(null);
  const requestVersionRef = useRef(0);
  const selectedBookmarkIdRef = useRef(selectedBookmark?.id ?? null);
  useEffect(() => {
    selectedBookmarkIdRef.current = selectedBookmark?.id ?? null;
  }, [selectedBookmark?.id]);

  const bookmarkId = selectedBookmark?.id ?? null;
  const storedTree = bookmarkDetail && bookmarkId && bookmarkDetail.id === bookmarkId
    ? bookmarkDetail.citation_tree as CitationTreeData | undefined
    : undefined;
  const embeddedTree = storedTree && Array.isArray(storedTree.nodes) ? storedTree : null;
  const operationForBookmark = operation?.bookmarkId === bookmarkId && operation.detailAnchor === bookmarkDetail
    ? operation
    : null;
  const citationTreeData = operationForBookmark ? operationForBookmark.data : embeddedTree;
  const citationTreeLoading = operationForBookmark?.loading ?? false;
  const citationTreeError = operationForBookmark?.error ?? null;
  const citationTreeWarning = operationForBookmark?.warning ?? skippedWarning(citationTreeData);

  const handleGenerateCitationTree = useCallback(async (bookmarkId: string) => {
    if (operationForBookmark?.bookmarkId === bookmarkId && operationForBookmark.loading) return;
    const requestVersion = ++requestVersionRef.current;
    const detailAnchor = bookmarkDetail;
    setOperation({ bookmarkId, detailAnchor, data: null, error: null, warning: null, loading: true });
    try {
      const result = await generateCitationTree(bookmarkId);
      if (requestVersionRef.current !== requestVersion || selectedBookmarkIdRef.current !== bookmarkId) return;
      setOperation({ bookmarkId, detailAnchor, data: result.citation_tree, error: null, warning: result.warning || null, loading: false });
      setBookmarks(prev => prev.map(bm =>
        bm.id === bookmarkId ? { ...bm, has_citation_tree: true } : bm
      ));
    } catch (error: any) {
      if (requestVersionRef.current !== requestVersion || selectedBookmarkIdRef.current !== bookmarkId) return;
      const msg = error?.response?.data?.detail || 'Failed to generate citation tree';
      setOperation({ bookmarkId, detailAnchor, data: null, error: msg, warning: null, loading: false });
    }
  }, [bookmarkDetail, operationForBookmark, setBookmarks]);

  // Keep handleLoadCitationTree for manual reload if needed
  const handleLoadCitationTree = useCallback(async (bookmarkId: string) => {
    const requestVersion = ++requestVersionRef.current;
    const detailAnchor = bookmarkDetail;
    setOperation({ bookmarkId, detailAnchor, data: null, error: null, warning: null, loading: true });
    try {
      const data = await getCitationTree(bookmarkId);
      if (requestVersionRef.current !== requestVersion || selectedBookmarkIdRef.current !== bookmarkId) return;
      setOperation({ bookmarkId, detailAnchor, data, error: null, warning: null, loading: false });
    } catch (error: any) {
      if (requestVersionRef.current !== requestVersion || selectedBookmarkIdRef.current !== bookmarkId) return;
      const msg = error?.response?.data?.detail || 'Failed to load citation tree';
      setOperation({ bookmarkId, detailAnchor, data: null, error: msg, warning: null, loading: false });
    }
  }, [bookmarkDetail]);

  const handleDeleteCitationTree = useCallback(async () => {
    const id = selectedBookmark?.id;
    if (!id) return;
    const requestVersion = ++requestVersionRef.current;
    try {
      await deleteCitationTree(id);
      if (requestVersionRef.current === requestVersion && selectedBookmarkIdRef.current === id) {
        setOperation({ bookmarkId: id, detailAnchor: bookmarkDetail, data: null, error: null, warning: null, loading: false });
      }
      setBookmarks(prev => prev.map(bm =>
        bm.id === id ? { ...bm, has_citation_tree: false } : bm
      ));
    } catch (error) {
      console.error('Failed to delete citation tree:', error);
    }
  }, [bookmarkDetail, selectedBookmark, setBookmarks]);

  return {
    citationTreeData, citationTreeLoading, citationTreeError, citationTreeWarning,
    handleGenerateCitationTree, handleLoadCitationTree, handleDeleteCitationTree,
  };
}
