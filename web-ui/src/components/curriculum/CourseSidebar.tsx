import { useState, useEffect, useRef } from 'react';
import { DIFFICULTY_LABEL } from './labels';
import type { CurriculumSummary } from './types';
import type { CurriculumGenerateProgress } from '../../api/client';

interface CourseSidebarProps {
  presetCourses: CurriculumSummary[];
  myCourses: CurriculumSummary[];
  loadingCourses: boolean;
  selectedCourseId: string | null;
  selectedModuleId: string | null;
  readPapers: Set<string>;
  progressStats: { read: number; total: number; percent: number };
  courseDetail: {
    modules: {
      id: string;
      week: number;
      title: string;
      topics: { papers: { id: string }[] }[];
    }[];
  } | null;
  generating: boolean;
  forking: boolean;
  generateProgress: CurriculumGenerateProgress | null;
  onSelectCourse: (id: string) => void;
  onSelectModule: (id: string) => void;
  onGenerated?: () => void;
  onGenerate: (topic: string, difficulty: string, numModules: number, options?: { learning_goals?: string; paper_preference?: string }) => Promise<unknown>;
  onFork: (courseId: string) => Promise<unknown>;
  onDelete: (courseId: string) => Promise<unknown>;
  onShare?: (courseId: string) => Promise<unknown>;
  onRevokeShare?: (courseId: string) => Promise<unknown>;
  shareMessage?: string | null;
  getModuleProgress: (moduleId: string) => { read: number; total: number };
}

/* ── Icons ── */

function ChevronIcon() {
  return (
    <svg className="cur-tree-chevron" viewBox="0 0 16 16" fill="currentColor" width="10" height="10">
      <path d="M6 4l4 4-4 4z" />
    </svg>
  );
}

function ForkIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="12" height="12">
      <circle cx="12" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <circle cx="18" cy="6" r="3" />
      <path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9" />
      <line x1="12" y1="12" x2="12" y2="15" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="11" height="11">
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2" />
    </svg>
  );
}

function ShareIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="11" height="11">
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
    </svg>
  );
}

function UnshareIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="11" height="11">
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
      <line x1="2" y1="2" x2="22" y2="22" stroke="#ef4444" strokeWidth="2.5" />
    </svg>
  );
}

/* ── Main Component ── */

export default function CourseSidebar({
  presetCourses,
  myCourses,
  loadingCourses,
  selectedCourseId,
  selectedModuleId,
  progressStats,
  courseDetail,
  generating,
  forking,
  generateProgress,
  onSelectCourse,
  onSelectModule,
  onGenerated,
  onGenerate,
  onFork,
  onDelete,
  onShare,
  onRevokeShare,
  shareMessage,
  getModuleProgress,
}: CourseSidebarProps) {
  const [featuredOpen, setFeaturedOpen] = useState(true);
  const [myOpen, setMyOpen] = useState(true);
  const [showGenerateModal, setShowGenerateModal] = useState(false);
  const [genTopic, setGenTopic] = useState('');
  const [genDifficulty, setGenDifficulty] = useState('intermediate');
  const [genModules, setGenModules] = useState(5);
  const [genGoals, setGenGoals] = useState('');
  const [genPaperPref, setGenPaperPref] = useState('balanced');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const wasGenerating = useRef(false);
  const [actionError, setActionError] = useState('');
  const [dismissedError, setDismissedError] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!showGenerateModal || !dialog.current) return;
    if (dialog.current.showModal) dialog.current.showModal();
    else dialog.current.setAttribute('open', '');
  }, [showGenerateModal]);

  const closeForm = () => {
    if (generating) return;
    setShowGenerateModal(false);
    setDismissedError(true);
  };

  // Auto-close modal on successful generation completion
  useEffect(() => {
    if (generating) {
      wasGenerating.current = true;
    } else if (wasGenerating.current && !generateProgress) {
      wasGenerating.current = false;
      setShowGenerateModal(false);
      setGenTopic('');
      setGenGoals('');
      setShowAdvanced(false);
      onGenerated?.();
    } else if (wasGenerating.current && generateProgress?.step === -1) {
      wasGenerating.current = false;
    }
  }, [generating, generateProgress, onGenerated]);

  const handleSubmitGenerate = () => {
    if (!genTopic.trim() || !Number.isInteger(genModules) || genModules < 2 || genModules > 10) return;
    setDismissedError(false);
    const options: { learning_goals?: string; paper_preference?: string } = {};
    if (genGoals.trim()) options.learning_goals = genGoals.trim();
    if (genPaperPref !== 'balanced') options.paper_preference = genPaperPref;
    onGenerate(genTopic.trim(), genDifficulty, genModules, options);
  };

  /* ── Course tree item ── */
  const renderCourseItem = (course: CurriculumSummary, showFork: boolean) => {
    const isSelected = selectedCourseId === course.id;
    return (
      <div key={course.id}>
        <div
          className={`cur-tree-file ${isSelected ? 'active' : ''}`}
          onClick={() => onSelectCourse(course.id)}
        >
          {/* The text block is the keyboard target; the action buttons beside it stay siblings. */}
          <div
            className="cur-tree-file-info"
            role="button"
            tabIndex={0}
            aria-label={`${course.name} 코스 열기`}
            aria-current={isSelected ? 'true' : undefined}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectCourse(course.id); } }}
          >
            <div className="cur-tree-file-name">{course.name}</div>
            <div className="cur-tree-file-meta">
              <span className={`curriculum-badge ${course.difficulty}`}>
                {DIFFICULTY_LABEL[course.difficulty] ?? course.difficulty}
              </span>
              <span>모듈 {course.total_modules}개</span>
              <span>논문 {course.total_papers}편</span>
            </div>
          </div>
          <div className="cur-tree-file-actions">
            {showFork && (
              <button
                className="cur-tree-action-btn cur-fork-btn"
                title="내 커리큘럼으로 복사" aria-label={course.name + ' 내 커리큘럼으로 복사'}
                onClick={(e) => { e.stopPropagation(); setActionError(''); void onFork(course.id).catch(() => setActionError('강의를 복사하지 못했습니다. 다시 시도해 주세요.')); }}
                disabled={forking}
              >
                <ForkIcon />
              </button>
            )}
            {!course.is_preset && onShare && onRevokeShare && (
              course.has_share ? (
                <button
                  className="cur-tree-action-btn cur-share-btn active"
                  title="공유 링크 해제" aria-label="공유 링크 해제"
                  onClick={(e) => { e.stopPropagation(); onRevokeShare(course.id); }}
                >
                  <UnshareIcon />
                </button>
              ) : (
                <button
                  className="cur-tree-action-btn cur-share-btn"
                  title="공유 링크 만들기" aria-label="공유 링크 만들기"
                  onClick={(e) => { e.stopPropagation(); onShare(course.id); }}
                >
                  <ShareIcon />
                </button>
              )
            )}
            {!course.is_preset && (
              <button
                className="cur-tree-action-btn cur-delete-btn"
                title="커리큘럼 삭제" aria-label="커리큘럼 삭제"
                onClick={(e) => {
                  e.stopPropagation();
                  if (confirm(course.name + ' 커리큘럼을 삭제할까요?')) {
                    setActionError('');
                    void onDelete(course.id).catch(() => setActionError('강의를 삭제하지 못했습니다. 다시 시도해 주세요.'));
                  }
                }}
              >
                <TrashIcon />
              </button>
            )}
          </div>
        </div>

        {/* Module sub-tree when course is selected */}
        {isSelected && courseDetail && courseDetail.modules.length > 0 && (
          <div className="cur-tree-children cur-module-tree">
            {courseDetail.modules.map((mod) => {
              const mp = getModuleProgress(mod.id);
              return (
                <div
                  key={mod.id}
                  className={`cur-tree-file cur-module-item ${selectedModuleId === mod.id ? 'active' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${mod.week}주차 ${mod.title} 모듈 열기`}
                  aria-current={selectedModuleId === mod.id ? 'true' : undefined}
                  onClick={() => onSelectModule(mod.id)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectModule(mod.id); } }}
                >
                  <div className="cur-tree-file-info">
                    <div className="cur-tree-file-name">
                      <span className="cur-module-week">{mod.week}주차</span>
                      {mod.title}
                    </div>
                  </div>
                  <span className="cur-module-progress-badge">
                    {mp.read}/{mp.total}
                  </span>
                </div>
              );
            })}
            {/* Progress bar */}
            {progressStats.total > 0 && (
              <div className="cur-tree-progress-row">
                <div className="curriculum-progress-bar">
                  <div
                    className="curriculum-progress-fill"
                    style={{ width: `${progressStats.percent}%` }}
                  />
                </div>
                <span className="cur-tree-progress-text">
                  {progressStats.read}/{progressStats.total} ({progressStats.percent}%)
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  // Compute overall generate progress percent
  const overallPercent = generateProgress
    ? Math.min(100, Math.max(0, Math.round(((generateProgress.step - 1) / 4) * 100 + (generateProgress.progress / 4))))
    : 0;

  return (
    <div className="curriculum-sidebar">
      {/* ── Featured Courses folder ── */}
      <div className={`cur-tree-folder ${featuredOpen ? 'open' : ''}`}>
        <button type="button" aria-expanded={featuredOpen} className={`cur-tree-folder-row ${featuredOpen ? 'open' : ''}`} onClick={() => setFeaturedOpen(!featuredOpen)}>
          <ChevronIcon />
          <span className="cur-tree-folder-name">추천 코스</span>
          <span className="cur-tree-folder-badge">{presetCourses.length}</span>
        </button>
        {featuredOpen && (
          <div className="cur-tree-children">
            {loadingCourses ? (
              <div className="curriculum-loading">불러오는 중...</div>
            ) : presetCourses.length === 0 ? (
              <div className="cur-tree-empty">추천 코스가 없습니다</div>
            ) : (
              presetCourses.map((course) => renderCourseItem(course, true))
            )}
          </div>
        )}
      </div>

      {/* ── My Curricula folder ── */}
      <div className={`cur-tree-folder ${myOpen ? 'open' : ''}`}>
        <button type="button" aria-expanded={myOpen} className={`cur-tree-folder-row ${myOpen ? 'open' : ''}`} onClick={() => setMyOpen(!myOpen)}>
          <ChevronIcon />
          <span className="cur-tree-folder-name">내 커리큘럼</span>
          <span className="cur-tree-folder-badge">{myCourses.length}</span>
        </button>
        {myOpen && (
          <div className="cur-tree-children">
            {loadingCourses ? null : myCourses.length === 0 ? (
              <div className="cur-tree-empty">
                추천 코스를 복사하거나 직접 만들어 보세요.
              </div>
            ) : (
              myCourses.map((course) => renderCourseItem(course, false))
            )}
          </div>
        )}
      </div>

      {/* ── Generate button ── */}
      <div className="curriculum-generate-section">
        <button
          className="curriculum-generate-btn"
          onClick={() => setShowGenerateModal(true)}
          disabled={generating}
        >
          {generating ? '생성 중...' : '+ 커리큘럼 만들기'}
        </button>
      </div>

      {/* ── Share message toast ── */}
      {shareMessage && (
        <div className="cur-share-toast" role="status">{shareMessage}</div>
      )}

      {actionError && <p role="alert">{actionError}</p>}
      {/* ── Generate modal ── */}
      {showGenerateModal && (
        <dialog ref={dialog} className="curriculum-generate-modal" aria-labelledby="curriculum-create-title"
          onCancel={event => { event.preventDefault(); closeForm(); }}>
            <h3 id="curriculum-create-title">커리큘럼 만들기</h3>

            {(generating || (!dismissedError && generateProgress && generateProgress.step === -1)) && generateProgress ? (
              <div className="curriculum-generate-progress-section">
                {generateProgress.step === -1 ? (
                  <>
                    <div className="curriculum-generate-error-msg">
                      {generateProgress.message}
                    </div>
                    <div className="curriculum-generate-modal-actions" style={{ marginTop: 12 }}>
                      <button className="curriculum-generate-cancel-btn" onClick={closeForm}>
                        닫기
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="curriculum-generate-step-label">
                      {generateProgress.step}/4단계: {
                        generateProgress.step_name === 'structure' ? '구조 설계' :
                        generateProgress.step_name === 'search' ? '논문 검색' :
                        generateProgress.step_name === 'assembly' ? '커리큘럼 구성' :
                        generateProgress.step_name === 'review' ? '품질 검토와 다듬기' :
                        '준비 중'
                      }
                    </div>
                    <div className="curriculum-progress-bar" style={{ marginTop: 8 }}>
                      <div
                        className="curriculum-progress-fill"
                        style={{ width: `${overallPercent}%`, transition: 'width 0.5s ease' }}
                      />
                    </div>
                    <div className="curriculum-generate-progress-msg">
                      {generateProgress.message}
                    </div>
                    {generateProgress.detail?.modules && (
                      <div className="curriculum-generate-progress-detail">
                        {generateProgress.detail.modules.map((m: string, i: number) => (
                          <div key={i} className="curriculum-generate-progress-module">{m}</div>
                        ))}
                      </div>
                    )}
                    {generateProgress.detail?.reference_courses && (
                      <div className="curriculum-generate-progress-refs">
                        <div className="curriculum-generate-progress-refs-label">참고한 강의:</div>
                        {generateProgress.detail.reference_courses.map((c, i) => (
                          <div key={i} className="curriculum-generate-progress-ref">
                            {c.university} {c.course_code}: {c.course_name}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : (
              <>
                <label htmlFor="create-topic">주제</label>
                <input id="create-topic"
                  type="text"
                  placeholder="예: 강화학습, 그래프 신경망"
                  value={genTopic}
                  onChange={(e) => setGenTopic(e.target.value)}
                  autoFocus
                />
                <label htmlFor="create-difficulty">난이도</label>
                <select id="create-difficulty" value={genDifficulty} onChange={(e) => setGenDifficulty(e.target.value)}>
                  <option value="beginner">입문</option>
                  <option value="intermediate">중급</option>
                  <option value="advanced">고급</option>
                </select>
                <label htmlFor="create-modules">모듈 수 (2~10개)</label>
                <input id="create-modules"
                  type="number"
                  min={2}
                  max={10}
                  value={genModules}
                  onChange={(e) => setGenModules(Number(e.target.value))}
                />

                <button type="button" aria-expanded={showAdvanced}
                  className="curriculum-generate-advanced-toggle"
                  onClick={() => setShowAdvanced(!showAdvanced)}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="12" height="12"
                    style={{ transform: showAdvanced ? 'rotate(90deg)' : 'rotate(0)', transition: 'transform 0.2s' }}>
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                  고급 옵션
                </button>
                {showAdvanced && (
                  <div className="curriculum-generate-advanced-body">
                    <label htmlFor="create-goals">학습 목표 (선택)</label>
                    <textarea id="create-goals"
                      placeholder="예: GNN 구조를 이해하고 PyTorch로 구현하기"
                      value={genGoals}
                      onChange={(e) => setGenGoals(e.target.value)}
                      rows={2}
                    />
                    <label htmlFor="create-preference">논문 선호</label>
                    <select id="create-preference" value={genPaperPref} onChange={(e) => setGenPaperPref(e.target.value)}>
                      <option value="balanced">균형 (기본)</option>
                      <option value="survey_heavy">서베이·튜토리얼 위주</option>
                      <option value="cutting_edge">최신 연구 (2022년 이후)</option>
                    </select>
                  </div>
                )}

                <div className="curriculum-generate-modal-actions">
                  <button className="curriculum-generate-cancel-btn" onClick={closeForm}>
                    취소
                  </button>
                  <button
                    className="curriculum-generate-submit-btn"
                    onClick={handleSubmitGenerate}
                    disabled={!genTopic.trim() || generating || !Number.isInteger(genModules) || genModules < 2 || genModules > 10}
                  >
                    만들기
                  </button>
                </div>
              </>
            )}
        </dialog>
      )}
    </div>
  );
}
