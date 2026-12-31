import { useState, useRef, useMemo, useCallback, useEffect } from 'react';
import {
  useSensor, useSensors, PointerSensor, KeyboardSensor,
  type DragStartEvent, type DragEndEvent, type DragOverEvent,
} from '@dnd-kit/core';
import {
  getBookmarks, getBookmarkDetail, deleteBookmark, updateBookmarkTitle, updateBookmarkTopic,
  bulkDeleteBookmarks, bulkMoveBookmarks,
} from '../api/client';
import type { HighlightItem } from '../api/client';
import type { Bookmark } from '../components/mypage/types';

export interface BookmarkSelectResult {
  detail: any;
  notes: string;
  highlights: HighlightItem[];
}

export function useBookmarks() {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [selectedBookmark, setSelectedBookmark] = useState<Bookmark | null>(null);
  const [bookmarkDetail, setBookmarkDetail] = useState<any>(null);
  const [loadingBookmarks, setLoadingBookmarks] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  // A failed change used to reach only the console: the list just did not move.
  const [actionError, setActionError] = useState('');

  // Bulk selection
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Search/filter
  const [searchQuery, setSearchQuery] = useState('');
  const [allNotesMode, setAllNotesMode] = useState(false);

  // Accordion + topic management
  const [topicAccordionOpen, setTopicAccordionOpen] = useState<Record<string, boolean>>({});
  const [newTopicInput, setNewTopicInput] = useState('');
  const [showNewTopicInput, setShowNewTopicInput] = useState(false);
  const [emptyTopics, setEmptyTopics] = useState<Set<string>>(new Set());

  // DnD
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [overTopicId, setOverTopicId] = useState<string | null>(null);
  const autoExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    // Dragging was the only way to move a bookmark, and it was mouse-only.
    useSensor(KeyboardSensor),
  );

  // ── Computed ──

  const filteredBookmarks = useMemo(() => {
    let filtered = bookmarks;
    if (allNotesMode) {
      filtered = filtered.filter(bm => bm.has_notes);
    }
    if (!searchQuery.trim()) return filtered;
    const q = searchQuery.toLowerCase();
    return filtered.filter(bm =>
      bm.title.toLowerCase().includes(q) ||
      bm.query.toLowerCase().includes(q) ||
      bm.tags.some(t => t.toLowerCase().includes(q)) ||
      bm.topic.toLowerCase().includes(q)
    );
  }, [bookmarks, searchQuery, allNotesMode]);

  const topicGroups = useMemo(() => {
    const groups: Record<string, Bookmark[]> = {};
    emptyTopics.forEach(topic => { groups[topic] = []; });
    filteredBookmarks.forEach(bm => {
      const topic = bm.topic || 'General';
      if (!groups[topic]) groups[topic] = [];
      groups[topic].push(bm);
    });
    const sortedKeys = Object.keys(groups).sort((a, b) => {
      if (a === 'General') return -1;
      if (b === 'General') return 1;
      return a.localeCompare(b);
    });
    const sorted: Record<string, Bookmark[]> = {};
    sortedKeys.forEach(k => { sorted[k] = groups[k]; });
    return sorted;
  }, [filteredBookmarks, emptyTopics]);

  const allTopics = useMemo(() => {
    const topics = new Set<string>();
    bookmarks.forEach(bm => topics.add(bm.topic || 'General'));
    emptyTopics.forEach(t => topics.add(t));
    return Array.from(topics).sort((a, b) => {
      if (a === 'General') return -1;
      if (b === 'General') return 1;
      return a.localeCompare(b);
    });
  }, [bookmarks, emptyTopics]);

  const activeDragBookmark = useMemo(() =>
    activeDragId ? bookmarks.find(bm => bm.id === activeDragId) || null : null
  , [activeDragId, bookmarks]);

  // ── Effects ──

  // No load on mount here: MyPage's tab effect fires on mount and on every
  // return to a bookmark tab, so a mount load in the hook doubled the first request.

  // Topics are open by default. State only records explicit user overrides,
  // so adding a topic does not require a state-sync effect.
  const visibleTopicAccordionOpen = useMemo(() => Object.fromEntries(
    allTopics.map(topic => [topic, topicAccordionOpen[topic] ?? true]),
  ), [allTopics, topicAccordionOpen]);

  // ── Handlers ──

  // The tab effect can fire twice back to back (mount, then a programmatic
  // switch to the PDF tab); two responses would race into setBookmarks.
  const loadInFlight = useRef(false);
  const loadBookmarks = async () => {
    if (loadInFlight.current) return;
    loadInFlight.current = true;
    try {
      // A refresh of a list already on screen must not swap it for "Loading...".
      if (bookmarks.length === 0) setLoadingBookmarks(true);
      const data = await getBookmarks();
      setBookmarks(data.bookmarks || []);
    } catch (error: any) {
      console.error('Failed to load bookmarks:', error);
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

  const handleDeleteBookmark = useCallback(async (bookmarkId: string) => {
    const bm = bookmarks.find(b => b.id === bookmarkId);
    if (!confirm(`"${bm?.title || 'this bookmark'}" 을(를) 삭제하시겠습니까?`)) return;
    try {
      setActionError('');
      await deleteBookmark(bookmarkId);
      setBookmarks(prev => prev.filter(b => b.id !== bookmarkId));
      if (selectedBookmark?.id === bookmarkId) {
        setSelectedBookmark(null);
        setBookmarkDetail(null);
      }
      setSelectedIds(prev => { const next = new Set(prev); next.delete(bookmarkId); return next; });
    } catch (error: any) {
      console.error('Failed to delete bookmark:', error);
      setActionError('삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
  }, [bookmarks, selectedBookmark]);

  const handleMoveBookmark = useCallback(async (bookmarkId: string, newTopic: string) => {
    try {
      setActionError('');
      await updateBookmarkTopic(bookmarkId, newTopic);
      setBookmarks(prev => prev.map(bm =>
        bm.id === bookmarkId ? { ...bm, topic: newTopic } : bm
      ));
      setEmptyTopics(prev => {
        const next = new Set(prev);
        next.delete(newTopic);
        return next;
      });
    } catch (error: any) {
      console.error('Failed to move bookmark:', error);
      setActionError('주제를 옮기지 못했습니다. 잠시 후 다시 시도해 주세요.');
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

  const handleAddTopic = useCallback(() => {
    const trimmed = newTopicInput.trim();
    if (!trimmed) return;
    setEmptyTopics(prev => new Set(prev).add(trimmed));
    setTopicAccordionOpen(prev => ({ ...prev, [trimmed]: true }));
    setNewTopicInput('');
    setShowNewTopicInput(false);
  }, [newTopicInput]);

  const toggleTopicAccordion = useCallback((topic: string) => {
    setTopicAccordionOpen(prev => ({ ...prev, [topic]: !(prev[topic] ?? true) }));
  }, []);

  // Bulk selection
  const handleToggleSelection = useCallback((bookmarkId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(bookmarkId)) next.delete(bookmarkId);
      else next.add(bookmarkId);
      return next;
    });
  }, []);

  const handleSelectAll = useCallback(() => {
    setSelectedIds(new Set(filteredBookmarks.map(bm => bm.id)));
  }, [filteredBookmarks]);

  const handleDeselectAll = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const handleBulkDelete = useCallback(async () => {
    const count = selectedIds.size;
    if (!confirm(`선택한 ${count}개의 북마크를 삭제하시겠습니까?`)) return;
    try {
      setActionError('');
      await bulkDeleteBookmarks(Array.from(selectedIds));
      setBookmarks(prev => prev.filter(bm => !selectedIds.has(bm.id)));
      if (selectedBookmark && selectedIds.has(selectedBookmark.id)) {
        setSelectedBookmark(null);
        setBookmarkDetail(null);
      }
      setSelectedIds(new Set());
    } catch (error: any) {
      console.error('Failed to bulk delete:', error);
      setActionError('선택한 자료를 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
  }, [selectedIds, selectedBookmark]);

  const handleBulkMove = useCallback(async (topic: string) => {
    try {
      setActionError('');
      await bulkMoveBookmarks(Array.from(selectedIds), topic);
      setBookmarks(prev => prev.map(bm =>
        selectedIds.has(bm.id) ? { ...bm, topic } : bm
      ));
      setSelectedIds(new Set());
    } catch (error: any) {
      console.error('Failed to bulk move:', error);
      setActionError('선택한 자료를 옮기지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
  }, [selectedIds]);

  // DnD handlers
  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveDragId(event.active.id as string);
  }, []);

  const handleDragOver = useCallback((event: DragOverEvent) => {
    const overId = event.over?.id as string | undefined;
    const topicId: string | null = overId?.startsWith('topic:') ? overId : null;

    setOverTopicId(topicId);

    if (topicId) {
      const topicName = topicId.replace('topic:', '');
      if (!topicAccordionOpen[topicName]) {
        if (autoExpandTimerRef.current) clearTimeout(autoExpandTimerRef.current);
        autoExpandTimerRef.current = setTimeout(() => {
          setTopicAccordionOpen(prev => ({ ...prev, [topicName]: true }));
        }, 500);
      }
    } else {
      if (autoExpandTimerRef.current) {
        clearTimeout(autoExpandTimerRef.current);
        autoExpandTimerRef.current = null;
      }
    }
  }, [topicAccordionOpen]);

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    setActiveDragId(null);
    setOverTopicId(null);
    if (autoExpandTimerRef.current) {
      clearTimeout(autoExpandTimerRef.current);
      autoExpandTimerRef.current = null;
    }

    if (!over) return;

    const draggedId = active.id as string;
    const sourceTopic = (active.data.current as any)?.topic as string | undefined;
    if (!sourceTopic) return;

    const overId = over.id as string;
    let targetTopic: string | null = null;
    if (overId.startsWith('topic:')) {
      targetTopic = overId.replace('topic:', '');
    }

    if (targetTopic && targetTopic !== sourceTopic) {
      handleMoveBookmark(draggedId, targetTopic);
    }
  }, [handleMoveBookmark]);

  // Export
  const handleExportBibTeX = useCallback(() => {
    if (!bookmarkDetail?.papers) return;
    const bibtex = bookmarkDetail.papers.map((p: any, i: number) => {
      const key = (p.title || 'paper').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20) + (p.year || i);
      const authors = (p.authors || []).join(' and ');
      return `@article{${key},\n  title={${p.title || 'Untitled'}},\n  author={${authors || 'Unknown'}},\n  year={${p.year || 'n.d.'}}\n}`;
    }).join('\n\n');
    const blob = new Blob([bibtex], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(bookmarkDetail.title || 'bookmarks').replace(/[^a-zA-Z0-9]/g, '_')}.bib`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [bookmarkDetail]);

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
    // State
    bookmarks, setBookmarks,
    selectedBookmark, bookmarkDetail, setBookmarkDetail,
    loadingBookmarks, loadingDetail,
    actionError, setActionError,
    selectedIds,
    searchQuery, setSearchQuery,
    allNotesMode, setAllNotesMode,
    topicAccordionOpen: visibleTopicAccordionOpen, toggleTopicAccordion,
    showNewTopicInput, setShowNewTopicInput,
    newTopicInput, setNewTopicInput,
    // Computed
    filteredBookmarks, topicGroups, allTopics,
    // DnD
    activeDragId, overTopicId, activeDragBookmark, sensors,
    handleDragStart, handleDragOver, handleDragEnd,
    // Handlers
    handleSelectBookmark, handleDeleteBookmark, handleMoveBookmark, handleRenameBookmark,
    handleAddTopic, handleToggleSelection,
    handleSelectAll, handleDeselectAll,
    handleBulkDelete, handleBulkMove,
    handleExportBibTeX, handleExportReport,
    loadBookmarks,
  };
}
