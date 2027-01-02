import { CourseMeta } from './CourseCatalogue';
import type { CurriculumCourse } from './types';

interface CourseOutlineProps {
  course: CurriculumCourse;
  selectedModuleId: string | null;
  progress: { read: number; total: number; percent: number; required: { read: number; total: number } };
  getModuleProgress: (moduleId: string) => { read: number; total: number };
  onSelectModule: (id: string) => void;
}

/** The course's own column: what it is, how far the reader got, and its modules. */
export default function CourseOutline({ course, selectedModuleId, progress, getModuleProgress, onSelectModule }: CourseOutlineProps) {
  const label = (module: CurriculumCourse['modules'][number]) => {
    const { read, total } = getModuleProgress(module.id);
    return { text: `${module.week}주차 ${module.title}`, count: `${read}/${total}` };
  };
  const { required } = progress;
  const tracksRequired = required.total > 0 && required.total < progress.total;
  const tracked = tracksRequired ? required : progress;
  return (
    <aside className="curriculum-outline" aria-label="코스 목차">
      <h1>{course.name}</h1>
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
        {course.instructor && <p>{[course.instructor, course.university].filter(Boolean).join(' · ')}</p>}
        {(course.prerequisites ?? []).length > 0 && <p>선수 지식: {course.prerequisites.join(', ')}</p>}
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
          const { text, count } = label(module);
          return (
            <li key={module.id}>
              <button type="button" aria-current={module.id === selectedModuleId ? 'true' : undefined} onClick={() => onSelectModule(module.id)}>
                <span>{text}</span><small>{count}</small>
              </button>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
