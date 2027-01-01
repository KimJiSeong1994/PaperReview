import type { ResearchSource } from '../types';
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, Suspense, lazy, type ReactNode } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { projectScope } from './home/useProjects';
import PaperList from './PaperList';
import DetailPanel from './DetailPanel';
import LazyLoadErrorBoundary from './LazyLoadErrorBoundary';
import { GraphResearchButton } from './GraphResearch';
import { preferredFast } from '../utils/searchPreference';
import { useSearchMode } from '../hooks/useSearchMode';
import AdaptiveSearch from './AdaptiveSearch';
import SearchBar from './SearchBar';
import {
  searchPapers,
  trackSearchClick,
  getGraphData,
  startDeepReview,
  saveBookmark,
  fetchBatchReferences,
  classifyPosterError,
  classifyPosterResponse,
  createConversation,
  downloadPosterPdf,
  generatePoster,
  generatePosterDirect,
} from '../api/client';
import type { Paper, GraphData } from '../types';
import { isRenderableGraph, rankedNeighbors } from './graph/graphPresentation';
import HomeWorkspace from './home/HomeWorkspace';
import { rememberRecentSearch } from './home/recentSearches';
import { useDeepReview } from '../hooks/useDeepReview';
import { useAuth } from '../contexts/AuthContext';
import { draftRecovery } from '../utils/restoreComposerDraft';
import { generateApaCitation } from '../utils/citation';
import { copyToClipboard } from '../utils/clipboard';
import { openPaperViewer, viewerHrefForPaper } from '../utils/blogPaperReference';
import {
  type BlogOrigin,
  trackBookmarkSave,
  trackConversationStart,
  trackDeepReviewComplete,
  trackDeepReviewFail,
  trackDeepReviewStart,
  trackPaperSelect,
  trackPosterGenerateComplete,
  trackPosterGenerateFail,
  trackPosterGenerateStart,
  trackReportDownload,
  trackSearchEvent,
} from '../analytics/events';

const GraphViewComponent = lazy(() => import('./GraphView'));

// PDF 실패는 다시 눌러 볼 값어치가 있는지로 갈린다. 서버에 Chromium 이 없으면
// 재시도는 같은 503 을 되돌려 줄 뿐이므로, 그 경우엔 이미 손에 쥔 HTML 로 안내한다.
const posterPdfErrorMessage = (
  error: ReturnType<typeof classifyPosterError>,
): string => {
  if (error.errorCode === 'poster_pdf_unavailable') {
    return 'PDF 내보내기를 지원하지 않는 서버입니다. 다시 시도해도 결과는 같으니 Download 로 HTML 을 받으세요.';
  }
  const reason = error.error || '알 수 없는 오류';
  return error.retryable === false
    ? `PDF 생성 실패: ${reason} — 다시 시도해도 같은 결과입니다.`
    : `PDF 생성 실패: ${reason} — 잠시 후 다시 시도해 주세요.`;
};


// Only classify known transport signals. Error objects can carry credentials,
// provider responses, and the submitted query, including when a proxy fails.
function requestFailure(error: unknown) {
  if (!error || typeof error !== 'object') return 'unknown';
  const { name, code, message, response } = error as {
    name?: unknown; code?: unknown; message?: unknown; response?: { status?: unknown };
  };
  if (name === 'AbortError' || name === 'CanceledError' || code === 'ERR_CANCELED') return 'cancelled';
  if (response?.status === 401) return 'unauthorized';
  if (response?.status === 503) return 'busy';
  if (code === 'ECONNREFUSED' || code === 'ERR_NETWORK'
    || (typeof message === 'string' && /Network Error|Failed to fetch/.test(message))) return 'network';
  return 'unknown';
}

type SearchTiming = {
  prefix: string;
  abortController: AbortController;
  marks: Set<string>;
  measures: Set<string>;
  frameCleanup: (() => void) | null;
  framePending: boolean;
  listCommitMarked: boolean;
  enrichmentDone: boolean;
};

const markPerformance = (name: string): boolean => {
  const performanceApi = globalThis.performance;
  if (!performanceApi || typeof performanceApi.mark !== 'function') return false;
  try {
    performanceApi.mark(name);
    return true;
  } catch {
    return false;
  }
};

const measurePerformance = (name: string, startMark: string, endMark: string): boolean => {
  const performanceApi = globalThis.performance;
  if (!performanceApi || typeof performanceApi.measure !== 'function') return false;
  try {
    performanceApi.measure(name, startMark, endMark);
    return true;
  } catch {
    return false;
  }
};

const clearPerformanceEntry = (type: 'mark' | 'measure', name: string): void => {
  const performanceApi = globalThis.performance;
  try {
    if (type === 'mark') {
      performanceApi?.clearMarks?.(name);
    } else {
      performanceApi?.clearMeasures?.(name);
    }
  } catch {
    // Performance APIs are optional in non-browser/test environments.
  }
};

function SearchPage({ header }: { header?: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, setShowLoginModal, showLoginModal } = useAuth();

  const [papers, setPapers] = useState<Paper[]>([]);
  const fastSearch = useSearchMode()?.fast ?? preferredFast();
  const [followup, setFollowup] = useState<{ query: string; cacheHit?: boolean; yearStart?: number | null; yearEnd?: number | null } | null>(null);
  const [selectedPaper, setSelectedPaper] = useState<Paper | null>(null);
  // Set from each search response; sent back with a click so the event can be
  // joined to the search that produced the result.
  const [queryHash, setQueryHash] = useState<string>('');
  // Random per search, sent with the impression and echoed back on each click
  // so the anonymous analytics channel can join the two. Encodes nothing about
  // the query itself — see SearchImpression in analytics/events.
  const [searchId, setSearchId] = useState<string>('');
  const [rankingVariant, setRankingVariant] = useState<string>('');
  const [graphData, setGraphData] = useState<GraphData | null>(null);
  const [graphFailed, setGraphFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [enrichmentLoading, setEnrichmentLoading] = useState(false);
  const [publishedRequestId, setPublishedRequestId] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  // Survives a failed search so the empty state can hand the query back
  // instead of dropping it (a chip click has no other copy of it).
  const [attemptedQuery, setAttemptedQuery] = useState('');

  // Deep Review states
  const [selectedPapersForReview, setSelectedPapersForReview] = useState<Set<string>>(new Set());
  const {
    reviewSessionId, reviewStatus, reviewProgress, reviewReport,
    verificationStats, startReview: startReviewHook, resetReview, retryReport,
  } = useDeepReview();
  const [showReport, setShowReport] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [showResultsPanel, setShowResultsPanel] = useState(true);
  const [showDetailsPanel, setShowDetailsPanel] = useState(true);

  // Bookmark states
  const [bookmarkSaved, setBookmarkSaved] = useState(false);

  // Poster states
  const [posterLoading, setPosterLoading] = useState(false);
  const [posterHtml, setPosterHtml] = useState<string | null>(null);
  // Kept apart from posterHtml: closing must only hide the modal. The
  // response HTML is the only copy of a run that costs up to 240s of LLM
  // time, and a stray click on the overlay used to throw it away.
  const [posterOpen, setPosterOpen] = useState(false);
  const [posterWarning, setPosterWarning] = useState<string | null>(null);
  const [posterPdfLoading, setPosterPdfLoading] = useState(false);
  const [posterPdfError, setPosterPdfError] = useState<string | null>(null);
  // Declared above the de-auth reset because that block has to abort it.
  const posterPdfAbortRef = useRef<AbortController | null>(null);
  // A search owns the primary request and reference enrichment. Graph
  // replacement requests get a child controller so replacing a seed graph
  // never cancels the rest of the search lifetime.
  const searchAbortRef = useRef<AbortController | null>(null);
  const graphAbortRef = useRef<AbortController | null>(null);
  const graphAbortCleanupRef = useRef<(() => void) | null>(null);
  const searchRequestIdRef = useRef(0);
  const searchTimingsRef = useRef(new Map<number, SearchTiming>());
  // Query guidance (non-academic query feedback)
  const [guidanceMessage, setGuidanceMessage] = useState<string | null>(null);
  const [guidanceSticky, setGuidanceSticky] = useState(false);
  const openingRef = useRef<symbol | null>(null);
  const [openingConversation, setOpeningConversation] = useState(false);
  const cleanupSearchTiming = useCallback((requestId: number) => {
    const timing = searchTimingsRef.current.get(requestId);
    if (!timing) return;

    timing.frameCleanup?.();
    timing.frameCleanup = null;
    timing.framePending = false;
    for (const mark of timing.marks) clearPerformanceEntry('mark', mark);
    for (const measure of timing.measures) clearPerformanceEntry('measure', measure);
    searchTimingsRef.current.delete(requestId);
  }, []);
  const invalidateSearchLifetime = useCallback(() => {
    searchRequestIdRef.current += 1;
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    graphAbortCleanupRef.current?.();
    graphAbortCleanupRef.current = null;
    graphAbortRef.current?.abort();
    graphAbortRef.current = null;
    for (const requestId of searchTimingsRef.current.keys()) {
      cleanupSearchTiming(requestId);
    }
  }, [cleanupSearchTiming]);
  // logout() clears tokens and navigates to '/', but a SearchPage already
  // mounted there is never unmounted, so everything a session produced would be
  // inherited by whoever logs in next on this device. Reset during render
  // (React's documented pattern) rather than in an effect, so nothing stale is
  // ever painted for the new user.
  //
  // All three de-auth paths funnel through setIsAuthenticated(false) — the
  // logout button, the auth:logout event an interceptor fires on an expired
  // token, and a failed token check at startup — so this one block covers them.
  // Trade-off: an expired token therefore also discards the report, and logging
  // back in as the same user does not bring it back. That is deliberate; a
  // server-derived report should not outlive the session it came from.
  const pendingSearchRef = useRef<{ query: string; blog?: BlogOrigin; source: 'home' | 'fixed_bar' | 'url_prefill' } | null>(null);
  const [prevAuthenticated, setPrevAuthenticated] = useState(isAuthenticated);
  if (prevAuthenticated !== isAuthenticated) {
    setPrevAuthenticated(isAuthenticated);
    setOpeningConversation(false);
    setPapers([]);
    setSelectedPaper(null);
    setGraphData(null);
    setGraphFailed(false);
    setQueryHash('');
    setSearchId('');
    setRankingVariant('');
    setLoading(false);
    setEnrichmentLoading(false);
    setPublishedRequestId(null);
    setFollowup(null);
    setQuery('');
    setAttemptedQuery('');
    setGuidanceMessage(null);
    setGuidanceSticky(false);
    setPosterHtml(null);
    setPosterOpen(false);
    setPosterPdfLoading(false);
    setPosterPdfError(null);
    resetReview();
    setShowReport(false);
    setSelectedPapersForReview(new Set());
    setBookmarkSaved(false);
  }

  const communityByPaper = useMemo(() => Object.fromEntries(
    (graphData?.nodes || [])
      .filter(node => typeof node.community_id === 'number')
      .map(node => [
      String(node.id),
      {
        communityId: node.community_id ?? 0,
        label: node.community_label || `주제 ${Number(node.community_id ?? 0) + 1}`,
      },
    ]),
  ), [graphData]);

  const selectedKey = selectedPaper ? String(selectedPaper.result_key ?? selectedPaper.doc_id) : null;
  const neighbors = useMemo(
    () => rankedNeighbors(graphData, selectedKey, 5),
    [graphData, selectedKey],
  );
  const highlightedPapers = useMemo(
    () => new Set(neighbors.map(neighbor => neighbor.id)),
    [neighbors],
  );
  const papersByKey = useMemo(() => new Map<string, Paper>(papers.map(paper => (
    [String(paper.result_key ?? paper.doc_id), paper] as const
  ))), [papers]);
  const relatedPapers = useMemo(() => neighbors.flatMap(neighbor => {
    const paper = papersByKey.get(neighbor.id);
    return paper
      ? [{ paper, weight: neighbor.weight, sharedTerms: neighbor.sharedTerms }]
      : [];
  }), [neighbors, papersByKey]);

  const trackedCompletedReviewRef = useRef(false);
  const toolsButtonRef = useRef<HTMLButtonElement>(null);
  const posterModalRef = useRef<HTMLDivElement>(null);
  // The control that opened the poster, so closing hands focus back to it.
  // The tools-menu item unmounts with its menu, so that path points at Tools.
  const posterTriggerRef = useRef<HTMLElement | null>(null);

  // Auto-dismiss guidance message. Hard failures opt out — the window is a
  // nudge for the non-academic hint, but it silently ate the search error and
  // left the empty state looking like a blank result. 8s rather than 3s: the
  // non-academic hint is a 40-character instruction carrying two worked
  // examples, and 3s is under the time it takes to read it once.
  useEffect(() => {
    if (!guidanceMessage || guidanceSticky) return;
    const timer = setTimeout(() => setGuidanceMessage(null), 8000);
    return () => clearTimeout(timer);
  }, [guidanceMessage, guidanceSticky]);

  // Keep render pure. Cancel work for the outgoing session at commit,
  // before a new user's UI can paint or a pending download can complete.
  useLayoutEffect(() => () => {
    openingRef.current = null;
    invalidateSearchLifetime();
    posterPdfAbortRef.current?.abort();
  }, [invalidateSearchLifetime, isAuthenticated]);

  const newImpressionId = () => (
    globalThis.crypto?.randomUUID?.() ?? `s_${Math.random().toString(36).slice(2)}`
  );

  const hashString = (str: string) => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return Math.abs(hash).toString();
  };

  const isStaleSearch = (requestId: number, abortController: AbortController) => (
    searchRequestIdRef.current !== requestId ||
    searchAbortRef.current !== abortController ||
    abortController.signal.aborted
  );

  const getSearchTiming = (requestId: number): SearchTiming | undefined => (
    searchTimingsRef.current.get(requestId)
  );

  const markSearchPhase = (timing: SearchTiming | undefined, phase: string): string | undefined => {
    if (!timing) return undefined;
    const name = `${timing.prefix}.${phase}`;
    if (!timing.marks.has(name) && markPerformance(name)) {
      timing.marks.add(name);
    }
    return name;
  };

  const measureSearchPhase = (
    timing: SearchTiming | undefined,
    phase: string,
    startPhase: string,
    endPhase: string,
  ) => {
    if (!timing) return;
    const name = `${timing.prefix}.${phase}`;
    if (timing.measures.has(name)) return;
    const measured = measurePerformance(
      name,
      `${timing.prefix}.${startPhase}`,
      `${timing.prefix}.${endPhase}`,
    );
    if (measured) timing.measures.add(name);
  };

  const completeSearchTiming = (requestId: number) => {
    const timing = getSearchTiming(requestId);
    if (
      !timing
      || !timing.listCommitMarked
      || !timing.enrichmentDone
      || timing.framePending
    ) return;
    cleanupSearchTiming(requestId);
  };

  const scheduleListFrame = (
    requestId: number,
    abortController: AbortController,
  ) => {
    const timing = getSearchTiming(requestId);
    if (!timing || timing.framePending) return;

    timing.framePending = true;
    const onFrame = () => {
      timing.frameCleanup = null;
      timing.framePending = false;
      if (isStaleSearch(requestId, abortController)) {
        cleanupSearchTiming(requestId);
        return;
      }
      markSearchPhase(timing, 'list-frame');
      measureSearchPhase(timing, 'submit-to-list', 'submit', 'list-frame');
      completeSearchTiming(requestId);
    };

    if (typeof globalThis.requestAnimationFrame === 'function') {
      const frameId = globalThis.requestAnimationFrame(onFrame);
      timing.frameCleanup = () => {
        globalThis.cancelAnimationFrame?.(frameId);
      };
    } else {
      const timeoutId = globalThis.setTimeout(onFrame, 0);
      timing.frameCleanup = () => globalThis.clearTimeout(timeoutId);
    }
  };

  const finishEnrichmentTiming = (
    requestId: number,
    abortController: AbortController,
  ) => {
    if (isStaleSearch(requestId, abortController)) return;
    const timing = getSearchTiming(requestId);
    if (!timing) return;
    markSearchPhase(timing, 'enrichment-end');
    measureSearchPhase(timing, 'submit-to-enrichment', 'submit', 'enrichment-end');
    timing.enrichmentDone = true;
    completeSearchTiming(requestId);
  };

  useEffect(() => {
    if (publishedRequestId === null) return;
    const timing = getSearchTiming(publishedRequestId);
    if (!timing || isStaleSearch(publishedRequestId, timing.abortController)) return;
    timing.listCommitMarked = true;
    markSearchPhase(timing, 'list-commit');
    scheduleListFrame(publishedRequestId, timing.abortController);
  // The publication ID is the only reactive input; timing and lifetime refs
  // are intentionally read at the post-commit boundary.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishedRequestId]);

  const startGraphRequest = (parentSignal: AbortSignal): AbortController => {
    graphAbortCleanupRef.current?.();
    graphAbortCleanupRef.current = null;
    graphAbortRef.current?.abort();

    const graphController = new AbortController();
    const abortFromParent = () => graphController.abort();
    if (parentSignal.aborted) {
      graphController.abort();
    } else {
      parentSignal.addEventListener('abort', abortFromParent);
      graphAbortCleanupRef.current = () => {
        parentSignal.removeEventListener('abort', abortFromParent);
      };
    }
    graphAbortRef.current = graphController;
    return graphController;
  };

  const finishGraphRequest = (graphController: AbortController) => {
    if (graphAbortRef.current !== graphController) return;
    graphAbortCleanupRef.current?.();
    graphAbortCleanupRef.current = null;
    graphAbortRef.current = null;
  };

  const loadGraph = async (requestId: number, parent: AbortController, items: Paper[]) => {
    if (isStaleSearch(requestId, parent)) return;
    const controller = startGraphRequest(parent.signal);
    const current = () => !isStaleSearch(requestId, parent) &&
      !controller.signal.aborted && graphAbortRef.current === controller;
    try {
      const graph = await getGraphData(JSON.stringify(items), controller.signal);
      if (!current()) return;
      if (!isRenderableGraph(graph)) {
        setGraphFailed(true);
        return;
      }
      setGraphData(graph);
      setGraphFailed(false);
      const timing = getSearchTiming(requestId);
      markSearchPhase(timing, 'graph-end');
      measureSearchPhase(timing, 'submit-to-graph', 'submit', 'graph-end');
    } catch (error) {
      if (current()) {
        setGraphFailed(true);
        console.warn('Graph enrichment failed:', requestFailure(error));
      }
    } finally {
      finishGraphRequest(controller);
    }
  };

  const retryGraph = async () => {
    const parent = searchAbortRef.current;
    if (!parent || publishedRequestId === null || enrichmentLoading || graphAbortRef.current ||
        isStaleSearch(publishedRequestId, parent)) return;
    setEnrichmentLoading(true);
    try {
      await loadGraph(publishedRequestId, parent, papers);
    } finally {
      if (!isStaleSearch(publishedRequestId, parent)) setEnrichmentLoading(false);
    }
  };

  const enrichSearchResults = async (
    requestId: number,
    abortController: AbortController,
    basePapers: Paper[],
  ) => {
    if (isStaleSearch(requestId, abortController)) return;
    setEnrichmentLoading(true);

    const enrichReferences = async () => {
      // Reference enrichment is authenticated. Anonymous search must remain a
      // public graph flow instead of turning a background 401 into a login modal.
      if (!isAuthenticated) return;

      const topPapers = basePapers.slice(0, 5).map(p => ({
        title: p.title,
        doi: p.doi,
        arxiv_id: p.arxiv_id,
      }));

      try {
        const { references } = await fetchBatchReferences(topPapers, abortController.signal);
        if (isStaleSearch(requestId, abortController) || references.length === 0) return;

        const existingKeys = new Set(basePapers.map(p => p.result_key ?? p.doc_id));
        const refPapers: Paper[] = [];
        for (const ref of references) {
          if (!ref.title?.trim()) continue;
          const resultKey = ref.paper_id
            ? `reference:${ref.source}:${ref.paper_id}`
            : `reference:${JSON.stringify([ref.title, ref.authors, ref.year, ref.url, ref.source])}`;
          if (existingKeys.has(resultKey)) continue;
          existingKeys.add(resultKey);
          refPapers.push({
            doc_id: hashString(ref.title),
            result_key: resultKey,
            title: ref.title,
            authors: ref.authors || [],
            year: ref.year,
            abstract: ref.abstract || '',
            url: ref.url || '',
            citations: ref.citations,
            source: 'reference',
            parent_paper_title: ref.parent_paper_title,
          });
        }

        if (refPapers.length === 0 || isStaleSearch(requestId, abortController)) return;

        const merged = [...basePapers, ...refPapers];
        setPapers(merged);
        await loadGraph(requestId, abortController, merged);
      } catch (error) {
        if (!isStaleSearch(requestId, abortController)) {
          console.warn('Reference enrichment failed:', requestFailure(error));
        }
      }
    };

    try {
      await Promise.allSettled([
        loadGraph(requestId, abortController, basePapers),
        fastSearch ? undefined : enrichReferences(),
      ]);
    } finally {
      if (!isStaleSearch(requestId, abortController)) {
        setEnrichmentLoading(false);
        finishEnrichmentTiming(requestId, abortController);
      }
    }
  };

  const handleSearch = async (searchQuery: string, source: 'home' | 'fixed_bar' | 'url_prefill' = papers.length > 0 || query ? 'fixed_bar' : 'home', blog?: BlogOrigin) => {
    if (!searchQuery.trim()) return;

    // Search is a signed-in feature. Keep the query so it runs right after login.
    if (!isAuthenticated) {
      pendingSearchRef.current = { query: searchQuery.trim(), source, blog };
      setAttemptedQuery(searchQuery);
      setGuidanceMessage('로그인하면 이 검색을 바로 이어서 실행합니다.');
      setShowLoginModal(true);
      return;
    }

    setFollowup(null);
    rememberRecentSearch(searchQuery);
    setAttemptedQuery(searchQuery);
    const impressionId = newImpressionId();
    setSearchId(impressionId);
    invalidateSearchLifetime();
    const requestId = searchRequestIdRef.current;
    const abortController = new AbortController();
    searchAbortRef.current = abortController;
    const timing: SearchTiming = {
      prefix: `search.${requestId}`,
      abortController,
      marks: new Set(),
      measures: new Set(),
      frameCleanup: null,
      framePending: false,
      listCommitMarked: false,
      enrichmentDone: false,
    };
    searchTimingsRef.current.set(requestId, timing);
    markSearchPhase(timing, 'submit');

    setGuidanceMessage(null);
    setGuidanceSticky(false);
    setEnrichmentLoading(false);

    // Delay loading indicator so non-academic responses (~0.5s) don't flash it
    const loadingTimer = setTimeout(() => {
      if (!isStaleSearch(requestId, abortController)) {
        setLoading(true);
        setQuery(searchQuery);
      }
    }, 500);

    try {
      markSearchPhase(timing, 'api-start');
      const results = await searchPapers({
        query: searchQuery,
        max_results: 50,
        sources: ['arxiv', 'connected_papers', 'google_scholar', 'openalex', 'dblp', 'openalex_korean'],
        ...(fastSearch ? { include_related: false, fast_mode: true } : { include_related: true }),
        use_llm_search: false,
      }, abortController.signal);
      markSearchPhase(timing, 'api-end');
      measureSearchPhase(timing, 'api', 'api-start', 'api-end');

      if (isStaleSearch(requestId, abortController)) {
        cleanupSearchTiming(requestId);
        return;
      }

      setQueryHash(results.query_hash || '');

      const variant = String(
        (results.stage_modes as Record<string, unknown> | undefined)?.ranking_variant ?? '',
      );
      setRankingVariant(variant);

      // A fallback classification cannot reject results the backend retrieved.
      const qa = results.query_analysis;
      if (qa && qa.is_academic === false && !qa.analysis_status) {
        clearTimeout(loadingTimer);
        setGuidanceMessage(
          '학술 논문 및 연구 관련 주제를 입력해주세요. 예: "transformer attention mechanism", "강화학습 정책 최적화"'
        );
        setPapers([]);
        setGraphData(null);
        setSelectedPaper(null);
        setSelectedPapersForReview(new Set());
        setQuery('');
        setLoading(false);
        setPublishedRequestId(requestId);
        finishEnrichmentTiming(requestId, abortController);
        trackSearchEvent(searchQuery, 'non_academic', 0, source, { searchId: impressionId });
        return;
      }

      // Academic query confirmed — ensure loading is shown until primary search results render
      clearTimeout(loadingTimer);
      setLoading(true);
      setQuery(searchQuery);

      if (results.metadata?.partial || results.metadata?.degraded?.length || results.degraded?.length) {
        const labels: Record<string, string> = {
          arxiv: 'arXiv', connected_papers: 'Connected Papers', google_scholar: 'Google Scholar',
          openalex: 'OpenAlex', dblp: 'DBLP', openalex_korean: '국내 논문',
        };
        const unavailable = Object.keys(results.metadata?.source_errors ?? {})
          .filter(key => Object.hasOwn(labels, key)).map(key => labels[key]);
        const detail = unavailable.length ? ` (${unavailable.join(', ')})` : '';
        const freshness = results.metadata?.effective_filters?.sort_by === 'submittedDate'
          ? ' 최신 논문이 누락될 수 있습니다.' : '';
        setGuidanceSticky(true);
        setGuidanceMessage(`일부 검색 결과를 확인하지 못했습니다${detail}.${freshness} 잠시 후 다시 검색해 주세요.`);
      }

      const allPapers: Paper[] = [];

      Object.entries(results.results).forEach(([source, sourcePapers]) => {
        sourcePapers.forEach(paper => {
          const title = paper.title || 'Untitled';

          allPapers.push({
            ...paper,
            doc_id: paper.doc_id || hashString(title),
            title,
            authors: paper.authors || [],
            year: paper.year || paper.published,
            journal: paper.journal || paper.publication || paper.venue || '',
            abstract: paper.abstract || '',
            url: paper.url || paper.paper_url,
            source: paper.source || source,
          });
        });
      });

      // The API returns papers grouped by source, so the loop above yields
      // every arXiv hit, then every Scholar hit, and so on — which discards
      // the cross-source ranking the backend computed. `_rank` carries that
      // order; papers without one (partial/timed-out responses) keep their
      // arrival order at the end.
      allPapers.sort(
        (a, b) => (a._rank ?? Number.MAX_SAFE_INTEGER) - (b._rank ?? Number.MAX_SAFE_INTEGER)
      );

      const filters = results.metadata?.effective_filters;
      setFollowup({ query: searchQuery, cacheHit: results.cache_hit, yearStart: filters?.year_start, yearEnd: filters?.year_end });
      setPapers(allPapers);
      setGraphData(null);
      setGraphFailed(false);
      setPublishedRequestId(requestId);
      trackSearchEvent(searchQuery, allPapers.length > 0 ? 'success' : 'empty', allPapers.length, source,
        { searchId: impressionId, rankingVariant: variant, cacheHit: results.cache_hit });

      if (allPapers.length > 0) {
        setSelectedPaper(allPapers[0]);
        setSelectedPapersForReview(new Set());
        void enrichSearchResults(requestId, abortController, allPapers);
      } else {
        setSelectedPaper(null);
        setSelectedPapersForReview(new Set());
        finishEnrichmentTiming(requestId, abortController);
      }
    } catch (error) {
      clearTimeout(loadingTimer);
      markSearchPhase(timing, 'api-end');
      measureSearchPhase(timing, 'api', 'api-start', 'api-end');

      if (isStaleSearch(requestId, abortController)) {
        cleanupSearchTiming(requestId);
        return;
      }
      const failure = requestFailure(error);
      if (failure === 'cancelled') {
        // The delayed loading state may already have published this query.
        setQuery(query);
        cleanupSearchTiming(requestId);
        return;
      }

      if (failure === 'unauthorized') setShowLoginModal(true);
      const errorMessage = {
        network: '검색 서버에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.',
        unauthorized: '로그인이 만료되었습니다. 다시 로그인해 주세요.',
        busy: '검색 서비스가 현재 요청을 처리할 수 없습니다(503). 잠시 후 다시 시도해 주세요.',
        unknown: '잠시 후 다시 시도해 주세요.',
      }[failure];
      setGuidanceSticky(true);
      setGuidanceMessage(`검색 중 오류가 발생했습니다. ${errorMessage}`);

      setPapers([]);
      setGraphData(null);
      setSelectedPaper(null);
      setSelectedPapersForReview(new Set());
      setPublishedRequestId(requestId);
      finishEnrichmentTiming(requestId, abortController);
      trackSearchEvent(searchQuery, 'error', 0, source, { searchId: impressionId });
    } finally {
      clearTimeout(loadingTimer);
      if (!isStaleSearch(requestId, abortController)) {
        setLoading(false);
      }
    }
  };

  // The home composer starts a conversation; /?q= and the results bar keep the direct search.
  const startConversation = async (searchQuery: string, reference?: ResearchSource, blog?: BlogOrigin) => {
    const trimmed = searchQuery.trim();
    // Guests go through handleSearch's sign-in gate, which replays here after login.
    if (!trimmed || !isAuthenticated) {
      handleSearch(searchQuery, 'home', blog);
      return;
    }
    if (openingRef.current) return;
    const attempt = Symbol('conversation');
    openingRef.current = attempt;
    setOpeningConversation(true);
    const restoreDraft = draftRecovery(trimmed, reference);
    if (!reference) rememberRecentSearch(trimmed);
    try {
      const created = reference ? await createConversation(trimmed, reference) : await createConversation(trimmed);
      if (openingRef.current !== attempt) return;
      trackConversationStart(blog ?? 'home');
      navigate(`/c/${created.id}`, { state: { run: true, ...projectScope(location.state) } });
    } catch (error) {
      const failure = requestFailure(error);
      if (failure === 'unauthorized' || failure === 'cancelled') {
        restoreDraft();
        return;
      }
      if (openingRef.current !== attempt) return;
      if (reference) {
        restoreDraft();
        const missingDocument = reference.kind === 'document'
          && (error as { response?: { status?: unknown } } | null)?.response?.status === 404;
        setGuidanceSticky(true);
        setGuidanceMessage(missingDocument
          ? 'PDF 본문의 보관 기간(30일)이 지났거나 삭제됐어요. PDF를 다시 열어 주세요.'
          : '선택한 자료로 대화를 시작하지 못했어요. 자료를 다시 확인해 주세요.');
        return;
      }
      // Plain public questions can still use the classic results page.
      handleSearch(trimmed, 'home');
    } finally {
      if (openingRef.current === attempt) {
        openingRef.current = null;
        setOpeningConversation(false);
      }
    }
  };

  useEffect(() => {
    const pending = pendingSearchRef.current;
    if (!isAuthenticated || !pending) return;
    pendingSearchRef.current = null;
    if (pending.source === 'home') startConversation(pending.query, undefined, pending.blog);
    else handleSearch(pending.query, pending.source);
  // handleSearch is recreated every render; the ref gates the replay.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  // A guest who dismisses the login dialog has not consented to that search;
  // never let it run for whoever signs in later on this page.
  useEffect(() => {
    if (showLoginModal === false && !isAuthenticated && pendingSearchRef.current) {
      pendingSearchRef.current = null;
      setGuidanceMessage(null);
    }
  }, [showLoginModal, isAuthenticated]);

  // Auto-search from URL query param (e.g. /?q=paper+title)
  useEffect(() => {
    if (location.pathname !== '/') return;
    const params = new URLSearchParams(location.search);
    const q = params.get('q');
    if (q && q.trim() && q !== query) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      handleSearch(q.trim(), 'url_prefill');
      navigate('/', { replace: true });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search, location.pathname]);

  const handleSaveBookmark = async () => {
    if (!reviewSessionId || !reviewReport) return;
    if (!isAuthenticated) {
      setShowLoginModal(true);
      return;
    }
    try {
      const selectedPaperIds = Array.from(selectedPapersForReview);
      const selectedPapersData = papers.filter(paper =>
        selectedPaperIds.includes(paper.result_key ?? paper.doc_id)
      );
      const title = query
        ? `${query} - ${new Date().toLocaleDateString()}`
        : `Deep Research - ${new Date().toLocaleDateString()}`;
      await saveBookmark({
        session_id: reviewSessionId,
        title,
        query,
        papers: selectedPapersData.map(p => ({
          title: p.title,
          authors: p.authors,
          year: p.year,
          pdf_url: p.pdf_url || undefined,
          doi: p.doi || undefined,
          arxiv_id: p.arxiv_id || undefined,
          url: p.url || undefined,
          source: p.source || undefined,
        })),
        report_markdown: reviewReport,
      });
      trackBookmarkSave();
      setBookmarkSaved(true);
      setTimeout(() => setBookmarkSaved(false), 3000);
    } catch (error) {
      const failure = requestFailure(error);
      if (failure === 'cancelled') return;
      if (failure === 'unauthorized') {
        setShowLoginModal(true);
        return;
      }
      setGuidanceMessage('북마크를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
  };

  /** 1-based position of *paper* in the ranked list on screen (0 when absent). */
  const rankOf = (paper: Paper) => papers.indexOf(paper) + 1;

  const handlePaperSelect = (paper: Paper) => {
    trackPaperSelect('list', { searchId, rankingVariant, rank: rankOf(paper) });
    trackSearchClick(queryHash, paper.doc_id || '', rankOf(paper));
    setSelectedPaper(paper);
  };

  const handleNodeClickWithHighlight = (paper: Paper) => {
    trackPaperSelect('graph', { searchId, rankingVariant, rank: rankOf(paper) });
    trackSearchClick(queryHash, paper.doc_id || '', rankOf(paper));
    setSelectedPaper(paper);
  };

  const handlePaperToggleForReview = (paperId: string) => {
    setSelectedPapersForReview(prev => {
      const newSet = new Set(prev);
      if (newSet.has(paperId)) {
        newSet.delete(paperId);
      } else {
        newSet.add(paperId);
      }
      return newSet;
    });
  };

  const handleDownloadPosterPdf = async () => {
    if (!posterHtml || posterPdfLoading) return;
    const abortController = new AbortController();
    posterPdfAbortRef.current = abortController;
    setPosterPdfLoading(true);
    setPosterPdfError(null);
    try {
      const { blob, filename } = await downloadPosterPdf(posterHtml, abortController.signal);
      // De-auth aborts this controller. A response that was already on the wire
      // when that happened still resolves here, so re-check before delivering:
      // the closed-over isAuthenticated is the value from the old session.
      if (abortController.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      // An abort is this component cancelling itself, not a failure to report.
      if (abortController.signal.aborted) return;
      setPosterPdfError(posterPdfErrorMessage(classifyPosterError(err)));
    } finally {
      setPosterPdfLoading(false);
    }
  };

  const handleGeneratePoster = async () => {
    if (posterHtml) {
      setPosterOpen(true);
      return;
    }
    if (reviewSessionId && reviewStatus === 'completed' && reviewReport) {
      setPosterLoading(true);
      setPosterWarning(null);
      try {
        let useDirectFallback = false;
        trackPosterGenerateStart();
        try {
          const result = await generatePoster(reviewSessionId);
          const poster = classifyPosterResponse(result);
          if (poster.canPreview) {
            if (poster.isCompleteAnalytics) {
              trackPosterGenerateComplete(poster.status);
            } else {
              trackPosterGenerateFail(poster.status);
            }
            setPosterWarning(poster.status === 'degraded'
              ? poster.warning || '포스터가 일부 제한된 상태로 생성되었습니다. 내용을 확인한 뒤 사용하세요.'
              : null);
            setPosterHtml(poster.posterHtml);
            setPosterOpen(true);
            return;
          }
          if (poster.canUseDirectFallback) {
            useDirectFallback = true;
          } else {
            trackPosterGenerateFail(poster.status);
            setGuidanceMessage(`포스터 생성 실패: ${poster.error || '알 수 없는 오류'}`);
            return;
          }
        } catch (err: unknown) {
          const posterError = classifyPosterError(err);
          if (!posterError.canUseDirectFallback) {
            trackPosterGenerateFail(posterError.status);
            console.warn('Session-based poster failed without direct fallback:', posterError.status);
            setGuidanceMessage(`포스터 생성 실패: ${posterError.error || '알 수 없는 오류'}`);
            return;
          }
          useDirectFallback = true;
        }

        if (useDirectFallback) {
          console.warn('Session-based poster unavailable, trying direct fallback');
        }

        const result = await generatePosterDirect(reviewReport, selectedPapersForReview.size);
        const poster = classifyPosterResponse(result);
        if (poster.canPreview) {
          if (poster.isCompleteAnalytics) {
            trackPosterGenerateComplete(poster.status);
          } else {
            trackPosterGenerateFail(poster.status);
          }
          setPosterWarning(poster.status === 'degraded'
            ? poster.warning || '포스터가 일부 제한된 상태로 생성되었습니다. 내용을 확인한 뒤 사용하세요.'
            : null);
          setPosterHtml(poster.posterHtml);
          setPosterOpen(true);
        } else {
          trackPosterGenerateFail(poster.status);
          setGuidanceMessage(`포스터 생성 실패: ${poster.error || '알 수 없는 오류'}`);
        }
      } catch (err: unknown) {
        const posterError = classifyPosterError(err);
        trackPosterGenerateFail(posterError.status);
        console.error('Poster generation failed:', requestFailure(err));
        setGuidanceMessage(`포스터 생성 중 오류: ${posterError.error || '알 수 없는 오류'}`);
      } finally {
        setPosterLoading(false);
      }
      return;
    }

    if (selectedPapersForReview.size === 0) {
      setGuidanceMessage('포스터를 생성하려면 논문을 선택한 후 Deep Research를 먼저 실행해주세요.');
      return;
    }

    if (reviewStatus === 'reportError' || reviewStatus === 'reading') {
      setShowReport(true);
      return;
    }
    if (reviewStatus === 'processing') {
      setGuidanceMessage('Deep Research가 진행 중입니다. 완료 후 다시 시도해주세요.');
      return;
    }

    const confirmed = confirm(
      `선택된 ${selectedPapersForReview.size}편의 논문으로 Deep Research를 실행한 후 포스터를 생성합니다.\n계속하시겠습니까?`
    );
    if (confirmed) {
      await handleStartDeepReview();
    }
  };

  const handleDownloadPDFs = async () => {
    if (selectedPapersForReview.size === 0) {
      setGuidanceMessage('다운로드할 논문을 선택해주세요.');
      return;
    }

    const selectedPaperIds = Array.from(selectedPapersForReview);
    const selectedPapersData = papers.filter(paper =>
      selectedPaperIds.includes(paper.result_key ?? paper.doc_id)
    );

    const papersWithPDF = selectedPapersData.filter(paper => paper.pdf_url);

    if (papersWithPDF.length === 0) {
      setGuidanceMessage('선택된 논문 중 다운로드 가능한 PDF가 없습니다.');
      return;
    }

    let downloadedCount = 0;
    for (const paper of papersWithPDF) {
      try {
        const link = document.createElement('a');
        link.href = paper.pdf_url || '';
        link.target = '_blank';
        link.download = `${paper.title.substring(0, 50).replace(/[^a-zA-Z0-9]/g, '_')}.pdf`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        downloadedCount++;
        if (downloadedCount < papersWithPDF.length) {
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      } catch (error) {
        console.error('PDF download failed:', requestFailure(error));
      }
    }

    setGuidanceMessage(`${downloadedCount}개의 PDF 다운로드를 시작했습니다.`);
  };

  const handleStartDeepReview = async () => {
    if (selectedPapersForReview.size === 0) return;

    try {
      setShowReport(true);
      setPosterHtml(null);
      setPosterOpen(false);
      trackDeepReviewStart(selectedPapersForReview.size);

      const selectedPaperIds = Array.from(selectedPapersForReview);
      const selectedPapersData = papers.filter(paper =>
        selectedPaperIds.includes(paper.result_key ?? paper.doc_id)
      );

      const response = await startDeepReview({
        paper_ids: selectedPapersData.map(paper => paper.doc_id),
        papers: selectedPapersData,
        num_researchers: Math.min(selectedPapersForReview.size, 5),
      });

      startReviewHook(response.session_id);
    } catch (error) {
      setShowReport(false);
      const failure = requestFailure(error);
      if (failure === 'cancelled') return;
      if (failure === 'unauthorized') {
        setShowLoginModal(true);
        return;
      }
      setGuidanceMessage('리뷰를 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
  };

  useEffect(() => {
    // Fire exactly one terminal outcome per review run: complete or fail.
    // The ref resets while the review is processing/idle so the next run tracks.
    if (reviewStatus !== 'completed' && reviewStatus !== 'failed') {
      trackedCompletedReviewRef.current = false;
      return;
    }
    if (!trackedCompletedReviewRef.current) {
      if (reviewStatus === 'completed') {
        trackDeepReviewComplete(selectedPapersForReview.size);
      } else {
        trackDeepReviewFail(selectedPapersForReview.size);
      }
      trackedCompletedReviewRef.current = true;
    }
  }, [reviewStatus, selectedPapersForReview.size]);

  // Close tools menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.tools-dropdown-container')) {
        setShowToolsMenu(false);
      }
    };

    if (showToolsMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [showToolsMenu]);

  const closePoster = useCallback(() => {
    setPosterOpen(false);
    setPosterPdfError(null);
    posterTriggerRef.current?.focus();
  }, []);

  // Escape-to-close and initial focus into the dialog, the same shape as the
  // other dialogs here (RecommendationBell.tsx, BlogPage.tsx).
  useEffect(() => {
    if (!posterOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePoster();
    };
    document.addEventListener('keydown', handleKeyDown);
    posterModalRef.current?.focus();
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [posterOpen, closePoster]);

  if (!loading && papers.length === 0 && !query) {
    return (
      <HomeWorkspace
        attemptedQuery={attemptedQuery}
        onSearch={startConversation}
        busy={openingConversation}
        guidanceMessage={guidanceMessage}
        guidanceSticky={guidanceSticky}
        onQueryChange={() => setGuidanceMessage(null)}
      />
    );
  }

  return (
    <>
    {header}
    <main id="main" className="main-content">
      {loading && (
        <div className="loading-screen">
          {/* A search can run for up to 100s (_SEARCH_TIMEOUT). Until now every
              branch that renders a search box was gated on `!loading`, so for
              that whole time there was no field on the page: a typo could not
              be corrected and the run could not be abandoned.

              `loading={false}` is deliberate, not a slip. SearchBar disables
              its input and its button on that prop, so passing the real value
              would render a box the user still cannot use — the trap this is
              meant to remove. Submitting here calls handleSearch, which aborts
              the in-flight request on its way in (searchAbortRef). */}
          <div className="search-bar-fixed">
            <SearchBar
              key={attemptedQuery}
              initialQuery={attemptedQuery}
              onSearch={handleSearch}
              loading={false}
              guidanceMessage={guidanceMessage}
              guidanceSticky={guidanceSticky}
              onQueryChange={() => setGuidanceMessage(null)}
            />
          </div>
          <section
            className="search-loading-scene"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            <div
              className="search-loading-illustration"
              aria-hidden="true"
            />
            <div className="search-loading-shade" aria-hidden="true" />
            <div className="search-loading-copy">
              <div className="search-loading-kicker">
                <span className="search-loading-signal" aria-hidden="true" />
                집현전 서고 탐색 중
              </div>
              <h2>질문과 맞닿은 논문을 찾고 있습니다</h2>
              <p>여러 연구의 제목과 핵심 내용을 살피며 읽을 만한 자료를 고르고 있어요.</p>
              <div className="search-loading-books" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            </div>
          </section>
        </div>
      )}

      {!loading && papers.length > 0 && (
        <div className="results-view">
          <div className="search-bar-fixed">
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', width: '100%', position: 'relative' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <SearchBar
                  key={attemptedQuery}
                  initialQuery={attemptedQuery}
                  onSearch={handleSearch}
                  loading={loading}
                  guidanceMessage={guidanceMessage}
                  guidanceSticky={guidanceSticky}
                  onQueryChange={() => setGuidanceMessage(null)}
                />
              </div>
              <div className="tools-dropdown-container">
                <button
                  ref={toolsButtonRef}
                  className="tools-button"
                  onClick={() => setShowToolsMenu(!showToolsMenu)}
                >
                  <svg
                    className="tools-icon"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <circle cx="12" cy="6" r="1" fill="currentColor"></circle>
                    <circle cx="12" cy="12" r="1" fill="currentColor"></circle>
                    <circle cx="12" cy="18" r="1" fill="currentColor"></circle>
                    <circle cx="6" cy="12" r="1" fill="currentColor"></circle>
                    <circle cx="18" cy="12" r="1" fill="currentColor"></circle>
                  </svg>
                  <span className="tools-text">Tools</span>
                </button>
                {showToolsMenu && (
                  <div className="tools-dropdown-menu">
                    <button
                      className="tools-menu-item"
                      onClick={() => {
                        setShowToolsMenu(false);
                        handleStartDeepReview();
                      }}
                      disabled={selectedPapersForReview.size === 0 || ['processing', 'reading', 'reportError'].includes(reviewStatus)}
                    >
                      <svg
                        className="menu-item-icon"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        <circle cx="11" cy="11" r="8"></circle>
                        <path d="m21 21-4.35-4.35"></path>
                      </svg>
                      <span className="menu-item-text">
                        {reviewStatus === 'processing'
                          ? 'Analyzing...'
                          : selectedPapersForReview.size > 0
                            ? `Deep Research (${selectedPapersForReview.size})`
                            : 'Deep Research'}
                      </span>
                    </button>

                    <div style={{ height: '1px', background: 'rgba(255,255,255,0.1)', margin: '8px 0' }} />

                    <button
                      className="tools-menu-item"
                      disabled={posterLoading}
                      onClick={() => {
                        posterTriggerRef.current = toolsButtonRef.current;
                        setShowToolsMenu(false);
                        handleGeneratePoster();
                      }}
                      title="Generate Conference Poster"
                    >
                      <svg
                        className="menu-item-icon"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                        <line x1="3" y1="9" x2="21" y2="9"></line>
                        <line x1="9" y1="21" x2="9" y2="9"></line>
                      </svg>
                      <span className="menu-item-text">
                        {posterLoading ? 'Generating...' : posterHtml ? 'View Poster' : 'Generate Poster'}
                      </span>
                    </button>

                    <div style={{ height: '1px', background: 'rgba(255,255,255,0.1)', margin: '8px 0' }} />

                    <button
                      className="tools-menu-item"
                      onClick={() => {
                        setShowToolsMenu(false);
                        handleDownloadPDFs();
                      }}
                      disabled={selectedPapersForReview.size === 0}
                    >
                      <svg
                        className="menu-item-icon"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                        <polyline points="7 10 12 15 17 10"></polyline>
                        <line x1="12" y1="15" x2="12" y2="3"></line>
                      </svg>
                      <span className="menu-item-text">
                        {selectedPapersForReview.size > 0
                          ? `Download PDFs (${selectedPapersForReview.size})`
                          : 'Download PDFs'}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="results-workspace-toolbar" aria-label="검색 결과 보기 설정">
            <div className="results-context">
              <strong>{papers.length}편의 논문 관계</strong>
              <span>{enrichmentLoading ? '관계를 확장하는 중' : graphFailed ? '관계 조회 미완료'
                : graphData?.nodes.length ? '관계 데이터 수신' : '표시할 그래프 없음'}</span>
            </div>
            <div className="results-panel-actions">
              <GraphResearchButton key={publishedRequestId} query={query} />
              <button
                type="button"
                className={showResultsPanel ? 'active' : ''}
                aria-pressed={showResultsPanel}
                onClick={() => setShowResultsPanel(value => !value)}
              >
                관련 논문
              </button>
              <button
                type="button"
                className={showDetailsPanel ? 'active' : ''}
                aria-pressed={showDetailsPanel}
                onClick={() => setShowDetailsPanel(value => !value)}
              >
                논문 정보
              </button>
            </div>
          </div>

          {followup && <AdaptiveSearch key={publishedRequestId} {...followup} papers={papers} />}

          <div className={`main-container ${showResultsPanel ? '' : 'results-panel-collapsed'} ${showDetailsPanel ? '' : 'details-panel-collapsed'}`}>
            <div className={`left-panel ${showResultsPanel ? '' : 'is-collapsed'}`}>
              <div className="pane-title">
                연구 탐색
                {selectedPapersForReview.size > 0 && (
                  <span style={{ marginLeft: '8px', fontSize: '0.9em', color: 'var(--text-faint)' }}>
                    ({selectedPapersForReview.size} 선택됨)
                  </span>
                )}
              </div>
              <PaperList
                papers={papers}
                selectedPaper={selectedPaper}
                onSelect={handlePaperSelect}
                highlightedPapers={highlightedPapers}
                communityByPaper={communityByPaper}
                selectedForReview={selectedPapersForReview}
                onToggleForReview={handlePaperToggleForReview}
              />
            </div>

            <div className="center-panel">
              <div className="pane-title graph-pane-title">
                <span>논문 관계 그래프</span>
                {!!graphData?.nodes.length &&
                  <span className="graph-pane-caption">노드를 선택하면 가까운 연구가 함께 강조됩니다</span>}
              </div>
              {graphFailed && !enrichmentLoading && papers.length > 0 && (
                <div role="alert" className={graphData?.nodes.length ? 'graph-partial' : 'chart-message'}>
                  <p>{graphData?.nodes.length ? '추가 논문의 관계를 확인하지 못했습니다.' : '논문 관계를 불러오지 못했습니다. 목록은 계속 읽을 수 있습니다.'}</p>
                  <button type="button" onClick={() => void retryGraph()}>그래프 데이터 다시 받기</button>
                </div>
              )}
              {graphData?.nodes.length ? (
                <LazyLoadErrorBoundary key={publishedRequestId}
                  fallback={<p className="chart-message" role="alert">그래프를 표시할 수 없습니다. 논문 목록에서 자료를 확인하세요.</p>}>
                <Suspense fallback={<div role="status" className="chart-message">그래프를 불러오는 중입니다.</div>}>
                  <GraphViewComponent
                    key={queryHash || query}
                    graphData={graphData}
                    selectedPaper={selectedPaper}
                    highlightedPapers={highlightedPapers}
                    papers={papers}
                    onNodeClick={handleNodeClickWithHighlight}
                  />
                </Suspense>
                </LazyLoadErrorBoundary>
              ) : enrichmentLoading ? (
                <div role="status" className="app-loading">논문 관계를 조회하는 중입니다.</div>
              ) : graphData && !graphFailed ? (
                <p className="chart-message" role="status">그래프 데이터가 없습니다.</p>
              ) : null}
            </div>

            {!showReport && (
              <div className={`right-panel ${showDetailsPanel ? '' : 'is-collapsed'}`}>
                <div className="pane-title">논문 정보</div>
                {selectedPaper ? (
                  <DetailPanel
                    paper={selectedPaper}
                    relatedPapers={relatedPapers}
                    edgeMeta={graphData?.meta}
                    onSelectRelated={handlePaperSelect}
                    // The standalone viewer route is public (the blog links readers to it),
                    // so opening a PDF no longer needs an account the way MyPage did.
                    onViewPaper={(paper) => openPaperViewer(viewerHrefForPaper(paper, 'search'))}
                  />
                ) : (
                  <div className="no-selection">논문을 선택하세요</div>
                )}
              </div>
            )}

            {showReport && (
              <div className={`right-panel ${showDetailsPanel ? '' : 'is-collapsed'}`}>
                <div className="pane-title">
                  Deep Research Report
                  <div className="report-title-actions">
                    {reviewStatus === 'completed' && reviewReport && (
                      <>
                        <button
                          className="cite-report-button"
                          onClick={() => {
                            const selectedPaperIds = Array.from(selectedPapersForReview);
                            const selectedPapersData = papers.filter(paper =>
                              selectedPaperIds.includes(paper.result_key ?? paper.doc_id)
                            );
                            const apaCitations = selectedPapersData
                              .map(paper => generateApaCitation(paper))
                              .join('\n\n');

                            copyToClipboard(apaCitations).then(() => {
                              const btn = document.querySelector('.cite-report-button') as HTMLButtonElement;
                              if (btn) {
                                btn.classList.add('copied');
                                setTimeout(() => btn.classList.remove('copied'), 1500);
                              }
                            });
                          }}
                          title="Copy APA Citations"
                        >
                          <svg
                            className="cite-icon"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                          >
                            <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5C7 4 7 7 7 7"></path>
                            <path d="M6 15H4.5a2.5 2.5 0 0 0 0 5C7 20 7 17 7 17"></path>
                            <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5C17 4 17 7 17 7"></path>
                            <path d="M18 15h1.5a2.5 2.5 0 0 1 0 5C17 20 17 17 17 17"></path>
                            <line x1="7" y1="7" x2="7" y2="17"></line>
                            <line x1="17" y1="7" x2="17" y2="17"></line>
                          </svg>
                        </button>
                        <button
                          className="download-report-button"
                          onClick={() => {
                            const blob = new Blob([reviewReport], { type: 'text/markdown' });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `deep_research_${new Date().toISOString().split('T')[0]}.md`;
                            document.body.appendChild(a);
                            a.click();
                            document.body.removeChild(a);
                            URL.revokeObjectURL(url);
                            trackReportDownload();
                          }}
                          title="Download as Markdown"
                        >
                          <svg
                            className="download-icon"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                          >
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                            <polyline points="7 10 12 15 17 10"></polyline>
                            <line x1="12" y1="15" x2="12" y2="3"></line>
                          </svg>
                        </button>
                        <button
                          className={`bookmark-save-button ${bookmarkSaved ? 'saved' : ''}`}
                          onClick={handleSaveBookmark}
                          title={bookmarkSaved ? 'Bookmarked!' : 'Save as Bookmark'}
                        >
                          <svg
                            className="bookmark-icon"
                            viewBox="0 0 24 24"
                            fill={bookmarkSaved ? 'currentColor' : 'none'}
                            stroke="currentColor"
                            strokeWidth="2"
                          >
                            <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path>
                          </svg>
                        </button>
                      </>
                    )}
                    <button
                      className="close-report-button"
                      onClick={() => {
                        setShowReport(false);
                        resetReview();
                        setBookmarkSaved(false);
                      }}
                      title="Close report"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                <div className="report-content">
                  {reviewStatus === 'processing' && (
                    <div className="review-processing">
                      <div className="loading-spinner"></div>
                      <p>{reviewProgress}</p>
                      <p className="review-hint">Researchers are analyzing papers in parallel...</p>
                    </div>
                  )}
                  {reviewStatus === 'completed' && reviewReport && (
                    <div className="review-report-markdown">
                      {verificationStats && verificationStats.total_claims > 0 && (
                        <div className={`verification-banner ${
                          verificationStats.verification_rate >= 0.7 ? 'verification-banner--high' :
                          verificationStats.verification_rate >= 0.4 ? 'verification-banner--medium' : 'verification-banner--low'
                        }`}>
                          <span className="verification-label">Fact Verification</span>
                          <div className="verification-bar" role="status" aria-label={`${(verificationStats.verification_rate * 100).toFixed(0)}% verified`}>
                            {verificationStats.verified > 0 && (
                              <div
                                className="verification-bar__segment verification-bar__segment--verified"
                                style={{ width: `${(verificationStats.verified / verificationStats.total_claims) * 100}%` }}
                                title={`${verificationStats.verified} verified`}
                              />
                            )}
                            {verificationStats.partially_verified > 0 && (
                              <div
                                className="verification-bar__segment verification-bar__segment--partial"
                                style={{ width: `${(verificationStats.partially_verified / verificationStats.total_claims) * 100}%` }}
                                title={`${verificationStats.partially_verified} partial`}
                              />
                            )}
                            {verificationStats.unverified > 0 && (
                              <div
                                className="verification-bar__segment verification-bar__segment--unverified"
                                style={{ width: `${(verificationStats.unverified / verificationStats.total_claims) * 100}%` }}
                                title={`${verificationStats.unverified} unverified`}
                              />
                            )}
                            {verificationStats.contradicted > 0 && (
                              <div
                                className="verification-bar__segment verification-bar__segment--contradicted"
                                style={{ width: `${(verificationStats.contradicted / verificationStats.total_claims) * 100}%` }}
                                title={`${verificationStats.contradicted} contradicted`}
                              />
                            )}
                          </div>
                          <span className="verification-rate">
                            {(verificationStats.verification_rate * 100).toFixed(0)}% verified
                          </span>
                          <span className="verification-detail">
                            {verificationStats.verified} verified, {verificationStats.partially_verified} partial, {verificationStats.unverified} unverified
                            {verificationStats.contradicted > 0 && `, ${verificationStats.contradicted} contradicted`}
                            &nbsp;&middot;&nbsp;{verificationStats.total_claims} claims ({verificationStats.verifiable_claims} verifiable)
                          </span>
                        </div>
                      )}
                      <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>
                        {reviewReport}
                      </pre>
                      <div style={{
                        marginTop: '16px',
                        padding: '12px 16px',
                        background: 'rgba(99, 102, 241, 0.1)',
                        border: '1px solid rgba(99, 102, 241, 0.3)',
                        borderRadius: '8px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}>
                        <span style={{ color: 'var(--indigo)', fontSize: '13px' }}>
                          Deep Research 완료 — 결과를 학회 포스터로 변환할 수 있습니다
                        </span>
                        <button
                          onClick={(e) => {
                            posterTriggerRef.current = e.currentTarget;
                            handleGeneratePoster();
                          }}
                          disabled={posterLoading}
                          style={{
                            padding: '6px 16px',
                            background: '#6366f1',
                            color: 'white',
                            border: 'none',
                            borderRadius: '6px',
                            cursor: posterLoading ? 'wait' : 'pointer',
                            fontSize: '13px',
                            fontWeight: 500,
                            opacity: posterLoading ? 0.7 : 1,
                          }}
                        >
                          {posterLoading ? 'Generating...' : posterHtml ? 'View Poster' : 'Generate Poster'}
                        </button>
                      </div>
                    </div>
                  )}
                  {reviewStatus === 'reading' && <p role="status">{reviewProgress}</p>}
                  {reviewStatus === 'reportError' && (
                    <div className="review-error" role="alert">
                      <p>{reviewProgress}</p>
                      <button type="button" className="mypage-nav-btn" onClick={retryReport}>리포트 다시 불러오기</button>
                    </div>
                  )}
                  {reviewStatus === 'failed' && (
                    <div className="review-error">
                      <p>Analysis Failed</p>
                      <p>{reviewProgress}</p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {!loading && papers.length === 0 && query && (
        <div className="centered-search">
          <div className="search-bar-fixed">
            <SearchBar
              key={attemptedQuery}
              initialQuery={attemptedQuery}
              onSearch={handleSearch}
              loading={loading}
              guidanceMessage={guidanceMessage}
              guidanceSticky={guidanceSticky}
              onQueryChange={() => setGuidanceMessage(null)}
            />
          </div>
          {/* A sticky guidance message is a hard failure (a 4xx/5xx, or a
              non-academic rejection), and SearchBar is already rendering it.
              The 500ms loading timer sets `query` before the request settles,
              so this branch matches on errors too — without this guard the
              page tells the user their keywords were wrong when the server
              was the thing that failed. SearchBar keeps rendering either way;
              gating the whole branch would blank the page instead. */}
          {!guidanceSticky && (
            /* role="status" because the loading branch's own live region
               unmounts the moment loading ends, so a screen-reader user who
               searched and got nothing was told nothing at all while focus
               dropped to <body>. */
            <div className="empty-state" role="status" aria-live="polite">
              <p>검색 결과가 없습니다. 잠시 후 다시 시도하거나 검색어를 바꿔보세요.</p>
              {followup && <GraphResearchButton query={followup.query} />}
            </div>
          )}
        </div>
      )}

      {/* Poster Viewer Modal */}
      {posterOpen && posterHtml && (
        <div className="poster-modal-overlay" onClick={closePoster}>
          <div
            ref={posterModalRef}
            className="poster-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="poster-modal-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="poster-modal-header">
              <span className="poster-modal-title" id="poster-modal-title">Conference Poster</span>
              <div className="poster-modal-actions">
                <button
                  className="poster-modal-btn"
                  onClick={() => {
                    const blob = new Blob([posterHtml], { type: 'text/html' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'poster.html';
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  title="Download HTML"
                >
                  Download
                </button>
                <button
                  className="poster-modal-btn"
                  onClick={handleDownloadPosterPdf}
                  disabled={posterPdfLoading}
                  style={{
                    cursor: posterPdfLoading ? 'wait' : 'pointer',
                    opacity: posterPdfLoading ? 0.7 : 1,
                  }}
                  title="Download A3 PDF"
                >
                  {posterPdfLoading ? 'Generating PDF...' : 'Download PDF'}
                </button>
                <button className="poster-modal-close" aria-label="Close poster" onClick={closePoster}>
                  ✕
                </button>
              </div>
            </div>
            {posterWarning && (
              <div
                role="alert"
                style={{
                  margin: '12px 16px 0',
                  padding: '10px 12px',
                  border: '1px solid rgba(234, 179, 8, 0.45)',
                  borderRadius: '6px',
                  background: 'rgba(234, 179, 8, 0.12)',
                  color: '#92400e',
                  fontSize: '13px',
                }}
              >
                {posterWarning}
              </div>
            )}
            {posterPdfError && (
              <div
                role="alert"
                style={{
                  margin: '12px 16px 0',
                  padding: '10px 12px',
                  border: '1px solid rgba(234, 67, 53, 0.45)',
                  borderRadius: '6px',
                  background: 'rgba(234, 67, 53, 0.12)',
                  color: '#991b1b',
                  fontSize: '13px',
                }}
              >
                {posterPdfError}
              </div>
            )}
            <iframe
              className="poster-modal-iframe"
              srcDoc={posterHtml}
              sandbox=""
              title="Poster Preview"
            />
          </div>
        </div>
      )}
    </main>
    </>
  );
}

export default SearchPage;
