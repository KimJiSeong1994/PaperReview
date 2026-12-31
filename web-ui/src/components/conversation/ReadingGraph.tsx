import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { GraphData, Paper, SearchResultsBlock } from '../../types';
import { generateApaCitation } from '../../utils/citation';
import { copyToClipboard } from '../../utils/clipboard';
import { openPaperViewer, viewerHrefForPaper } from '../../utils/blogPaperReference';
import { describeEdgeMethod, rankedNeighbors, strongestPathToOrigin } from '../graph/graphPresentation';
import { authorList, paperYear, searchLabel } from './conversationBlocks';
import { initialSettings, paperKey, readingGraph, type ReadingContext, type ReadingSettings } from './readingGraphData';
import { matchesQuestion, paperLabel, readingPrompt, readingSummary } from './readingPrompts';
import ReadingMap from './ReadingMap';
import SavePaperButton from './SavePaperButton';
import './ReadingGraph.css';

interface Props {
  graph: GraphData;
  search: SearchResultsBlock;
  context: ReadingContext;
  selectedPaper: Paper | null;
  onSelect: (paper: Paper | null) => void;
  onInsertNumber?: (rank: number, question?: string) => void;
  onShowList: () => void;
}

function Arrow() {
  return <svg viewBox="0 0 18 18" width="16" height="16" stroke="currentColor" strokeWidth="1.55" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 9h13M10 4l5 5-5 5" /></svg>;
}

function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const sheet = ref.current!;
    if (sheet.showModal) sheet.showModal();
    else sheet.open = true;
    return () => sheet.close?.();
  }, []);
  return (
    <dialog className="reading-dialog" aria-label={title} ref={ref}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}>
      <header><strong>{title}</strong><button type="button" aria-label={`${title} 닫기`} onClick={close}>×</button></header>
      <div className="reading-dialog-content">{children}</div>
    </dialog>
  );
}

function ViewSettings({ value, apply }: { value: ReadingSettings; apply: (s: ReadingSettings) => void }) {
  const [draft, set] = useState(value);
  const invalid = Boolean(draft.from && draft.to && Number(draft.from) > Number(draft.to));
  return (
    <form className="reading-settings" onSubmit={e => { e.preventDefault(); if (!invalid) apply(draft); }}>
      <label>표시 논문 수
        <select value={draft.limit} onChange={e => set({ ...draft, limit: Number(e.target.value) as ReadingSettings['limit'] })}>
          {[20, 35, 50].map(n => <option value={n} key={n}>최대 {n}편</option>)}
        </select>
      </label>
      <label>최소 인용 수<input type="number" min={0} value={draft.minCitations}
        onChange={e => set({ ...draft, minCitations: Number(e.target.value) })} /></label>
      <fieldset><legend>발표 연도</legend>
        <input aria-label="시작 연도" type="number" min={1000} max={9999} placeholder="시작" value={draft.from}
          onChange={e => set({ ...draft, from: e.target.value })} />
        <span>–</span>
        <input aria-label="종료 연도" type="number" min={1000} max={9999} placeholder="종료" value={draft.to}
          onChange={e => set({ ...draft, to: e.target.value })} />
      </fieldset>
      {invalid && <p role="alert">시작 연도는 종료 연도보다 늦을 수 없어요.</p>}
      <label>연결선 선명도 {draft.opacity}%<input type="range" min={10} max={100} step={5} value={draft.opacity}
        onChange={e => set({ ...draft, opacity: Number(e.target.value) })} /></label>
      <label><input type="checkbox" checked={draft.labels} onChange={e => set({ ...draft, labels: e.target.checked })} /> 논문 이름 표시</label>
      <label><input type="checkbox" checked={draft.hops} onChange={e => set({ ...draft, hops: e.target.checked })} /> 주변 3단계 강조</label>
      <label><input type="checkbox" checked={draft.path} onChange={e => set({ ...draft, path: e.target.checked })} /> 검색 1위까지 경로 강조</label>
      <div className="reading-actions"><button type="button" onClick={() => set(initialSettings)}>기본값 복원</button>
        <button type="submit" disabled={invalid}>적용하기</button></div>
    </form>
  );
}

function PaperInfo({ paper }: { paper: Paper }) {
  const [notice, setNotice] = useState('');
  const copy = async () => {
    try { await copyToClipboard(generateApaCitation(paper)); setNotice('인용을 복사했습니다.'); }
    catch { setNotice('인용을 복사하지 못했어요.'); }
  };
  return (
    <>
      <h3>{paper.title}</h3>
      <p>{[authorList(paper.authors), paperYear(paper.year), paper.journal || paper.source,
        paper.citations != null && `인용 ${paper.citations}회`].filter(Boolean).join(' · ')}</p>
      <div className="reading-actions">
        <button type="button" onClick={() => openPaperViewer(viewerHrefForPaper(paper, 'search'))}>원문 보기 ↗</button>
        <button type="button" onClick={copy}>인용 복사</button>
      </div>
      {notice && <p role="status">{notice}</p>}
      <h4>초록</h4><p>{paper.abstract?.trim() || '제공된 초록이 없습니다.'}</p>
    </>
  );
}

function BranchLines() {
  return (
    <div className="reading-fork" aria-hidden="true">
      <svg viewBox="0 0 400 36" preserveAspectRatio="none">
        {[0, 1].map(side => (
          <g key={side} transform={side ? 'translate(400 0) scale(-1 1)' : undefined}>
            <path d="M200 7 C200 23 96 12 96 36" />
            <path d="M200 7 C200 26 90 13 90 36 M200 7 C200 20 102 11 102 36" />
          </g>
        ))}
      </svg>
    </div>
  );
}

export default function ReadingGraph({ graph, search, context, selectedPaper, onSelect, onInsertNumber, onShowList }: Props) {
  const [settings, setSettings] = useState(initialSettings);
  const [focus, setFocus] = useState(false);
  const [sheet, setSheet] = useState<'settings' | 'paper' | 'isolated' | 'method' | 'neighbors' | null>(null);
  const root = useRef<HTMLElement>(null);
  const selected = selectedPaper ? paperKey(selectedPaper) : null;
  const { papers } = search;
  const pin = graph.nodes.length > settings.limit ? selected : null;
  const { from, to, minCitations, limit } = settings;
  const view = useMemo(() => readingGraph(graph, papers, { from, to, minCitations, limit }, pin),
    [graph, papers, from, to, minCitations, limit, pin]);
  const { connected, origin, linked, isolated, byId, visibleIds } = view;
  // Opening the map previews a connected citation. This does not select a paper
  // for the user or write anything to the conversation.
  const startingPoint = context.cited.map(n => papers[n - 1]).find(p => p && linked.has(paperKey(p)))
    ?? papers.find(p => linked.has(paperKey(p))) ?? isolated[0];
  const paper = selectedPaper ?? startingPoint;
  const active = paper ? paperKey(paper) : '';
  const rank = byId.get(active)?.rank;
  // Preserve citations outside the network without fabricating similarity edges.
  const separate = isolated.filter(p => context.cited.includes(byId.get(paperKey(p))!.rank) || paperKey(p) === active);
  const outside = !!rank && !visibleIds.has(active);
  const authors = authorList(paper?.authors, 1);
  const year = paperYear(paper?.year);
  useLayoutEffect(() => {
    const box = root.current?.parentElement;
    if (box) box.scrollTop = 0;
  }, [active]);
  const neighbors = rankedNeighbors(connected, active, papers.length);
  const direct = new Set(neighbors.map(n => n.id));
  const path = strongestPathToOrigin(connected, active, origin);
  const method = describeEdgeMethod(graph.meta);
  const filtered = Boolean(from || to || minCitations || limit < Math.min(papers.length, initialSettings.limit));
  const close = () => setSheet(null);
  const jump = (next: Paper) => {
    close();
    onSelect(next);
    requestAnimationFrame(() => {
      const n = byId.get(paperKey(next))?.rank;
      const target = root.current?.querySelector<HTMLButtonElement>(`.reading-node[data-rank="${n}"], .reading-separate [data-rank="${n}"]`) ?? root.current;
      target?.focus({ preventScroll: true });
    });
  };
  const label = (p: Paper) => paperLabel(p, graph.meta?.common_terms);
  const readOptions = neighbors.map(neighbor => {
    const item = byId.get(neighbor.id)!;
    const cited = context.cited.includes(item.rank);
    const relevant = matchesQuestion(item.paper, neighbor.sharedTerms, context.question);
    return { ...neighbor, ...item, cited, priority: Number(cited) + Number(relevant) };
  }).sort((a, b) => b.priority - a.priority || b.weight - a.weight)
    .slice(0, 2).map(item => ({ ...item, ...readingPrompt(item.paper, context.question) }));
  if (readOptions.length === 2 && readOptions[0].question === readOptions[1].question) {
    readOptions[1].question = '어떤 점에서 접근이 다를까?';
    readOptions[1].hint = '두 논문의 문제 설정과 사용한 자료, 평가 기준을 나란히 비교해 봅니다.';
  }

  return (
    <section ref={root} className="reading-graph" aria-label="논문 관계 그래프" tabIndex={-1}>
      <div className={`reading-landscape${linked.size <= 3 ? ' is-sparse' : ''}`}>
        <header className="reading-toolbar">
          <div>
            <h2 title={searchLabel(search)}>{searchLabel(search) || '논문 관계 그래프'}</h2>
            <button type="button" className="reading-method" onClick={() => setSheet('method')}
              title={method.label}>
              <span className="home-sr-only">관계 계산 방식 </span>
              {view.capped ? `${visibleIds.size}편 중 ${linked.size}편 연결` : `연결된 논문 ${linked.size}편`} · 유사 관계 {connected.edges.length}개 ⓘ
              {filtered && <span> · 필터 적용</span>}
            </button>
          </div>
          <button type="button" className="reading-icon" disabled={!linked.has(active)}
            aria-pressed={focus} aria-label="직접 연결만 강조" title="직접 연결만 강조" onClick={() => setFocus(!focus)}>
            <svg viewBox="0 0 20 20" width="20" height="20" stroke="currentColor" strokeWidth="1.4" fill="none" aria-hidden="true">
              <circle cx="10" cy="10" r="3"/><circle cx="10" cy="10" r="7"/><path d="M10 0v4M10 16v4M0 10h4m12 0h4"/>
            </svg>
          </button>
          <button type="button" className="reading-icon" aria-label="보기 설정" title="보기 설정" onClick={() => setSheet('settings')}>
            <svg viewBox="0 0 20 20" width="20" height="20" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" aria-hidden="true">
              <path d="M2 5h4m4 0h8M2 15h8m4 0h4"/><circle cx="8" cy="5" r="2"/><circle cx="12" cy="15" r="2"/>
            </svg>
          </button>
        </header>
        {outside && <div className="reading-outside" role="status">
          {rank}번 논문은 현재 {filtered ? '필터 범위 밖에 있어요.' : '지도에 표시되지 않아요.'}
          {filtered && linked.size > 0 && <button type="button" onClick={() => setSettings(initialSettings)}>필터 초기화</button>}
        </div>}
        {linked.size ? <ReadingMap graph={connected} byId={byId} active={active} related={direct} cited={context.cited}
          settings={settings} focus={focus} path={settings.path ? path : []} onSelect={onSelect}
          isolatedCount={isolated.length} onShowIsolated={() => setSheet('isolated')} />
          : <div className="reading-empty">
            <strong>{visibleIds.size ? '현재 기준을 넘는 유사 관계가 없어요.' : '표시할 논문이 없어요.'}</strong>
            {isolated.length > 0 && <button type="button" onClick={() => setSheet('isolated')}>연결 없는 논문 {isolated.length}편 보기 ↗</button>}
            <button type="button" onClick={filtered ? () => setSettings(initialSettings) : onShowList}>
              {filtered ? '필터 초기화' : '전체 논문 목록 보기'} <Arrow />
            </button>
          </div>}
        {separate.length > 0 && <div className="reading-separate" role="group" aria-label="연결이 없는 인용·선택 논문">
          <span>{separate.every(p => context.cited.includes(byId.get(paperKey(p))!.rank))
            ? '연결 없는 인용 논문' : '연결 없는 인용·선택 논문'}</span>
          <div>{separate.map(item => {
            const key = paperKey(item);
            const n = byId.get(key)!.rank;
            return <button key={key} type="button" data-rank={n} title={item.title}
              aria-label={`${n}번 ${item.title}${context.cited.includes(n) ? ' · 답변 인용' : ''}`}
              aria-pressed={active === key} onClick={() => onSelect(item)}>{n}</button>;
          })}</div>
        </div>}
      </div>
      {paper && rank && (
        <section className="reading-guide" aria-label="함께 읽을 논문">
          <div className="reading-byline">
            <strong>{rank}번 논문</strong>
            <SavePaperButton paper={paper} />
            {authors && <span className="reading-authors">{authors}</span>}
            {year && <span>{authors && '· '}{year}</span>}
            {onInsertNumber && <button type="button" onClick={() => onInsertNumber(rank)}>질문에 {rank}번 넣기</button>}
          </div>
          <button className="reading-title" type="button" onClick={() => setSheet('paper')} title={paper.title}>
            <span>{paper.title}</span><i><Arrow /></i>
          </button>
          <p className="reading-summary">{readingSummary(paper)}</p>
          <div className="reading-heading" aria-live="polite">
            <h3>함께 읽을 논문</h3>
            <span className="home-sr-only">{rank}번 논문 {paper.title}</span>
            {neighbors.length > 2
              ? <button type="button" onClick={() => setSheet('neighbors')}>직접 연결 {neighbors.length}편 모두 보기 ↗</button>
              : <span>직접 연결 {neighbors.length}편</span>}
          </div>
          {readOptions.length > 0 ? (
            <>
              {readOptions.length > 1 && <BranchLines />}
              <div className="reading-options">
                {readOptions.map(item => (
                  <div key={item.id} className="reading-option">
                    <button type="button" data-rank={item.rank} className="reading-branch"
                      aria-label={`${item.rank}번 ${item.paper.title} · ${item.question}`} title={item.paper.title}
                      onClick={() => jump(item.paper)}>
                      <span className="reading-credit">{item.rank}번 · {label(item.paper)}{item.cited && ' · 답변 인용'}</span>
                      <strong>{item.question}</strong>
                      <span className="reading-hint">{item.hint}</span>
                      <span className="reading-relation">{item.sharedTerms.length ? item.sharedTerms[0] + ' · ' : ''}유사도 {item.weight.toFixed(3)} <Arrow /></span>
                    </button>
                    {onInsertNumber && <button type="button" className="reading-draft"
                      aria-label={`${rank}번과 ${item.rank}번 비교 질문 쓰기`}
                      onClick={() => onInsertNumber(rank, `${rank}번과 ${item.rank}번 논문을 비교해줘. ${item.question}`)}>비교 질문 쓰기</button>}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="reading-note">
              {outside ? '목록에서 이 논문의 상세 정보를 볼 수 있어요.' : '현재 표시된 결과에 이 논문과 직접 연결된 논문이 없어요.'}
              <button type="button" onClick={onShowList}>전체 {papers.length}편 보기 <Arrow /></button>
            </p>
          )}
          {path.length > 1 ? (
            <div className="reading-path">
              <button type="button" aria-pressed={settings.path} onClick={() => {
                setSettings({ ...settings, path: !settings.path });
                if (!settings.path && root.current?.parentElement) root.current.parentElement.scrollTop = 0;
              }}>
                검색 1위까지 유사도 경로 <span>{settings.path ? '강조 해제' : '강조하기'}</span>
              </button>
              <div>{path.map(id => {
                const item = byId.get(id)!;
                return <button type="button" key={id} onClick={() => jump(item.paper)}>{item.rank}번 · {label(item.paper)}</button>;
              })}</div>
            </div>
          ) : linked.has(active) && origin !== active && <p className="reading-note">현재 그래프에서 검색 1위까지 이어지는 경로가 없어요.</p>}
        </section>
      )}
      {sheet === 'settings' && <Sheet title="그래프 보기 설정" close={close}>
        <ViewSettings value={settings} apply={next => { setSettings(next); close(); }} />
      </Sheet>}
      {sheet === 'paper' && paper && <Sheet title={`${rank}번 논문`} close={close}><PaperInfo paper={paper} /></Sheet>}
      {sheet === 'method' && <Sheet title="관계 계산 방식" close={close}>
        <h3>{method.label}</h3><p>{method.explanation}{graph.meta?.edge_threshold != null && ` · 기준값 ${graph.meta.edge_threshold}`}</p>
        <p>선은 현재 표시한 논문 사이의 유사도입니다. 직접 연결이 많으면 유사도가 높은 다섯 개를 굵게 표시합니다. 위치와 배경 윤곽은 연결된 묶음을 구별하기 위한 표시입니다. 번호는 검색 순위입니다.</p>
        <p>점선 테두리는 현재 답변이 인용한 논문입니다. 함께 읽을 논문은 질문과 관련된 단어, 답변 인용 여부와 유사도를 고려해 직접 연결된 논문에서 고릅니다. 읽기 질문은 제목과 초록을 바탕으로 한 제안입니다.</p>
        <p>주변 3단계는 강한 연결을 따라 최대 세 단계까지, 검색 1위 경로는 유사도 곱이 가장 높은 경로를 강조합니다.</p>
        {neighbors.map(n => <p key={n.id}>{byId.get(n.id)!.rank}번 · {n.weight.toFixed(3)}
          {n.sharedTerms.length > 0 && ` · 공통 단어 ${n.sharedTerms.join(', ')}`}</p>)}
      </Sheet>}
      {(sheet === 'isolated' || sheet === 'neighbors') && <Sheet
        title={sheet === 'isolated' ? `연결 없는 논문 ${isolated.length}편` : `직접 연결 ${neighbors.length}편`} close={close}>
        {(sheet === 'isolated' ? isolated : neighbors.map(n => byId.get(n.id)!.paper)).map(p => (
          <button key={paperKey(p)} type="button" className="reading-jump" onClick={() => jump(p)}>
            <b>{byId.get(paperKey(p))!.rank}번</b><span>{p.title}</span><Arrow />
          </button>
        ))}
      </Sheet>}
    </section>
  );
}
