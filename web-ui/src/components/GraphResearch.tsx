import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  graphSupport, exploreCitations, exploreQuestion, validKciId,
  type Citations, type Direction, type GraphPassage, type GraphSearch,
} from '../api/graphResearch';
import { collectionPaper, readingLink } from './home/savedPaper';
import { useModalDialog } from './home/useModalDialog';
import { preferredFast } from '../utils/searchPreference';
import { LearningSettings } from './SearchFeedback';
import { readLearning, type Learning } from '../api/searchFeedback';
import { FollowUp, useSearchMode } from '../hooks/useSearchMode';
import './GraphResearch.css';
import './AdaptiveSearch.css';

const glyphs = {
  graph: 'M8 7.5l8-2M7 10l4 7m6-9-3.5 9M8 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm14-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm-7 14a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  close: 'M6 6l12 12M18 6 6 18',
  edit: 'm15 5 4 4M5 15 17 3a1.5 1.5 0 0 1 2 0l2 2a1.5 1.5 0 0 1 0 2L9 19l-5 1z',
  shield: 'M12 2 4 5v6c0 5 3.2 8 8 11 4.8-3 8-6 8-11V5ZM9 12l2 2 4-5',
  change: 'M5 12h14m-6-6 6 6-6 6',
  arrow: 'M6 9l6 6 6-6',
  external: 'M13 4h7v7m0-7L9 15M9 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  hold: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM10 8.5v7m4-7v7',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v5m0-9v.5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  book: 'M12 6C9 4 6 4 2 4v14c4 0 7 0 10 2 3-2 6-2 10-2V4c-4 0-7 0-10 2Zm0 0v14',
  follow: 'M4 18 18 4M7 4h11v11',
  prior: 'M20 6 6 20m0-11v11h11',
  warn: 'M10.4 4a1.8 1.8 0 0 1 3.2 0L22 19a1.5 1.5 0 0 1-1.4 2H3.4A1.5 1.5 0 0 1 2 19ZM12 10v4m0 3v.2',
};
function Icon({ name, size = 16 }: { name: keyof typeof glyphs; size?: number }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={glyphs[name]} />
  </svg>;
}

const Available = createContext(false);

function watchOwner(refresh: () => void) {
  window.addEventListener('storage', refresh);
  return () => window.removeEventListener('storage', refresh);
}

function currentOwner() {
  try { return localStorage.getItem('username') ?? ''; } catch { return ''; }
}

export function GraphResearchProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const owner = useSyncExternalStore(watchOwner, currentOwner, () => '');
  const [access, setAccess] = useState<{ owner: string; manual: boolean; adaptive: boolean; fast: boolean; learning?: Learning } | null>(null);
  if (access && (!active || access.owner !== owner)) setAccess(null);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    void graphSupport(signal).catch(() => null).then(async support => {
      if (!support || signal.aborted) return;
      const learning = support.learning ? await readLearning(signal).catch(() => undefined) : undefined;
      if (!signal.aborted) setAccess({ owner, manual: support.manual, adaptive: support.adaptive, fast: support.adaptive && preferredFast(owner), learning });
    });
    return () => controller.abort();
  }, [active, owner]);
  const allowed = active && access?.owner === owner;
  function change(fast: boolean) {
    try { sessionStorage.setItem('jh.quickSearch:' + owner, fast ? '1' : '0'); } catch { /* In-memory only. */ }
    setAccess(previous => previous && previous.owner === owner ? { ...previous, fast } : previous);
  }
  function update(learning: Learning) {
    setAccess(previous => previous && previous.owner === owner ? { ...previous, learning } : previous);
  }
  function setPreference(grant: string, preferred: Learning['preferred']) {
    setAccess(previous => previous?.owner === owner && previous.learning?.grant === grant
      ? { ...previous, learning: { ...previous.learning, preferred } } : previous);
  }
  return <Available.Provider value={allowed && access.manual}>
    <FollowUp.Provider value={allowed ? {
      owner, adaptive: access.adaptive, fast: access.fast, change, learning: access.learning, update, setPreference,
    } : null}>
      {children}
    </FollowUp.Provider>
  </Available.Provider>;
}

/** Two ways to search and two dialogs. A native select would be drawn by the system, outside our design. */
function ModeMenu({ fast, change, deep, settings }: {
  fast: boolean; change: (fast: boolean) => void; deep: () => void; settings?: () => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = menu.current;
    if (!open || !panel || !trigger.current) return;
    // The top layer keeps the menu clear of the composer's edges and of scrolling panes.
    panel.showPopover?.();
    const at = trigger.current.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = panel;
    const below = at.bottom + 6;
    panel.style.top = `${below + height <= innerHeight - 8 ? below : Math.max(8, at.top - 6 - height)}px`;
    panel.style.left = `${Math.max(8, Math.min(at.left, innerWidth - width - 8))}px`;
    panel.querySelector<HTMLElement>('[aria-checked=true]')?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!panel.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('scroll', outside, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const choose = (action: () => void) => {
    // Focus first: a dialog gives it back to whatever had it when it opened.
    trigger.current?.focus();
    setOpen(false);
    action();
  };
  const option = (name: string, note: string, action: () => void, checked?: boolean) => {
    const noteId = `${id}-${name.slice(0, 2)}`; // No space: aria-describedby would split it.
    return <button type="button" tabIndex={-1} role={checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={checked}
      aria-label={name} aria-describedby={noteId} onClick={() => choose(action)}>
      <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
        {checked && <path d="m3 8.5 3.2 3.2L13 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />}
      </svg>
      <span><strong>{name}</strong><small id={noteId}>{note}</small></span>
    </button>;
  };

  return <>
    <button ref={trigger} type="button" className="ag-mode" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-label={`논문 검색 방식: ${fast ? '빠른 검색' : '자동 탐색'}`} onClick={() => setOpen(!open)}
      onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); } }}>
      {fast ? '빠른 검색' : '자동 탐색'}<Icon name="arrow" size={14} />
    </button>
    {open && <div ref={menu} id={id} className="ag-menu" popover="manual" role="menu" aria-label="논문 검색 방식"
      onKeyDown={event => {
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button')];
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next = { ArrowDown: (at + 1) % items.length, ArrowUp: (at - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[event.key];
        if (next !== undefined) { event.preventDefault(); items[next].focus(); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); choose(() => {}); }
        else if (event.key === 'Tab') { trigger.current?.focus(); setOpen(false); }
      }}>
      {option('자동 탐색', '첫 결과를 집현전 색인과 대조해 논문을 더 찾아요', () => change(false), !fast)}
      {option('빠른 검색', '첫 검색 결과만 보여 드려요', () => change(true), fast)}
      <hr />
      {option('심층 탐색…', '외부로 보낼 질문을 확인한 뒤 시작해요', deep)}
      {settings && option('맞춤 설정…', '검색 평가를 순위에 반영할지 정해요', settings)}
    </div>}
  </>;
}

export function SearchMode({ query = '' }: { query?: string }) {
  const mode = useSearchMode();
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  if (!mode) return null;
  if (!mode.adaptive) return <>
    {mode.learning?.grant && <button className="gr-trigger" type="button" onClick={() => setSettings(true)}>검색 맞춤 설정</button>}
    {settings && mode.learning && <LearningSettings value={mode.learning} update={mode.update} dismiss={() => setSettings(false)} />}
  </>;
  return <>
    <ModeMenu fast={mode.fast} change={mode.change} deep={() => setOpen(true)}
      settings={mode.learning?.available || mode.learning?.grant ? () => setSettings(true) : undefined} />
    {settings && mode.learning && <LearningSettings value={mode.learning} update={mode.update} dismiss={() => setSettings(false)} />}
    {open && <QuestionDialog query={query} dismiss={() => setOpen(false)} />}
  </>;
}

function useLookup<T>() {
  const request = useRef<AbortController | null>(null);
  const feedback = useId();
  const [result, setResult] = useState<T | null>(null);
  const [status, setStatus] = useState<'ready' | 'loading' | 'error' | 'cancelled'>('ready');
  useLayoutEffect(() => () => request.current?.abort(), []);

  const reset = () => {
    request.current?.abort();
    setResult(null);
    setStatus('ready');
  };
  const cancel = () => {
    request.current?.abort();
    setStatus('cancelled');
  };
  const start = async (lookup: (signal: AbortSignal) => Promise<T>) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setResult(null);
    setStatus('loading');
    try {
      const data = await lookup(controller.signal);
      if (controller.signal.aborted) return;
      setResult(data);
      setStatus('ready');
      return data;
    } catch {
      if (!controller.signal.aborted) setStatus('error');
    } finally {
      if (request.current === controller) request.current = null;
    }
  };
  const progress = status === 'loading'
    ? <div className="gr-progress"><span role="status"><span className="gr-spinner" />논문을 찾고 있습니다…</span>
      <button type="button" className="gr-cancel" onClick={cancel}>탐색 취소</button></div>
    : status === 'error' ? <p id={feedback} role="alert">탐색을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.</p>
      : status === 'cancelled' ? <p id={feedback} role="status">탐색을 취소했습니다.</p> : null;
  const feedbackId = status === 'error' || status === 'cancelled' ? feedback : undefined;
  return { start, reset, result, progress, feedbackId, loading: status === 'loading' };
}

const actions: Record<string, string> = {
  search: '논문 검색', references: '선행 연구', citing: '후속 연구', similar: '유사 논문',
};
const stops: Record<string, string> = {
  recovery_complete: '추가 탐색 종료',
  planner_stop: '탐색 완료', no_progress: '추가 후보 없음', candidate_limit: '후보 수 한도 도달',
  turn_limit: '탐색 횟수 한도 도달', hop_limit: '인용 단계 한도 도달', repeat: '중복 탐색 중단',
  deadline: '시간 제한으로 중단', cancelled: '탐색 취소', insufficient_evidence: '근거 부족',
  planner_unavailable: '추가 탐색 불가', invalid_action: '다음 탐색 조건을 확인할 수 없어 중단',
};

const reviewNotes: Record<string, string> = {
  negative: '결과를 부정하는 표현이 있습니다. 해당 문장의 조건을 확인하세요.',
  uncertain: '결론이 불확실할 수 있습니다. 저자가 밝힌 한계를 확인하세요.',
  mixed_evidence: '일부 초록에 부정적이거나 불확실한 표현이 있습니다. 실험 조건을 비교해 보세요.',
  missing_phrase: '질문에 나온 표현을 확인하지 못했습니다.',
  missing_direction: '요청한 방향의 인용 관계를 확인하지 못했습니다.',
  incomplete_sentence: '문장 전체를 확인하지 못했습니다.',
  invalid_selection: '선택한 문장을 초록에서 확인하지 못했습니다.',
  edition_conflict: '논문의 판본이 일치하지 않습니다.',
};

function SourceContext({ passage, abstract, papers, children, open, onChange }: {
  passage: GraphPassage; abstract: string; papers: GraphSearch['papers']; children: ReactNode;
  open: boolean; onChange: (open: boolean) => void;
}) {
  const { start, end, excerpt, path } = passage;
  const text = Array.from(abstract);
  const title = (key: string) => papers.find(p => p.result_key === key)?.title
    ?? (/^(doi|arxiv):/.test(key) ? key : '목록 밖의 논문');
  if (start === undefined || end === undefined) return children;
  return <>
    {!open && children}
    <details className="gr-source" open={open} onToggle={event => {
      if (event.currentTarget.open !== open) onChange(event.currentTarget.open);
    }}>
      <summary><Icon name="book" />{path?.length ? '초록 문맥과 탐색 경로' : '초록 문맥'}<Icon name="arrow" size={15} /></summary>
      <div className="gr-reading">
        <p className="gr-context">
          {start > 180 && '…'}{text.slice(Math.max(0, start - 180), start).join('')}
          <mark>{excerpt}</mark>
          {text.slice(end, end + 180).join('')}{text.length > end + 180 && '…'}
        </p>
        <div className="gr-meta">초록 {start + 1}~{end}번째 글자</div>
        {!!path?.length && <div className="gr-route">
          <strong>탐색 경로</strong>
          <ol>
            <li>{title(path[0].from)}</li>
            {path.map(edge => <li key={edge.to}><span>{actions[edge.direction]}</span> {title(edge.to)}</li>)}
          </ol>
          <p className="gr-muted">색인의 연결을 따라 찾았습니다. 실제 인용과 연구 내용은 원문에서 확인하세요.</p>
        </div>}
      </div>
    </details>
  </>;
}

function SearchTrail({ data, expanded, onChange }: {
  data: GraphSearch; expanded: boolean; onChange: (expanded: boolean) => void;
}) {
  const { trace, stop_reason: reason } = data.metadata;
  if (!trace.length) return <p className="gr-muted">{stops[reason] ?? '탐색 종료'}</p>;
  return <details className="gr-trail" open={expanded} onToggle={event => {
    if (event.currentTarget.open !== expanded) onChange(event.currentTarget.open);
  }}>
    <summary>탐색 과정 <span>{trace.length}단계</span><Icon name="arrow" /></summary>
    <ol>
      {trace.map((step, index) => <li key={index}>
        <span className="gr-step-mark"><Icon name={step.action === 'search' ? 'search' : 'graph'} /></span>
        <div>
          <div className="gr-step-heading">
            <strong>{actions[step.action] ?? '탐색'}</strong><span>{step.new}편</span>
          </div>
          {!!step.linked_existing && <p>기존 {step.linked_existing}편의 경로를 확인했습니다.</p>}
          {step.recovery === 'missing_phrase' && <p>질문에 나온 표현을 다시 찾으려고 탐색을 이어갔습니다.</p>}
          {step.recovery === 'missing_direction' && <p>요청한 인용 방향으로 추가 탐색했습니다.</p>}
          {!['ok', 'no_neighbors'].includes(step.status) && <p>조회가 불완전할 수 있습니다.</p>}
        </div>
      </li>)}
    </ol>
    <p className="gr-stop">{stops[reason] ?? '탐색 종료'}</p>
  </details>;
}

function SearchEvidence({ data, state, change, decisionId }: {
  data: GraphSearch; state: ReadingState; change: (change: Partial<ReadingState>) => void; decisionId: string;
}) {
  const { cautionsOnly, contexts } = state;
  function setContext(key: string, open: boolean) {
    const next = new Set(contexts);
    if (open) next.add(key);
    else next.delete(key);
    change({ contexts: next });
  }
  const { evidence, trace } = data.metadata;
  const v2 = data.metadata.evidence_version === 2;
  const reasons = data.metadata.review_reasons ?? [];
  const held = data.metadata.answer_status === 'review_required'
    || (v2 && (reasons.length > 0 || evidence.some(item => item.signal !== 'unmarked')));
  const note = ['mixed_evidence', 'edition_conflict', 'negative', 'uncertain', 'missing_direction',
    'missing_phrase', 'invalid_selection', 'incomplete_sentence'].find(key => reasons.includes(key));
  const matches = data.papers.map((paper, index) => {
    const items = evidence.filter(item => paper.result_key && item?.paper_key === paper.result_key
      && item.location === 'abstract' && typeof item.excerpt === 'string' && !!item.excerpt.trim());
    const passage = items.length === 1 && data.metadata.evidence_status === 'abstract_only'
      && typeof paper.abstract === 'string' && paper.abstract.includes(items[0].excerpt)
      ? items[0] : undefined;
    const caution = passage?.signal === 'negative' ? '부정 표현 포함'
      : passage?.signal === 'uncertain' ? '불확실한 표현' : '';
    const quote = !held && !caution && (!v2 || data.metadata.answer_status === 'extractive')
      ? data.answer?.find(item => item?.paper_key === paper.result_key
        && typeof item.quote === 'string' && item.quote.trim()
        && (v2 ? item.quote === passage?.excerpt : passage?.excerpt.includes(item.quote)))?.quote
      : undefined;
    const reference = collectionPaper(paper);
    const link = reference && readingLink(reference);
    const authors = reference?.authors ?? [];
    const byline = authors.length > 2 ? authors[0] + ' 외 ' + (authors.length - 1) + '명' : authors.join(', ');
    return { paper, rank: index + 1, byline, quote: link ? quote : undefined, passage, link, caution };
  });
  const partial = trace.some(step => !['ok', 'no_neighbors'].includes(step.status));
  const picked = matches.filter(item => item.quote).length;
  const cautions = matches.filter(item => item.caution).length;
  const shown = matches.filter(item => !cautionsOnly || item.caution);
  const priority = ({ quote, caution }: typeof matches[number]) => quote ? 2 : caution ? 1 : 0;
  const heading = held ? '답변을 보류했습니다' : !matches.length ? '확인된 논문이 없습니다'
    : picked ? '초록에서 근거를 찾았습니다' : '원문 확인이 필요합니다';
  const message = held ? (note ? reviewNotes[note] : '질문에 답할 근거가 충분한지 원문에서 확인하세요.')
    : !matches.length ? '질문을 수정해 다른 표현으로 찾아보세요.'
    : picked ? '관련 문장을 찾은 ' + picked + '편을 먼저 보여 드립니다. 원문의 실험 조건도 확인하세요.'
    : data.metadata.answer_status === 'unavailable' ? '발췌 서비스를 이용할 수 없어 연구 후보만 표시합니다.'
    : '답변을 뒷받침할 문장을 확정하지 못해 연구 후보만 표시합니다.';
  return <section className="gr-results" aria-label="심층 탐색 결과">
    <div id={decisionId} className={'gr-decision ' + (held ? 'gr-hold' : picked ? 'gr-found' : 'gr-note')}
      role={held ? 'note' : 'status'}>
      <Icon name={held ? 'hold' : picked ? 'book' : 'info'} size={21} />
      <div><strong>{heading}</strong><p>{message}</p></div>
    </div>
    {partial && <p className="gr-partial"><Icon name="info" />일부 검색이나 그래프 조회를 완료하지 못했습니다.</p>}
    {!!matches.length && <div className="gr-list-heading">
      <h3 id={decisionId + '-count'} aria-live="polite" aria-atomic="true">후보 논문 <span>{cautionsOnly ? shown.length + ' / ' : ''}{matches.length}편</span></h3>
      {cautions > 0 && cautions < matches.length && <label className="gr-filter">
        <input type="checkbox" checked={cautionsOnly} onChange={event => change({ cautionsOnly: event.target.checked })} />
        주의 문장만
      </label>}
    </div>}
    <ol className="gr-list gr-papers">
      {shown.sort((a, b) => priority(b) - priority(a)).map(({ paper, rank, byline, quote, passage, link, caution }) => {
        const snippet = passage && <blockquote>{quote || passage.excerpt}</blockquote>;
        return <li key={paper.result_key} className={caution ? 'gr-flagged' : ''}>
          <div className="gr-title-line">
            <span className="gr-rank" aria-label={'검색 결과 ' + rank + '번'}>{rank}번</span>
            <h4>{paper.title}</h4>
          </div>
          <div className="gr-byline">
            {caution ? <span className="gr-caution"><Icon name="warn" size={14} />{caution}</span>
              : <span className={quote ? 'gr-quoted' : undefined}>{quote ? '초록 근거' : '연구 후보'}</span>}
            {byline && <span>{byline}</span>}
            {paper.year && <span>{paper.year}</span>}
          </div>
          <div className="gr-passage">
            {v2 && passage && paper.abstract
              ? <SourceContext passage={passage} abstract={paper.abstract} papers={data.papers}
                  open={contexts.has(paper.result_key)} onChange={open => setContext(paper.result_key, open)}>
                  {snippet}
                </SourceContext>
              : snippet}
            {link ? <a className="gr-open" href={link.href} target="_blank" rel="noopener noreferrer"
              aria-label={link.label + ' · ' + paper.title + ' (새 창)'}>{link.label}<Icon name="external" size={15} /></a>
              : <span className="gr-no-link">출처 링크 없음</span>}
          </div>
        </li>;
      })}
    </ol>
  </section>;
}

type SearchRecord = { question: string; data: GraphSearch };

function initialReading() {
  return {
    questionOpen: false,
    trailOpen: !window.matchMedia?.('(max-width: 759px)').matches,
    cautionsOnly: false,
    contexts: new Set<string>(),
  };
}
type ReadingState = ReturnType<typeof initialReading>;
const readingPanes = '.gr-workspace, .gr-sidebar, .gr-results';

function QuestionLabel({ text, headingId, expanded, toggle }: {
  text: string; headingId: string; expanded: boolean; toggle: () => void;
}) {
  if (Array.from(text).length <= 76) return <span>연구 질문</span>;
  return <button type="button" className="gr-question-toggle" aria-controls={headingId}
    aria-expanded={expanded} onClick={toggle}>
    {expanded ? '질문 접기' : '질문 전체 보기'}<Icon name="arrow" size={14} />
  </button>;
}

function QuestionDialog({ query, dismiss }: { query: string; dismiss: () => void }) {
  const dialog = useModalDialog();
  const input = useRef<HTMLTextAreaElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const [question, setQuestion] = useState(query);
  const [record, setRecord] = useState<SearchRecord | null>(null);
  const [editing, setEditing] = useState(true);
  const [view, setView] = useState(initialReading);
  const scroll = useRef<number[]>([]);
  const change = (patch: Partial<ReadingState>) => setView(prev => ({ ...prev, ...patch }));
  const { start, reset, loading, progress, feedbackId } = useLookup<GraphSearch>();
  const reading = record !== null && !editing;
  const notice = useId();
  const headingId = useId();
  const decisionId = useId();

  function edit() {
    // Phones scroll the workspace, while desktop has two independent reading panes.
    const panes = dialog.current!.querySelectorAll(readingPanes);
    scroll.current = Array.from(panes, pane => pane.scrollTop);
    reset();
    setEditing(true);
  }

  useLayoutEffect(() => {
    if (reading) {
      const target = scroll.current.some(offset => offset > 0) ? editButton : resultHeading;
      target.current?.focus({ preventScroll: true });
      dialog.current?.querySelectorAll(readingPanes).forEach((pane, index) => {
        pane.scrollTop = scroll.current[index] ?? 0;
      });
    } else if (loading) dialog.current?.querySelector<HTMLButtonElement>('.gr-cancel')?.focus();
    else input.current?.focus();
  }, [dialog, reading, loading]);

  async function submit() {
    const submitted = question.trim();
    if (loading || !submitted || question.length > 400) return;
    const data = await start(signal => exploreQuestion(submitted, signal));
    if (data) {
      setView(initialReading());
      scroll.current = [];
      setRecord({ question: submitted, data });
      setEditing(false);
    }
  }

  return createPortal(<dialog className={'gr-pane gr-dialog' + (reading ? ' gr-wide' : '')}
    data-papers={reading ? record.data.papers.length : undefined}
    aria-label="공개 논문 심층 탐색" ref={dialog}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <header className="gr-head">
      <span className="gr-badge"><Icon name="graph" size={21} /></span>
      <h2>공개 논문 심층 탐색</h2>
      {reading && <button type="button" className="gr-edit" ref={editButton} onClick={edit}>
        <Icon name="edit" size={15} />질문 수정
      </button>}
      <button type="button" className="gr-close" aria-label="닫기" onClick={dismiss}><Icon name="close" size={22} /></button>
    </header>
    {reading ? <div className="gr-workspace">
      <aside className="gr-sidebar" aria-label="질문과 탐색 과정">
        <div className="gr-question-line">
          <QuestionLabel text={record.question} headingId={headingId}
            expanded={view.questionOpen} toggle={() => change({ questionOpen: !view.questionOpen })} />
        </div>
        <h3 tabIndex={-1} id={headingId} ref={resultHeading} className="gr-question"
          aria-describedby={record.data.papers.length ? decisionId + ' ' + decisionId + '-count' : decisionId}>
          {record.question}
        </h3>
        <SearchTrail data={record.data} expanded={view.trailOpen} onChange={trailOpen => change({ trailOpen })} />
        <p className="gr-memory"><Icon name="shield" />창을 닫으면 이 결과는 사라집니다.</p>
      </aside>
      <SearchEvidence data={record.data} state={view} change={change} decisionId={decisionId} />
    </div> : <form className="gr-compose" onSubmit={event => { event.preventDefault(); event.stopPropagation(); void submit(); }}>
      <label className="gr-field">
        <span>외부에 보낼 공개 질문</span>
        <textarea ref={input} data-autofocus rows={4} value={question} maxLength={400} disabled={loading}
          aria-label="외부에 보낼 공개 질문" aria-describedby={feedbackId ? feedbackId + ' ' + notice : notice}
          placeholder="어떤 선행 연구와 후속 연구를 찾을까요?"
          onChange={event => { reset(); setQuestion(event.target.value); }} />
        <span className="gr-counter" aria-hidden="true">{question.length} / 400</span>
      </label>
      <div id={notice} className="gr-notice">
        <Icon name="shield" size={17} />
        <p>질문과 공개 논문 정보를 외부 검색 서비스와 AI 모델에 보냅니다. 개인 정보와 비공개 자료는 제외하세요. 결과는 자동 저장하지 않습니다.</p>
      </div>
      {question.length > 400 && <p role="alert">질문을 400자 이내로 줄여 주세요.</p>}
      {progress}
      {!loading && <div className="gr-submit">
        {record && <button type="button" className="gr-return" onClick={() => setEditing(false)}>결과로 돌아가기</button>}
        <button type="submit" className="gr-primary" disabled={!question.trim() || question.length > 400}>
          질문 전송 및 탐색 <Icon name="change" size={18} />
        </button>
      </div>}
    </form>}
  </dialog>, document.body);
}

export function GraphResearchButton({ query = '' }: { query?: string }) {
  return useContext(Available) ? <QuestionTrigger key={query} query={query} /> : null;
}

function QuestionTrigger({ query }: { query: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="gr-trigger" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Icon name="graph" />심층 탐색
    </button>
    {open && <QuestionDialog query={query} dismiss={() => setOpen(false)} />}
  </>;
}

const kciLink = (id: string) =>
  'https://www.kci.go.kr/kciportal/ci/sereArticleSearch/ciSereArtiView.kci?sereArticleSearchBean.artiId=' + id;

function CitationResults({ data }: { data: Citations }) {
  const limited = data.direct_pool_truncated
    ? '직접 연결이 많아 64편에서 후보를 선별했습니다. 범위 밖에도 관련 논문이 있을 수 있습니다.'
    : data.candidates_examined === 15 ? '상세 검토 한도인 15편까지 확인했습니다.' : null;
  if (data.status === 'not_found') return <p role="status">{data.stop_reason === 'seed_not_found'
    ? '이 논문을 KCI 색인에서 찾지 못했습니다.' : '조회 범위에서 DOI로 연결된 논문을 찾지 못했습니다.'} {limited}</p>;
  if (data.status !== 'ok') return <p role="alert">{data.status === 'timeout'
    ? '인용 조회 시간이 초과되었습니다.' : 'KCI 인용 색인을 조회할 수 없습니다.'}</p>;
  const kind = data.direction === 'citing' ? '후속' : '선행';
  return <div className="gr-citation-results" aria-live="polite">
    <p className="gr-muted">DOI로 확인한 인용 경로입니다. 연구 방법을 계승했는지는 원문을 확인하세요.</p>
    {limited && <p className="gr-muted">{limited}</p>}
    {[data.direct, data.indirect].map((papers, i) => papers.length > 0 && <section key={i}>
      <h4>{i === 0 ? '직접' : '간접'} {kind} 연구 · {papers.length}편</h4>
      <ul className="gr-list">{papers.map(paper => <li key={paper.kci_id}>
        <a href={kciLink(paper.kci_id)} target="_blank" rel="noopener noreferrer">{paper.title} <Icon name="external" size={14} /></a>
        <div className="gr-meta">{paper.year ? paper.year + ' · ' : ''}{paper.hop}단계 인용</div>
        {paper.evidence.excerpt !== paper.title && <blockquote>{paper.evidence.excerpt}</blockquote>}
        <details className="gr-edges">
          <summary>인용 경로 <Icon name="arrow" size={14} /></summary>
          {paper.path.map(edge => <div className="gr-path" key={edge.citing}>
            {edge.citing} → {edge.cited}
          </div>)}
          <p className="gr-muted">화살표는 인용한 논문에서 인용된 논문을 가리킵니다.</p>
        </details>
      </li>)}</ul>
    </section>)}
  </div>;
}

function CitationLookup({ id }: { id: string }) {
  const { start, reset, result, progress, loading, feedbackId } = useLookup<Citations>();
  const invalidId = useId();
  const [keyword, setKeyword] = useState('');
  const invalid = keyword.trim().length === 1 || keyword.length > 200;
  const [direction, setDirection] = useState<Direction>();
  const search = (next: Direction) => {
    setDirection(next);
    void start(signal => exploreCitations(id, next, keyword.trim(), signal));
  };
  return <section className="gr-pane gr-citations" aria-label="KCI 인용 탐색">
    <h3><Icon name="graph" size={18} />KCI 인용 탐색</h3>
    <p className="gr-muted">국내 논문 색인에서 최대 두 단계까지 조회합니다.</p>
    <label>제목·초록 키워드 (선택)
      <input value={keyword} maxLength={200} disabled={loading} placeholder="두 글자 이상"
        aria-invalid={invalid} aria-describedby={invalid ? invalidId : feedbackId}
        onChange={event => { reset(); setDirection(undefined); setKeyword(event.target.value); }} />
    </label>
    {invalid && <p id={invalidId} role="alert">키워드는 2~200자로 입력해 주세요.</p>}
    <div className="gr-direction">
      <button type="button" disabled={invalid} aria-pressed={direction === 'citing'} onClick={() => search('citing')}><Icon name="follow" />후속 연구</button>
      <button type="button" disabled={invalid} aria-pressed={direction === 'references'} onClick={() => search('references')}><Icon name="prior" />선행 연구</button>
    </div>
    {progress}
    {result && <CitationResults data={result} />}
  </section>;
}

export function KciCitations({ kciId }: { kciId: unknown }) {
  const enabled = useContext(Available);
  return enabled && validKciId(kciId) ? <CitationLookup key={kciId} id={kciId} /> : null;
}
