import type { CurriculumPaper, CurriculumCourse } from './types';
import ReviewAction, { type ReviewState } from './ReviewAction';
import { CATEGORY_LABEL, DIFFICULTY_LABEL } from './labels';

interface CurriculumDetailPanelProps {
  paper: CurriculumPaper | null;
  courseDetail: CurriculumCourse | null;
  onSearchPaper: (paper: CurriculumPaper) => void;
  onViewPaper?: (paper: CurriculumPaper) => void;
  onDeepReview?: (paper: CurriculumPaper, rerun: boolean) => void;
  review?: ReviewState;
  read?: boolean;
  onToggleRead?: (id: string) => void;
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
  courseDetail,
  onSearchPaper,
  onViewPaper,
  onDeepReview,
  review,
  read,
  onToggleRead,
}: CurriculumDetailPanelProps) {
  // No paper selected — show course overview
  if (!paper) {
    if (!courseDetail) {
      return (
        <div className="curriculum-detail">
          <div className="curriculum-detail-placeholder">
            왼쪽에서 코스를 고르면 내용이 열립니다
          </div>
        </div>
      );
    }

    return (
      <div className="curriculum-detail">
        <div className="curriculum-detail-overview">
          <div className="curriculum-eyebrow">강의 소개</div>
          <h2>{courseDetail.name}</h2>
          <p>{courseDetail.description}</p>
          <div className="curriculum-course-meta" style={{ marginBottom: 12 }}>
            <span>{courseDetail.instructor}</span>
            <span className={`curriculum-badge ${courseDetail.difficulty}`}>
              {DIFFICULTY_LABEL[courseDetail.difficulty] ?? courseDetail.difficulty}
            </span>
          </div>
          {courseDetail.url && (
            <a
              href={courseDetail.url}
              target="_blank"
              rel="noopener noreferrer"
              className="curriculum-detail-action-btn"
              style={{ marginBottom: 16 }}
            >
              강의 웹사이트 열기
            </a>
          )}
          {courseDetail.prerequisites?.length > 0 && (
            <div className="curriculum-detail-prereqs">
              <h4>선수 지식</h4>
              <ul>
                {courseDetail.prerequisites.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Paper selected — show detail
  return (
    <div className="curriculum-detail">
      <div className="curriculum-eyebrow">선택한 논문</div>
      <h2 className="curriculum-detail-title">{paper.title}</h2>
      <div className="curriculum-detail-authors">
        {paper.authors.join(', ')}
      </div>
      <div className="curriculum-detail-venue">
        {paper.venue} · {paper.year}
        {paper.arxiv_id && ` · arXiv: ${paper.arxiv_id}`}
      </div>

      <span className={`curriculum-category-badge ${paper.category}`} style={{ marginBottom: 16, display: 'inline-block' }}>
        {CATEGORY_LABEL[paper.category] ?? paper.category}
      </span>

      {paper.context && <div className="curriculum-detail-context-box">
        <div className="curriculum-detail-context-label">이 논문이 중요한 이유</div>
        <div className="curriculum-detail-context-text">{paper.context}</div>
      </div>}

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
        {onToggleRead && (
          <button className="curriculum-detail-action-btn" aria-pressed={!!read} onClick={() => onToggleRead(paper.id)}>
            {read ? '읽음 표시 취소' : '읽음으로 표시'}
          </button>
        )}
        {onDeepReview && review && (
          <ReviewAction review={review} label="심층 분석 후 저장" onStart={rerun => onDeepReview(paper, rerun)} />
        )}
      </div>
    </div>
  );
}
