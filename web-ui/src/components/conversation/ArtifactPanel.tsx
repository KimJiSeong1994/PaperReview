import { lazy, Suspense, useLayoutEffect, useMemo, useRef } from 'react';
import LazyLoadErrorBoundary from '../LazyLoadErrorBoundary';
import type { GraphData, Paper, PaperPdfBlock, PdfHighlightsBlock, SearchResultsBlock } from '../../types';
import ReviewTab from './ReviewTab';
import { usePosterPreview } from './usePosterPreview';
import { searchLabel } from './conversationBlocks';

import PaperComparison from './PaperComparison';
import EvidencePanel from './EvidencePanel';
import ReadingGraph from './ReadingGraph';
import { type ReadingContext } from './readingGraphData';

// The /paper-viewer route's viewer: same pdf.js core, proxy and highlight overlay.
const PaperViewerPanel = lazy(() => import('../mypage/PaperViewerPanel'));

export type ArtifactTab = 'evidence' | 'list' | 'graph' | 'compare' | 'review' | 'pdf';

interface ArtifactPanelProps {
  wide: boolean;
  previous: boolean;
  comparison?: number[];
  onCompare?: (ranks: number[]) => void;
  onInsertNumber?: (rank: number, question?: string, selection?: number[]) => void;
  context: ReadingContext;
  resultSeq?: number;
  search: SearchResultsBlock | null;
  graph: GraphData | null;
  /** The turn that owns this search is still streaming, so its graph may yet arrive. */
  graphPending: boolean;
  /** Session for the 리뷰 tab (report, verification, poster); the tab shows only with one. */
  review: { sessionId: string; title: string } | null;
  /** Paper for the PDF tab (with highlights when the tool found some); the tab shows only with one. */
  pdf: PaperPdfBlock | PdfHighlightsBlock | null;
  /** Remounts the viewer when another turn's paper or highlights are shown. */
  pdfKey: string;
  tab: ArtifactTab;
  onTab: (tab: ArtifactTab) => void;
  selectedPaper: Paper | null;
  onSelect: (paper: Paper | null) => void;
  onClose: () => void;
}

const TAB_LABEL: Partial<Record<ArtifactTab, string>> = { evidence: '답변 근거', graph: '관계 그래프', compare: '비교표', review: '리뷰', pdf: 'PDF' };

/** One source set powers citation details, full list and relationship map. */
function ArtifactPanel({ wide, previous, comparison, onCompare, onInsertNumber, context, resultSeq, search, graph, graphPending, review, pdf, pdfKey, tab, onTab, selectedPaper, onSelect, onClose }: ArtifactPanelProps) {
  const posterPreview = usePosterPreview(review?.sessionId);
  const papers = useMemo(() => search?.papers ?? [], [search]);
  const tabs: ArtifactTab[] = [
    ...(search && context.cited.length > 0 ? ['evidence' as const] : []),
    'list',
    'graph',
    ...(papers.length > 1 ? ['compare' as const] : []),
    ...(review ? ['review' as const] : []),
    ...(pdf ? ['pdf' as const] : []),
  ];
  // The viewer resets whenever bookmarkDetail changes identity, so build it once per paper.
  const pdfDetail = useMemo(() => (pdf ? {
    papers: [{ title: pdf.paper_title, authors: pdf.authors ?? [], year: pdf.year ?? undefined, pdf_url: pdf.pdf_url ?? undefined }],
  } : null), [pdf]);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const sheet = dialog.current;
    if (!sheet) return;
    // The native modal makes the covered conversation inert and restores focus.
    if (sheet.showModal) sheet.showModal();
    else sheet.open = true;
    return () => sheet.close?.();
  }, [wide]);

  const panel = useRef<HTMLDivElement>(null);
  const tabList = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = tabList.current;
    const current = row?.querySelector<HTMLButtonElement>('[aria-selected=true]');
    if (!row || !current) return;
    const offset = current.getBoundingClientRect().left - row.getBoundingClientRect().left;
    if (offset < 0) row.scrollLeft += offset;
    else if (offset + current.offsetWidth > row.clientWidth) row.scrollLeft += offset + current.offsetWidth - row.clientWidth;
  }, [tab, wide, tabs.length]);
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [tab, resultSeq, selectedPaper]);
  const coverage = search?.degraded?.includes('source_incomplete') ? '일부 출처 미응답'
    : search?.partial ? '일부 결과만 표시' : null;
  const contentTitle = tab === 'pdf' ? pdf?.paper_title : tab === 'review' ? review?.title
    : tab === 'list' && search ? searchLabel(search) : '';

  const content = (
    <>
      <div className="conv-artifact-bar">
        <strong className="conv-material-title">연구 자료</strong>
        {contentTitle && <span className="conv-artifact-query" title={contentTitle}>{contentTitle}</span>}
        {coverage && tab !== 'pdf' && tab !== 'review' && (
          <span className="conv-artifact-coverage">{coverage}</span>
        )}
        <button type="button" className="conv-icon-btn conv-artifact-close" aria-label="연구 자료 닫기" onClick={onClose}>
          <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
            <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
        <div className="conv-tabs" ref={tabList} role="tablist" aria-label="보기">
          {tabs.map(name => (
            <button
              key={name}
              type="button"
              role="tab"
              id={`conv-tab-${name}`}
              aria-controls="conv-panel"
              aria-label={name === 'evidence' ? `답변 근거 ${context.cited.length}`
                : name === 'list' && search ? `전체 목록 ${papers.length}` : undefined}
              tabIndex={tab === name ? 0 : -1}
              onKeyDown={event => {
                const index = tabs.indexOf(name);
                const next = {
                  ArrowRight: tabs[(index + 1) % tabs.length],
                  ArrowLeft: tabs[(index + tabs.length - 1) % tabs.length],
                  Home: tabs[0],
                  End: tabs[tabs.length - 1],
                }[event.key];
                if (!next) return;
                event.preventDefault();
                onTab(next);
                document.getElementById(`conv-tab-${next}`)?.focus();
              }}
              aria-selected={tab === name}
              className={`conv-tab${tab === name ? ' is-active' : ''}`}
              onClick={() => onTab(name)}
            >
              {TAB_LABEL[name] ?? '전체 목록'}
              {name === 'evidence' && <span className="conv-tab-count">{context.cited.length}</span>}
              {name === 'list' && search && <span className="conv-tab-count">{papers.length}</span>}
            </button>
          ))}
        </div>
      </div>
      {previous && (tab === 'evidence' || tab === 'graph' || tab === 'list' || tab === 'compare') && (
        <div className="conv-previous">
          <strong>이전 검색 결과</strong> · 질문의 논문 번호는 최근 검색 기준이에요.
        </div>
      )}
      <div ref={panel} className="conv-artifact-body" id="conv-panel" role="tabpanel" aria-labelledby={`conv-tab-${tab}`}>
        {tab === 'pdf' && pdf ? (
          <div className="conv-pdf">
            <div className="conv-pdf-bar">
              {'highlights' in pdf && <span className="conv-artifact-query">하이라이트 {pdf.highlights.length}개</span>}
              <a className="conv-results-more" href={pdf.viewer_url} target="_blank" rel="noopener noreferrer">새 창에서 열기 ↗</a>
            </div>
            <LazyLoadErrorBoundary>
              <Suspense fallback={<p className="conv-artifact-empty">뷰어 불러오는 중…</p>}>
                <PaperViewerPanel
                  key={pdfKey}
                  bookmarkDetail={pdfDetail}
                  loadingDetail={false}
                  hasSelectedBookmark
                  autoSelectFirst
                  highlights={'highlights' in pdf ? pdf.highlights : undefined}
                />
              </Suspense>
            </LazyLoadErrorBoundary>
          </div>
        ) : tab === 'review' && review ? (
          <ReviewTab posterPreview={posterPreview} key={review.sessionId} sessionId={review.sessionId} title={review.title} />
        ) : !search ? (
          <p className="conv-artifact-empty">검색 결과가 생기면 관계 그래프와 목록이 여기에 열립니다.</p>
        ) : tab === 'compare' ? (
          <PaperComparison key={resultSeq} papers={papers} cited={context.cited}
            selectedRank={selectedPaper ? papers.indexOf(selectedPaper) + 1 : undefined}
            ranks={comparison} onChange={onCompare}
            onInsert={onInsertNumber ? ranks => onInsertNumber(ranks[0],
              `${ranks.map(n => n + '번').join(', ')} 논문의 연구 방법, 실험 조건과 한계를 비교해 줘. 직접 비교할 수 없는 지표를 구분하고 근거를 달아 줘.`, ranks) : undefined} />
        ) : tab === 'evidence' || tab === 'list' ? (
          <EvidencePanel key={`${resultSeq}:${tab}`} all={tab === 'list'} search={search} graph={graph} context={context} selectedPaper={selectedPaper}
            onSelect={onSelect} onInsertNumber={onInsertNumber}
            onShowGraph={() => onTab('graph')} onSelectGraph={paper => { onSelect(paper); onTab('graph'); }}
            onShowList={() => onTab('list')} />
        ) : (
          graph ? (
            <ReadingGraph key={resultSeq ?? search.query_hash} graph={graph} search={search}
              context={context} selectedPaper={selectedPaper} onSelect={onSelect}
              onInsertNumber={onInsertNumber} onShowList={() => onTab('list')} />
          ) : graphPending ? (
            <p className="conv-artifact-empty">관계 그래프를 그리는 중이에요. 목록은 먼저 볼 수 있어요.</p>
          ) : (
            <div className="conv-artifact-empty">
              <p>이 검색은 관계 그래프를 만들지 못했어요.</p>
              <button type="button" className="conv-results-more" onClick={() => onTab('list')}>목록에서 보기 →</button>
            </div>
          )
        )}
      </div>
    </>
  );

  return wide ? (
    <aside className="conv-artifact" id="conv-artifact" aria-label="연구 자료">{content}</aside>
  ) : (
    <dialog ref={dialog} className="conv-artifact" id="conv-artifact" aria-label="연구 자료" onCancel={onClose}>
      {content}
    </dialog>
  );
}

export default ArtifactPanel;
