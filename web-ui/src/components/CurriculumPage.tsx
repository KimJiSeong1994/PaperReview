import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useCurriculum } from '../hooks/useCurriculum';
import CourseCatalogue, { CourseActions } from './curriculum/CourseCatalogue';
import CourseOutline from './curriculum/CourseOutline';
import CurriculumDetailPanel from './curriculum/CurriculumDetailPanel';
import GenerateDialog, { type GenerateOptions } from './curriculum/GenerateDialog';
import ModuleView from './curriculum/ModuleView';
import HomeSidebar from './home/HomeSidebar';
import { openPaperViewer, viewerHrefForPaper } from '../utils/blogPaperReference';
import { PAPER_PANEL_ID, paperCardId, paramsWithSelection } from './curriculum/params';
import './CurriculumPage.css';

type Selection = Parameters<typeof paramsWithSelection>[1];

export default function CurriculumPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const closeCreating = useCallback(() => setCreating(false), []);
  // The address alone says which course, module and paper are open: a sidebar link,
  // a catalogue card, the back button and a selection here all just change it.
  const wantedCourse = searchParams.get('course');
  const selectedPaperId = searchParams.get('paper');
  const cur = useCurriculum(searchParams.get('module'), selectedPaperId);
  const { courseDetail, selectedModuleId, handleSelectCourse, handleCloseCourse } = cur;

  const writeSelection = useCallback((selection: Selection) => {
    setSearchParams((prev) => paramsWithSelection(prev, selection), { replace: true });
  }, [setSearchParams]);

  useEffect(() => {
    if (wantedCourse) void handleSelectCourse(wantedCourse);
    else handleCloseCourse();
  }, [wantedCourse, handleSelectCourse, handleCloseCourse]);

  // What is on screen now, for actions that end later; undefined once this page is left.
  const shown = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    shown.current = wantedCourse;
    return () => { shown.current = undefined; };
  }, [wantedCourse]);
  const openFrom = (from: string | null, courseId: string | null) => {
    if (courseId && shown.current === from) navigate(`/curriculum?course=${encodeURIComponent(courseId)}`);
  };

  // Opening a paper can cover its card, and closing it removes the button that was
  // pressed: the keyboard goes to the panel and back to the card.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (focusNext.current) document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  }, [selectedPaperId]);

  const onSelectModule = (moduleId: string) => {
    // A paper from another module has no business staying open under this one.
    writeSelection({ course: wantedCourse, module: moduleId, paper: null });
  };
  const onSelectPaper = (paperId: string | null) => {
    if (paperId === selectedPaperId) return;
    focusNext.current = paperId ? PAPER_PANEL_ID : paperCardId(selectedPaperId!);
    writeSelection({ course: wantedCourse, module: selectedModuleId, paper: paperId });
  };
  const onFork = async (courseId: string) => openFrom(wantedCourse, await cur.handleFork(courseId));
  const onGenerate = (topic: string, difficulty: string, modules: number, options: GenerateOptions) =>
    cur.handleGenerate(topic, difficulty, modules, options, courseId => openFrom(wantedCourse, courseId));
  const onDelete = async (courseId: string) => {
    if (await cur.handleDelete(courseId) && shown.current === courseId) navigate('/curriculum', { replace: true });
  };
  const actions = {
    forking: cur.forking, onFork, onShare: cur.handleShare,
    onRevokeShare: cur.handleRevokeShare, onDelete,
  };
  const course = courseDetail && courseDetail.id === wantedCourse ? courseDetail : null;
  const summary = [...cur.myCourses, ...cur.presetCourses].find(item => item.id === wantedCourse);

  return (
    <div className="home-shell">
      <HomeSidebar onNew={() => navigate('/')} onAsk={researchDraft => navigate('/', { state: { researchDraft } })}
        ownCourses={cur.myCourses} />
      <main id="main" className="ws-page curriculum-page" aria-label="커리큘럼">
        <div className="ws-page-top">
          {wantedCourse ? (
            <>
              <Link className="ws-page-back" to="/curriculum"><span aria-hidden="true">←</span> 전체 코스</Link>
              {summary && <div className="curriculum-actions"><CourseActions course={summary} {...actions} /></div>}
            </>
          ) : (
            <>
              <h1>커리큘럼</h1>
              <button type="button" className="curriculum-create" onClick={() => setCreating(true)}>+ 커리큘럼 만들기</button>
            </>
          )}
        </div>

        <div className="curriculum-notice" role="status">{cur.notice}</div>
        {cur.saveNotice && (
          <div className="curriculum-save" role={cur.saveNotice.status === 'failed' ? 'alert' : 'status'}>
            {cur.saveNotice.status === 'saving' && '리뷰 저장 중…'}
            {cur.saveNotice.status === 'saved' && cur.saveNotice.id && (
              <Link to={`/mypage?bookmark=${encodeURIComponent(cur.saveNotice.id)}`} state={{ fromLibrary: 'saved' }}>
                저장한 리뷰 열기 →
              </Link>
            )}
            {cur.saveNotice.status === 'failed' && (
              <>리뷰는 완료됐지만 저장하지 못했습니다. <button onClick={cur.saveReport}>저장 다시 시도</button></>
            )}
            {cur.saveNotice.status === 'startError' && '리뷰 요청을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.'}
            {cur.saveNotice.status !== 'saving' && <button onClick={cur.dismissReview}>닫기</button>}
          </div>
        )}

        {!wantedCourse ? (
          <CourseCatalogue presetCourses={cur.presetCourses} myCourses={cur.myCourses} loading={cur.loadingCourses}
            failed={cur.coursesError} onRetry={cur.loadCourses} {...actions} />
        ) : cur.courseError ? (
          <div className="curriculum-message" role="alert">
            코스를 열지 못했습니다. 삭제됐거나 연결이 불안정할 수 있습니다.{' '}
            <button type="button" onClick={() => handleSelectCourse(wantedCourse)}>다시 시도</button>
          </div>
        ) : !course ? (
          <p className="curriculum-message" role="status">코스 불러오는 중…</p>
        ) : (
          <div className="curriculum-course" data-paper={cur.selectedPaper ? 'open' : undefined}>
            <CourseOutline course={course} selectedModuleId={selectedModuleId} progress={cur.progressStats}
              getModuleProgress={cur.getModuleProgress} onSelectModule={onSelectModule} />
            <ModuleView
              module={cur.selectedModule}
              readPapers={cur.readPapers}
              selectedPaperId={selectedPaperId}
              onSelectPaper={onSelectPaper}
              onToggleRead={cur.handleToggleRead}
              getModuleProgress={cur.getModuleProgress}
              onDeepReviewModule={cur.handleDeepReviewModule}
              reviewStatus={cur.reviewStatus}
              reviewProgress={cur.reviewProgress}
              reviewingModuleId={cur.reviewingModuleId}
            />
            {cur.selectedPaper && (
              <CurriculumDetailPanel
                paper={cur.selectedPaper}
                onClose={() => onSelectPaper(null)}
                onSearchPaper={cur.handleSearchPaper}
                onViewPaper={(paper) => openPaperViewer(viewerHrefForPaper(paper, 'curriculum'))}
                onDeepReview={cur.handleDeepReviewPaper}
                reviewStatus={cur.reviewStatus}
                reviewProgress={cur.reviewProgress}
                reviewingPaperIds={cur.reviewingPaperIds}
                reviewingModuleId={cur.reviewingModuleId}
              />
            )}
          </div>
        )}
        {creating && <GenerateDialog generating={cur.generating} progress={cur.generateProgress}
          onGenerate={onGenerate} onClose={closeCreating} />}
      </main>
    </div>
  );
}
