import type { CurriculumPaper } from './types';
import ReviewAction, { type ReviewState } from './ReviewAction';
import { CATEGORY_LABEL } from './labels';
import { PAPER_PANEL_ID } from './params';

interface CurriculumDetailPanelProps {
  paper: CurriculumPaper;
  onClose: () => void;
  onSearchPaper: (paper: CurriculumPaper) => void;
  onViewPaper?: (paper: CurriculumPaper) => void;
  onDeepReview?: (paper: CurriculumPaper, rerun: boolean) => void;
  review?: ReviewState;
  read?: boolean;
  onToggleRead?: (id: string) => void;
  week: number;
  /** Where this paper stands in its module, from 1. */
  position: number;
  total: number;
  onPrevious?: () => void;
  onNext?: () => void;
  nextModule?: { week: number; onSelect: () => void };
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
      <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function ArxivIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
  );
}

function DoiIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}

export default function CurriculumDetailPanel({
  paper,
  onClose,
  onSearchPaper,
  onViewPaper,
  onDeepReview,
  review,
  read,
  onToggleRead,
  week,
  position,
  total,
  onPrevious,
  onNext,
  nextModule,
}: CurriculumDetailPanelProps) {
  return (
    <aside className="curriculum-detail" id={PAPER_PANEL_ID} tabIndex={-1} aria-label="논문 정보">
      <button type="button" className="curriculum-detail-close" onClick={onClose}>
        <span className="is-narrow"><span aria-hidden="true">←</span> 논문 목록으로</span>
        <span className="is-wide">닫기 <span aria-hidden="true">×</span></span>
      </button>
      <div className="curriculum-eyebrow">{week}주차 · {position}/{total}</div>
      <div className="curriculum-detail-pills">
        <span className={`curriculum-pill ${paper.category}`}>{CATEGORY_LABEL[paper.category] ?? paper.category}</span>
        {read && <span className="curriculum-pill is-read">읽음</span>}
      </div>
      <h2 className="curriculum-detail-title">{paper.title}</h2>
      <div className="curriculum-detail-authors">
        {paper.authors.join(', ')}
      </div>
      <div className="curriculum-detail-venue">
        {paper.venue} · {paper.year}
        {paper.arxiv_id && ` · arXiv: ${paper.arxiv_id}`}
      </div>

      {paper.context && <div className="curriculum-detail-context-box">
        <div className="curriculum-detail-context-label">이 논문이 중요한 이유</div>
        <div className="curriculum-detail-context-text">{paper.context}</div>
      </div>}

      <div className="curriculum-detail-actions">
        {onViewPaper ? (
          <button
            className="curriculum-detail-action-btn primary"
            onClick={() => onViewPaper(paper)}
          >
            {paper.arxiv_id ? <ArxivIcon /> : <DoiIcon />}
            논문 보기
          </button>
        ) : (paper.arxiv_id || paper.doi) && (
          <a
            href={paper.arxiv_id ? `https://arxiv.org/abs/${paper.arxiv_id}` : `https://doi.org/${paper.doi}`}
            target="_blank"
            rel="noopener noreferrer"
            className="curriculum-detail-action-btn primary"
          >
            {paper.arxiv_id ? <ArxivIcon /> : <DoiIcon />}
            논문 보기
          </a>
        )}
        {onToggleRead && (
          <button className="curriculum-detail-action-btn" onClick={event => {
            // The second click of a double-click lands on the next paper's button.
            if (event.detail > 1) return;
            onToggleRead(paper.id);
            if (!read) onNext?.();
          }}>
            {read ? '읽음 표시 취소' : onNext
              ? <>읽음으로 표시하고 다음 논문 <span aria-hidden="true">→</span></>
              : '읽음으로 표시'}
          </button>
        )}
        <div className="curriculum-detail-secondary">
          <button className="curriculum-detail-action-btn" onClick={() => onSearchPaper(paper)}>
            <SearchIcon />
            이 논문으로 질문 작성
          </button>
          {onDeepReview && review && (
            <ReviewAction review={review} label="심층 분석 후 저장" onStart={rerun => onDeepReview(paper, rerun)} />
          )}
        </div>
      </div>
      <nav className="curriculum-detail-steps" aria-label="논문 이동">
        <button type="button" disabled={!onPrevious} onClick={onPrevious}><span aria-hidden="true">←</span> 이전 논문</button>
        {onNext
          ? <button type="button" onClick={onNext}>다음 논문 <span aria-hidden="true">→</span></button>
          : nextModule && <button type="button" onClick={nextModule.onSelect}>{nextModule.week}주차로 이동 <span aria-hidden="true">→</span></button>}
      </nav>
    </aside>
  );
}
