import { useState } from 'react';
import AdaptiveSearch from '../AdaptiveSearch';
import { GraphResearchButton } from '../GraphResearch';
import type { Paper, SearchResultsBlock as SearchResultsData } from '../../types';
import { authorList, paperYear } from './conversationBlocks';

interface SearchResultsBlockProps {
  block: SearchResultsData;
  followUp?: boolean;
  onSelect: (paper: Paper) => void;
  onShowAll: () => void;
}

const PREVIEW_COUNT = 5;

/** Long result previews can otherwise take up the whole screen before the answer. */
function SearchResultsBlock({ block, followUp, onSelect, onShowAll }: SearchResultsBlockProps) {
  const [expanded, setExpanded] = useState(false);
  const preview = block.papers.slice(0, PREVIEW_COUNT);
  const collapsible = block.papers.length > PREVIEW_COUNT;
  return (
    <section className="conv-results" aria-label={`검색 결과 ${block.total}편`}>
      <div className="conv-results-actions">
        {collapsible && (
          <button type="button" className="conv-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            상위 {PREVIEW_COUNT}편 {expanded ? '접기' : '펼치기'}
          </button>
        )}
        <GraphResearchButton key={block.query_hash} />
        <button type="button" className="conv-results-more" onClick={onShowAll}>
          전체 {block.papers.length}편 보기 →
        </button>
      </div>
      {followUp && block.allow_graph_followup && (
        <AdaptiveSearch key={block.query_hash} query={block.query} papers={block.papers}
          conversation yearStart={block.year_start} yearEnd={block.year_end} />
      )}
      {(!collapsible || expanded) && (
        <ol className="conv-results-list">
          {preview.map((paper, index) => (
            <li key={String(paper.result_key ?? paper.doc_id)}>
              <button type="button" className="conv-result" onClick={() => onSelect(paper)}>
                <span className="conv-result-rank">{index + 1}번</span>{' '}
                <span className="conv-result-text">
                  <span className="conv-result-title">{paper.title}</span>
                  <span className="conv-result-meta">
                    {[authorList(paper.authors, 2), paperYear(paper.year), paper.source].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export default SearchResultsBlock;
