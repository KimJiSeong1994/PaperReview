import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import '../home/HomeWorkspace.css';
import './ConversationPage.css';
import HomeComposer, { type ReplyComposerHandle } from '../home/HomeComposer';
import HomeSidebar from '../home/HomeSidebar';
import { projectScope } from '../home/useProjects';
import MascotFace from '../home/MascotFace';
import { Icon } from '../home/HomeRow';
import { pinnedThreads, togglePin } from '../home/pins';
import ThreadDialog from '../home/ThreadDialog';
import SEOHead from '../SEOHead';
import { SavePaperProvider } from './SavePaperButton';
import SourceReport from './SourceReport';
import EvidenceScope from './EvidenceScope';
import DocumentExcerpt from './DocumentExcerpt';
import { paperOverview } from './paperOverview';
import { copyToClipboard } from '../../utils/clipboard';
import { useConversation, type ViewTurn } from '../../hooks/useConversation';
import type { Conversation, Paper, ResearchSource, DocumentRefBlock } from '../../types';
import ArtifactPanel, { type ArtifactTab } from './ArtifactPanel';
import BookmarkRefsStrip from './BookmarkRefsStrip';
import { paperKey as keyOf, readingContext } from './readingGraphData';
import CitedPapers from './CitedPapers';
import HighlightsBlock from './HighlightsBlock';
import PdfBlock from './PdfBlock';
import ReviewBlock, { type CompletedReview } from './ReviewBlock';
import ProjectConversation from './ProjectConversation';
import SearchResultsBlock from './SearchResultsBlock';
import {
  BOOKMARK_CITE_PREFIX,
  PAGE_CITE_PREFIX,
  documentRefOf,
  canAutoOpenArtifact,
  watchPanelLayout,
  bookmarkRefsOf,
  CITE_PREFIX,
  citationLabel,
  citationOrder,
  authorList,
  paperYear,
  citedNumbers,
  citationSources,
  degradedLabels,
  keepCitationsWithText,
  linkCitations,
  normalizeEmphasis,
  pdfBlockOf,
  resultsOf,
  reviewBlockOf,
  searchBlockOf,
  searchLabel,
  splitLead,
  turnSummary,
} from './conversationBlocks';

// The server's content for a turn a newer message cancelled.
const CANCELLED_CONTENT = '중단됨';

/** A run of citations as quiet superscript numbers: "유리합니다³˒⁷˒⁸". */
const citationGroup = (markers: ReactNode[]) => (
  <sup className="conv-cite-group">
    {markers.map((marker, index) => <Fragment key={index}>{index > 0 && ','}{marker}</Fragment>)}
  </sup>
);

/**
 * ReactMarkdown remounts a subtree whenever a `components` entry changes
 * identity, which would drop a marker's focus and hover each time the popover
 * opens. So the link component is stable and reads its turn's renderer from context.
 */
const CitationRenderer = createContext<(href: string | undefined, children: ReactNode) => ReactNode>(
  (href, children) => <a href={href}>{children}</a>,
);

function CitationAnchor({ href, children }: { href?: string; children?: ReactNode }) {
  return <>{useContext(CitationRenderer)(href, children)}</>;
}

const MARKDOWN_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [keepCitationsWithText];
const MARKDOWN_COMPONENTS = {
  a: CitationAnchor,
  // Answers quote untrusted papers and PDFs; an image address could carry private text out by itself.
  img: ({ alt }: { alt?: string }) => <>{alt}</>,
  table: ({ children }: { children?: ReactNode }) => (
    <div className="conv-table" role="region" aria-label="답변 표" tabIndex={0}>
      <table>{children}</table>
    </div>
  ),
};

/** What the citation popover shows for one marker. */
interface PeekContent {
  title: string;
  meta: string;
  hint: boolean;
}

const PEEK_ID = 'conv-cite-peek';
const PEEK_DELAY_MS = 120;
const PEEK_GAP = 6;
const PEEK_MAX_WIDTH = 320;
// Flip above when this much room is not left below; an estimate, the popover is at most ~3 lines.
const PEEK_ROOM_BELOW = 96;

interface ConversationPageProps {
  id: string;
}

interface NavState {
  run?: boolean;
  openReview?: string | null;
  openReviewTitle?: string;
  /** Editable follow-up suggested by My Research. It is never sent automatically. */
  libraryDraft?: string;
  researchRef?: ResearchSource;
}

/** One saved conversation: the live thread with a follow-up composer. */
function ConversationPage({ id }: ConversationPageProps) {
  const navigate = useNavigate();
  const location = useLocation();
  // One-shot navigation state: run the pending turn, and (from MyPage's 대화에서 열기)
  // open that bookmark's review in the 리뷰 tab right away.
  const [navState] = useState(() => (location.state ?? {}) as NavState);
  const runOnLoad = Boolean(navState.run);
  const replyRef = useRef<ReplyComposerHandle>(null);
  const { conversation, turns, loadError, streaming, liveStatus, send, stop, retry, reload, rename,
    isStopping, isReconciling } = useConversation(id, runOnLoad);
  const latest = resultsOf(turns).at(-1);
  const anchor = conversation?.project && latest && turns.find(t => t.seq === latest.seq && t.status === 'done');

  // A PDF stays attached while the latest answer came from it, also after leaving the
  // home page or reloading: an unattached follow-up would become an external search.
  const lastAnswer = turns.filter(turn => turn.role === 'assistant').at(-1);
  const lastDocument = lastAnswer ? documentRefOf(lastAnswer) : null;
  // An answer still running or cut off names no source yet; the question it answers does.
  const lastQuestion = turns.filter(turn => turn.role === 'user').at(-1);
  const askedDocument = lastQuestion?.blocks.find(
    (block): block is Extract<typeof block, { type: 'research_ref' }> => (
      block.type === 'research_ref' && block.kind === 'document' && !block.search));
  const pinnedId = lastDocument?.id ?? (lastAnswer?.sourceGone ? undefined : askedDocument?.id);
  const pinnedDocument = pinnedId && lastQuestion ? {
    key: lastQuestion.seq, id: pinnedId,
    title: turns.map(documentRefOf).find(ref => ref?.id === pinnedId)?.title ?? '',
  } : undefined;
  const goneRef = lastAnswer?.sourceGone ? lastAnswer.retryRef ?? askedDocument : undefined;
  const goneDocument = goneRef?.kind === 'document' ? goneRef.id : undefined;

  // Navigation handoff is one-shot. Keep this render's snapshot, then clear
  // history state so reload/back cannot re-run a turn or reapply a library draft.
  useEffect(() => {
    if (runOnLoad || navState.openReview || navState.libraryDraft) {
      navigate(location.pathname, { replace: true, state: projectScope(location.state) ?? null });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
    <SEOHead title={`${conversation?.title || '대화'} | 집현전`} description="집현전 연구 대화" locale="ko_KR" robots="noindex,follow" />
    <ConversationView
      id={id}
      conversation={conversation}
      turns={turns}
      loadError={loadError}
      streaming={streaming || isReconciling}
      liveStatus={liveStatus}
      retry={retry}
      reload={reload}
      navState={navState}
      onRenamed={rename}
      onInsertNumber={(rank, question, selection) => replyRef.current?.appendNumber(rank, question, selection)}
      onEditQuestion={turn => {
        if (!turn.retryMessage) return false;
        const ref = turn.retryRef;
        const source = ref && { ...ref, title: 'title' in ref && typeof ref.title === 'string' ? ref.title : '저장 자료' };
        if (!replyRef.current?.restore(turn.retryMessage, source)) return false;
        reload();
        return true;
      }}
      footer={(<>
        {conversation?.project && <ProjectConversation id={id} project={conversation.project}
          busy={streaming || isReconciling} draft={(text, source) => replyRef.current?.restore(text, source) ?? false}
          latest={anchor && latest ? { ...latest, turnId: anchor.id } : undefined} />}
        <HomeComposer
          variant="reply"
          replyRef={replyRef}
          replyPapers={latest?.search.papers}
          replySearchSeq={latest?.seq}
          stopping={isStopping}
          initialQuery={navState.libraryDraft ?? ''}
          initialReference={navState.researchRef}
          pinnedDocument={pinnedDocument}
          goneDocument={goneDocument}
          onSearch={send}
          guidanceMessage={null}
          guidanceSticky={false}
          onQueryChange={() => {}}
          busy={streaming || isReconciling || !conversation}
          onStop={streaming && !isReconciling ? stop : undefined}
        />
      </>)}
    />
    </>
  );
}

interface ConversationViewProps {
  /** Highlighted in the sidebar; a sample passes an id no conversation has. */
  id: string;
  conversation: Conversation | null;
  turns: ViewTurn[];
  loadError: string | null;
  streaming: boolean;
  liveStatus: string | null;
  retry: () => void;
  reload: () => void;
  navState: NavState;
  /** Below the thread: the composer, or a sample's sign-in call to action. */
  footer: ReactNode;
  sampleLinks?: ReactNode;
  /** Only live conversations have a writable draft. */
  onInsertNumber?: (rank: number, question?: string, selection?: number[]) => void;
  onEditQuestion?: (turn: ViewTurn) => boolean;
  onRenamed?: (title: string) => void;
}

/**
 * The thread, its blocks and citations, and the artifact panel. Live
 * conversations and read-only samples render through this one view.
 */
export function ConversationView({
  id, conversation, turns, loadError, streaming, liveStatus, retry, reload, navState, footer, sampleLinks, onInsertNumber, onEditQuestion, onRenamed,
}: ConversationViewProps) {
  const navigate = useNavigate();

  const isSample = !onInsertNumber;
  const [pinned, setPinned] = useState(() => pinnedThreads().includes(id));
  const [managing, setManaging] = useState(false);
  const [excerpt, setExcerpt] = useState<{ source: DocumentRefBlock; page: number }>();
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), 2600);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  // Which turn's results the artifact shows (null = the latest), the selected paper in it,
  // and the reader's open/closed and tab choices for the newest artifact turn (a graph or a
  // PDF): a newer one re-opens the panel on its own tab. Keyed by turn seq, not query_hash:
  // the same query asked twice is two results.
  const wide = useSyncExternalStore(watchPanelLayout, canAutoOpenArtifact);
  // Opening a past citation is a viewing preference for this result set only.
  const [selection, setSelection] = useState<{ latestSeq: number; seq: number; key: string | null; answerSeq?: number; questionId?: string } | null>(null);
  const [artifactPref, setArtifactPref] = useState<{ artifactSeq: number; open: boolean } | null>(
    () => (navState.openReview
      ? { artifactSeq: -1, open: !(navState.libraryDraft && !wide) }
      : null),
  );
  const [tabPref, setTabPref] = useState<{ artifactSeq: number; tab: ArtifactTab } | null>(
    () => (navState.openReview ? { artifactSeq: -1, tab: 'review' } : null),
  );
  const [comparisons, setComparisons] = useState<Record<number, number[]>>({});
  const [pdfSeq, setPdfSeq] = useState<number | null>(null);
  // Reviews that finished while this page was open (or settled on their first
  // poll after a reload), newest last; the 리뷰 tab shows the chosen one, else the latest.
  const [reviews, setReviews] = useState<CompletedReview[]>([]);
  const [reviewTarget, setReviewTarget] = useState<{ sessionId: string; title: string } | null>(
    () => (navState.openReview ? { sessionId: navState.openReview, title: navState.openReviewTitle || '북마크 리뷰' } : null),
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // One citation popover for the page (hover after a short delay, or keyboard focus).
  const [peek, setPeek] = useState<({ id: string; rect: DOMRect } & PeekContent) | null>(null);
  const peekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stickRef = useRef(true);
  const lastQuestionRef = useRef<HTMLLIElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [showEnd, setShowEnd] = useState(false);

  const results = useMemo(() => resultsOf(turns), [turns]);
  const citations = useMemo(() => citationSources(turns), [turns]);
  const latest = results.at(-1);
  const current = selection?.latestSeq === latest?.seq ? selection : null;
  const active = results.find(entry => entry.seq === current?.seq) ?? latest;
  const lastQuestion = turns.filter(turn => turn.role === 'user').at(-1);
  // Inspecting an old citation anchors its reading cues until another question arrives.
  const answerSeq = current?.questionId === lastQuestion?.id ? current?.answerSeq : undefined;
  const activeSearch = active?.search ?? null;
  const pdfs = useMemo(() => turns.flatMap(turn => {
    const block = pdfBlockOf(turn);
    return block ? [{ seq: turn.seq, block }] : [];
  }), [turns]);
  const activePdf = pdfs.find(entry => entry.seq === pdfSeq) ?? pdfs.at(-1) ?? null;
  const reading = readingContext(turns, citations, active?.seq ?? -1, answerSeq ?? (isSample ? active?.seq : undefined));
  const latestGraphSeq = results.filter(entry => entry.graph).at(-1)?.seq ?? -1;
  const latestPdfSeq = pdfs.at(-1)?.seq ?? -1;
  const latestArtifactSeq = Math.max(latestGraphSeq, latestPdfSeq);
  const artifactOpen = artifactPref && artifactPref.artifactSeq === latestArtifactSeq
    ? artifactPref.open
    : latestArtifactSeq >= 0 && wide;
  const autoTab: ArtifactTab = latestArtifactSeq >= 0 && latestArtifactSeq === latestPdfSeq
    ? 'pdf' : reading.cited.length ? 'evidence' : 'graph';
  // The saved graph/PDF arrives after the navigation target. Keep the requested
  // review selected until an explicit tab change or a newly generated artifact.
  const restoredReview = navState.libraryDraft && navState.openReview &&
    tabPref?.artifactSeq === -1 && latestArtifactSeq <= (conversation?.turns.at(-1)?.seq ?? -1);
  const preferred = tabPref && (tabPref.artifactSeq === latestArtifactSeq || restoredReview) ? tabPref.tab : autoTab;
  const tab = (preferred === 'evidence' && !reading.cited.length)
    || (preferred === 'compare' && (activeSearch?.papers.length ?? 0) < 2) ? 'list' : preferred;
  const setTab = (next: ArtifactTab) => setTabPref({ artifactSeq: latestArtifactSeq, tab: next });
  const liveSeq = turns.find(turn => turn.id === 'live')?.seq;
  const graphPending = Boolean(streaming && active && active.seq === liveSeq);
  const selectedPaper = activeSearch?.papers.find(paper => keyOf(paper) === current?.key) ?? null;

  const setArtifactOpen = (open: boolean) => setArtifactPref({ artifactSeq: latestArtifactSeq, open });

  const openPdf = (seq: number) => {
    setPdfSeq(seq);
    setTab('pdf');
    setArtifactOpen(true);
  };
  const latestReview = reviews.at(-1);
  const activeReview = reviewTarget ?? (latestReview ? { sessionId: latestReview.sessionId, title: latestReview.title } : null);

  const addReview = (review: CompletedReview) => setReviews(prev => [
    ...prev.filter(item => item.sessionId !== review.sessionId),
    review,
  ]);

  const openReport = (sessionId: string, title: string) => {
    setReviewTarget({ sessionId, title });
    setTab('review');
    setArtifactOpen(true);
  };

  const showInArtifact = (seq: number, paper: Paper | null, nextTab?: ArtifactTab, answerSeq?: number) => {
    if (!latest) return;
    setSelection({ latestSeq: latest.seq, seq, key: paper ? keyOf(paper) : null, answerSeq, questionId: lastQuestion?.id });
    // A citation must reveal its paper even when the reader was inspecting a PDF or report.
    const origin = results.find(entry => entry.seq === seq);
    const refs = readingContext(turns, citations, seq, answerSeq);
    setTab(nextTab ?? (refs.cited.length ? 'evidence' : origin?.graph ? 'graph' : 'list'));
    setArtifactOpen(true);
  };

  // Follow a short reply, then hold at its question so a long stream never
  // pushes the opening answer off screen. Samples are read from the beginning.
  const questionId = useRef<string | null>(null);
  // Only the position of the last visit is kept in this tab. A newer
  // exchange must still take the reader to the new question.
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (isSample || !box || !lastQuestion || !conversation) return;
    const savePosition = () => {
      try {
        sessionStorage.setItem(`jh.reading:${id}`, JSON.stringify({ question: lastQuestion.id, top: box.scrollTop }));
      } catch { /* Browsers can disable storage. */ }
    };
    window.addEventListener('pagehide', savePosition);
    return () => {
      window.removeEventListener('pagehide', savePosition);
      savePosition();
    };
  }, [id, isSample, lastQuestion, conversation]);

  useLayoutEffect(() => {
    const box = scrollRef.current;
    const question = lastQuestionRef.current;
    if (isSample || !box || !question || !lastQuestion) return;
    const newQuestion = questionId.current !== lastQuestion.id;
    const reopening = !questionId.current && !navState.run && !navState.openReview;
    questionId.current = lastQuestion.id;
    if (reopening) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(`jh.reading:${id}`) ?? 'null');
        if (saved?.question === lastQuestion.id && Number.isFinite(saved.top)) {
          box.scrollTop = saved.top;
          stickRef.current = false;
          return;
        }
      } catch { /* Default to the latest question. */ }
    }
    if (newQuestion) stickRef.current = true;
    if (!stickRef.current) return;
    const start = box.scrollTop + question.getBoundingClientRect().top - box.getBoundingClientRect().top - 16;
    box.scrollTop = !newQuestion && box.scrollTop > start + 2 ? box.scrollHeight : start;
  }, [turns, liveStatus, lastQuestion, isSample, id, navState.run, navState.openReview]);

  useEffect(() => {
    const end = endRef.current;
    if (!end) return;
    const observer = new IntersectionObserver(([entry]) => setShowEnd(!entry.isIntersecting), {
      root: scrollRef.current, rootMargin: '0px 0px 48px',
    });
    observer.observe(end);
    return () => observer.disconnect();
  }, []);

  const ask = (researchDraft: string) => navigate('/', { state: { researchDraft } });

  const closePeek = () => {
    if (peekTimerRef.current) clearTimeout(peekTimerRef.current);
    peekTimerRef.current = null;
    setPeek(null);
  };

  /** Hover (mouse only, after 120ms) and focus (at once) open the popover; touch never does. */
  const peekProps = (id: string, content: PeekContent) => ({
    'aria-describedby': peek?.id === id ? PEEK_ID : undefined,
    onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType !== 'mouse') return;
      const target = event.currentTarget;
      if (peekTimerRef.current) clearTimeout(peekTimerRef.current);
      peekTimerRef.current = setTimeout(() => {
        peekTimerRef.current = null;
        setPeek({ id, rect: target.getBoundingClientRect(), ...content });
      }, PEEK_DELAY_MS);
    },
    onPointerLeave: closePeek,
    onFocus: (event: ReactFocusEvent<HTMLElement>) => setPeek({ id, rect: event.currentTarget.getBoundingClientRect(), ...content }),
    onBlur: closePeek,
  });

  const renderCitation = (turn: ViewTurn, href: string | undefined, children: ReactNode) => {
    if (href === '#review-ref-1') {
      const source = turn.blocks.find(block => block.type === 'review_ref');
      if (!source) return <span>[R1]</span>;
      return <button type="button" className="conv-cite" aria-label={`근거 리뷰 R1: ${source.title}`}
        onClick={() => openReport(source.session_id, source.title)}>R1</button>;
    }
    if (href?.startsWith(BOOKMARK_CITE_PREFIX)) {
      const bookmarks = bookmarkRefsOf(turn)?.bookmarks ?? [];
      const markers = citedNumbers(href, BOOKMARK_CITE_PREFIX).map(n => {
        const bookmark = bookmarks[n - 1];
        if (!bookmark) return <span key={n} className="conv-cite is-missing">B{n}</span>;
        // Bookmark citations stay in the thread: they point at the turn's own chip.
        const focusChip = () => {
          const chip = document.getElementById(`bookmark-ref-${turn.seq}-${n}`);
          chip?.scrollIntoView?.({ block: 'nearest' });
          chip?.focus();
        };
        return (
          <button
            key={n}
            type="button"
            className="conv-cite"
            aria-label={`근거 북마크 B${n}: ${bookmark.title}`}
            onClick={focusChip}
            {...peekProps(`${turn.seq}-B${n}`, {
              title: bookmark.title,
              meta: `북마크 · ${bookmark.num_papers}편${bookmark.has_report ? ' · 리포트' : ''}`,
              hint: false,
            })}
          >
            B{n}
          </button>
        );
      });
      return citationGroup(markers);
    }
    if (href?.startsWith(PAGE_CITE_PREFIX)) {
      const doc = documentRefOf(turn);
      return citationGroup(citedNumbers(href, PAGE_CITE_PREFIX).map(n =>
        doc && n > 0 && (n <= doc.read_pages || n === doc.partial_page)
          ? <button type="button" key={n} className="conv-cite is-page" aria-label={`PDF ${n}쪽`}
              onClick={() => setExcerpt({ source: doc, page: n })}>{n}쪽</button>
          : <span key={n} className="conv-cite is-missing">{n}쪽</span>));
    }
    if (!href?.startsWith(CITE_PREFIX)) {
      return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
    }
    const source = citations.get(turn.id);
    const markers = citedNumbers(href, CITE_PREFIX).map(n => {
      const paper = source?.search.papers[n - 1];
      if (!source || !paper) return <span key={n} className="conv-cite is-missing">{n}</span>;
      return (
        <button
          key={n}
          type="button"
          className="conv-cite"
          aria-label={`참고 논문 ${n}: ${citationLabel(paper)}, ${paper.title}`}
          onClick={() => showInArtifact(source.seq, paper, undefined, turn.seq)}
          {...peekProps(`${turn.seq}-${n}`, {
            title: paper.title,
            meta: [authorList(paper.authors, 2), paperYear(paper.year), paper.source].filter(Boolean).join(' · '),
            hint: true,
          })}
        >
          {n}
        </button>
      );
    });
    return citationGroup(markers);
  };

  // While the popover is open, Escape and scrolling the thread close it.
  useEffect(() => {
    if (!peek) return undefined;
    const box = scrollRef.current;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setPeek(null); };
    const onScroll = () => setPeek(null);
    document.addEventListener('keydown', onKeyDown);
    box?.addEventListener('scroll', onScroll, { capture: true });
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      box?.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [peek]);

  useEffect(() => () => { if (peekTimerRef.current) clearTimeout(peekTimerRef.current); }, []);

  const lastTurn = turns.at(-1);

  const renderAssistant = (turn: ViewTurn) => {
    const live = turn.id === 'live';
    const search = searchBlockOf(turn);
    const review = reviewBlockOf(turn);
    const scope = turn.blocks.find(block => block.type === 'evidence_scope');
    const reviewSource = turn.blocks.find(block => block.type === 'review_ref');
    const pdf = pdfBlockOf(turn);
    const bookmarkRefs = bookmarkRefsOf(turn);
    const documentRef = documentRefOf(turn);
    const summary = turnSummary(turn);
    const source = citations.get(turn.id);
    const ranks = source ? citationOrder(turn.content).filter(n => n > 0 && n <= source.search.papers.length) : [];
    const isLast = turn === lastTurn;
    const serverCancelled = turn.status === 'error' && turn.content.trim() === CANCELLED_CONTENT;
    // Search turns: lead paragraph, status, results, then the summary. Chat and
    // clarify turns stream text only and show no status line.
    const { lead, rest } = splitLead(serverCancelled ? '' : turn.content, Boolean(search || review || pdf) || Boolean(turn.statusSeen), turn.leadLength);
    const overview = search && !live && turn.status === 'done' ? paperOverview(rest, search.papers) : null;
    const showLiveStatus = live && turn.status === 'running'
      && (Boolean(turn.statusSeen) || (!turn.content && turn.blocks.length === 0));
    const markdown = (text: string) => text && (
      <CitationRenderer.Provider value={(href, children) => renderCitation(turn, href, children)}>
        <div className="conv-markdown">
          <ReactMarkdown remarkPlugins={MARKDOWN_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={MARKDOWN_COMPONENTS}>
            {linkCitations(normalizeEmphasis(text), Boolean(documentRef)).replace(/\[R1\](?!\()/g, '[R1](#review-ref-1)')}
          </ReactMarkdown>
        </div>
      </CitationRenderer.Provider>
    );
    return (
      <li key={turn.liveSearch ? `search-${turn.seq}` : turn.id} className="conv-turn is-assistant">
        <div className="conv-assistant-head">
          {/* Shown from the first moment, including while the turn is still "생각하는 중…". */}
          <MascotFace size={32} className="conv-avatar" />
          <span className="conv-assistant-name">집현전</span>
          {!search && <span className="conv-assistant-role">{turn.intent === 'clarify' ? '추가 확인' : '논문 연구 도우미'}</span>}
        </div>
        {bookmarkRefs && (
          <BookmarkRefsStrip block={bookmarkRefs} idPrefix={`bookmark-ref-${turn.seq}`} onOpenReview={openReport} />
        )}

        {markdown(lead)}

        {showLiveStatus ? (
          <p className="conv-status is-live" role="status">
            <span className="conv-status-dot" aria-hidden="true" />
            {/* The router can stay silent for seconds before its first event. */}
            {liveStatus ?? '생각하는 중…'}
          </p>
        ) : summary && search && !(live && turn.status === 'running') ? (
          <details className="conv-status">
            <summary>
              <span>{summary}</span>
              {(search.partial || search.degraded?.includes('source_incomplete')) && (
                <span className="conv-coverage">{search.degraded?.includes('source_incomplete') ? '일부 출처 미응답' : '일부 결과만 표시'}</span>
              )}
            </summary>
            <ul className="conv-status-detail">
              <li>검색 조건 · {searchLabel(search)}</li>
              {search.executed_query && search.executed_query !== search.query && <li>실행 검색어 · {search.executed_query}</li>}
              {search.partial && !search.degraded?.includes('source_incomplete') && <li>일부 출처가 늦어 결과가 덜 모였을 수 있어요.</li>}
              {degradedLabels(search.degraded ?? []).map(label => <li key={label}>{label}</li>)}
            </ul>
          </details>
        ) : summary && (review || pdf || bookmarkRefs || documentRef) && !(live && turn.status === 'running') ? (
          <p className="conv-status">{summary}</p>
        ) : null}

        {reviewSource && (
          <button type="button" className="conv-link-btn" onClick={() => openReport(reviewSource.session_id, reviewSource.title)}>
            근거 리뷰 · {reviewSource.title} →
          </button>
        )}
        {search?.fit_verdicts && (
          <details className="conv-status conv-fit">
            <summary>요건 충족 {Object.values(search.fit_verdicts).filter(v => v === 'yes').length}편 · 확인 필요 {Object.values(search.fit_verdicts).filter(v => v === 'partial').length}편</summary>
            <ul className="conv-status-detail">
              {search.fit_requirements?.map((item, i) => <li key={i}>{item}</li>)}
              <li>요약에 사용한 번호 · {search.summary_paper_indices?.join(', ')}</li>
              <li>조건을 바꾸거나 전체 결과를 비교하려면 다음 질문에 적어 주세요.</li>
            </ul>
          </details>
        )}
        {review && <ReviewBlock block={review} onCompleted={addReview} onOpenReport={sessionId => openReport(sessionId, review.paper_title)} />}
        {pdf?.type === 'paper_pdf' && <PdfBlock block={pdf} onOpen={() => openPdf(turn.seq)} />}
        {pdf?.type === 'pdf_highlights' && <HighlightsBlock block={pdf} onOpen={() => openPdf(turn.seq)} />}

        {overview ? (
          <>
            {markdown(overview.first)}
            <div className="conv-table conv-overview">
              <table aria-label="논문별 설명 첫 문장">
                <thead><tr><th>논문</th><th>주요 내용</th></tr></thead>
                <tbody>{overview.rows.map(({ rank, excerpt }, index) => (
                  <tr key={index}><td>{renderCitation(turn, CITE_PREFIX + rank, String(rank))}</td><td>{excerpt}</td></tr>
                ))}</tbody>
              </table>
            </div>
            <details className="conv-original">
              <summary>논문별 전체 설명 보기</summary>
              {markdown(overview.original)}
            </details>
            {markdown(overview.rest)}
          </>
        ) : markdown(rest)}

        {search && search.papers.length > 0 && (
          <SearchResultsBlock
            block={search}
            followUp={!!turn.liveSearch && isLast && !isSample && turn.status !== 'error'
              && !lastQuestion?.blocks.some(block => block.type === 'research_ref')}
            onSelect={paper => showInArtifact(turn.seq, paper, undefined, turn.seq)}
            onShowAll={() => showInArtifact(turn.seq, null, 'list', turn.seq)}
          />
        )}

        {!live && turn.status === 'done' && source && (search || scope) && <EvidenceScope
          search={source.search} scope={scope} cited={ranks}
          onShow={rank => showInArtifact(source.seq, source.search.papers[rank - 1], 'list', turn.seq)}
          compare={() => {
            const selected = scope?.scope === 'selection' ? scope.paper_indices : ranks;
            if (selected.length >= 2) {
              setComparisons(old => {
                if (!scope && old[source.seq]) return old;
                return { ...old, [source.seq]: selected.slice(0, scope?.scope === 'selection' ? 4 : 2) };
              });
            }
            showInArtifact(source.seq, null, 'compare', turn.seq);
          }}
          onAll={search && onInsertNumber && source.seq === latest?.seq && !streaming
            ? () => onInsertNumber(0, '이번 검색 결과 전체의 공통점과 차이점을 근거와 함께 정리해 줘.')
            : undefined} />}
        {!live && !serverCancelled && turn.status === 'done' && turn.content.trim() && (
          <div className="conv-tools">
            {source && ranks.length > 0 && <button type="button" className="conv-link-btn" onClick={() =>
              showInArtifact(source.seq, null, 'evidence', turn.seq)}><Icon name="book" />근거 {ranks.length}편</button>}
            <button type="button" className="conv-icon-btn" aria-label="답변 복사" title="답변 복사"
              onClick={() => copyToClipboard(turn.content).then(() => setFeedback('답변을 복사했습니다.'))
                .catch(() => setFeedback('답변을 복사하지 못했어요.'))}><Icon name="copy" /></button>
            {isLast && onInsertNumber && !streaming && source && source.seq === latest?.seq && ranks.length > 0 && (
              <div className="conv-followups">
                {ranks.length > 1 && <button type="button" onClick={() => onInsertNumber(ranks[0],
                  `${ranks[0]}번과 ${ranks[1]}번 논문의 접근 방법과 평가 기준을 비교해 줘.`)}>
                  ↗ {ranks[0]}번과 {ranks[1]}번 비교</button>}
                <button type="button" onClick={() => onInsertNumber(ranks[0], `${ranks[0]}번 논문의 실험 조건과 한계를 설명해 줘.`)}>
                  ↗ {ranks[0]}번의 실험 조건</button>
              </div>
            )}
          </div>
        )}
        {(() => {
          if (!source || serverCancelled) return null;
          const entries = ranks.map(n => ({ n, paper: source.search.papers[n - 1] }))
            .sort((left, right) => left.n - right.n);
          return <CitedPapers entries={entries} turnSeq={turn.seq} onSelect={paper => showInArtifact(source.seq, paper, undefined, turn.seq)} />;
        })()}

        {(turn.stopped || serverCancelled) && <div className="conv-note">
          <span>중단됨</span>
          {isLast && !streaming && !isSample && <button type="button" className="conv-link-btn" onClick={retry}>다시 시도</button>}
        </div>}
        {!live && turn.status === 'running' && (
          <p className="conv-note">
            답변을 마무리하는 중이에요.
            <button type="button" className="conv-link-btn" onClick={reload}>새로고침</button>
          </p>
        )}
        {turn.status === 'error' && !serverCancelled && !turn.stopped && (
          <div className="conv-error" role="alert">
            <span>{turn.error ?? '답변을 만들지 못했어요.'}</span>
            {isLast && !streaming && <>
              {!turn.sourceRejected && !turn.sourceGone && <button type="button" onClick={retry}>{turn.needsReconciliation ? '답변 상태 확인' : '다시 시도'}</button>}
              {turn.retryMessage && !turn.needsReconciliation && onEditQuestion && (
                <button type="button" onClick={() => {
                  if (!onEditQuestion(turn)) setFeedback('입력창에 작성 중인 질문이나 자료가 있어요. 먼저 정리해 주세요.');
                }}>질문 수정</button>
              )}
            </>}
          </div>
        )}
      </li>
    );
  };

  return (
    <SavePaperProvider conversationId={isSample ? undefined : id} onLogin={() => { if (!wide) setArtifactOpen(false); }}>
      <div className={`home-shell conv-shell${artifactOpen ? ' has-artifact' : ''}`}>
      <HomeSidebar onNew={() => navigate('/')} onAsk={ask} activeConversationId={id} activeConversationTitle={conversation?.title}
        activeProjectId={conversation?.project?.id} sampleLinks={sampleLinks} />

        <header className="conv-topbar">
          <h1 className="conv-title" aria-label={conversation?.title} title={conversation?.title}>
            {(isSample ? conversation?.title.split(' · 상담 예시 · ')[0] : conversation?.title) ?? (loadError ? '대화' : '불러오는 중…')}
          </h1>
          {isSample && conversation && <span className="conv-sample-label">공개 예시 · {conversation.created_at}</span>}
          <span className="conv-spacer" />
          {!isSample && conversation && (
            <button type="button" className="conv-icon-btn conv-pin" aria-pressed={pinned}
              aria-label={pinned ? '이 기기에서 대화 고정 해제' : '이 기기에서 대화 고정'}
              title={pinned ? '대화 고정 해제' : '내 연구 맨 위에 고정'} onClick={() => {
                if (togglePin(id)) {
                  setPinned(!pinned);
                  setFeedback(pinned ? '대화 고정을 해제했습니다.' : '이 기기의 내 연구 상단에 고정했습니다.');
                } else setFeedback('이 기기에서 대화를 고정하지 못했습니다.');
              }}><Icon name="pin" /></button>
          )}
          {onRenamed && conversation && (
            <button type="button" className="conv-icon-btn" aria-label="대화 이름 변경·삭제" title="대화 이름 변경·삭제"
              onClick={() => setManaging(true)}><Icon name="more" /></button>
          )}
          {activeSearch && reading.cited.length > 0 && <SourceReport papers={activeSearch.papers}
            cited={reading.cited} partial={activeSearch.partial || activeSearch.degraded?.includes('source_incomplete')} />}
          {showEnd && (
            <button
              type="button"
              className="conv-icon-btn"
              title="대화 맨 아래로"
              aria-label="대화 맨 아래로"
              onClick={() => {
                const box = scrollRef.current;
                if (box) box.scrollTop = box.scrollHeight;
                stickRef.current = true;
              }}
            >
              <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18">
                <path d="M10 2v11m-5-5 5 5 5-5M4 17h12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className={`conv-toggle${artifactOpen ? ' is-on' : ''}`}
            aria-pressed={artifactOpen}
            aria-controls={artifactOpen ? 'conv-artifact' : undefined}
            onClick={() => setArtifactOpen(!artifactOpen)}
          >
            <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
              <path d="M2.5 3h11v10h-11zM9.5 3v10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
            연구 자료
          </button>
        </header>

      {managing && conversation && onRenamed && (
        <ThreadDialog id={id} title={conversation.title} onClose={() => setManaging(false)}
          onRenamed={title => { onRenamed(title); setManaging(false); setFeedback('대화 이름을 바꿨습니다.'); }}
          onDeleted={() => {
            if (pinned) togglePin(id);
            navigate('/mypage?library=history', { replace: true });
          }} />
      )}
      <main id="main" className="conv-main">
        {feedback && <div className="conv-feedback" role="status">{feedback}</div>}
        <div
          className="conv-scroll"
          ref={scrollRef}
          onScroll={event => {
            const box = event.currentTarget;
            stickRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
          }}
        >
          {loadError ? (
            <div className="conv-error conv-load-error" role="alert">
              <span>{loadError}</span>
              <button type="button" onClick={reload}>다시 불러오기</button>
              <button type="button" onClick={() => navigate('/')}>홈으로</button>
            </div>
          ) : !conversation ? (
            <div className="conv-skeleton" aria-busy="true" aria-label="대화를 불러오는 중">
              <span className="conv-skeleton-bubble" />
              <span className="conv-skeleton-line" />
              <span className="conv-skeleton-line is-short" />
            </div>
          ) : (
            <ol className="conv-thread">
              {turns.map(turn => (turn.role === 'user' ? (
                <li key={turn.id} className="conv-turn is-user" ref={turn === lastQuestion ? lastQuestionRef : undefined}>
                  <p className="conv-bubble">{turn.content}</p>
                  {turn === lastTurn && !streaming && !isSample && (
                    <div className="conv-note">질문이 저장됐어요. <button type="button" className="conv-link-btn" onClick={retry}>답변 받기</button></div>
                  )}
                </li>
              ) : renderAssistant(turn)))}
            </ol>
          )}
          <div ref={endRef} aria-hidden="true" />
        </div>

        <div className="conv-composer">
          {onInsertNumber && latest && latest.search.papers.length > 0 && (
            <button
              type="button"
              className="conv-context"
              onClick={() => showInArtifact(latest.seq, null, 'list')}
              title={searchLabel(latest.search)}
            >
              <span>논문 번호 기준</span>
              <strong>{searchLabel(latest.search)}</strong>
              <span>{latest.search.papers.length}편 <span aria-hidden="true">↗</span></span>
            </button>
          )}
          {footer}
          <p className="conv-disclaimer">AI 답변의 중요한 주장은 논문 원문에서 확인해 주세요.</p>
        </div>
      </main>

      {excerpt && <DocumentExcerpt {...excerpt} close={() => setExcerpt(undefined)} />}
      {peek && (
        <div
          id={PEEK_ID}
          role="tooltip"
          className="conv-cite-peek"
          // Fixed to the viewport: the thread scrolls (overflow-y: auto) and would clip an absolute popover.
          style={{
            left: Math.max(16, Math.min(peek.rect.left, window.innerWidth - 16 - PEEK_MAX_WIDTH)),
            ...(peek.rect.bottom + PEEK_GAP + PEEK_ROOM_BELOW > window.innerHeight
              ? { bottom: window.innerHeight - peek.rect.top + PEEK_GAP }
              : { top: peek.rect.bottom + PEEK_GAP }),
          }}
        >
          <div className="conv-cite-peek-title">{peek.title}</div>
          {peek.meta && <div className="conv-cite-peek-meta">{peek.meta}</div>}
          {peek.hint && <div className="conv-cite-peek-hint">연구 자료에서 논문 보기</div>}
        </div>
      )}

      {artifactOpen && (
        <ArtifactPanel
          wide={wide}
          previous={active !== latest}
          context={reading}
          resultSeq={active?.seq}
          comparison={active && comparisons[active.seq]}
          onCompare={ranks => { if (active) setComparisons(previous => ({ ...previous, [active.seq]: ranks })); }}
          onInsertNumber={onInsertNumber && active === latest && !streaming ? (rank, question, selection) => {
            if (!wide) setArtifactOpen(false);
            onInsertNumber(rank, question, selection);
          } : undefined}
          search={activeSearch}
          graph={active?.graph?.graph ?? null}
          graphPending={graphPending}
          review={activeReview}
          pdf={activePdf?.block ?? null}
          pdfKey={activePdf ? `${activePdf.seq}:${activePdf.block.type}` : ''}
          tab={tab}
          onTab={next => {
            // Re-entering a collection should reveal that collection, even
            // after visiting an uncited paper on the map.
            if (next === 'list' || next === 'evidence') setSelection(old => old && { ...old, key: null });
            setTab(next);
          }}
          selectedPaper={selectedPaper}
          onSelect={paper => { if (active) showInArtifact(active.seq, paper, tab, answerSeq); }}
          onClose={() => setArtifactOpen(false)}
        />
      )}
      </div>
    </SavePaperProvider>
  );
}

export default ConversationPage;
