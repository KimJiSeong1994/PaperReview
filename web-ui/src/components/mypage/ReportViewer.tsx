import { useState, useRef, useEffect, useMemo, Fragment } from 'react';
import { copyToClipboard } from '../../utils/clipboard';
import { viewerHrefForPaper } from '../../utils/blogPaperReference';
import type React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSlug from 'rehype-slug';
import ShareDialog from './ShareDialog';
import type { ConfirmedShare, HighlightItem, ShareInfo } from '../../api/client';
import type { CitationTreeData } from './types';
import ConsensusMeter from './ConsensusMeter';
import TableOfContents from '../BlogTableOfContents';
import ReportTabs, { type ReportTab } from './ReportTabs';
import ReviewTab from '../conversation/ReviewTab';
import { usePosterPreview } from '../conversation/usePosterPreview';
import type { HighlightStatus } from '../../hooks/useHighlightChanges';
import { isShareExpired } from './shareState';

export interface ReportViewerProps {
  reviewSessionId?: string;
  reviewTitle?: string;
  onReviewReplacement?: (id: string) => void;
  highlightStatus?: HighlightStatus;
  onRetryHighlights?: () => void;
  bookmarkDetail: any;
  loadingDetail: boolean;
  hasSelectedBookmark: boolean;
  reportScrollRef: React.RefObject<HTMLDivElement | null>;
  // User highlights
  userHighlights: HighlightItem[];
  sortedHighlights: HighlightItem[];
  applyUserHighlights: (children: React.ReactNode) => React.ReactNode;
  expandedHighlightId: string | null;
  setExpandedHighlightId: (id: string | null) => void;
  highlightPopover: { hl: HighlightItem } | null;
  popoverPos: { x: number; y: number } | null;
  setHighlightPopover: (v: null) => void;
  // Notes
  notesText: string;
  setNotesText: (v: string) => void;
  notesSaving: boolean;
  recoveredBase?: string | null;
  notesCollapsed: boolean;
  setNotesCollapsed: (v: boolean) => void;
  saveStatus: 'idle' | 'unsaved' | 'saving' | 'saved' | 'error' | 'conflict';
  autoHighlighting: boolean;
  onSaveNotes: () => void;
  onAutoHighlight: () => void;
  onClearAllHighlights: () => void;
  onRemoveHighlight: (id: string) => void;
  // Papers
  papersCollapsed: boolean;
  setPapersCollapsed: (v: boolean) => void;
  // Export
  onExportReport: () => void;
  // Selection toolbar
  selectionToolbar: { x: number; y: number; text: string } | null;
  memoMode: boolean;
  memoInput: string;
  setMemoInput: (v: string) => void;
  onAddHighlight: () => void;
  onStartMemo: () => void;
  onSaveMemo: () => void;
  onCancelMemo: () => void;
  // Citation Tree
  citationTreeData: CitationTreeData | null;
  citationTreeLoading: boolean;
  citationTreeError: string | null;
  citationTreeWarning?: string | null;
  onGenerateCitationTree: () => void;
  onDeleteCitationTree: () => void;
  onRenameBookmark: (title: string) => void;
  // Share
  shareInfo: ShareInfo | null;
  shareLoading: boolean;
  onCreateShare: (settings: ConfirmedShare) => Promise<void>;
  onRevokeShare: () => Promise<void>;
  /** "이 리포트로 새 대화": start a conversation about this bookmark's report. */
  onOpenInConversation?: () => void;
  openingConversation?: boolean;
  conversationError?: string | null;
  /** Expand and focus this bookmark's memo once after navigation from the library. */
  openNotes?: boolean;
  onOpenNotesConsumed?: () => void;
  onRetryDetail?: () => void;
}

export default function ReportViewer({
  bookmarkDetail, loadingDetail, hasSelectedBookmark, reviewSessionId, reviewTitle, onReviewReplacement,
  highlightStatus = 'idle', onRetryHighlights,
  reportScrollRef,
  userHighlights, sortedHighlights, applyUserHighlights,
  expandedHighlightId, setExpandedHighlightId,
  highlightPopover, popoverPos, setHighlightPopover,
  notesText, setNotesText, notesSaving, recoveredBase, notesCollapsed, setNotesCollapsed,
  saveStatus, autoHighlighting,
  onSaveNotes, onAutoHighlight, onClearAllHighlights, onRemoveHighlight,
  papersCollapsed, setPapersCollapsed,
  onExportReport,
  selectionToolbar, memoMode, memoInput, setMemoInput,
  onAddHighlight, onStartMemo, onSaveMemo, onCancelMemo,
  citationTreeData, citationTreeLoading, citationTreeError, citationTreeWarning,
  onGenerateCitationTree, onDeleteCitationTree,
  onRenameBookmark,
  shareInfo, shareLoading, onCreateShare, onRevokeShare,
  onOpenInConversation, openingConversation = false, conversationError = null,
  openNotes = false, onOpenNotesConsumed, onRetryDetail,
}: ReportViewerProps) {
  const shareExpired = isShareExpired(shareInfo);
  const sessionId: string | undefined = reviewSessionId || bookmarkDetail?.session_id;
  const posterPreview = usePosterPreview(sessionId);
  const [activeTab, setActiveTab] = useState<ReportTab>('report');
  const tabs: ReportTab[] = sessionId
    ? ['report', 'verification', 'poster', 'further-reading'] : ['report', 'further-reading'];
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingShare, setEditingShare] = useState(false);
  const [revokeError, setRevokeError] = useState(false);
  const shareUrl = useRef<HTMLInputElement>(null);
  const [shareCopy, setShareCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [expandedCitationId, setExpandedCitationId] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleSavingRef = useRef(false);
  const notesSectionRef = useRef<HTMLDivElement>(null);
  const notesTextareaRef = useRef<HTMLTextAreaElement>(null);
  const openedNotesFor = useRef<string | null>(null);

  useEffect(() => {
    const bookmarkId = bookmarkDetail?.id;
    if (!openNotes) {
      openedNotesFor.current = null;
      return;
    }
    if (loadingDetail || !bookmarkId || openedNotesFor.current === bookmarkId) return;
    setActiveTab('report');
    setNotesCollapsed(false);
    const frame = requestAnimationFrame(() => {
      const panel = reportScrollRef.current;
      const section = notesSectionRef.current;
      if (!panel || !section || !notesTextareaRef.current) return;
      openedNotesFor.current = bookmarkId;
      // Scroll the report only. Moving the document hides the paper title and return link.
      panel.scrollTop += section.getBoundingClientRect().top - panel.getBoundingClientRect().top;
      notesTextareaRef.current?.focus({ preventScroll: true });
      onOpenNotesConsumed?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [bookmarkDetail?.id, loadingDetail, onOpenNotesConsumed, openNotes, reportScrollRef, setNotesCollapsed]);

  // Group and sort citation nodes: root → backward → forward, then by citations desc
  const groupedNodes = useMemo(() => {
    if (!citationTreeData) return [];
    const order: Record<string, number> = { root: 0, backward: 1, forward: 2 };
    return [...citationTreeData.nodes].sort((a, b) => {
      const diff = (order[a.direction] ?? 9) - (order[b.direction] ?? 9);
      if (diff !== 0) return diff;
      return (b.citations ?? 0) - (a.citations ?? 0);
    });
  }, [citationTreeData]);

  // Build citation context lookup: nodeId → {contexts, intents, is_influential}
  const citationContextMap = useMemo(() => {
    if (!citationTreeData) return new Map<string, { contexts: string[]; intents: string[]; is_influential: boolean }>();
    const map = new Map<string, { contexts: string[]; intents: string[]; is_influential: boolean }>();
    for (const edge of citationTreeData.edges) {
      const nodeId = citationTreeData.root_paper_ids.includes(edge.source) ? edge.target : edge.source;
      const existing = map.get(nodeId);
      const edgeContexts = edge.contexts ?? [];
      if (!existing || edgeContexts.length > existing.contexts.length) {
        map.set(nodeId, {
          contexts: edgeContexts,
          intents: edge.intents ?? [],
          is_influential: edge.is_influential ?? false,
        });
      }
    }
    return map;
  }, [citationTreeData]);

  const nodeAbstractMap = useMemo(() => {
    if (!citationTreeData) return new Map<string, string>();
    const map = new Map<string, string>();
    for (const node of citationTreeData.nodes) {
      if (node.abstract) map.set(node.id, node.abstract);
    }
    return map;
  }, [citationTreeData]);

  // Auto-focus title input when entering edit mode
  useEffect(() => {
    if (editingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [editingTitle]);

  // Enter/Escape unmount the input; without this a keyboard user is dropped on
  // <body>. Only after a keyboard exit — a mouse click elsewhere chose its own target.
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const restoreTitleFocus = useRef(false);
  useEffect(() => {
    if (!editingTitle && restoreTitleFocus.current) {
      restoreTitleFocus.current = false;
      titleButtonRef.current?.focus();
    }
  }, [editingTitle]);

  const handleTitleSave = () => {
    if (titleSavingRef.current) return;
    titleSavingRef.current = true;
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== bookmarkDetail?.title) {
      onRenameBookmark(trimmed);
    }
    setEditingTitle(false);
    // Reset guard after current event cycle
    requestAnimationFrame(() => { titleSavingRef.current = false; });
  };

  if (!hasSelectedBookmark) {
    return (
      <div className="mypage-report-panel" role="region" aria-label="리서치 리포트">
        <div className="mypage-report-empty">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" width="40" height="40" style={{ color: 'var(--text-faint)', marginBottom: '12px' }}>
            <path d="M9 12h6m-6 4h6m2 5H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5.586a1 1 0 0 1 .707.293l5.414 5.414a1 1 0 0 1 .293.707V19a2 2 0 0 1-2 2z" />
          </svg>
          <p className="mypage-report-empty-title">북마크를 선택하세요</p>
          <p className="mypage-report-empty-subtitle">왼쪽 목록에서 북마크를 고르면 리포트가 열립니다</p>
          <p className="mypage-report-empty-subtitle">
            북마크에 대해 묻고 싶으면 &lsquo;이 리포트로 새 대화&rsquo;를 누르거나 홈에서 &lsquo;내 북마크에서 …&rsquo;라고 물어보세요
          </p>
        </div>
      </div>
    );
  }

  if (loadingDetail) {
    return (
      <div className="mypage-report-panel" role="region" aria-label="리서치 리포트">
        <div className="mypage-loading" role="status" style={{ padding: '40px' }}>리포트를 불러오는 중…</div>
      </div>
    );
  }

  if (!bookmarkDetail) return (
    <div className="mypage-report-panel" role="region" aria-label="리서치 리포트">
      <div className={sessionId ? 'mypage-report-notice' : 'mypage-report-empty'} role="alert">
        <p>선택한 저장 자료를 불러오지 못했습니다.{sessionId && ' 원본 리뷰를 표시합니다.'}</p>
        {onRetryDetail && <button type="button" className="mypage-nav-btn" onClick={onRetryDetail}>다시 시도</button>}
      </div>
      {sessionId && (
        <div className="mypage-report-scroll mypage-review-reader">
          <ReviewTab standalone key={sessionId} sessionId={sessionId} title={reviewTitle || '딥리뷰'}
            posterPreview={posterPreview} onReplacement={onReviewReplacement} />
        </div>
      )}
    </div>
  );

  return (
    <div className="mypage-report-panel" role="region" aria-label="리서치 리포트">

      {/* Header */}
      <div className="mypage-report-header">
        <div className="mypage-report-heading">
        {editingTitle ? (
          <input
            ref={titleInputRef}
            className="mypage-report-title-input"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={handleTitleSave}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { restoreTitleFocus.current = true; handleTitleSave(); }
              if (e.key === 'Escape') { restoreTitleFocus.current = true; setEditingTitle(false); }
            }}
          />
        ) : (
          <h2
            className="mypage-report-title"
            onDoubleClick={() => {
              setTitleDraft(bookmarkDetail.title);
              setEditingTitle(true);
            }}
            title="더블클릭 또는 제목 수정 버튼으로 바꿀 수 있습니다"
          >
            {bookmarkDetail.title}
          </h2>
        )}
        {/* Titles start out as "<query> - <date>", so the question is only worth
            repeating once the title has been renamed away from it. */}
        {bookmarkDetail.query && !bookmarkDetail.title?.startsWith(bookmarkDetail.query) && (
          <p className="mypage-report-query" title={bookmarkDetail.query}>검색어 · {bookmarkDetail.query}</p>
        )}
        </div>
        <div className="mypage-detail-export-btns">
          {!editingTitle && (
            <button
              ref={titleButtonRef}
              type="button"
              className="mypage-export-btn"
              aria-label="제목 수정"
              title="제목 수정"
              onClick={() => {
                setTitleDraft(bookmarkDetail.title);
                setEditingTitle(true);
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="12" height="12" aria-hidden="true">
                <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
              </svg>
            </button>
          )}
          {/* It tags sentences of a report that is already written; "review" here
              means the pipeline that produced the report, which this does not run. */}
          <button
            className="mypage-export-btn"
            onClick={onAutoHighlight}
            aria-label={autoHighlighting ? '분석 중' : '자동 하이라이트'}
            disabled={autoHighlighting || highlightStatus === 'saving' || highlightStatus === 'error' || !bookmarkDetail?.report_markdown}
            title="핵심 문장을 자동으로 표시합니다"
          >
            {autoHighlighting ? (
              <>
                <svg className="mypage-auto-highlight-spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="12" height="12">
                  <path d="M12 2v4m0 12v4m-7.07-2.93l2.83-2.83m8.48-8.48l2.83-2.83M2 12h4m12 0h4M4.93 4.93l2.83 2.83m8.48 8.48l2.83 2.83" />
                </svg>
                분석 중...
              </>
            ) : (
              <>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="12" height="12">
                  <path d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                </svg>
                <span className="mypage-wide-action">자동 하이라이트</span>
                <span className="mypage-narrow-action" aria-hidden="true">자동 표시</span>
              </>
            )}
          </button>
          {onOpenInConversation && (
            <button
              className="mypage-export-btn mypage-ask-btn"
              onClick={onOpenInConversation}
              aria-label={openingConversation ? '여는 중…' : '이 리포트로 새 대화'}
              disabled={openingConversation}
              title="이 북마크의 리포트를 바탕으로 대화를 시작합니다"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="12" height="12" aria-hidden="true">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
              {openingConversation ? '여는 중…' : <><span className="mypage-wide-action">이 리포트로 </span>새 대화</>}
            </button>
          )}
          {bookmarkDetail.report_markdown && (
            <button className="mypage-export-btn" onClick={onExportReport} title="마크다운으로 내보내기">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="12" height="12">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              .md
            </button>
          )}
          <button
            className={`mypage-export-btn mypage-share-btn${shareInfo && !shareExpired ? ' active' : ''}`}
            onClick={() => {
              if (shareInfo && !shareExpired) {
                shareUrl.current?.focus();
                shareUrl.current?.select();
              } else setEditingShare(true);
            }}
            disabled={shareLoading}
            title={shareInfo && !shareExpired ? '공유 링크 사용 중' : '공유 링크 만들기'}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="12" height="12">
              <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
              <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" /><line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
            </svg>
            {shareLoading ? '...' : '공유'}
          </button>
        </div>
      </div>

      {editingShare && <ShareDialog id={bookmarkDetail.id} title={bookmarkDetail.title}
        onClose={() => setEditingShare(false)} publish={onCreateShare} />}
      {/* Share panel */}
      {shareInfo && (
        <div className={`mypage-share-panel${shareExpired ? ' is-expired' : ''}`}>
          <div className="mypage-share-panel-row">
            {shareExpired ? (
              <span className="mypage-share-expired-note">
                이 공유 링크는 만료되어 더 이상 열리지 않습니다.
              </span>
            ) : (
              <>
                <input
                  ref={shareUrl}
                  aria-label="공유 링크 주소"
                  className="mypage-share-url-input"
                  value={`${window.location.origin}/share/${shareInfo.token}`}
                  readOnly
                  onClick={(e) => (e.target as HTMLInputElement).select()}
                />
                <button
                  className="mypage-share-copy-btn"
                  onClick={() => {
                    const url = `${window.location.origin}/share/${shareInfo.token}`;
                    const done = (state: 'copied' | 'failed') => {
                      setShareCopy(state);
                      setTimeout(() => setShareCopy('idle'), 2000);
                    };
                    // The helper falls back to execCommand on plain-http origins; either
                    // path can still fail, and the button must not say it succeeded.
                    copyToClipboard(url).then(() => done('copied'), () => done('failed'));
                  }}
                >
                  {shareCopy === 'copied' ? '복사됨!' : shareCopy === 'failed' ? '복사 실패' : '복사'}
                </button>
              </>
            )}
            <button className="mypage-share-revoke-btn" disabled={shareLoading} onClick={async () => {
              setRevokeError(false);
              try { await onRevokeShare(); } catch { setRevokeError(true); }
            }}
              title={shareExpired ? '만료된 링크 정리' : '공유 링크 해제'}>
              {shareExpired ? '정리' : '해제'}
            </button>
          </div>
          <div className="mypage-share-panel-meta">
            {shareExpired
              ? `${new Date(shareInfo.expires_at).toLocaleDateString()} 만료됨 · 위 "공유"로 새 링크를 만들 수 있습니다`
              : `${new Date(shareInfo.expires_at).toLocaleDateString()}까지 유효 · ${shareInfo.mode === 'snapshot' ? '공유 시점 내용' : '변경 사항 자동 반영'}`}
          </div>
          {!shareExpired && (shareInfo.include_notes || shareInfo.include_highlight_memos) && (
            <div className="mypage-share-panel-meta">{[shareInfo.include_notes && '개인 연구 메모',
              shareInfo.include_highlight_memos && '하이라이트 메모'].filter(Boolean).join(' · ')} 공유 중</div>
          )}
          {revokeError && <p role="alert" className="share-error">링크 해제를 확인하지 못했습니다. 아직 열릴 수 있으니 다시 확인해 주세요.</p>}
        </div>
      )}

      {conversationError && (
        <div className="mypage-citation-table-error" role="alert">{conversationError}</div>
      )}

      {(highlightStatus === 'error' || highlightStatus === 'auto-error') && (
        <div className="mypage-report-notice" role="alert">
          <p>{highlightStatus === 'error'
            ? '하이라이트 변경 사항이 아직 저장되지 않았습니다.'
            : '자동 하이라이트 분석을 완료하지 못했습니다.'}</p>
          <button type="button" className="mypage-nav-btn" onClick={onRetryHighlights}>
            {highlightStatus === 'error' ? '하이라이트 다시 저장' : '자동 분석 다시 시도'}
          </button>
        </div>
      )}

      <ReportTabs tabs={tabs} activeTab={activeTab} setActiveTab={setActiveTab}
        relatedCount={citationTreeData?.nodes.length} />

      {sessionId && (activeTab === 'verification' || activeTab === 'poster') && (
        <div className="mypage-report-scroll mypage-review-reader" role="tabpanel" tabIndex={0}
          id={`report-panel-${activeTab}`} aria-labelledby={`report-tab-${activeTab}`}>
          <ReviewTab key={sessionId + activeTab} sessionId={sessionId} section={activeTab}
            title={bookmarkDetail.title} savedReport={bookmarkDetail} posterPreview={posterPreview}
            onReplacement={onReviewReplacement} />
        </div>
      )}

      {/* Keep the reading position and the selection listener on the same node. */}
        <div className="mypage-report-scroll" ref={reportScrollRef} hidden={activeTab !== 'report'}
          role="tabpanel" tabIndex={0} id="report-panel-report" aria-labelledby="report-tab-report">
          {/* Papers list */}
          {bookmarkDetail.papers && bookmarkDetail.papers.length > 0 && (
            <div className={`mypage-papers-section ${papersCollapsed ? 'collapsed' : ''}`}>
              <div
                className="mypage-papers-header"
                role="button"
                tabIndex={0}
                aria-expanded={!papersCollapsed}
                onClick={() => setPapersCollapsed(!papersCollapsed)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPapersCollapsed(!papersCollapsed); } }}
              >
                <svg className="mypage-papers-chevron" viewBox="0 0 16 16" fill="currentColor" width="10" height="10">
                  <path d="M6 4l4 4-4 4z" />
                </svg>
                <span>논문 ({bookmarkDetail.papers.length})</span>
              </div>
              {!papersCollapsed && (
                <div className="mypage-detail-papers">
                  {bookmarkDetail.papers.map((p: any, i: number) => (
                    <div key={i} className="mypage-detail-paper">
                      <span className="mypage-detail-paper-title">{p.title}</span>
                      <span className="mypage-detail-paper-meta">
                        {p.authors?.slice(0, 2).join(', ')}{p.authors?.length > 2 ? ' et al.' : ''} {p.year && `(${p.year})`}
                      </span>
                      {/* The PDF used to open in MyPage's own tab; it now opens the standalone viewer. */}
                      <a
                        className="mypage-detail-paper-pdf"
                        href={viewerHrefForPaper(p, 'bookmark', bookmarkDetail.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        PDF 보기 ↗
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Report markdown */}
          {bookmarkDetail.report_markdown && (
            <div className="mypage-report-section">
              <h3 className="mypage-report-section-title">리포트</h3>
              <TableOfContents
                postKey={bookmarkDetail.id ?? bookmarkDetail.title ?? ''}
                containerSelector=".mypage-report-content"
                depth={3}
                scrollRootSelector=".mypage-report-scroll"
                classPrefix="mypage-toc"
              />
              <div className="mypage-report-content prose-base">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  rehypePlugins={[rehypeSlug]}
                  components={userHighlights.length > 0 ? {
                    p: ({ children }) => {
                      let c: React.ReactNode = children;
                      c = applyUserHighlights(c);
                      return <p>{c}</p>;
                    },
                    li: ({ children }) => {
                      let c: React.ReactNode = children;
                      c = applyUserHighlights(c);
                      return <li>{c}</li>;
                    },
                    td: ({ children }) => {
                      let c: React.ReactNode = children;
                      c = applyUserHighlights(c);
                      return <td>{c}</td>;
                    },
                  } : undefined}
                >
                  {bookmarkDetail.report_markdown}
                </ReactMarkdown>
              </div>
            </div>
          )}

          {/* Highlight Popover */}
          {highlightPopover && popoverPos && (highlightPopover.hl.memo || highlightPopover.hl.implication || highlightPopover.hl.question_for_authors) && (
            <div className="mypage-hl-popover" style={{ left: popoverPos.x, top: popoverPos.y }}>
              <button className="mypage-hl-popover-close" onClick={() => setHighlightPopover(null)}>&times;</button>
              {/* Strength/Weakness + Confidence badges */}
              {(highlightPopover.hl.strength_or_weakness || highlightPopover.hl.confidence_level) && (
                <div className="mypage-hl-popover-badges">
                  {highlightPopover.hl.strength_or_weakness && (
                    <span className={`mypage-hl-badge mypage-hl-badge-${highlightPopover.hl.strength_or_weakness}`}>
                      {highlightPopover.hl.strength_or_weakness === 'strength' ? '강점' : '약점'}
                    </span>
                  )}
                  {highlightPopover.hl.confidence_level && (
                    <span className="mypage-hl-badge mypage-hl-badge-confidence" title="리뷰어 확신도">
                      확신도 {highlightPopover.hl.confidence_level}/5
                    </span>
                  )}
                </div>
              )}
              {highlightPopover.hl.memo && <div className="mypage-hl-popover-memo">{highlightPopover.hl.memo}</div>}
              {highlightPopover.hl.question_for_authors && (
                <div className="mypage-hl-popover-question">
                  <span className="mypage-hl-popover-question-label">저자에게 묻는 질문</span>
                  {highlightPopover.hl.question_for_authors}
                </div>
              )}
              {highlightPopover.hl.implication && (
                <div className="mypage-hl-popover-implication">
                  <span className="mypage-hl-popover-implication-label">시사점</span>
                  {highlightPopover.hl.implication}
                </div>
              )}
            </div>
          )}

          {/* Notes & Highlights */}
          <div ref={notesSectionRef} className={`mypage-notes-section ${notesCollapsed ? 'collapsed' : ''}`} role="region" aria-label="메모와 하이라이트">
            <div className="mypage-notes-header">
              <button type="button" className="mypage-notes-toggle" onClick={() => setNotesCollapsed(!notesCollapsed)}
                aria-expanded={!notesCollapsed}>
                <svg className="mypage-notes-chevron" viewBox="0 0 16 16" fill="currentColor" width="10" height="10">
                  <path d="M6 4l4 4-4 4z" />
                </svg>
                메모와 하이라이트
              </button>
              {highlightStatus === 'saving' && <span className="mypage-notes-saving" role="status">하이라이트 저장 중…</span>}
              {(notesSaving || saveStatus === 'saving') && <span className="mypage-notes-saving">저장 중...</span>}
              {saveStatus === 'unsaved' && recoveredBase == null && <span className="mypage-notes-unsaved">저장 대기</span>}
              {saveStatus === 'saved' && <span className="mypage-notes-saved">저장됨</span>}
              {saveStatus === 'error' && (
                <button type="button" className="mypage-notes-error" onClick={(event) => {
                  event.stopPropagation();
                  onSaveNotes();
                }}>저장 실패 · 다시 시도</button>
              )}
              {saveStatus === 'conflict' && <>
                <span role="alert" className="mypage-notes-conflict">다른 화면의 변경 감지 · 현재 초안 보관</span>
                {onRetryDetail && <button type="button" className="mypage-notes-error" onClick={onRetryDetail}>서버 메모와 비교</button>}
              </>}
              {userHighlights.length > 0 && (
                <span className="mypage-notes-badge">{userHighlights.length}</span>
              )}
              {userHighlights.length > 0 && (
                <button
                  className="mypage-clear-highlights-btn"
                  onClick={(e) => { e.stopPropagation(); onClearAllHighlights(); }}
                  title="하이라이트 모두 지우기"
                >모두 지우기</button>
              )}
            </div>
            {!notesCollapsed && (
              <div className="mypage-notes-body">
                <ConsensusMeter highlights={userHighlights} />
                {recoveredBase != null && (
                  <div className="mypage-recovered-note">
                    <strong>이 탭에 남은 초안을 복구했습니다.</strong>
                    <details><summary>현재 서버 메모 확인</summary><p>{recoveredBase || '저장된 메모가 없습니다.'}</p></details>
                    <button type="button" onClick={onSaveNotes}>초안으로 저장</button>
                    <button type="button" onClick={() => setNotesText(recoveredBase)}>초안 버리고 서버 메모 사용</button>
                  </div>
                )}
                <textarea
                  ref={notesTextareaRef}
                  aria-label="연구 메모"
                  className="mypage-notes-textarea"
                  value={notesText}
                  onChange={(e) => setNotesText(e.target.value)}
                  onBlur={recoveredBase == null ? onSaveNotes : undefined}
                  placeholder="메모를 남겨 보세요..."
                  rows={4}
                />
                {userHighlights.length > 0 && (
                  <div className="mypage-highlights-list">
                    <div className="mypage-highlights-title">
                      하이라이트 ({userHighlights.length})
                    </div>
                    {sortedHighlights.map(hl => (
                      <div
                        key={hl.id}
                        className={`mypage-highlight-item${expandedHighlightId === hl.id ? ' expanded' : ''}`}
                      >
                        <div className="mypage-highlight-item-content">
                          {(hl.memo || hl.implication || hl.question_for_authors || hl.text.length > 100) && (
                            <button type="button" className="mypage-highlight-toggle"
                              aria-expanded={expandedHighlightId === hl.id}
                              onClick={() => setExpandedHighlightId(expandedHighlightId === hl.id ? null : hl.id)}>
                              {expandedHighlightId === hl.id ? '접기' : '자세히 보기'}
                            </button>
                          )}
                          <mark className="mypage-highlight-item-text" style={hl.color && hl.color !== '#a5b4fc' ? { background: `${hl.color}44`, borderLeftColor: hl.color } : undefined}>
                            {expandedHighlightId !== hl.id && hl.text.length > 100 ? hl.text.slice(0, 100) + '...' : hl.text}
                          </mark>
                          <div className="mypage-highlight-item-tags">
                            {hl.section && <span className="mypage-highlight-section-badge">{hl.section}</span>}
                            {hl.strength_or_weakness && (
                              <span className={`mypage-hl-badge-inline mypage-hl-badge-${hl.strength_or_weakness}`}>
                                {hl.strength_or_weakness === 'strength' ? 'S' : 'W'}
                              </span>
                            )}
                            {hl.confidence_level && (
                              <span className="mypage-hl-badge-inline mypage-hl-badge-confidence" title={`확신도 ${hl.confidence_level}/5`}>
                                C{hl.confidence_level}
                              </span>
                            )}
                          </div>
                          {expandedHighlightId === hl.id && (
                            <>
                              {hl.memo && <div className="mypage-highlight-item-memo">{hl.memo}</div>}
                              {hl.question_for_authors && (
                                <div className="mypage-highlight-question">
                                  <span className="mypage-highlight-question-label">Q.</span>
                                  {hl.question_for_authors}
                                </div>
                              )}
                              {hl.implication && (
                                <div className="mypage-highlight-implication">
                                  <span className="mypage-highlight-implication-label">시사점</span>
                                  {hl.implication}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                        <button className="mypage-highlight-remove" onClick={(e) => { e.stopPropagation(); onRemoveHighlight(hl.id); }} title="하이라이트 지우기" aria-label="하이라이트 지우기">&#x2715;</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

      {/* ── Further Reading Tab ── */}
      {activeTab === 'further-reading' && (
        <div className="mypage-report-scroll" role="tabpanel" tabIndex={0}
          id="report-panel-further-reading" aria-labelledby="report-tab-further-reading">
          <div className="mypage-citation-table-container">
            {citationTreeLoading && (
              <div className="mypage-citation-table-loading">인용 관계 분석 중...</div>
            )}
            {citationTreeError && (
              <div className="mypage-citation-table-error">{citationTreeError}</div>
            )}
            {!citationTreeData && !citationTreeLoading && (
              <div className="mypage-citation-table-empty">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" width="32" height="32" style={{ color: 'var(--text-faint)' }}>
                  <path d="M12 3v6m0 0l-4 4m4-4l4 4m-8 0v4m8-4v4" /><circle cx="4" cy="21" r="2" /><circle cx="12" cy="21" r="2" /><circle cx="20" cy="21" r="2" />
                </svg>
                <p>인용 관계로 이 리포트와 이어진 논문을 찾습니다</p>
                <button
                  className="mypage-citation-generate-btn"
                  onClick={onGenerateCitationTree}
                  disabled={citationTreeLoading}
                >
                  분석 시작
                </button>
              </div>
            )}
            {citationTreeData && citationTreeData.nodes.length === 0 && (
              <div className="mypage-citation-empty-result">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" width="32" height="32" style={{ color: 'var(--text-faint)' }}>
                  <path d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <p>Semantic Scholar에서 찾은 논문이 없습니다</p>
                <p className="mypage-citation-empty-hint">DOI가 있거나 국제 학술지에 색인된 논문일수록 찾을 가능성이 높습니다.</p>
                <button
                  className="mypage-citation-generate-btn"
                  onClick={onGenerateCitationTree}
                  disabled={citationTreeLoading}
                >
                  다시 시도
                </button>
              </div>
            )}
            {citationTreeData && citationTreeData.nodes.length > 0 && (
              <>
                {citationTreeWarning && (
                  <div className="mypage-citation-warning">{citationTreeWarning}</div>
                )}
                <div className="mypage-citation-table-meta">
                  <span>논문 {citationTreeData.nodes.length}편</span>
                  <span>인용 {citationTreeData.edges.length}건</span>
                  <span>{new Date(citationTreeData.generated_at).toLocaleDateString()}</span>
                  <button
                    className="mypage-citation-delete-btn"
                    onClick={onDeleteCitationTree}
                    title="관련 논문 분석 결과 삭제"
                  >삭제</button>
                </div>
                <table className="mypage-citation-table">
                  <thead>
                    <tr>
                      <th>제목</th>
                      <th>저자</th>
                      <th>연도</th>
                      <th>인용</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groupedNodes.map((node) => {
                      const ctx = citationContextMap.get(node.id);
                      const hasContext = (ctx?.contexts?.length ?? 0) > 0;
                      const abstract = nodeAbstractMap.get(node.id);
                      const isExpanded = expandedCitationId === node.id;
                      const isExpandable = node.direction !== 'root' && (hasContext || !!abstract);

                      return (
                        <Fragment key={node.id}>
                          <tr
                            className={`mypage-citation-row mypage-citation-${node.direction}${isExpandable ? ' mypage-citation-expandable' : ''}${isExpanded ? ' mypage-citation-expanded' : ''}`}
                            onClick={() => isExpandable && setExpandedCitationId(isExpanded ? null : node.id)}
                          >
                            <td className="mypage-citation-title-cell">
                              {node.url ? (
                                <a href={node.url} target="_blank" rel="noopener noreferrer" className="mypage-citation-link" onClick={(e) => e.stopPropagation()}>
                                  {node.title}
                                </a>
                              ) : (
                                node.title
                              )}
                              {isExpandable && (
                                <span className="mypage-citation-expand-icon">{isExpanded ? ' ▾' : ' ▸'}</span>
                              )}
                            </td>
                            <td className="mypage-citation-meta-cell">{node.authors?.slice(0, 2).join(', ')}{(node.authors?.length ?? 0) > 2 ? ' et al.' : ''}</td>
                            <td className="mypage-citation-meta-cell">{node.year || '—'}</td>
                            <td className="mypage-citation-meta-cell">
                              {node.citations ?? 0}
                              {ctx?.is_influential && <span className="mypage-citation-influential-dot" title="영향력 있는 인용" />}
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr className="mypage-citation-context-row">
                              <td colSpan={4}>
                                <div className="mypage-citation-context">
                                  {ctx?.intents && ctx.intents.length > 0 && (
                                    <div className="mypage-citation-intents">
                                      {ctx.intents.map((intent, i) => (
                                        <span key={i} className="mypage-citation-intent-badge">{intent}</span>
                                      ))}
                                      {ctx.is_influential && (
                                        <span className="mypage-citation-influential-badge">영향력 있음</span>
                                      )}
                                    </div>
                                  )}
                                  {hasContext ? (
                                    ctx!.contexts.map((text, i) => (
                                      <p key={i} className="mypage-citation-context-text">"{text}"</p>
                                    ))
                                  ) : abstract ? (
                                    <p className="mypage-citation-context-abstract">
                                      <span className="mypage-citation-context-label">초록: </span>{abstract}
                                    </p>
                                  ) : null}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </div>
      )}

      {/* Selection toolbar */}
      {activeTab === 'report' && selectionToolbar && (
        <div
          className={`mypage-selection-toolbar ${memoMode ? 'memo-mode' : ''}`}
          style={{ left: selectionToolbar.x, top: selectionToolbar.y }}
        >
          {memoMode ? (
            <div className="mypage-memo-form">
              <div className="mypage-memo-preview">
                {selectionToolbar.text.length > 60 ? selectionToolbar.text.slice(0, 60) + '...' : selectionToolbar.text}
              </div>
              <input
                className="mypage-memo-input"
                value={memoInput}
                onChange={(e) => setMemoInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) onSaveMemo();
                  if (e.key === 'Escape') onCancelMemo();
                }}
                placeholder="메모 입력..."
                autoFocus
              />
              <div className="mypage-memo-actions">
                <button className="mypage-memo-save-btn" onClick={onSaveMemo}>저장</button>
                <button className="mypage-memo-cancel-btn" onClick={onCancelMemo}>취소</button>
              </div>
            </div>
          ) : (
            <>
              <button className="mypage-selection-toolbar-btn" onClick={onAddHighlight} aria-label="선택한 문장 하이라이트">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
                  <path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
                하이라이트
              </button>
              <div className="mypage-selection-toolbar-divider" />
              <button className="mypage-selection-toolbar-btn" onClick={onStartMemo} aria-label="선택한 문장에 메모">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                메모
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
