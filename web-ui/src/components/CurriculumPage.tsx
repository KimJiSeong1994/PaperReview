import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useCurriculum } from '../hooks/useCurriculum';
import CourseCatalogue, { CourseActions } from './curriculum/CourseCatalogue';
import CourseOutline from './curriculum/CourseOutline';
import CurriculumDetailPanel from './curriculum/CurriculumDetailPanel';
import GenerateDialog from './curriculum/GenerateDialog';
import ModuleView from './curriculum/ModuleView';
import HomeSidebar from './home/HomeSidebar';
import { openPaperViewer, viewerHrefForPaper } from '../utils/blogPaperReference';
import { paramsWithSelection } from './curriculum/params';
import './CurriculumPage.css';

type Selection = Parameters<typeof paramsWithSelection>[1];

export default function CurriculumPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const closeCreating = useCallback(() => setCreating(false), []);
  const cur = useCurriculum();
  const {
    courseDetail, selectedCourseId, selectedModuleId, selectedPaperId,
    handleSelectCourse, handleCloseCourse, setSelectedModuleId, setSelectedPaperId,
  } = cur;

  const writeSelection = useCallback((selection: Selection) => {
    setSearchParams((prev) => paramsWithSelection(prev, selection), { replace: true });
  }, [setSearchParams]);

  // The address names the course: a sidebar link, a catalogue card and the back
  // button all just change it. `applied` is the address already acted on, so the
  // other direction, a copied or generated course opened by the hook, is told apart.
  const wantedCourse = searchParams.get('course');
  const applied = useRef<string | null>(null);
  useEffect(() => {
    if (applied.current !== wantedCourse) {
      applied.current = wantedCourse;
      if (wantedCourse) void handleSelectCourse(wantedCourse);
      else handleCloseCourse();
    } else if (selectedCourseId && selectedCourseId !== wantedCourse) {
      applied.current = selectedCourseId;
      setSearchParams((prev) => paramsWithSelection(prev, { course: selectedCourseId, module: null, paper: null }));
    }
  }, [wantedCourse, selectedCourseId, handleSelectCourse, handleCloseCourse, setSearchParams]);

  // Module and paper can only be applied once the course detail is here — and
  // handleSelectCourse auto-selects the first module when it lands, so the URL's
  // choice has to be applied after that, once.
  const seededDetail = useRef<string | null>(null);
  useEffect(() => {
    if (!courseDetail) { seededDetail.current = null; return; }
    if (seededDetail.current === courseDetail.id) return;
    seededDetail.current = courseDetail.id;
    if (courseDetail.id !== searchParams.get('course')) return;
    const module = searchParams.get('module');
    const paper = searchParams.get('paper');
    if (module) setSelectedModuleId(module);
    if (paper) setSelectedPaperId(paper);
  }, [courseDetail, searchParams, setSelectedModuleId, setSelectedPaperId]);

  const onSelectModule = (moduleId: string) => {
    setSelectedModuleId(moduleId);
    // The hook keeps the paper across a module change; a paper from another
    // module has no business staying open under this one.
    setSelectedPaperId(null);
    writeSelection({ course: selectedCourseId, module: moduleId, paper: null });
  };
  const onSelectPaper = (paperId: string | null) => {
    setSelectedPaperId(paperId);
    writeSelection({ course: selectedCourseId, module: selectedModuleId, paper: paperId });
  };
  const onDelete = async (courseId: string) => {
    if (await cur.handleDelete(courseId) && courseId === wantedCourse) navigate('/curriculum', { replace: true });
  };
  const actions = {
    forking: cur.forking, onFork: cur.handleFork, onShare: cur.handleShare,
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
          onGenerate={cur.handleGenerate} onClose={closeCreating} />}
      </main>
    </div>
  );
}
