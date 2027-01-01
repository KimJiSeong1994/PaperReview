import { useMemo, useState } from 'react';
import type { GraphData, Paper, SearchResultsBlock } from '../../types';
import { generateApaCitation } from '../../utils/citation';
import { copyToClipboard } from '../../utils/clipboard';
import { openPaperViewer, viewerHrefForPaper } from '../../utils/blogPaperReference';
import { rankedNeighbors } from '../graph/graphPresentation';
import { authorList, paperYear } from './conversationBlocks';
import ReadingMap from './ReadingMap';
import SavePaperButton from './SavePaperButton';
import { initialSettings, paperKey, readingGraph, type ReadingContext } from './readingGraphData';
import './EvidencePanel.css';
import { KciCitations } from '../GraphResearch';

interface Props {
  all?: boolean;
  search: SearchResultsBlock;
  graph: GraphData | null;
  context: ReadingContext;
  selectedPaper: Paper | null;
  onSelect: (paper: Paper | null) => void;
  onInsertNumber?: (rank: number) => void;
  onShowGraph: () => void;
  onSelectGraph: (paper: Paper) => void;
  onShowList: () => void;
}

const venueOf = (paper: Paper): string => String(paper.journal || paper.venue || '').trim();

function PaperDetail({ paper, rank, cited, onBack, onInsertNumber, all, onMap }: {
  all: boolean; onMap?: () => void;
  paper: Paper; rank: number; cited: boolean; onBack: () => void; onInsertNumber?: (rank: number) => void;
}) {
  const [notice, setNotice] = useState('');
  const copy = async () => {
    try { await copyToClipboard(generateApaCitation(paper)); setNotice('인용을 복사했습니다.'); }
    catch { setNotice('인용을 복사하지 못했어요.'); }
  };
  const venue = venueOf(paper);
  return <article className="conv-evidence-detail">
    <button type="button" className="conv-evidence-back" onClick={onBack}>← {all ? '전체 목록으로' : '답변 근거로'} 돌아가기</button>
    <div className="conv-evidence-detail-head"><div className="conv-evidence-kicker">{rank}번 논문{cited && ' · 답변 인용'}</div>
      <SavePaperButton paper={paper} /></div>
    <h2>{paper.title}</h2>
    <p className="conv-evidence-meta">{[authorList(paper.authors, 3), paperYear(paper.year), venue].filter(Boolean).join(' · ')}</p>
    {paper.source && <p className="conv-evidence-index">색인 · {paper.source}</p>}
    <div className="conv-evidence-actions">
      <button type="button" className="is-primary" onClick={() => openPaperViewer(viewerHrefForPaper(paper, 'search'))}>원문 보기 ↗</button>
      <button type="button" onClick={copy}>인용 복사</button>
      {onInsertNumber && <button type="button" onClick={() => onInsertNumber(rank)}>질문에 {rank}번 넣기</button>}
    </div>
    {notice && <p className="conv-evidence-notice" role="status">{notice}</p>}
    <KciCitations kciId={paper.kci_id} />
    {paper.doi && <p className="conv-evidence-doi">DOI · {paper.doi}</p>}
    {onMap && <button type="button" className="conv-evidence-back" onClick={onMap}>이 논문의 연결 살펴보기 →</button>}
    <details open className="conv-evidence-abstract"><summary>초록</summary><p>{paper.abstract?.trim() || '제공된 초록이 없습니다.'}</p></details>
  </article>;
}

export default function EvidencePanel({ all = false, search, graph, context, selectedPaper, onSelect,
  onInsertNumber, onShowGraph, onSelectGraph, onShowList }: Props) {
  const papers = search.papers;
  const cited = useMemo(() => context.cited.filter(rank => rank > 0 && rank <= papers.length), [context.cited, papers.length]);
  const selectedRank = selectedPaper ? papers.findIndex(paper => paperKey(paper) === paperKey(selectedPaper)) + 1 : 0;
  const view = useMemo(() => graph ? readingGraph(graph, papers, initialSettings, null) : null, [graph, papers]);
  const overlap = view ? cited.filter(rank => view.linked.has(paperKey(papers[rank - 1]))) : [];
  const previewPaper = overlap.length ? papers[overlap[0] - 1] : null;
  const previewId = previewPaper ? paperKey(previewPaper) : '';
  const previewNeighbors = view && previewId ? rankedNeighbors(view.connected, previewId, papers.length) : [];

  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const filter = query.trim().toLowerCase();
  const ranks = all ? papers.flatMap((paper, i) => (
    !filter || String(i+1) === filter || [paper.title, ...(paper.authors ?? [])].join(' ').toLowerCase().includes(filter)
      ? [i + 1] : []
  )) : cited;
  const collapsible = !all && overlap.length > 0 && ranks.length > 3;
  if (selectedPaper && selectedRank > 0) return <PaperDetail key={paperKey(selectedPaper)}
    paper={selectedPaper} rank={selectedRank} all={all}
    onMap={view?.linked.has(paperKey(selectedPaper)) ? onShowGraph : undefined}
    cited={cited.includes(selectedRank)} onBack={() => onSelect(null)} onInsertNumber={onInsertNumber} />;

  return <div className="conv-evidence">
    {all && <input type="search" placeholder="제목, 저자, 논문 번호 검색" aria-label="결과 내 논문 검색"
      value={query} onChange={event => setQuery(event.target.value)} />}
    {!all && graph && view && !overlap.length && cited.length > 0 && (
      <div className="conv-evidence-disconnected">
        <p>이 답변의 인용 논문 {cited.length}편은 현재 유사도 기준에서 연결되지 않았어요.</p>
        {view.linked.size > 0 && <button type="button" onClick={onShowGraph}>유사 관계 지도 {view.linked.size}편 보기 →</button>}
      </div>
    )}
    {ranks.length ? <div className="conv-evidence-list" role="list"
      aria-label={all ? '검색된 논문' : `답변 근거 ${cited.length}편`}>
      {ranks.map((rank, index) => {
        const paper = papers[rank - 1];
        return (
          <div role="listitem" key={paperKey(paper)}
            className={`conv-evidence-row${collapsible && !expanded && index >= 3 ? ' is-extra' : ''}`}>
            <button type="button" className="conv-evidence-open" onClick={() => onSelect(paper)}>
              <span className={`conv-evidence-rank${cited.includes(rank) ? '' : ' is-secondary'}`}>{rank}</span>
              <span className="conv-evidence-copy"><strong>{paper.title}</strong>
                <span>{[authorList(paper.authors, 1), paperYear(paper.year), paper.source].filter(Boolean).join(' · ')}</span>
              </span>
            </button>
            <SavePaperButton paper={paper} />
          </div>
        );
      })}
    </div> : <div className="conv-evidence-empty">
      <strong>{all ? '일치하는 논문이 없습니다.' : '이 답변에 표시된 논문 인용이 없어요.'}</strong>
      <button type="button" onClick={all ? () => setQuery('') : onShowList}>전체 {papers.length}편 보기 →</button>
    </div>}
    {collapsible && <button type="button" aria-expanded={expanded} className="conv-more-evidence" onClick={() => setExpanded(!expanded)}>
      {expanded ? '접기' : `인용 논문 ${ranks.length - 3}편 더 보기`}
    </button>}
    {!all && view && overlap.length > 0 && (
      <section className="conv-evidence-map reading-graph reading-landscape" aria-label="답변 근거의 관계 그래프">
        <div className="conv-evidence-map-head"><div><strong>논문 관계 그래프</strong>
          <span>{papers.length}편 중 {view.linked.size}편 연결 · 유사 관계 {view.connected.edges.length}개</span></div>
          <button type="button" onClick={onShowGraph} aria-label="관계 그래프 크게 보기">↗</button></div>
        <ReadingMap graph={view.connected} byId={view.byId} active={previewId}
          related={new Set(previewNeighbors.map(item => item.id))} cited={cited} path={[]}
          settings={initialSettings} focus={false} onSelect={onSelectGraph} isolatedCount={0} onShowIsolated={onShowList} />
      </section>
    )}
  </div>;
}
