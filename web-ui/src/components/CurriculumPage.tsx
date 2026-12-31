import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useCurriculum } from '../hooks/useCurriculum';
import CourseSidebar from './curriculum/CourseSidebar';
import ModuleView from './curriculum/ModuleView';
import CurriculumDetailPanel from './curriculum/CurriculumDetailPanel';
import { openPaperViewer, viewerHrefForPaper } from '../utils/blogPaperReference';
import { paramsWithSelection } from './curriculum/params';
import { forgetSelection, lastSelection, rememberSelection, type Selection } from './curriculum/memory';
import './CurriculumPage.css';

type Panel = 'courses' | 'module' | 'paper';

export default function CurriculumPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const cur = useCurriculum();
  const {
    courseDetail, selectedCourseId, selectedModuleId, selectedPaperId,
    handleSelectCourse, setSelectedModuleId, setSelectedPaperId,
  } = cur;
  const [initial] = useState(() => {
    const course = searchParams.get('course');
    const module = searchParams.get('module');
    const paper = searchParams.get('paper');
    // Explicit lesson links always win over an earlier visit to this course.
    return !module && !paper ? lastSelection(course) ?? { course, module, paper } : { course, module, paper };
  });
  const [panel, setPanel] = useState<Panel | null>(null);
  const activePanel = !selectedCourseId ? 'courses' : panel ?? (cur.selectedPaper ? 'paper' : 'module');
  const workspace = useRef<HTMLDivElement>(null);
  const pendingSelection = useRef<Selection | null>(initial);
  const seededCourse = useRef(false);

  function showPanel(next: Panel | null) {
    setPanel(next);
    if (window.matchMedia?.('(max-width: 1000px)').matches) {
      window.requestAnimationFrame(() => {
        workspace.current?.focus({ preventScroll: true });
        workspace.current?.scrollIntoView?.({ block: 'start' });
      });
    }
  }

  useEffect(() => {
    if (seededCourse.current) return;
    seededCourse.current = true;
    if (initial.course) handleSelectCourse(initial.course);
  }, [initial, handleSelectCourse]);

  // Applying URL or remembered IDs must wait until the hook's first-module default has landed.
  // Consume each pending choice once, so our own URL changes never trigger another load.
  useEffect(() => {
    if (!courseDetail || courseDetail.id !== selectedCourseId) return;
    const pending = pendingSelection.current;
    if (!pending && searchParams.get('course') === courseDetail.id) return;
    pendingSelection.current = null;
    const requested = pending?.course === courseDetail.id ? pending : null;
    const lessons = courseDetail.modules;
    const current = lessons.find(item => item.id === requested?.module)
      ?? lessons.find(item => requested?.paper && item.topics?.some(topic => topic.papers.some(paper => paper.id === requested.paper)))
      ?? lessons[0];
    const paper = requested?.paper && current && (!current.topics || current.topics.some(topic =>
      topic.papers.some(item => item.id === requested.paper))) ? requested.paper : null;
    if (current && (requested?.module || paper)) setSelectedModuleId(current.id);
    if (paper) setSelectedPaperId(paper);
    const selection = { course: courseDetail.id, module: current?.id ?? null, paper };
    rememberSelection(selection);
    setSearchParams(prev => paramsWithSelection(prev, selection), { replace: true });
  }, [courseDetail, selectedCourseId, searchParams, setSelectedModuleId, setSelectedPaperId, setSearchParams]);

  function writeSelection(selection: Selection) {
    rememberSelection(selection);
    setSearchParams(prev => paramsWithSelection(prev, selection), { replace: true });
  }

  function onSelectCourse(courseId: string) {
    if (courseId === selectedCourseId && courseDetail) {
      showPanel('module');
      return;
    }
    const selection = lastSelection(courseId) ?? { course: courseId, module: null, paper: null };
    pendingSelection.current = selection;
    showPanel(null);
    handleSelectCourse(courseId);
    setSearchParams(prev => paramsWithSelection(prev, selection), { replace: true });
  }

  function onSelectModule(moduleId: string) {
    setSelectedModuleId(moduleId);
    setSelectedPaperId(null);
    writeSelection({ course: selectedCourseId, module: moduleId, paper: null });
    showPanel('module');
  }

  function onSelectPaper(paperId: string) {
    setSelectedPaperId(paperId);
    writeSelection({ course: selectedCourseId, module: selectedModuleId, paper: paperId });
    showPanel('paper');
  }

  const moduleIndex = courseDetail?.modules.findIndex(item => item.id === selectedModuleId) ?? -1;
  const nextModule = moduleIndex >= 0 ? courseDetail?.modules[moduleIndex + 1] : null;

  return (
    <main id="main" tabIndex={-1} className="curriculum-page">
      <header className="curriculum-header">
        <Link className="curriculum-back-btn" to="/mypage"><span aria-hidden="true">←</span> 마이페이지</Link>
        <h1 className="curriculum-header-title">학습 커리큘럼</h1>
        {courseDetail && cur.progressStats && (
          <div className="curriculum-location">
            <strong>{courseDetail.name}</strong>
            <span>전체 {cur.progressStats.total}편 중 {cur.progressStats.read}편 읽음 · {cur.progressStats.percent}%</span>
          </div>
        )}
      </header>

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
            <Link to={'/mypage?bookmark=' + encodeURIComponent(cur.saveNotice.id)} state={{ fromLibrary: 'saved' }}>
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
      {cur.listError && (
        <div className="curriculum-save" role="alert">강의 목록을 불러오지 못했습니다. <button onClick={cur.retryList}>다시 불러오기</button></div>
      )}
      {cur.progressError && (
        <div className="curriculum-save" role="alert">읽음 표시를 저장하지 못해 이전 상태로 되돌렸습니다. 다시 시도해 주세요.</div>
      )}
      {selectedCourseId && (
        <nav aria-label="학습 화면 전환" className="curriculum-switcher">
          <button aria-current={activePanel === 'courses' ? 'page' : undefined} onClick={() => showPanel('courses')}>코스 목록</button>
          <button aria-current={activePanel === 'module' ? 'page' : undefined} onClick={() => showPanel('module')}>
            {cur.selectedModule ? cur.selectedModule.week + '주차 논문' : '주차별 논문'}
          </button>
          <button disabled={!courseDetail} aria-current={activePanel === 'paper' ? 'page' : undefined} onClick={() => showPanel('paper')}>
            {cur.selectedPaper ? '논문 상세' : '강의 소개'}
          </button>
        </nav>
      )}
      <div ref={workspace} tabIndex={-1} className="curriculum-content" data-panel={activePanel} data-empty={!selectedCourseId}>
        <CourseSidebar
          presetCourses={cur.presetCourses}
          myCourses={cur.myCourses}
          loadingCourses={cur.loadingCourses}
          selectedCourseId={selectedCourseId}
          selectedModuleId={selectedModuleId}
          readPapers={cur.readPapers}
          progressStats={cur.progressStats}
          courseDetail={courseDetail}
          generating={cur.generating}
          forking={cur.forking}
          generateProgress={cur.generateProgress}
          onSelectCourse={onSelectCourse}
          onSelectModule={onSelectModule}
          onGenerate={cur.handleGenerate}
          onGenerated={() => showPanel('module')}
          onFork={async id => {
            const result = await cur.handleFork(id);
            if (result?.course_id) showPanel('module');
            return result;
          }}
          onDelete={async id => {
            await cur.handleDelete(id);
            if (id === selectedCourseId) {
              pendingSelection.current = null;
              writeSelection({ course: null, module: null, paper: null });
              showPanel(null);
            }
          }}
          onShare={cur.handleShare}
          onRevokeShare={cur.handleRevokeShare}
          shareMessage={cur.shareMessage}
          getModuleProgress={cur.getModuleProgress}
        />

        {cur.courseError && selectedCourseId ? (
          <div className="curriculum-main" role="alert">
            <h2>강의를 열 수 없습니다</h2>
            <p>공유받은 강의는 원래 공유 링크에서 확인하세요. 내 강의라면 다시 불러오거나 다른 코스를 선택하세요.</p>
            <button className="curriculum-detail-action-btn" onClick={() => onSelectCourse(selectedCourseId)}>강의 다시 불러오기</button>
            <button className="curriculum-back-btn" onClick={() => { forgetSelection(selectedCourseId); showPanel('courses'); }}>코스 목록 보기</button>
          </div>
        ) : cur.loadingCourse ? (
          <div className="curriculum-main"><div className="curriculum-loading" role="status">강의 불러오는 중…</div></div>
        ) : (
          <ModuleView
            module={cur.selectedModule}
            readPapers={cur.readPapers}
            selectedPaperId={selectedPaperId}
            onSelectPaper={onSelectPaper}
            onToggleRead={cur.handleToggleRead}
            getModuleProgress={cur.getModuleProgress}
            onDeepReviewModule={cur.handleDeepReviewModule}
            review={cur.selectedModule ? cur.reviewFor(null) : undefined}
            nextModule={nextModule ? { week: nextModule.week, onSelect: () => onSelectModule(nextModule.id) } : undefined}
          />
        )}

        <CurriculumDetailPanel
          paper={cur.selectedPaper}
          courseDetail={courseDetail}
          onSearchPaper={cur.handleSearchPaper}
          onViewPaper={paper => openPaperViewer(viewerHrefForPaper(paper, 'curriculum'))}
          onDeepReview={cur.handleDeepReviewPaper}
          read={!!selectedPaperId && cur.readPapers.has(selectedPaperId)}
          onToggleRead={cur.handleToggleRead}
          review={cur.selectedPaper ? cur.reviewFor(cur.selectedPaper.id) : undefined}
        />
      </div>
    </main>
  );
}
