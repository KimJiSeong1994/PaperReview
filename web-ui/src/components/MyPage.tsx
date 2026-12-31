import { useState, useRef, useEffect, useCallback } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import './MyPage.css';
import { useBookmarks } from '../hooks/useBookmarks';
import { useHighlights } from '../hooks/useHighlights';
import { useExploration } from '../hooks/useExploration';
import { createShareLink, revokeShareLink, type ConfirmedShare } from '../api/client';
import { createConversation } from '../api/conversations';
import type { Bookmark } from './mypage/types';
import BookmarkSidebar from './mypage/BookmarkSidebar';
import ReportViewer from './mypage/ReportViewer';
import { paramsWithBookmark } from './mypage/urlState';
import AgentKeyButton from './AgentKeyButton';
import ReviewTab from './conversation/ReviewTab';
import './conversation/ConversationPage.css';

interface MyPageProps {
  onBack: () => void;
}

type LibraryView = 'history' | 'saved' | 'reviews';

function libraryViewFromState(state: unknown): LibraryView | null {
  if (!state || typeof state !== 'object' || !('fromLibrary' in state)) return null;
  const value = state.fromLibrary;
  return value === 'history' || value === 'saved' || value === 'reviews' ? value : null;
}

function withoutOpenNotes(state: unknown): unknown {
  if (!state || typeof state !== 'object' || !('openNotes' in state)) return state;
  const next = { ...state } as Record<string, unknown>;
  delete next.openNotes;
  return next;
}

const CURRICULUM_ICON = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="16" height="16" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" /><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" /></svg>;

function MyPage({ onBack }: MyPageProps) {
  const reportScrollRef = useRef<HTMLDivElement>(null);
  const [showLibraryList, setShowLibraryList] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  // ── "대화에서 열기" ──
  // The error belongs to the bookmark it was raised on, so selecting another one hides it.
  const [conversationAttempt, setConversationAttempt] = useState<{ bookmarkId: string; error: string | null } | null>(null);

  // ── Share state ──
  const [shareLoading, setShareLoading] = useState(false);

  // ── Hooks ──
  const bm = useBookmarks();
  const hl = useHighlights(bm.selectedBookmark, bm.bookmarkDetail, bm.setBookmarks, reportScrollRef);
  const exploration = useExploration(bm.selectedBookmark, bm.setBookmarks, bm.bookmarkDetail);

  // Wrap handleSelectBookmark to also init highlights
  const selectBookmarkAndInitHighlights = useCallback(async (bookmark: Bookmark) => {
    const result = await bm.handleSelectBookmark(bookmark);
    if (result) {
      hl.initFromDetail(result.notes, result.highlights, result.detail.id);
    }
    return result;
  }, [bm.handleSelectBookmark, hl.initFromDetail]);

  // Direct bookmark selection
  const handleSelectBookmarkDirect = useCallback(async (bookmark: Bookmark) => {
    setSearchParams((prev) => paramsWithBookmark(prev, bookmark.id), {
      replace: true,
      state: withoutOpenNotes(location.state),
    });
    if (await selectBookmarkAndInitHighlights(bookmark)) setShowLibraryList(false);
  }, [location.state, selectBookmarkAndInitHighlights, setSearchParams]);

  // Research-library links identify a completed review by session. Once the
  // bookmark list arrives, resolve it to the existing canonical bookmark URL.
  const wantedReview = searchParams.get('review');
  const wantedBookmark = searchParams.get('bookmark');
  const fromLibrary = libraryViewFromState(location.state);
  const returnView: LibraryView = fromLibrary ?? (wantedReview ? 'reviews' : wantedBookmark ? 'saved' : 'history');
  const returnCopy = ({
    history: '내 연구로',
    saved: '저장 자료로',
    reviews: '딥리뷰로',
  } satisfies Record<LibraryView, string>)[returnView];
  const returnTo = `/mypage?library=${returnView}`;
  const libraryReader = Boolean(wantedBookmark && bm.selectedBookmark?.id === wantedBookmark);
  const openNotes = Boolean(
    location.state && typeof location.state === 'object' && 'openNotes' in location.state && location.state.openNotes &&
    wantedBookmark && bm.selectedBookmark?.id === wantedBookmark && bm.bookmarkDetail?.id === wantedBookmark
  );
  const consumeOpenNotes = useCallback(() => {
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: withoutOpenNotes(location.state),
    });
  }, [location.pathname, location.search, location.state, navigate]);
  const reviewBookmark = wantedReview
    ? bm.bookmarks.find((bookmark: Bookmark) => bookmark.session_id === wantedReview)
    : null;
  const unbookmarkedReview = !bm.loadingBookmarks && wantedReview && !reviewBookmark ? wantedReview : null;
  const restoredReviewFromUrl = useRef(false);
  useEffect(() => {
    if (restoredReviewFromUrl.current || searchParams.get('bookmark')) return;
    if (!wantedReview || bm.loadingBookmarks || !reviewBookmark) return;
    restoredReviewFromUrl.current = true;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('review');
      next.set('bookmark', reviewBookmark.id);
      return next;
    }, {
      replace: true,
      state: fromLibrary ? location.state : { fromLibrary: 'reviews' },
    });
  }, [bm.loadingBookmarks, fromLibrary, location.state, reviewBookmark, searchParams, setSearchParams, wantedReview]);

  /**
   * Reopen whatever the URL names, once the list it has to be found in has
   * arrived. Guarded so it runs a single time: this reads the params and must
   * never react to its own writes, which is how a sync effect turns into a loop.
   */
  const restoredFromUrl = useRef(false);
  useEffect(() => {
    if (restoredFromUrl.current) return;
    const wanted = searchParams.get('bookmark');
    if (!wanted || bm.bookmarks.length === 0) return;
    restoredFromUrl.current = true;
    const found = bm.bookmarks.find((b: Bookmark) => b.id === wanted);
    if (found) selectBookmarkAndInitHighlights(found);
  }, [bm.bookmarks, searchParams, selectBookmarkAndInitHighlights]);

  // Share mutations update bookmarkDetail, so the displayed value can stay a
  // direct projection of the selected bookmark instead of synchronized state.
  const shareInfo = bm.bookmarkDetail?.share ?? null;

  const handleCreateShare = useCallback(async (settings: ConfirmedShare) => {
    if (!bm.selectedBookmark || shareLoading) return;
    setShareLoading(true);
    try {
      const info = await createShareLink(bm.selectedBookmark.id, settings);
      bm.setBookmarkDetail((prev: any) => prev?.id === bm.selectedBookmark?.id ? { ...prev, share: info } : prev);
      bm.setBookmarks((prev: Bookmark[]) => prev.map(b =>
        b.id === bm.selectedBookmark!.id ? { ...b, has_share: true } : b
      ));
    } finally {
      setShareLoading(false);
    }
  }, [bm.selectedBookmark, shareLoading, bm.setBookmarkDetail, bm.setBookmarks]);

  const handleOpenInConversation = async () => {
    const bookmarkId = bm.selectedBookmark?.id;
    const title = bm.bookmarkDetail?.title ?? bm.selectedBookmark?.title;
    if (!bookmarkId || !title || conversationAttempt?.error === null) return;
    setConversationAttempt({ bookmarkId, error: null });
    try {
      const created = await createConversation(`북마크 "${title}"의 리포트를 바탕으로 이야기해 줘`, { kind: 'bookmark', id: bookmarkId });
      // The bookmark's review opens in the conversation's 리뷰 tab straight away.
      navigate(`/c/${created.id}`, {
        state: { run: true, openReview: bm.selectedBookmark?.session_id || null, openReviewTitle: title },
      });
    } catch {
      setConversationAttempt({ bookmarkId, error: '대화를 시작하지 못했어요. 잠시 후 다시 시도해 주세요.' });
    }
  };
  const attemptForSelected = conversationAttempt && conversationAttempt.bookmarkId === bm.selectedBookmark?.id
    ? conversationAttempt
    : null;

  const handleRevokeShare = useCallback(async () => {
    if (!bm.selectedBookmark || shareLoading) return;
    setShareLoading(true);
    try {
      await revokeShareLink(bm.selectedBookmark.id);
      bm.setBookmarkDetail((prev: any) => {
        if (!prev || prev.id !== bm.selectedBookmark?.id) return prev;
        const next = { ...prev };
        delete next.share;
        return next;
      });
      bm.setBookmarks((prev: Bookmark[]) => prev.map(b =>
        b.id === bm.selectedBookmark!.id ? { ...b, has_share: false } : b
      ));
    } finally {
      setShareLoading(false);
    }
  }, [bm.selectedBookmark, shareLoading, bm.setBookmarkDetail, bm.setBookmarks]);

  // Old links still say ?tab=curriculum, which has its own route now; that
  // render only redirects, so it must not fetch on the way out.
  const redirectingToCurriculum = searchParams.get('tab') === 'curriculum';

  // Load bookmarks on arrival, unless this render only redirects to /curriculum.
  useEffect(() => {
    if (!redirectingToCurriculum) bm.loadBookmarks();
  }, [redirectingToCurriculum]);

  // One element, rendered once at the top of the shared container. Written
  // twice it was 33 props of copy-paste that had to be kept in step by hand.
  const bookmarkSidebar = (
    <BookmarkSidebar
    bookmarks={bm.bookmarks}
    filteredBookmarks={bm.filteredBookmarks}
    topicGroups={bm.topicGroups}
    allTopics={bm.allTopics}
    selectedBookmark={bm.selectedBookmark}
    selectedIds={bm.selectedIds}
    loadingBookmarks={bm.loadingBookmarks}
    searchQuery={bm.searchQuery}
    setSearchQuery={bm.setSearchQuery}
    allNotesMode={bm.allNotesMode}
    setAllNotesMode={bm.setAllNotesMode}
    topicAccordionOpen={bm.topicAccordionOpen}
    toggleTopicAccordion={bm.toggleTopicAccordion}
    showNewTopicInput={bm.showNewTopicInput}
    setShowNewTopicInput={bm.setShowNewTopicInput}
    newTopicInput={bm.newTopicInput}
    setNewTopicInput={bm.setNewTopicInput}
    overTopicId={bm.overTopicId}
    activeDragBookmark={bm.activeDragBookmark}
    sensors={bm.sensors}
    onDragStart={bm.handleDragStart}
    onDragOver={bm.handleDragOver}
    onDragEnd={bm.handleDragEnd}
    onSelect={handleSelectBookmarkDirect}
    onDelete={bm.handleDeleteBookmark}
    onToggleSelection={bm.handleToggleSelection}
    onSelectAll={bm.handleSelectAll}
    onDeselectAll={bm.handleDeselectAll}
    onBulkDelete={bm.handleBulkDelete}
    onBulkMove={bm.handleBulkMove}
    onAddTopic={bm.handleAddTopic}
    onStartSearch={onBack}
    onStartCurriculum={() => navigate('/curriculum')}
    />
  );

  if (redirectingToCurriculum) return <Navigate to="/curriculum" replace />;

  return (
    <main className="mypage" id="main" tabIndex={-1}>
      {/* Header */}
      <div className="mypage-app-header">
        <div className="mypage-header-nav">
          <button type="button" className="mypage-logo" onClick={onBack} aria-label="집현전 홈으로">
            <picture>
              <source srcSet="/Jiphyeonjeon_llama.webp" type="image/webp" />
              <img src="/Jiphyeonjeon_llama.png" alt="Jiphyeonjeon" className="mypage-logo-icon"
                width={128} height={128} loading="eager" fetchPriority="high"
                onError={(e) => { e.currentTarget.style.display = 'none'; }} />
            </picture>
            <span className="mypage-brand-name">집현전</span>
          </button>
          <div className="mypage-header-actions">
            <Link className="mypage-nav-btn mypage-nav-link mypage-library-return" to={returnTo}
              state={location.state?.libraryContext}>
              <span aria-hidden="true">←</span>
              {returnCopy}
            </Link>
            <AgentKeyButton className="mypage-nav-btn mypage-agent-key" />
            <Link className="mypage-nav-btn mypage-nav-link" to="/curriculum">
              {CURRICULUM_ICON}
              <span className="mypage-nav-label">커리큘럼</span>
            </Link>
          </div>
        </div>
      </div>

      {bm.actionError && (
        <div className="mypage-action-error" role="alert">
          {bm.actionError}
          <button type="button" onClick={() => bm.setActionError('')}>닫기</button>
        </div>
      )}

      {/* Bookmarks: the sidebar and the selected bookmark's report. */}
        {unbookmarkedReview ? (
          <section className="mypage-direct-review" aria-label="딥리뷰">
            <ReviewTab standalone key={unbookmarkedReview} sessionId={unbookmarkedReview} title="딥리뷰"
              onReplacement={sessionId => navigate('/mypage?review=' + encodeURIComponent(sessionId),
                { replace: true, state: location.state })} />
          </section>
        ) : (
          <div className={`mypage-content${libraryReader ? ' library-reader' : ''}`} role="region" aria-label="북마크">
            {libraryReader && (
              <button type="button" className="mypage-list-toggle" aria-expanded={showLibraryList}
                onClick={() => setShowLibraryList(open => !open)}>
                저장 목록 {showLibraryList ? '접기' : '펼치기'}
                <span aria-hidden="true">{showLibraryList ? '↑' : '↓'}</span>
              </button>
            )}
            {bookmarkSidebar}
            <ReportViewer
            key={bm.selectedBookmark?.id}
            reviewSessionId={bm.selectedBookmark?.session_id}
            reviewTitle={bm.selectedBookmark?.title}
            onReviewReplacement={sessionId => navigate('/mypage?review=' + encodeURIComponent(sessionId),
              { replace: true, state: location.state })}
            bookmarkDetail={bm.bookmarkDetail}
            loadingDetail={bm.loadingDetail}
            hasSelectedBookmark={!!bm.selectedBookmark}
            reportScrollRef={reportScrollRef}
            userHighlights={hl.userHighlights}
            sortedHighlights={hl.sortedHighlights}
            applyUserHighlights={hl.applyUserHighlights}
            expandedHighlightId={hl.expandedHighlightId}
            setExpandedHighlightId={hl.setExpandedHighlightId}
            highlightPopover={hl.highlightPopover}
            popoverPos={hl.popoverPos}
            setHighlightPopover={hl.setHighlightPopover}
            notesText={hl.notesText}
            setNotesText={hl.setNotesText}
            notesSaving={hl.notesSaving}
            recoveredBase={hl.recoveredBase}
            notesCollapsed={hl.notesCollapsed}
            setNotesCollapsed={hl.setNotesCollapsed}
            saveStatus={hl.saveStatus}
            highlightStatus={hl.highlightStatus}
            onRetryHighlights={hl.retryHighlights}
            autoHighlighting={hl.autoHighlighting}
            onSaveNotes={hl.handleSaveNotes}
            onAutoHighlight={hl.handleAutoHighlight}
            onClearAllHighlights={hl.handleClearAllHighlights}
            onRemoveHighlight={hl.handleRemoveHighlight}
            papersCollapsed={hl.papersCollapsed}
            setPapersCollapsed={hl.setPapersCollapsed}
            onExportReport={bm.handleExportReport}
            selectionToolbar={hl.selectionToolbar}
            memoMode={hl.memoMode}
            memoInput={hl.memoInput}
            setMemoInput={hl.setMemoInput}
            onAddHighlight={hl.handleAddHighlight}
            onStartMemo={hl.handleStartMemo}
            onSaveMemo={hl.handleSaveMemo}
            onCancelMemo={hl.handleCancelMemo}
            citationTreeData={exploration.citationTreeData}
            citationTreeLoading={exploration.citationTreeLoading}
            citationTreeError={exploration.citationTreeError}
            citationTreeWarning={exploration.citationTreeWarning}
            onGenerateCitationTree={() => {
              if (bm.selectedBookmark) {
                exploration.handleGenerateCitationTree(bm.selectedBookmark.id);
              }
            }}
            onDeleteCitationTree={exploration.handleDeleteCitationTree}
            onRenameBookmark={(title: string) => {
              if (bm.selectedBookmark) {
                bm.handleRenameBookmark(bm.selectedBookmark.id, title);
              }
            }}
            shareInfo={shareInfo}
            shareLoading={shareLoading}
            onCreateShare={handleCreateShare}
            onRevokeShare={handleRevokeShare}
            onOpenInConversation={handleOpenInConversation}
            openingConversation={attemptForSelected?.error === null}
            conversationError={attemptForSelected?.error ?? null}
            openNotes={openNotes}
            onOpenNotesConsumed={consumeOpenNotes}
            onRetryDetail={() => {
              if (bm.selectedBookmark) void selectBookmarkAndInitHighlights(bm.selectedBookmark);
            }}
            />
          </div>
        )}
    </main>
  );
}

export default MyPage;
