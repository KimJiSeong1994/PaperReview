import type { CurriculumPaper } from './types';
import { CATEGORY_LABEL } from './labels';
import { PAPER_PANEL_ID } from './params';

interface CurriculumDetailPanelProps {
  paper: CurriculumPaper;
  onClose: () => void;
  onSearchPaper: (paper: CurriculumPaper) => void;
  onViewPaper?: (paper: CurriculumPaper) => void;
  onDeepReview?: (paper: CurriculumPaper) => void;
  reviewStatus?: 'idle' | 'processing' | 'completed' | 'failed';
  reviewProgress?: string;
  reviewingPaperIds?: Set<string>;
  reviewingModuleId?: string | null;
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

function DeepReviewIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
      <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
      <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="14" height="14">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

export default function CurriculumDetailPanel({
  paper,
  onClose,
  onSearchPaper,
  onViewPaper,
  onDeepReview,
  reviewStatus = 'idle',
  reviewProgress = '',
  reviewingPaperIds = new Set(),
  reviewingModuleId = null,
}: CurriculumDetailPanelProps) {
  const isReviewingThis = reviewingPaperIds.has(paper.id);
  const isModuleReview = !!reviewingModuleId;
  const isAnyReviewing = reviewStatus === 'processing';

  return (
    <aside className="curriculum-detail" id={PAPER_PANEL_ID} tabIndex={-1} aria-label="논문 정보">
      <button type="button" className="curriculum-detail-close" onClick={onClose}>
        <span className="is-narrow"><span aria-hidden="true">←</span> 논문 목록으로</span>
        <span className="is-wide">닫기 <span aria-hidden="true">×</span></span>
      </button>
      <h2 className="curriculum-detail-title">{paper.title}</h2>
      <div className="curriculum-detail-authors">
        {paper.authors.join(', ')}
      </div>
      <div className="curriculum-detail-venue">
        {paper.venue} · {paper.year}
        {paper.arxiv_id && ` · arXiv: ${paper.arxiv_id}`}
      </div>

      <span className={`curriculum-category-badge ${paper.category}`}>
        {CATEGORY_LABEL[paper.category] ?? paper.category}
      </span>

      <div className="curriculum-detail-context-box">
        <div className="curriculum-detail-context-label">이 논문이 중요한 이유</div>
        <div className="curriculum-detail-context-text">{paper.context}</div>
      </div>

      <div className="curriculum-detail-actions">
        <button
          className="curriculum-detail-action-btn primary"
          onClick={() => onSearchPaper(paper)}
        >
          <SearchIcon />
          이 논문으로 질문 작성
        </button>
        {onViewPaper ? (
          <button
            className="curriculum-detail-action-btn"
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
            className="curriculum-detail-action-btn"
          >
            {paper.arxiv_id ? <ArxivIcon /> : <DoiIcon />}
            논문 보기
          </a>
        )}
        {onDeepReview && (
          <button
            className={`curriculum-detail-action-btn deep-review ${
              isReviewingThis && !isModuleReview && reviewStatus === 'completed' ? 'success' : ''
            }`}
            onClick={() => onDeepReview(paper)}
            disabled={isAnyReviewing}
          >
            {isReviewingThis && !isModuleReview && reviewStatus === 'processing' ? (
              <>
                <div className="curriculum-btn-spinner" />
                분석 중...
              </>
            ) : isReviewingThis && !isModuleReview && reviewStatus === 'completed' ? (
              <>
                <CheckIcon />
                분석 완료
              </>
            ) : isReviewingThis && !isModuleReview && reviewStatus === 'failed' ? (
              '실패'
            ) : (
              <>
                <DeepReviewIcon />
                딥리뷰하고 저장
              </>
            )}
          </button>
        )}
      </div>

      {/* Individual paper review progress */}
      {isReviewingThis && !isModuleReview && reviewStatus === 'processing' && reviewProgress && (
        <div className="curriculum-review-progress">
          <div className="curriculum-review-progress-spinner" />
          <span>{reviewProgress}</span>
        </div>
      )}

    </aside>
  );
}
