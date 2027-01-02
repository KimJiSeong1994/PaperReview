import { useLayoutEffect, useRef } from 'react';
import type { CurriculumModule, CurriculumPaper } from './types';
import ReviewAction, { type ReviewState } from './ReviewAction';
import { CheckIcon } from './CourseCatalogue';
import { CATEGORY_LABEL } from './labels';
import { paperCardId } from './params';

interface ModuleViewProps {
  module: CurriculumModule | null;
  readPapers: Set<string>;
  /** Marked in another course; here the reader still decides. */
  readElsewhere?: Set<string>;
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

function PaperCard({
  paper,
  order,
  isNext,
  isRead,
  isReadElsewhere,
  isSelected,
  onSelect,
  onToggleRead,
}: {
  paper: CurriculumPaper;
  /** Its place in the module, from 1. */
  order: number;
  isNext: boolean;
  isRead: boolean;
  isReadElsewhere?: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onToggleRead: () => void;
}) {
  const metaId = `${paperCardId(paper.id)}-meta`;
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
        <span aria-hidden="true">{isRead ? <CheckIcon /> : order}</span>
      </button>
      <div
        className="curriculum-paper-info"
        id={paperCardId(paper.id)}
        role="button"
        tabIndex={0}
        aria-label={`${paper.title} 열기`}
        aria-describedby={metaId}
        aria-current={isSelected ? 'true' : undefined}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } }}
      >
        <div className="curriculum-paper-title">{paper.title}</div>
        <div className="curriculum-paper-meta" id={metaId}>
          <span className={`curriculum-pill ${paper.category}`}>{CATEGORY_LABEL[paper.category] ?? paper.category}</span>{' '}
          {isNext && <><span className="curriculum-pill is-next">다음 읽을 논문</span>{' '}</>}
          {isReadElsewhere && !isRead && <><span className="curriculum-pill">다른 코스에서 읽음</span>{' '}</>}
          <span>{paper.authors.slice(0, 3).join(', ')}{paper.authors.length > 3 && ' et al.'}{`\u00a0· ${paper.year}\u00a0· ${paper.venue}`}</span>
        </div>
        {paper.context && <div className="curriculum-paper-context">{paper.context}</div>}
      </div>
      <span className="curriculum-paper-chevron" aria-hidden="true">›</span>
    </div>
  );
}

export default function ModuleView({
  module,
  readPapers,
  readElsewhere,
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
  const papers = module.topics.flatMap(topic => topic.papers);
  const nextPaper = papers.find(paper => !readPapers.has(paper.id));
  // One paper can stand under two topics; it is still one paper.
  const categories = new Map(papers.map(paper => [paper.id, paper.category]));
  const order = [...categories.keys()];
  const stats = Object.entries(CATEGORY_LABEL)
    .map(([category, label]) => ({ label, count: [...categories.values()].filter(value => value === category).length }))
    .filter(({ count }) => count > 0).map(({ label, count }) => `${label} ${count}편`).join(' · ');
  return (
    <div className="curriculum-main" ref={main}>
      <div className="curriculum-module-header">
        <div className="curriculum-eyebrow">{module.week}주차</div>
        <h2 className="curriculum-module-header-title">{module.title}</h2>
        {module.description && <p className="curriculum-module-header-desc">{module.description}</p>}
        {stats && <p className="curriculum-module-header-stats">{stats}</p>}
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
            <h3 className="curriculum-topic-title">{topic.title} <span>· {topic.papers.length}편</span></h3>
            {topic.papers.map((paper) => (
              <PaperCard
                key={paper.id}
                paper={paper}
                order={order.indexOf(paper.id) + 1}
                isNext={paper === nextPaper}
                isRead={readPapers.has(paper.id)}
                isReadElsewhere={readElsewhere?.has(paper.id)}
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
