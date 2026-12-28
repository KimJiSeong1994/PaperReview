import { useState, useEffect, useRef, useMemo, cloneElement, isValidElement } from 'react';
import type React from 'react';
import { updateBookmarkNotes, autoHighlightBookmark } from '../api/client';
import type { HighlightItem } from '../api/client';
import type { Bookmark } from '../components/mypage/types';

const NOTES_SAVE_DELAY_MS = 900;
interface NoteSaveRequest { id: string; text: string; base: string }

function draftKey(bookmarkId: string): string {
  let owner = 'unknown';
  try { owner = localStorage.getItem('username') || owner; } catch { /* scoped fallback */ }
  return `jh.notesDraft:${encodeURIComponent(owner)}:${encodeURIComponent(bookmarkId)}`;
}

function readDraft(bookmarkId: string): string | null {
  try { return sessionStorage.getItem(draftKey(bookmarkId)); } catch { return null; }
}

function writeDraft(bookmarkId: string, text: string | null): void {
  try {
    const key = draftKey(bookmarkId);
    if (text === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, text);
  } catch { /* in-memory editing remains available */ }
}

export function useHighlights(
  selectedBookmark: Bookmark | null,
  bookmarkDetail: any,
  setBookmarks: React.Dispatch<React.SetStateAction<Bookmark[]>>,
  reportScrollRef: React.RefObject<HTMLDivElement | null>,
) {
  const [notesText, setNotesTextState] = useState('');
  const [recoveredBase, setRecoveredBase] = useState<string | null>(null);
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesCollapsed, setNotesCollapsed] = useState(true);
  const [papersCollapsed, setPapersCollapsed] = useState(true);
  const [userHighlights, setUserHighlights] = useState<HighlightItem[]>([]);
  const [selectionToolbar, setSelectionToolbar] = useState<{ x: number; y: number; text: string } | null>(null);
  const [memoMode, setMemoMode] = useState(false);
  const [memoInput, setMemoInput] = useState('');
  const memoModeRef = useRef(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'unsaved' | 'saving' | 'saved' | 'error' | 'conflict'>('idle');
  const [autoHighlighting, setAutoHighlighting] = useState(false);
  const [expandedHighlightId, setExpandedHighlightId] = useState<string | null>(null);
  const [highlightPopover, setHighlightPopover] = useState<{ hl: HighlightItem } | null>(null);
  const [popoverPos, setPopoverPos] = useState<{ x: number; y: number } | null>(null);

  const saveStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notesDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedNotesRef = useRef('');
  const latestNotesRef = useRef('');
  const selectedIdRef = useRef<string | null>(null);
  const initializedIdRef = useRef<string | null>(null);
  const recoveredDraftRef = useRef<string | null>(null);
  const queuedSaveRef = useRef<NoteSaveRequest | null>(null);
  const savingRef = useRef(false);
  const queueNotesSaveRef = useRef<(id: string, text: string, base?: string) => Promise<void>>(async () => {});
  const userHighlightsRef = useRef<HighlightItem[]>([]);

  const sortedHighlights = useMemo(() =>
    [...userHighlights].sort((a, b) => (b.significance ?? 3) - (a.significance ?? 3)),
    [userHighlights],
  );

  // ── Effects ──

  // Popover positioning
  useEffect(() => {
    if (!highlightPopover) return;
    const hlId = highlightPopover.hl.id;
    const update = () => {
      const anchor = reportScrollRef.current?.querySelector(`[data-hl-id="${hlId}"]`);
      if (!anchor) { setPopoverPos(null); return; }
      const rect = anchor.getBoundingClientRect();
      const scrollEl = reportScrollRef.current;
      if (scrollEl) {
        const container = scrollEl.getBoundingClientRect();
        if (rect.bottom < container.top || rect.top > container.bottom) {
          setHighlightPopover(null);
          return;
        }
      }
      setPopoverPos({ x: rect.left + rect.width / 2, y: rect.bottom + 6 });
    };
    const raf = requestAnimationFrame(update);
    const scrollEl = reportScrollRef.current;
    scrollEl?.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setHighlightPopover(null); };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      scrollEl?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [highlightPopover, reportScrollRef]);

  // Keep memoModeRef in sync
  useEffect(() => { memoModeRef.current = memoMode; }, [memoMode]);

  useEffect(() => {
    latestNotesRef.current = notesText;
    selectedIdRef.current = selectedBookmark?.id ?? null;
    userHighlightsRef.current = userHighlights;
  }, [notesText, selectedBookmark?.id, userHighlights]);

  // Flush A under A's identity before B is initialized. During the detail
  // request B never sees or autosaves A's note text.
  useEffect(() => {
    const nextId = selectedBookmark?.id ?? null;
    const initialized = initializedIdRef.current;
    if (initialized && initialized !== nextId) {
      const text = latestNotesRef.current;
      const base = lastSavedNotesRef.current;
      if (text !== base && recoveredDraftRef.current !== initialized) {
        writeDraft(initialized, text);
        void queueNotesSaveRef.current(initialized, text, base);
      }
      initializedIdRef.current = null;
      recoveredDraftRef.current = null;
    }
  }, [selectedBookmark?.id]);

  // Cleanup timers and keep a recoverable draft. The network write started by
  // blur/debounce may outlive this page, but the draft is only cleared after a
  // confirmed save.
  useEffect(() => () => {
    if (saveStatusTimerRef.current) clearTimeout(saveStatusTimerRef.current);
    if (notesDebounceRef.current) clearTimeout(notesDebounceRef.current);
    const id = initializedIdRef.current;
    if (id && recoveredDraftRef.current !== id && latestNotesRef.current !== lastSavedNotesRef.current) {
      writeDraft(id, latestNotesRef.current);
      void queueNotesSaveRef.current(id, latestNotesRef.current, lastSavedNotesRef.current);
    }
  }, []);

  // Selection toolbar: show on text select in report area
  useEffect(() => {
    const reportEl = reportScrollRef.current;
    if (!reportEl || !bookmarkDetail) return;
    const handleMouseUp = () => {
      if (memoModeRef.current) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length >= 3) {
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        setSelectionToolbar({ x: rect.left + rect.width / 2, y: rect.top - 8, text: sel.toString().trim() });
      } else {
        setSelectionToolbar(null);
      }
    };
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.mypage-selection-toolbar')) {
        setSelectionToolbar(null);
        if (memoModeRef.current) {
          setMemoMode(false);
          setMemoInput('');
        }
      }
      if (!target.closest('.mypage-hl-popover') && !target.closest('.mypage-user-highlight')) {
        setHighlightPopover(null);
      }
    };
    reportEl.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      reportEl.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [bookmarkDetail, reportScrollRef]);

  // ── Helpers ──

  const showSaveStatus = (status: 'saved' | 'error') => {
    if (saveStatusTimerRef.current) clearTimeout(saveStatusTimerRef.current);
    setSaveStatus(status);
    // A failed write needs a visible retry action and a durable draft. Success
    // may fade after acknowledgement; failure must not disappear by itself.
    if (status === 'saved') saveStatusTimerRef.current = setTimeout(() => setSaveStatus('idle'), 2000);
  };

  /** Initialize state when a bookmark is loaded. Called by the parent orchestrator. */
  const initFromDetail = (notes: string, highlights: HighlightItem[], bookmarkId?: string) => {
    const id = bookmarkId ?? selectedIdRef.current;
    const recovered = id ? readDraft(id) : null;
    const visibleNotes = recovered ?? notes;
    if (saveStatusTimerRef.current) clearTimeout(saveStatusTimerRef.current);
    if (id && recovered === notes) writeDraft(id, null);
    setRecoveredBase(recovered !== null && recovered !== notes ? notes : null);
    initializedIdRef.current = id;
    recoveredDraftRef.current = recovered !== null && recovered !== notes ? id : null;
    setNotesTextState(visibleNotes);
    latestNotesRef.current = visibleNotes;
    lastSavedNotesRef.current = notes;
    setUserHighlights(highlights);
    setNotesCollapsed(!visibleNotes.trim() && !highlights.length && !recoveredDraftRef.current);
    setSelectionToolbar(null);
    setSaveStatus(recovered !== null && recovered !== notes ? 'unsaved' : 'idle');
  };

  // ── Handlers ──

  async function queueNotesSave(id: string, text: string, base = lastSavedNotesRef.current): Promise<void> {
    queuedSaveRef.current = { id, text, base };
    if (savingRef.current) return;
    savingRef.current = true;
    setNotesSaving(true);
    try {
      while (queuedSaveRef.current) {
        const request: NoteSaveRequest = queuedSaveRef.current;
        queuedSaveRef.current = null;
        if (selectedIdRef.current === request.id) setSaveStatus('saving');
        try {
          await updateBookmarkNotes(request.id, request.text, undefined, request.base);
          if (readDraft(request.id) === request.text) writeDraft(request.id, null);
          const queued = queuedSaveRef.current as NoteSaveRequest | null;
          if (queued?.id === request.id && queued.base === request.base) {
            queuedSaveRef.current = { ...queued, base: request.text };
          }
          if (selectedIdRef.current === request.id) {
            lastSavedNotesRef.current = request.text;
            setBookmarks(prev => prev.map(bm => bm.id === request.id
              ? { ...bm, has_notes: !!request.text.trim() || userHighlightsRef.current.length > 0 }
              : bm));
            // A newer edit may have arrived while this request was in flight.
            if (latestNotesRef.current === request.text) showSaveStatus('saved');
          }
        } catch (error) {
          if (readDraft(request.id) === null) writeDraft(request.id, request.text);
          if (selectedIdRef.current === request.id) {
            const status = (error as { response?: { status?: number } })?.response?.status;
            if (status === 409) setSaveStatus('conflict');
            else showSaveStatus('error');
          }
        }
      }
    } finally {
      savingRef.current = false;
      setNotesSaving(false);
    }
  }
  useEffect(() => { queueNotesSaveRef.current = queueNotesSave; });

  const handleSaveNotes = async () => {
    const id = selectedBookmark?.id;
    if (!id || initializedIdRef.current !== id || notesText === lastSavedNotesRef.current) return;
    recoveredDraftRef.current = null;
    setRecoveredBase(null);
    if (notesDebounceRef.current) clearTimeout(notesDebounceRef.current);
    writeDraft(id, notesText);
    await queueNotesSaveRef.current(id, notesText, lastSavedNotesRef.current);
  };

  const setNotesText = (value: string) => {
    const id = initializedIdRef.current;
    if (id) {
      const unchanged = value === lastSavedNotesRef.current;
      writeDraft(id, unchanged ? null : value);
      if (unchanged) {
        recoveredDraftRef.current = null;
        setRecoveredBase(null);
        setSaveStatus('idle');
      }
    }
    setNotesTextState(value);
  };

  useEffect(() => {
    const id = selectedBookmark?.id;
    if (!id || initializedIdRef.current !== id || recoveredDraftRef.current === id || notesText === lastSavedNotesRef.current) return;
    writeDraft(id, notesText);
    if (saveStatusTimerRef.current) clearTimeout(saveStatusTimerRef.current);
    setSaveStatus('unsaved');
    if (notesDebounceRef.current) clearTimeout(notesDebounceRef.current);
    notesDebounceRef.current = setTimeout(() => {
      if (id === initializedIdRef.current && latestNotesRef.current !== lastSavedNotesRef.current) {
        void queueNotesSaveRef.current(id, latestNotesRef.current, lastSavedNotesRef.current);
      }
    }, NOTES_SAVE_DELAY_MS);
    return () => { if (notesDebounceRef.current) clearTimeout(notesDebounceRef.current); };
  }, [notesText, selectedBookmark?.id]);

  const handleAddHighlight = async () => {
    if (!selectionToolbar || !selectedBookmark) return;
    const text = selectionToolbar.text;
    if (!text || text.length < 3) return;
    if (userHighlights.some(hl => hl.text === text)) {
      setSelectionToolbar(null);
      window.getSelection()?.removeAllRanges();
      return;
    }

    const newHighlight: HighlightItem = {
      id: `hl_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      text,
      color: '#a5b4fc',
      memo: '',
      created_at: new Date().toISOString(),
    };
    const updated = [...userHighlights, newHighlight];
    setUserHighlights(updated);
    setSelectionToolbar(null);
    window.getSelection()?.removeAllRanges();
    setNotesCollapsed(false);

    try {
      await updateBookmarkNotes(selectedBookmark.id, undefined, updated);
      setBookmarks(prev => prev.map(bm =>
        bm.id === selectedBookmark.id ? { ...bm, has_notes: true } : bm
      ));
      showSaveStatus('saved');
    } catch (error) {
      console.error('Failed to save highlight:', error);
      showSaveStatus('error');
    }
  };

  const handleRemoveHighlight = async (hlId: string) => {
    if (!selectedBookmark) return;
    const updated = userHighlights.filter(hl => hl.id !== hlId);
    setUserHighlights(updated);
    try {
      await updateBookmarkNotes(selectedBookmark.id, undefined, updated);
      setBookmarks(prev => prev.map(bm =>
        bm.id === selectedBookmark.id
          ? { ...bm, has_notes: !!notesText.trim() || updated.length > 0 }
          : bm
      ));
      showSaveStatus('saved');
    } catch (error) {
      console.error('Failed to remove highlight:', error);
      showSaveStatus('error');
    }
  };

  const handleStartMemo = () => {
    if (!selectionToolbar || !selectedBookmark) return;
    setMemoMode(true);
    setMemoInput('');
    window.getSelection()?.removeAllRanges();
  };

  const handleSaveMemo = async () => {
    if (!selectedBookmark || !selectionToolbar) return;
    const newHighlight: HighlightItem = {
      id: `hl_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      text: selectionToolbar.text,
      color: '#a5b4fc',
      memo: memoInput.trim(),
      created_at: new Date().toISOString(),
    };
    const updated = [...userHighlights, newHighlight];
    setUserHighlights(updated);
    setSelectionToolbar(null);
    setMemoMode(false);
    setMemoInput('');
    setNotesCollapsed(false);

    try {
      await updateBookmarkNotes(selectedBookmark.id, undefined, updated);
      setBookmarks(prev => prev.map(bm =>
        bm.id === selectedBookmark.id ? { ...bm, has_notes: true } : bm
      ));
      showSaveStatus('saved');
    } catch (error) {
      console.error('Failed to save memo:', error);
      showSaveStatus('error');
    }
  };

  const handleCancelMemo = () => {
    setMemoMode(false);
    setMemoInput('');
    setSelectionToolbar(null);
  };

  const handleAutoHighlight = async () => {
    if (!selectedBookmark || autoHighlighting) return;
    setAutoHighlighting(true);
    try {
      const result = await autoHighlightBookmark(selectedBookmark.id) as any;
      const addedCount = result.added_count ?? 0;
      const enrichedCount = result.enriched_count ?? 0;
      setUserHighlights(result.highlights);
      if (addedCount > 0 || enrichedCount > 0) {
        setNotesCollapsed(false);
        setBookmarks(prev => prev.map(bm =>
          bm.id === selectedBookmark.id ? { ...bm, has_notes: true } : bm
        ));
        showSaveStatus('saved');
      } else {
        setSaveStatus('idle');
      }
    } catch (error) {
      console.error('Auto highlight failed:', error);
      showSaveStatus('error');
    } finally {
      setAutoHighlighting(false);
    }
  };

  const handleClearAllHighlights = async () => {
    if (!selectedBookmark || userHighlights.length === 0) return;
    if (!confirm(`${userHighlights.length}개의 하이라이트를 모두 삭제하시겠습니까?`)) return;
    const backup = userHighlights;
    setUserHighlights([]);
    try {
      await updateBookmarkNotes(selectedBookmark.id, undefined, []);
      setBookmarks(prev => prev.map(bm =>
        bm.id === selectedBookmark.id
          ? { ...bm, has_notes: !!notesText.trim() }
          : bm
      ));
      showSaveStatus('saved');
    } catch (error) {
      console.error('Failed to clear highlights:', error);
      setUserHighlights(backup);
      showSaveStatus('error');
    }
  };

  // Apply user highlights to rendered content (wraps text in <mark>)
  const applyUserHighlights = (children: React.ReactNode): React.ReactNode => {
    if (userHighlights.length === 0) return children;
    const processNode = (node: React.ReactNode, key: number): React.ReactNode => {
      if (typeof node === 'string') {
        let result: React.ReactNode[] = [node];
        for (const hl of userHighlights) {
          const nextResult: React.ReactNode[] = [];
          for (const part of result) {
            if (typeof part !== 'string') { nextResult.push(part); continue; }
            const idx = part.indexOf(hl.text);
            if (idx === -1) { nextResult.push(part); continue; }
            if (idx > 0) nextResult.push(part.slice(0, idx));
            const hlRef = hl;
            // Only a highlight with something behind it opens a popover, so only
            // that one is a control; a plain mark stays plain text.
            const hasDetails = Boolean(hl.memo || hl.implication || hl.question_for_authors);
            const toggle = () => setHighlightPopover(prev => prev?.hl.id === hlRef.id ? null : { hl: hlRef });
            nextResult.push(
              <mark key={`hl-${hl.id}-${idx}`}
                className={`mypage-user-highlight${hl.memo ? ' has-memo' : ''}`}
                style={hl.color && hl.color !== '#a5b4fc' ? { background: `${hl.color}33`, borderBottomColor: `${hl.color}aa` } : undefined}
                title={hl.memo || undefined}
                data-hl-id={hl.id}
                role={hasDetails ? 'button' : undefined}
                tabIndex={hasDetails ? 0 : undefined}
                onKeyDown={hasDetails ? (e: React.KeyboardEvent) => {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
                } : undefined}
                onMouseDown={(e: React.MouseEvent) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  e.stopPropagation();
                  toggle();
                }}
              >{hl.text}</mark>
            );
            if (idx + hl.text.length < part.length) nextResult.push(part.slice(idx + hl.text.length));
          }
          result = nextResult;
        }
        return result.length === 1 ? result[0] : <>{result}</>;
      }
      if (isValidElement(node) && (node.props as any).children) {
        return cloneElement(node, { key } as any, applyUserHighlights((node.props as any).children));
      }
      return node;
    };
    if (Array.isArray(children)) return children.map((child, i) => processNode(child, i));
    return processNode(children, 0);
  };

  return {
    // State
    notesText, setNotesText,
    notesSaving, recoveredBase, notesCollapsed, setNotesCollapsed,
    papersCollapsed, setPapersCollapsed,
    userHighlights,
    selectionToolbar,
    memoMode, memoInput, setMemoInput,
    saveStatus, autoHighlighting,
    expandedHighlightId, setExpandedHighlightId,
    highlightPopover, setHighlightPopover, popoverPos: highlightPopover ? popoverPos : null,
    // Computed
    sortedHighlights,
    // Init
    initFromDetail,
    // Handlers
    handleSaveNotes, handleAddHighlight, handleRemoveHighlight,
    handleStartMemo, handleSaveMemo, handleCancelMemo,
    handleAutoHighlight, handleClearAllHighlights,
    // Utilities
    applyUserHighlights,
  };
}
