import { useLayoutEffect, useRef } from 'react';
import type { CurriculumModule, CurriculumPaper } from './types';
import ReviewAction, { type ReviewState } from './ReviewAction';
import { CATEGORY_LABEL } from './labels';
import { paperCardId } from './params';

interface ModuleViewProps {
  module: CurriculumModule | null;
  readPapers: Set<string>;
  selectedPaperId: string | null;
  onSelectPaper: (id: string) => void;
  /** Opens the paper itself, not only its panel. */
  onReadPaper: (paper: CurriculumPaper) => void;
  onToggleRead: (id: string) => void;
  getModuleProgress: (moduleId: string) => { read: number; total: number };
  onDeepReviewModule?: (moduleId: string, rerun: boolean) => void;
  review?: ReviewState;
  nextModule?: { week: number; onSelect: () => void };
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
        <span aria-hidden="true">{isRead && <CheckIcon />}</span>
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
          <span className={`curriculum-category-badge ${paper.category}`}>
            {CATEGORY_LABEL[paper.category] ?? paper.category}
          </span>
          {' · '}
          {paper.authors.slice(0, 3).join(', ')}
          {paper.authors.length > 3 && ' et al.'}
          {' · '}
          {paper.year} · {paper.venue}
        </div>
        {paper.context && <div className="curriculum-paper-context">{paper.context}</div>}
      </div>
    </div>
  );
}

export default function ModuleView({
  module,
  readPapers,
  selectedPaperId,
  onSelectPaper,
  onReadPaper,
  onToggleRead,
  getModuleProgress,
  onDeepReviewModule,
  review,
  nextModule,
}: ModuleViewProps) {
  // Another week starts at its top. Not a `key`: the pressed button must keep the keyboard.
  const main = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (main.current) main.current.scrollTop = 0; }, [module?.id]);
  if (!module) {
    return (
      <div className="curriculum-main">
        <p className="curriculum-message">이 코스에는 아직 읽을 논문이 없습니다.</p>
      </div>
    );
  }

  const mp = getModuleProgress(module.id);
  const nextPaper = module.topics.flatMap(topic => topic.papers).find(paper => !readPapers.has(paper.id));
  return (
    <div className="curriculum-main" ref={main}>
      <div className="curriculum-module-header">
        <div className="curriculum-eyebrow">{module.week}주차</div>
        <h2 className="curriculum-module-header-title">{module.title}</h2>
        {module.description && <p className="curriculum-module-header-desc">{module.description}</p>}
        <div className="curriculum-module-header-progress">
          <progress max={mp.total || 1} value={mp.read} aria-hidden="true" />
          <span className="curriculum-progress-text">{mp.total}편 중 {mp.read}편 읽음</span>
        </div>
        <div className="curriculum-module-header-actions">
          {nextPaper ? (
            <button className="curriculum-detail-action-btn primary" onClick={() => onReadPaper(nextPaper)}>
              {mp.read ? '이어서 읽기' : '첫 논문 읽기'} <span aria-hidden="true">↗</span>
            </button>
          ) : nextModule ? (
            <button className="curriculum-detail-action-btn primary" onClick={nextModule.onSelect}>
              {nextModule.week}주차로 이동 <span aria-hidden="true">→</span>
            </button>
          ) : mp.total > 0 && <span className="curriculum-eyebrow">이번 주 논문을 모두 읽었습니다</span>}
          {onDeepReviewModule && review && mp.total > 0 && (
            <ReviewAction review={review} label={`논문 전체 분석 (${mp.total}편)`}
              confirmStart={`이 주차 논문 ${mp.total}편을 한 번에 분석합니다. 이용량이 차감될 수 있습니다. 시작할까요?`}
              onStart={rerun => onDeepReviewModule(module.id, rerun)} />
          )}
        </div>
      </div>

      {!mp.total && <p className="curriculum-message">이 주차에는 등록된 논문이 없습니다.</p>}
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
