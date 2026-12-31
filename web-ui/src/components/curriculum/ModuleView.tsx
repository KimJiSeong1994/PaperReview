import type { CurriculumModule, CurriculumPaper } from './types';
import { CATEGORY_LABEL } from './labels';
import { paperCardId } from './params';

interface ModuleViewProps {
  module: CurriculumModule | null;
  readPapers: Set<string>;
  selectedPaperId: string | null;
  onSelectPaper: (id: string) => void;
  onToggleRead: (id: string) => void;
  getModuleProgress: (moduleId: string) => { read: number; total: number };
  onDeepReviewModule?: (moduleId: string) => void;
  reviewStatus?: 'idle' | 'processing' | 'completed' | 'failed';
  reviewProgress?: string;
  reviewingModuleId?: string | null;
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function PaperCard({
  paper,
  isRead,
  isSelected,
  onSelect,
  onToggleRead,
}: {
  paper: CurriculumPaper;
  isRead: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onToggleRead: () => void;
}) {
  return (
    <div
      className={`curriculum-paper-card ${isSelected ? 'selected' : ''} ${isRead ? 'read' : ''}`}
      onClick={onSelect}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={isRead}
        aria-label={`${paper.title} 읽음 표시`}
        className={`curriculum-paper-checkbox ${isRead ? 'checked' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          onToggleRead();
        }}
      >
        {isRead && <CheckIcon />}
      </button>
      <div
        className="curriculum-paper-info"
        id={paperCardId(paper.id)}
        role="button"
        tabIndex={0}
        aria-label={`${paper.title} 열기`}
        aria-current={isSelected ? 'true' : undefined}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } }}
      >
        <div className="curriculum-paper-title">{paper.title}</div>
        <div className="curriculum-paper-meta">
          {paper.authors.slice(0, 3).join(', ')}
          {paper.authors.length > 3 && ' et al.'}
          {' · '}
          {paper.year} · {paper.venue}
        </div>
        <div className="curriculum-paper-context">{paper.context}</div>
      </div>
      <span className={`curriculum-category-badge ${paper.category}`}>
        {CATEGORY_LABEL[paper.category] ?? paper.category}
      </span>
    </div>
  );
}

export default function ModuleView({
  module,
  readPapers,
  selectedPaperId,
  onSelectPaper,
  onToggleRead,
  getModuleProgress,
  onDeepReviewModule,
  reviewStatus = 'idle',
  reviewProgress = '',
  reviewingModuleId = null,
}: ModuleViewProps) {
  if (!module) {
    return (
      <div className="curriculum-main">
        <p className="curriculum-message">이 코스에는 아직 읽을 논문이 없습니다.</p>
      </div>
    );
  }

  const mp = getModuleProgress(module.id);

  return (
    <div className="curriculum-main">
      <div className="curriculum-module-header">
        <h2 className="curriculum-module-header-title">
          {module.week}주차: {module.title}
        </h2>
        <div className="curriculum-module-header-desc">{module.description}</div>
        {onDeepReviewModule && (
          <div className="curriculum-module-header-actions">
            <button
              className={`curriculum-detail-action-btn deep-review module-review ${
                reviewingModuleId === module.id && reviewStatus === 'completed' ? 'success' : ''
              }`}
              onClick={() => onDeepReviewModule(module.id)}
              disabled={reviewStatus === 'processing'}
            >
              {reviewingModuleId === module.id && reviewStatus === 'processing'
                ? '분석 중...'
                : reviewingModuleId === module.id && reviewStatus === 'completed'
                  ? '분석 완료'
                  : reviewingModuleId === module.id && reviewStatus === 'failed'
                    ? '실패'
                    : `논문 전체 분석 (${mp.total}편)`}
            </button>
            {reviewingModuleId === module.id && reviewStatus === 'processing' && reviewProgress && (
              <span role="status">{reviewProgress}</span>
            )}
          </div>
        )}
      </div>

      <div className="curriculum-papers-scroll">
        {module.topics.map((topic) => (
          <div key={topic.id} className="curriculum-topic-section">
            <h3 className="curriculum-topic-title">{topic.title}</h3>
            {topic.papers.map((paper) => (
              <PaperCard
                key={paper.id}
                paper={paper}
                isRead={readPapers.has(paper.id)}
                isSelected={selectedPaperId === paper.id}
                onSelect={() => onSelectPaper(paper.id)}
                onToggleRead={() => onToggleRead(paper.id)}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
