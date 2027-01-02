import { useState, useRef, useEffect, useCallback } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import './MyPage.css';
import { useBookmarks } from '../hooks/useBookmarks';
import { useHighlights } from '../hooks/useHighlights';
import { useExploration } from '../hooks/useExploration';
import { createShareLink, revokeShareLink, type ConfirmedShare } from '../api/client';
import { createConversation } from '../api/conversations';
import type { Bookmark } from './mypage/types';
import HomeSidebar from './home/HomeSidebar';
import { projectScope } from './home/useProjects';
import SEOHead from './SEOHead';
import ReportViewer from './mypage/ReportViewer';
import ReviewTab from './conversation/ReviewTab';
import './conversation/ConversationPage.css';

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

/** Reads one saved item or deep review. The lists live in ResearchLibrary, on ?library=. */
function MyPage() {
  const reportScrollRef = useRef<HTMLDivElement>(null);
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

  // Research-library links identify a completed review by session. Once the
  // bookmark list arrives, resolve it to the existing canonical bookmark URL.
  const wantedReview = searchParams.get('review');
  const wantedBookmark = searchParams.get('bookmark');
  const fromLibrary = libraryViewFromState(location.state);
  const returnView: LibraryView = fromLibrary ?? (wantedReview ? 'reviews' : wantedBookmark ? 'saved' : 'history');
  const returnCopy = ({
    history: '내 연구로',
    saved: '저장한 논문으로',
    reviews: '딥리뷰로',
  } satisfies Record<LibraryView, string>)[returnView];
  const returnTo = `/mypage?library=${returnView}`;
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
  useEffect(() => {
    if (wantedBookmark || !wantedReview || bm.loadingBookmarks || !reviewBookmark) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('review');
      next.set('bookmark', reviewBookmark.id);
      return next;
    }, {
      replace: true,
      state: fromLibrary ? location.state : { fromLibrary: 'reviews' },
    });
  }, [bm.loadingBookmarks, fromLibrary, location.state, reviewBookmark, setSearchParams, wantedBookmark, wantedReview]);

  // The URL alone decides what is open, so a sidebar link works while another
  // report is on screen. The ref keeps one address from being requested twice.
  const openedFromUrl = useRef<string | null>(null);
  const target = wantedBookmark ? bm.bookmarks.find((b: Bookmark) => b.id === wantedBookmark) : undefined;
  useEffect(() => {
    if (!target || openedFromUrl.current === target.id) return;
    openedFromUrl.current = target.id;
    void selectBookmarkAndInitHighlights(target);
  }, [target, selectBookmarkAndInitHighlights]);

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
        state: { ...projectScope(location.state), run: true, openReview: bm.selectedBookmark?.session_id || null, openReviewTitle: title },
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

  // Old links still say ?tab=curriculum or name nothing to read; those renders
  // only redirect, so they must not fetch on the way out.
  const redirect = searchParams.get('tab') === 'curriculum' ? '/curriculum'
    : wantedBookmark || wantedReview ? null : '/mypage?library=saved';
  useEffect(() => {
    if (!redirect) bm.loadBookmarks();
  }, [redirect]);

  if (redirect) return <Navigate to={redirect} replace />;

  const open = wantedBookmark !== null && bm.selectedBookmark?.id === wantedBookmark;
  const title = open ? bm.bookmarkDetail?.title ?? bm.selectedBookmark?.title : wantedReview ? '딥리뷰' : '저장한 논문';

  return (
    <div className="home-shell">
      <SEOHead title={`${title} | 집현전`} description="집현전 저장 자료" locale="ko_KR" robots="noindex,follow" />
      <HomeSidebar onNew={() => navigate('/')} onAsk={researchDraft => navigate('/', { state: { researchDraft } })} />
      <main id="main" tabIndex={-1} className="ws-page mypage" aria-label={wantedBookmark ? '저장한 논문' : '딥리뷰'}>
        <div className="ws-page-top">
          <Link className="ws-page-back" to={returnTo} state={location.state?.libraryContext}>
            <span aria-hidden="true">←</span> {returnCopy}
          </Link>
        </div>

        {bm.actionError && (
          <div className="mypage-action-error" role="alert">
            {bm.actionError}
            <button type="button" onClick={() => bm.setActionError('')}>닫기</button>
          </div>
        )}

        {unbookmarkedReview ? (
          <div className="mypage-direct-review">
            <ReviewTab standalone key={unbookmarkedReview} sessionId={unbookmarkedReview} title="딥리뷰"
              onReplacement={sessionId => navigate('/mypage?review=' + encodeURIComponent(sessionId),
                { replace: true, state: location.state })} />
          </div>
        ) : bm.loadError && !open ? (
          <div className="mypage-reader-message" role="alert">
            <p>저장한 자료를 불러오지 못했습니다.</p>
            <button type="button" onClick={bm.loadBookmarks}>다시 시도</button>
          </div>
        ) : !open ? (
          <div className="mypage-reader-message" role="status">
            {bm.loadingBookmarks || target || !wantedBookmark ? <p>불러오는 중...</p> : (
              <>
                <h1>자료를 찾을 수 없어요</h1>
                <p>삭제했거나 다른 계정에 저장한 자료일 수 있습니다.</p>
                <Link to="/mypage?library=saved">저장한 논문 보기</Link>
              </>
            )}
          </div>
        ) : (
          <ReportViewer
          key={bm.selectedBookmark?.id}
          reviewSessionId={bm.selectedBookmark?.session_id}
          reviewTitle={bm.selectedBookmark?.title}
          onReviewReplacement={sessionId => navigate('/mypage?review=' + encodeURIComponent(sessionId),
            { replace: true, state: location.state })}
          bookmarkDetail={bm.bookmarkDetail}
          loadingDetail={bm.loadingDetail}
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
        )}
      </main>
    </div>
  );
}

export default MyPage;
