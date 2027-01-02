import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { fetchCurriculumDetail, fetchCurriculumProgress } from '../../api/client';
import { courseSource, DIFFICULTY_LABEL } from './labels';
import type { CurriculumModule, CurriculumPaper, CurriculumSummary } from './types';

interface CourseActionHandlers {
  forking: boolean;
  onFork: (id: string) => void;
  onShare: (id: string) => void;
  onRevokeShare: (id: string) => void;
  onDelete: (id: string) => void;
}

/** What the owner, or anyone looking at a preset, can do with one course. */
export function CourseActions({ course, forking, onFork, onShare, onRevokeShare, onDelete }: CourseActionHandlers & { course: CurriculumSummary }) {
  if (course.is_preset) return (
    <button type="button" disabled={forking} aria-label={`내 커리큘럼으로 복사 · ${course.name}`} onClick={() => onFork(course.id)}>내 커리큘럼으로 복사</button>
  );
  return (
    <>
      {course.has_share
        ? <button type="button" aria-label={`공유 해제 · ${course.name}`} onClick={() => {
          if (confirm('공유를 해제하면 이미 보낸 링크가 더 이상 열리지 않습니다. 해제할까요?')) onRevokeShare(course.id);
        }}>공유 해제</button>
        : <button type="button" aria-label={`공유 링크 만들기 · ${course.name}`} onClick={() => onShare(course.id)}>공유 링크 만들기</button>}
      <button type="button" className="is-danger" aria-label={`커리큘럼 삭제 · ${course.name}`} onClick={() => {
        if (confirm(`'${course.name}' 커리큘럼을 삭제할까요? 되돌릴 수 없습니다.`)) onDelete(course.id);
      }}>삭제</button>
    </>
  );
}

export function CourseMeta({ course }: { course: CurriculumSummary }) {
  return (
    <span className="curriculum-course-meta">
      <span className={`curriculum-level ${course.difficulty}`}>{DIFFICULTY_LABEL[course.difficulty] ?? course.difficulty}</span>
      <span>모듈 {course.total_modules}개</span>
      <span>논문 {course.total_papers}편</span>
    </span>
  );
}

export function CheckIcon() {
  return <svg className="curriculum-check" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>;
}

/** The shape of a list that is still on its way. */
export function SkeletonRows({ count }: { count: number }) {
  return Array.from({ length: count }, (_, index) => <div key={index} className="curriculum-skeleton"><i /><i /><i /></div>);
}

type CourseState = 'reading' | 'done' | 'new' | 'unknown';
const STATE_LABEL: [CourseState, string][] = [['reading', '학습 중'], ['done', '완료'], ['new', '시작 전']];

function readingOf({ read_count, total_papers: total }: CurriculumSummary): { read: number; total: number; state: CourseState } {
  // No count from the server is not the same as nothing read.
  if (read_count === undefined) return { read: 0, total, state: 'unknown' };
  const read = Math.min(read_count, total);
  return { read, total, state: read <= 0 ? 'new' : read < total ? 'reading' : 'done' };
}

const courseHref = (id: string) => `/curriculum?course=${encodeURIComponent(id)}`;

/** The course this reader was studying, with the first paper still unread. */
function ResumePanel({ course }: { course: CurriculumSummary }) {
  const [loaded, setLoaded] = useState<{ read: number; next?: { module: CurriculumModule; paper: CurriculumPaper } }>();
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetchCurriculumDetail(course.id, controller.signal),
      fetchCurriculumProgress(course.id, controller.signal),
    ]).then(([{ modules }, { read_papers }]) => {
      if (controller.signal.aborted) return;
      const marks = new Set(read_papers);
      const papers = modules.flatMap(module => module.topics.flatMap(topic => topic.papers.map(paper => ({ module, paper }))));
      setLoaded({ read: marks.size, next: papers.find(({ paper }) => !marks.has(paper.id)) });
    }).catch(() => { /* The panel still opens the course. */ });
    return () => controller.abort();
  }, [course.id]);

  if (loaded && !loaded.next) return null;
  const { module, paper } = loaded?.next ?? {};
  const count = course.read_count ?? loaded?.read;
  const read = count === undefined ? undefined : Math.min(count, course.total_papers);
  return (
    <div className="curriculum-resume">
      <div className="curriculum-resume-text">
        <Link aria-label={`이어서 학습 · ${course.name}`} to={courseHref(course.id)
          + (module && paper ? `&module=${encodeURIComponent(module.id)}&paper=${encodeURIComponent(paper.id)}` : '')}>
          <span className="curriculum-eyebrow">이어서 학습</span>
          <span className="curriculum-resume-name">{course.name}</span>
        </Link>
        <p className="curriculum-resume-next">{module && paper && `다음 논문 · ${module.week}주차 · ${paper.title}`}</p>
        {read !== undefined && (
          <div className="curriculum-resume-progress">
            <progress max={course.total_papers} value={read} aria-hidden="true" />
            <span>{read}/{course.total_papers}편 읽음</span>
          </div>
        )}
      </div>
      <span className="curriculum-resume-button" aria-hidden="true">이어서 읽기 →</span>
    </div>
  );
}

function CourseRow({ course }: { course: CurriculumSummary }) {
  const { read, total, state } = readingOf(course);
  const source = courseSource(course);
  return (
    <li>
      <div className="curriculum-row-text">
        <h3><Link to={courseHref(course.id)}>{course.name}</Link></h3>
        <div className="curriculum-byline">
          <CourseMeta course={course} />
          {(source || course.has_share) && (
            <p className="curriculum-source">{source}{course.has_share && <span className="curriculum-pill">공유 중</span>}</p>
          )}
        </div>
        {course.description && <p className="curriculum-row-description">{course.description}</p>}
        {!!course.module_titles?.length && (
          <ol className="curriculum-path" aria-label="주차 구성">
            {course.module_titles.map((title, index) => (
              <li key={index}>{index > 0 && <span aria-hidden="true"> → </span>}<b>{index + 1}</b> {title}</li>
            ))}
          </ol>
        )}
      </div>
      <div className="curriculum-row-state">
        {state === 'reading' && (
          <>
            <span className="curriculum-state-label">학습 중</span>
            <span className="curriculum-state-count">{read}/{total}편 읽음</span>
            <progress max={total} value={read} aria-hidden="true" />
          </>
        )}
        {state === 'done' && (
          <>
            <span className="curriculum-state-label is-done"><CheckIcon /> 완료</span>
            <span className="curriculum-state-count">{total}편 모두 읽음</span>
          </>
        )}
        <span className="curriculum-cue">
          {{ new: '시작하기', reading: '이어서 읽기', done: '다시 보기', unknown: '열기' }[state]} <span aria-hidden="true">→</span>
        </span>
      </div>
    </li>
  );
}

interface CatalogueProps {
  presetCourses: CurriculumSummary[];
  myCourses: CurriculumSummary[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  /** The course where this reader last opened or marked a paper. */
  lastCourse?: CurriculumSummary;
}

export default function CourseCatalogue({ presetCourses, myCourses, loading, failed, onRetry, lastCourse }: CatalogueProps) {
  const [state, setState] = useState<CourseState>();
  const [find, setFind] = useState('');
  const findField = useRef<HTMLInputElement>(null);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const filtering = Boolean(state || words.length);
  const matching = (courses: CurriculumSummary[]) => courses.filter(course => (!state || readingOf(course).state === state)
    && words.every(word => `${course.name} ${course.description}`.toLowerCase().includes(word)));
  const all = [...myCourses, ...presetCourses];
  const mine = matching(myCourses);
  const presets = matching(presetCourses);
  const found = mine.length + presets.length;

  const section = (title: string, courses: CurriculumSummary[], empty: ReactNode) => (courses.length > 0 || !filtering) && (
    <section aria-label={title}>
      <h2>{title} <span>{courses.length}</span></h2>
      {courses.length
        ? <ul>{courses.map(course => <CourseRow key={course.id} course={course} />)}</ul>
        : <p className="curriculum-message">{empty}</p>}
    </section>
  );
  return (
    <div className="curriculum-catalogue">
      <p className="curriculum-lead">주제별로 읽을 논문을 순서대로 묶은 학습 경로입니다. 읽은 논문을 표시하며 진행할 수 있습니다.</p>
      {loading ? (
        <>
          <p className="curriculum-sr-only" role="status">커리큘럼 불러오는 중…</p>
          <SkeletonRows count={5} />
        </>
      ) : failed ? (
        <div className="curriculum-message" role="alert">
          커리큘럼 목록을 불러오지 못했습니다. <button type="button" onClick={onRetry}>다시 시도</button>
        </div>
      ) : (
        <>
          {lastCourse && readingOf(lastCourse).state !== 'done' && <ResumePanel key={lastCourse.id} course={lastCourse} />}
          <div className="curriculum-filter">
            {all.some(course => course.read_count !== undefined) && (
              <div role="group" aria-label="학습 상태">
                <button type="button" aria-pressed={!state} onClick={() => setState(undefined)}>전체 {all.length}</button>
                {STATE_LABEL.map(([value, label]) => {
                  const count = all.filter(course => readingOf(course).state === value).length;
                  return count > 0 && (
                    <button key={value} type="button" aria-pressed={state === value} onClick={() => setState(value)}>{label} {count}</button>
                  );
                })}
              </div>
            )}
            <input ref={findField} type="search" aria-label="코스에서 찾기" placeholder="코스 이름·설명에서 찾기" value={find}
              onChange={event => setFind(event.target.value)} />
            <span className="curriculum-sr-only" role="status">{filtering && (found ? `코스 ${found}개` : '맞는 코스가 없습니다.')}</span>
          </div>
          {section('내 커리큘럼', mine, '추천 코스를 복사하거나 직접 만들면 여기에 모입니다.')}
          {section('추천 코스', presets, '추천 코스가 없습니다.')}
          {filtering && !found && (
            <p className="curriculum-message">맞는 코스가 없습니다.{' '}
              {/* This button goes away with the message: keep the keyboard on the page. */}
              <button type="button" onClick={() => { setState(undefined); setFind(''); findField.current?.focus(); }}>전체 보기</button>
            </p>
          )}
        </>
      )}
    </div>
  );
}
