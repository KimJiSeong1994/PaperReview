import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { DIFFICULTY_LABEL } from './labels';
import type { CurriculumSummary } from './types';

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
      {course.has_share && <span>공유 중</span>}
    </span>
  );
}

function ReadProgress({ course }: { course: CurriculumSummary }) {
  const total = course.total_papers;
  const read = Math.min(course.read_count ?? 0, total);
  if (read <= 0) return null;
  return (
    <span className="curriculum-card-progress">
      <progress max={total} value={read} aria-hidden="true" />
      <span>{read === total ? '모두 읽음' : `${read}/${total}편 읽음`}</span>
    </span>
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
  const section = (title: string, courses: CurriculumSummary[], empty: ReactNode) => (
    <section aria-label={title}>
      <h2>{title} <span>{courses.length}</span></h2>
      {courses.length ? (
        <ul>
          {courses.map(course => (
            <li key={course.id}>
              <Link to={`/curriculum?course=${encodeURIComponent(course.id)}`}>
                <strong>{course.name}</strong>
                {course.description && <span className="curriculum-course-text">{course.description}</span>}
                <CourseMeta course={course} />
                <ReadProgress course={course} />
              </Link>
            </li>
          ))}
        </ul>
      ) : empty}
    </section>
  );
  return (
    <div className="curriculum-catalogue">
      <p className="curriculum-lead">주제별로 읽을 논문을 순서대로 묶은 학습 경로입니다. 읽은 논문을 표시하며 진행할 수 있습니다.</p>
      {loading ? <p className="curriculum-message" role="status">커리큘럼 불러오는 중…</p> : failed ? (
        <div className="curriculum-message" role="alert">
          커리큘럼 목록을 불러오지 못했습니다. <button type="button" onClick={onRetry}>다시 시도</button>
        </div>
      ) : (
        <>
          {lastCourse && (
            <Link className="curriculum-resume" to={`/curriculum?course=${encodeURIComponent(lastCourse.id)}`}>
              <span className="curriculum-resume-text">
                <span>이어서 학습 · {lastCourse.name}</span>{' '}
                <ReadProgress course={lastCourse} />
              </span>
              <span aria-hidden="true">→</span>
            </Link>
          )}
          {section('내 커리큘럼', myCourses, <p className="curriculum-message">추천 코스를 복사하거나 직접 만들면 여기에 모입니다.</p>)}
          {section('추천 코스', presetCourses, <p className="curriculum-message">추천 코스가 없습니다.</p>)}
        </>
      )}
    </div>
  );
}
