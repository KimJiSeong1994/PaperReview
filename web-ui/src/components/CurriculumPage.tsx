import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams, type NavigateOptions } from 'react-router-dom';
import { useCurriculum } from '../hooks/useCurriculum';
import CourseCatalogue, { CourseActions, CourseMenu, SkeletonRows } from './curriculum/CourseCatalogue';
import CourseOutline from './curriculum/CourseOutline';
import CurriculumDetailPanel from './curriculum/CurriculumDetailPanel';
import GenerateDialog, { type GenerateDraft, type GenerateOptions } from './curriculum/GenerateDialog';
import ModuleView from './curriculum/ModuleView';
import RenameDialog from './curriculum/RenameDialog';
import HomeSidebar from './home/HomeSidebar';
import { openPaperViewer, viewerHrefForPaper } from '../utils/blogPaperReference';
import { PAPER_PANEL_ID, paperCardId, paramsWithSelection } from './curriculum/params';
import type { CurriculumPaper, CurriculumSummary } from './curriculum/types';
import { lastSelection, rememberSelection, type Selection } from './curriculum/memory';
import './CurriculumPage.css';

export default function CurriculumPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [creating, setCreating] = useState<GenerateDraft | null>(null);
  const [lastRun, setLastRun] = useState<GenerateDraft>({ topic: '' });
  const [renaming, setRenaming] = useState<CurriculumSummary | null>(null);
  // The address alone says which course, module and paper are open: a sidebar link,
  // a catalogue card, the back button and a selection here all just change it.
  const wantedCourse = searchParams.get('course');
  const wantedModule = searchParams.get('module');
  const wantedPaper = searchParams.get('paper');
  // An address with only a course goes on where this reader left it.
  const resumed = wantedCourse && !wantedModule && !wantedPaper ? lastSelection(wantedCourse) : null;
  const cur = useCurriculum(resumed ? resumed.module : wantedModule, resumed ? resumed.paper : wantedPaper);
  const selectedPaperId = cur.selectedPaper?.id ?? null;
  const { courseDetail, selectedModuleId, handleSelectCourse, handleCloseCourse, generating, dismissGenerate } = cur;

  const closeCreating = useCallback(() => {
    setCreating(null);
    if (!generating) dismissGenerate();
  }, [generating, dismissGenerate]);
  const dialogOpen = useRef(false);
  useEffect(() => { dialogOpen.current = Boolean(creating); }, [creating]);
  // A row, a notice or a build can go away with the keyboard on it: the keyboard then goes to the page.
  // React reports no blur for a removed element, so this stays true exactly in that case.
  const heldFocus = useRef(false);
  useEffect(() => {
    if (heldFocus.current && document.activeElement === document.body) document.getElementById('main')?.focus();
  }, [creating, generating, cur.generateProgress, cur.readyCourse, cur.myCourses]);

  const writeSelection = useCallback((selection: Selection, options: NavigateOptions = { replace: true }) => {
    setSearchParams((prev) => paramsWithSelection(prev, selection), options);
  }, [setSearchParams]);

  useEffect(() => {
    if (wantedCourse) void handleSelectCourse(wantedCourse);
    else handleCloseCourse();
  }, [wantedCourse, handleSelectCourse, handleCloseCourse]);

  const course = courseDetail && courseDetail.id === wantedCourse ? courseDetail : null;
  // The address always says exactly what is open, so a reload or a copied link lands here.
  // Before paint: a click right after the course appears must not be overwritten.
  useLayoutEffect(() => {
    if (!course) return;
    const selection = { course: course.id, module: selectedModuleId, paper: selectedPaperId };
    rememberSelection(selection);
    if (selectedModuleId !== wantedModule || selectedPaperId !== wantedPaper) writeSelection(selection);
  }, [course, selectedModuleId, selectedPaperId, wantedModule, wantedPaper, writeSelection]);

  // What is on screen now, for actions that end later; undefined once this page is left.
  const shown = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    shown.current = wantedCourse;
    return () => { shown.current = undefined; };
  }, [wantedCourse]);
  const openFrom = (from: string | null, courseId: string | null) => {
    if (!courseId || shown.current !== from) return false;
    navigate(`/curriculum?course=${encodeURIComponent(courseId)}`);
    return true;
  };

  // Opening a paper can cover its card, and closing it removes the button that was
  // pressed: the keyboard goes to the panel and back to the card, also when the
  // browser's back button closed it.
  const focusNext = useRef<string | null>(null);
  const lastPaper = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const closed = !selectedPaperId && lastPaper.current ? paperCardId(lastPaper.current) : null;
    // Forward reopens a paper with the keyboard still on its card, which may now be hidden.
    const reopened = selectedPaperId && document.activeElement?.id === paperCardId(selectedPaperId) ? PAPER_PANEL_ID : null;
    const target = focusNext.current ?? closed ?? reopened;
    // On a phone the whole course scrolls as one: the next paper starts at its top.
    if (scroller.current) scroller.current.scrollTop = 0;
    if (target) document.getElementById(target)?.focus();
    focusNext.current = null;
    lastPaper.current = selectedPaperId;
  }, [selectedPaperId]);

  const onSelectModule = (moduleId: string) => {
    if (moduleId === selectedModuleId) { onSelectPaper(null); return; }
    // A paper from another module has no business staying open under this one.
    writeSelection({ course: wantedCourse, module: moduleId, paper: null }, {});
  };
  const onSelectPaper = (paperId: string | null) => {
    if (paperId === selectedPaperId) return;
    focusNext.current = paperId ? PAPER_PANEL_ID : paperCardId(selectedPaperId!);
    // Back closes a paper opened from the list, so closing it is that same step back.
    if (!paperId && (location.state as { paperFromList?: boolean } | null)?.paperFromList) { navigate(-1); return; }
    writeSelection({ course: wantedCourse, module: selectedModuleId, paper: paperId },
      selectedPaperId ? { replace: true, state: location.state } : { state: { paperFromList: true } });
  };
  const onViewPaper = (paper: CurriculumPaper) => openPaperViewer(viewerHrefForPaper(paper, 'curriculum'));
  const onFork = async (courseId: string) => { openFrom(wantedCourse, await cur.handleFork(courseId)); };
  const onGenerate = (topic: string, difficulty: string, modules: number, options: GenerateOptions) => {
    setLastRun({ topic, difficulty, modules, ...options });
    // A reader who closed the dialog is doing something else: the notice offers the course instead.
    return cur.handleGenerate(topic, difficulty, modules, options, courseId => dialogOpen.current && openFrom(wantedCourse, courseId));
  };
  const onDelete = async (courseId: string) => {
    if (await cur.handleDelete(courseId) && shown.current === courseId) navigate('/curriculum', { replace: true });
  };
  const onStopBuild = () => {
    cur.cancelGenerate();
    dismissGenerate();
  };
  const actions = {
    forking: cur.forking, onFork, onShare: cur.handleShare,
    onRevokeShare: cur.handleRevokeShare, onDelete, onRename: setRenaming,
  };
  const summary = [...cur.myCourses, ...cur.presetCourses].find(item => item.id === wantedCourse);
  const last = wantedCourse ? null : lastSelection(null);
  const lastCourse = [...cur.myCourses, ...cur.presetCourses].find(item => item.id === last?.course);
  const moduleIndex = course?.modules.findIndex(item => item.id === selectedModuleId) ?? -1;
  const nextModule = moduleIndex >= 0 ? course?.modules[moduleIndex + 1] : undefined;
  // One paper can stand under two topics; it is still one step.
  const paperIds = [...new Set(cur.selectedModule?.topics.flatMap(topic => topic.papers.map(paper => paper.id)))];
  const paperIndex = selectedPaperId ? paperIds.indexOf(selectedPaperId) : -1;
  const previousPaper = paperIds[paperIndex - 1];
  const nextPaper = paperIds[paperIndex + 1];

  return (
    <div className="home-shell">
      <HomeSidebar onNew={() => navigate('/')} onAsk={researchDraft => navigate('/', { state: { researchDraft } })} />
      <main id="main" tabIndex={-1} className="ws-page curriculum-page" aria-label="커리큘럼"
        onFocus={() => { heldFocus.current = true; }} onBlur={() => { heldFocus.current = document.activeElement !== document.body; }}>
        <div className="ws-page-top">
          {wantedCourse ? (
            <>
              <Link className="ws-page-back" to="/curriculum"><span aria-hidden="true">←</span> 전체 코스</Link>
              {summary && <div className="curriculum-actions"><CourseActions course={summary} {...actions} /></div>}
              {summary && !summary.is_preset && <CourseMenu course={summary} actions={actions} />}
            </>
          ) : (
            <h1>커리큘럼</h1>
          )}
        </div>

        <div className="curriculum-notice" role="status">
          {cur.notice && <p>{cur.notice}</p>}
          {cur.readyCourse && (
            <div>
              <span>커리큘럼을 만들었습니다.</span>
              <Link to={`/curriculum?course=${encodeURIComponent(cur.readyCourse)}`}>새 커리큘럼 열기</Link>
              <button type="button" aria-label="알림 닫기" onClick={cur.dismissReady}>×</button>
            </div>
          )}
        </div>
        {cur.reviewIndex === 'failed' && (
          <div className="curriculum-save" role="alert">
            저장한 리뷰를 확인할 수 없습니다. 중복 분석을 막기 위해 먼저 저장 기록을 확인해 주세요.
            <button type="button" onClick={cur.retryReviewIndex}>저장 기록 다시 확인</button>
          </div>
        )}
        {cur.saveNotice && (
          <div className="curriculum-save" role={['failed', 'reportError', 'startError'].includes(cur.saveNotice.status) ? 'alert' : 'status'}>
            {cur.saveNotice.status === 'reportError' && (
              <>분석은 끝났지만 리포트를 불러오지 못했습니다.
                <button type="button" onClick={cur.retryCompletedReport}>리포트 다시 불러오기</button>
              </>
            )}
            {cur.saveNotice.status === 'reading' && '완료된 리포트를 불러오는 중…'}
            {cur.saveNotice.status === 'saving' && '리뷰 저장 중…'}
            {cur.saveNotice.status === 'saved' && cur.saveNotice.id && (
              <Link to={`/mypage?bookmark=${encodeURIComponent(cur.saveNotice.id)}`} state={{ fromLibrary: 'saved' }}>
                저장한 리뷰 열기 →
              </Link>
            )}
            {cur.saveNotice.status === 'failed' && (
              <>리뷰는 완료됐지만 저장하지 못했습니다. <button onClick={cur.saveReport}>저장 다시 시도</button></>
            )}
            {cur.saveNotice.status === 'startError' && '분석을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.'}
            {['saved', 'startError', 'reportError'].includes(cur.saveNotice.status) && <button onClick={cur.dismissReview}>닫기</button>}
          </div>
        )}

        {!wantedCourse ? (
          <CourseCatalogue presetCourses={cur.presetCourses} myCourses={cur.myCourses} loading={cur.loadingCourses}
            failed={cur.coursesError} onRetry={cur.retryCourses} lastCourse={lastCourse}
            actions={actions} onCreate={topic => setCreating(topic ? { topic } : cur.generateProgress ? lastRun : { topic: '' })}
            build={cur.generateProgress && (generating || cur.generateProgress.step_name === 'error')
              ? { topic: lastRun.topic, progress: cur.generateProgress, failed: !generating, onStop: onStopBuild, onDismiss: dismissGenerate } : undefined} />
        ) : cur.courseError ? (
          <div className="curriculum-message" role="alert">
            코스를 열지 못했습니다. 삭제됐거나 연결이 불안정할 수 있습니다.{' '}
            <button type="button" onClick={() => handleSelectCourse(wantedCourse)}>다시 시도</button>
          </div>
        ) : !course ? (
          <div className="curriculum-course">
            <p className="curriculum-sr-only" role="status">코스 불러오는 중…</p>
            <div className="curriculum-outline"><SkeletonRows count={6} /></div>
            <div className="curriculum-main"><SkeletonRows count={4} /></div>
          </div>
        ) : (
          <div className="curriculum-course" ref={scroller} data-paper={cur.selectedPaper ? 'open' : undefined}>
            <CourseOutline course={course} summary={summary} selectedModuleId={selectedModuleId} progress={cur.progressStats}
              getModuleProgress={cur.getModuleProgress} onSelectModule={onSelectModule} />
            <ModuleView
              module={cur.selectedModule}
              readPapers={cur.readPapers}
              readElsewhere={cur.readElsewhere}
              selectedPaperId={selectedPaperId}
              onSelectPaper={onSelectPaper}
              onReadPaper={(paper) => { onViewPaper(paper); onSelectPaper(paper.id); }}
              onToggleRead={cur.handleToggleRead}
              getModuleProgress={cur.getModuleProgress}
              onDeepReviewModule={cur.handleDeepReviewModule}
              review={cur.selectedModule ? cur.reviewFor(null) : undefined}
              nextModule={nextModule ? { week: nextModule.week, onSelect: () => onSelectModule(nextModule.id) } : undefined}
            />
            {cur.selectedPaper && (
              <CurriculumDetailPanel /* keyed: another paper starts at its top */
                key={cur.selectedPaper.id}
                paper={cur.selectedPaper}
                onClose={() => onSelectPaper(null)}
                onSearchPaper={cur.handleSearchPaper}
                onViewPaper={onViewPaper}
                onDeepReview={cur.handleDeepReviewPaper}
                read={cur.readPapers.has(cur.selectedPaper.id)}
                onToggleRead={cur.handleToggleRead}
                review={cur.reviewFor(cur.selectedPaper.id)}
                week={cur.selectedModule?.week ?? 1}
                position={paperIndex + 1}
                total={paperIds.length}
                onPrevious={previousPaper ? () => onSelectPaper(previousPaper) : undefined}
                onNext={nextPaper ? () => onSelectPaper(nextPaper) : undefined}
                nextModule={nextModule ? {
                  week: nextModule.week,
                  onSelect: () => { focusNext.current = 'main'; onSelectModule(nextModule.id); }, // the pressed button goes away
                } : undefined}
              />
            )}
          </div>
        )}
        {creating && <GenerateDialog initial={creating} generating={cur.generating} progress={cur.generateProgress}
          onGenerate={onGenerate} onCancel={cur.cancelGenerate} onClose={closeCreating} />}
        {renaming && <RenameDialog name={renaming.name} description={renaming.description}
          onSave={values => cur.handleRename(renaming.id, values)} onClose={() => setRenaming(null)} />}
      </main>
    </div>
  );
}
