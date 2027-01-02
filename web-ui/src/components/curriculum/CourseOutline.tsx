import type { CSSProperties } from 'react';
import { CheckIcon, CourseMeta } from './CourseCatalogue';
import { courseSource } from './labels';
import type { CurriculumCourse, CurriculumSummary } from './types';

interface CourseOutlineProps {
  course: CurriculumCourse;
  /** The list entry: only it says whether this is a preset or a copy. */
  summary?: CurriculumSummary;
  selectedModuleId: string | null;
  progress: { read: number; total: number; percent: number; required: { read: number; total: number } };
  getModuleProgress: (moduleId: string) => { read: number; total: number };
  onSelectModule: (id: string) => void;
}

/** The course's own column: what it is, how far the reader got, and its modules. */
export default function CourseOutline({ course, summary, selectedModuleId, progress, getModuleProgress, onSelectModule }: CourseOutlineProps) {
  const label = (module: CurriculumCourse['modules'][number]) => {
    const { read, total } = getModuleProgress(module.id);
    return { text: `${module.week}주차 ${module.title}`, count: `${read}/${total}`, read, done: total > 0 && read === total, part: read / (total || 1) };
  };
  const { required } = progress;
  const source = summary && courseSource(summary);
  const tracksRequired = required.total > 0 && required.total < progress.total;
  const tracked = tracksRequired ? required : progress;
  return (
    <aside className="curriculum-outline" aria-label="코스 목차">
      <h1>{course.name}</h1>
      {source && <p className="curriculum-source">{source}</p>}
      <CourseMeta course={{ ...course, total_modules: course.modules.length, total_papers: progress.total }} />
      {progress.total > 0 && (
        <div className="curriculum-progress">
          <progress max={tracked.total} value={tracked.read} aria-label={tracksRequired ? '필수 논문 진행률' : '코스 진행률'} />
          <span>{tracksRequired && `필수 ${required.read}/${required.total}편 · 전체 `}{progress.read}/{progress.total}편 읽음</span>
        </div>
      )}
      <details>
        <summary>코스 소개</summary>
        {course.description && <p>{course.description}</p>}
        {(course.prerequisites ?? []).length > 0 && <p>선수 지식: {course.prerequisites.join(', ')}</p>}
        {!!course.reference_courses?.length && (
          <>
            <p>참고한 강의</p>
            <ul>
              {course.reference_courses.map(({ university, course_code, course_name, url }, index) => {
                const name = [university, course_code, course_name].filter(Boolean).join(' · ');
                return (
                  <li key={index}>{url && /^https?:\/\//i.test(url)
                    ? <a href={url} target="_blank" rel="noopener noreferrer">{name} ↗</a> : name}</li>
                );
              })}
            </ul>
          </>
        )}
        {course.url && <a href={course.url} target="_blank" rel="noopener noreferrer">강의 웹사이트 열기 ↗</a>}
      </details>
      {/* The list needs a column of its own; a narrow screen gets the native picker instead. */}
      <select aria-label="모듈 선택" value={selectedModuleId ?? ''} onChange={event => onSelectModule(event.target.value)}>
        {course.modules.map(module => {
          const { text, count } = label(module);
          return <option key={module.id} value={module.id}>{text} ({count})</option>;
        })}
      </select>
      <ol>
        {course.modules.map(module => {
          const { text, count, read, done, part } = label(module);
          return (
            <li key={module.id}>
              <button type="button" aria-current={module.id === selectedModuleId ? 'true' : undefined} onClick={() => onSelectModule(module.id)}>
                <span aria-hidden="true" className={`curriculum-week-mark ${done ? 'done' : read ? 'reading' : ''}`}
                  style={{ '--part': part } as CSSProperties}>{done && <CheckIcon />}</span>
                <span className="curriculum-week-title">{text}</span><small>{count}</small>
              </button>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
