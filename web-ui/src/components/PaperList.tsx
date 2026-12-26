import { useEffect, useRef } from 'react';
import './PaperList.css';
import type { Paper } from '../types';

interface PaperListProps {
  papers: Paper[];
  selectedPaper: Paper | null;
  onSelect: (paper: Paper) => void;
  highlightedPapers?: Set<string>;
  /** Conversation citations use the original 1-based result order. */
  showNumbers?: boolean;
  communityByPaper?: Record<string, { communityId: number; label: string }>;
  selectedForReview?: Set<string>;
  onToggleForReview?: (paperId: string) => void;
}

function PaperList({ papers, showNumbers, selectedPaper, onSelect, highlightedPapers, communityByPaper, selectedForReview, onToggleForReview }: PaperListProps) {
  const selectedRef = useRef<HTMLDivElement>(null);
  
  // Scroll to selected paper when it changes
  useEffect(() => {
    if (selectedPaper && selectedRef.current) {
      selectedRef.current.scrollIntoView?.({
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        block: 'center',
      });
    }
  }, [selectedPaper]);
  
  const formatAuthors = (authors: string[]): string => {
    if (!authors || authors.length === 0) return 'Unknown authors';
    if (authors.length <= 2) return authors.join(', ');
    return `${authors.slice(0, 2).join(', ')} + ${authors.length - 2} authors`;
  };

  const formatSummary = (paper: Paper): string => {
    const parts: string[] = [];
    if (paper.authors && paper.authors.length > 0) {
      parts.push(formatAuthors(paper.authors));
    }
    if (paper.journal) {
      parts.push(paper.journal);
    }
    if (paper.year) {
      parts.push(String(paper.year));
    }
    return parts.join(' · ');
  };

  const handleCheckboxClick = (e: React.MouseEvent, paperId: string) => {
    e.stopPropagation(); // Prevent paper selection when clicking checkbox
    if (onToggleForReview) {
      onToggleForReview(paperId);
    }
  };

  const handleCardKeyDown = (e: React.KeyboardEvent, paper: Paper) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(paper);
    }
  };

  const relatedRank = (paperId: string) => {
    if (!highlightedPapers?.has(String(paperId))) return null;
    return Array.from(highlightedPapers).indexOf(String(paperId)) + 1;
  };

  const communityMarker = (paperId: string) => {
    const community = communityByPaper?.[String(paperId)];
    if (!community) return null;
    return (
      <span className="paper-community" title={community.label}>
        <span
          className={`paper-community-dot community-tone-${community.communityId % 6}`}
          aria-hidden="true"
        />
        <span>{community.label}</span>
      </span>
    );
  };

  return (
    <div className="paper-list" role="list" aria-label="검색된 논문">
      {papers.length > 0 && (
        <div
          key={papers[0].result_key ?? papers[0].doc_id}
          ref={(selectedPaper?.result_key ?? selectedPaper?.doc_id) === (papers[0].result_key ?? papers[0].doc_id) ? selectedRef : null}
          className={`paper-card ${(papers[0].result_key ?? papers[0].doc_id) === (selectedPaper?.result_key ?? selectedPaper?.doc_id) ? 'selected' : ''} ${selectedForReview?.has(papers[0].result_key ?? papers[0].doc_id) ? 'selected-for-review' : ''} origin`}
          onClick={() => onSelect(papers[0])}
          onKeyDown={(e) => handleCardKeyDown(e, papers[0])}
          role="listitem"
          tabIndex={0}
          aria-current={(papers[0].result_key ?? papers[0].doc_id) === (selectedPaper?.result_key ?? selectedPaper?.doc_id) ? 'true' : undefined}
        >
          {onToggleForReview && (
            <input
              type="checkbox"
              className="paper-checkbox"
              aria-label={`${papers[0].title} 리뷰 선택`}
              checked={selectedForReview?.has(papers[0].result_key ?? papers[0].doc_id) || false}
              onChange={() => {}}
              onClick={(e) => handleCheckboxClick(e, papers[0].result_key ?? papers[0].doc_id)}
            />
          )}
          {showNumbers && <span className="paper-number">1번</span>}
          <div className="paper-content">
          <div className="paper-role-row">
            <div className="origin-badge">기준논문</div>
            {communityMarker(papers[0].result_key ?? papers[0].doc_id)}
          </div>
          <div className="paper-title">{papers[0].title}</div>
          <div className="paper-meta">{formatSummary(papers[0])}</div>
          </div>
        </div>
      )}
      
      {papers.slice(1).map((paper, index) => (
        <div
          key={paper.result_key ?? paper.doc_id}
          ref={(selectedPaper?.result_key ?? selectedPaper?.doc_id) === (paper.result_key ?? paper.doc_id) ? selectedRef : null}
          className={`paper-card ${(paper.result_key ?? paper.doc_id) === (selectedPaper?.result_key ?? selectedPaper?.doc_id) ? 'selected' : ''} ${selectedForReview?.has(paper.result_key ?? paper.doc_id) ? 'selected-for-review' : ''} ${highlightedPapers?.has(String(paper.result_key ?? paper.doc_id)) ? 'graph-related' : ''}`}
          onClick={() => onSelect(paper)}
          onKeyDown={(e) => handleCardKeyDown(e, paper)}
          role="listitem"
          tabIndex={0}
          aria-current={(paper.result_key ?? paper.doc_id) === (selectedPaper?.result_key ?? selectedPaper?.doc_id) ? 'true' : undefined}
        >
          {onToggleForReview && (
            <input
              type="checkbox"
              className="paper-checkbox"
              aria-label={`${paper.title} 리뷰 선택`}
              checked={selectedForReview?.has(paper.result_key ?? paper.doc_id) || false}
              onChange={() => {}}
              onClick={(e) => handleCheckboxClick(e, paper.result_key ?? paper.doc_id)}
            />
          )}
          {showNumbers && <span className="paper-number">{index + 2}번</span>}
          <div className="paper-content">
          <div className="paper-role-row">
            <span>
              {paper.source === 'reference' && <span className="ref-badge">Reference</span>}
              {relatedRank(paper.result_key ?? paper.doc_id) && (
                <span className="related-rank-badge">유사 {relatedRank(paper.result_key ?? paper.doc_id)}</span>
              )}
            </span>
            {communityMarker(paper.result_key ?? paper.doc_id)}
          </div>
          <div className="paper-title">{paper.title}</div>
          <div className="paper-meta">{formatSummary(paper)}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default PaperList;
