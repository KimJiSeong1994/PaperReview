import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { fetchCurriculumDetail, fetchCurriculumProgress, type CurriculumGenerateProgress } from '../../api/client';
import { Icon } from '../home/HomeRow';
import { useMenu } from '../useMenu';
import { buildState, courseSource, dateLabel, DIFFICULTY_LABEL } from './labels';
import type { CurriculumModule, CurriculumPaper, CurriculumSummary } from './types';
import '../AdaptiveSearch.css'; /* .ag-menu */

interface CourseActionHandlers {
  forking: boolean;
  onFork: (id: string) => void;
  onRename: (course: CurriculumSummary) => void;
  onShare: (id: string) => void;
  onRevokeShare: (id: string) => void;
  onDelete: (id: string) => void;
}

/**
 * What the owner can do with a course: the same list in its row and inside it.
 * Making and revoking a link share a key, so the pressed button stays and keeps the keyboard.
 */
function ownActions(course: CurriculumSummary, { onRename, onShare, onRevokeShare, onDelete }: CourseActionHandlers) {
  const { id, name, has_share: shared, share_expired: expired } = course;
  return [
    { key: 'rename', label: '이름 바꾸기', run: () => onRename(course) },
    ...(!shared || expired ? [{ key: 'share', label: expired ? '공유 링크 다시 만들기' : '공유 링크 만들기', run: () => onShare(id) }] : []),
    ...(shared ? [{ key: expired ? 'revoke' : 'share', label: '공유 해제', run: () => {
      // An expired link opens nothing any more, so there is nothing to warn about.
      if (expired || confirm('공유를 해제하면 이미 보낸 링크가 더 이상 열리지 않습니다. 해제할까요?')) onRevokeShare(id);
    } }] : []),
    { key: 'delete', label: '삭제', full: '커리큘럼 삭제', run: () => {
      if (confirm(`'${name}' 커리큘럼을 삭제할까요? 되돌릴 수 없습니다.`)) onDelete(id);
    } },
  ];
}

/** What the owner, or anyone looking at a preset, can do with one course. */
export function CourseActions({ course, ...handlers }: CourseActionHandlers & { course: CurriculumSummary }) {
  if (course.is_preset) return (
    <button type="button" disabled={handlers.forking} aria-label={`내 커리큘럼으로 복사 · ${course.name}`} onClick={() => handlers.onFork(course.id)}>내 커리큘럼으로 복사</button>
  );
  return ownActions(course, handlers).map(({ key, label, full, run }) => (
    <button key={key} type="button" className={full && 'is-danger'} aria-label={`${full ?? label} · ${course.name}`} onClick={run}>{label}</button>
  ));
}

/** The same actions behind one button, where there is no room to list them. */
export function CourseMenu({ course, actions }: { course: CurriculumSummary; actions: CourseActionHandlers }) {
  const { id, open, setOpen, trigger, menu, choose, onTriggerKeyDown, onMenuKeyDown } = useMenu('end');
  const label = `${course.name} 관리`;
  return (
    <div className="curriculum-row-menu">
      <button ref={trigger} type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)} onKeyDown={onTriggerKeyDown}><Icon name="more" /></button>
      {open && (
        <div ref={menu} id={id} className="ag-menu" popover="manual" role="menu" aria-label={label} onKeyDown={onMenuKeyDown}>
          {ownActions(course, actions).map(({ key, label: text, full, run }) => (
            <button key={key} type="button" role="menuitem" tabIndex={-1} className={full && 'is-danger'} onClick={() => choose(run)}>{text}</button>
          ))}
        </div>
      )}
    </div>
  );
}

const tracksRequired = ({ required_papers: required, total_papers }: CurriculumSummary) => Boolean(required && required < total_papers);

export function CourseMeta({ course }: { course: CurriculumSummary }) {
  return (
    <span className="curriculum-course-meta">
      <span>{tracksRequired(course) ? `필수 ${course.required_papers}편 · 전체 ${course.total_papers}편` : `논문 ${course.total_papers}편`}</span>
      <span>모듈 {course.total_modules}개</span>
      {course.years && <span>{[...new Set(course.years)].join('–')}</span>}
      <span>{DIFFICULTY_LABEL[course.difficulty] ?? course.difficulty}</span>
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

/** How far the reader got: along the required papers when the server counts them, else along all of them. */
function readingOf(course: CurriculumSummary) {
  const { read_count, total_papers: total, required_papers = 0, required_read } = course;
  const required = tracksRequired(course) && required_read !== undefined
    ? { read: Math.min(required_read, required_papers), total: required_papers } : undefined;
  const read = Math.min(read_count ?? 0, total);
  const { read: along, total: end } = required ?? { read, total };
  // No count from the server is not the same as nothing read.
  const state: CourseState = read_count === undefined ? 'unknown' : read <= 0 ? 'new' : along < end ? 'reading' : 'done';
  return { read, total, required, state };
}

function ReadProgress({ course, read }: { course: CurriculumSummary; read: number }) {
  const { total, required } = readingOf(course);
  const all = `${read}/${total}편 읽음`;
  return (
    <>
      <progress max={(required ?? { total }).total} value={(required ?? { read }).read} aria-hidden="true" />
      <span className="curriculum-state-count">{required ? <><b>필수 {required.read}/{required.total}편</b> <span>전체 {all}</span></> : all}</span>
    </>
  );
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
            <ReadProgress course={course} read={read} />
          </div>
        )}
      </div>
      <span className="curriculum-resume-button" aria-hidden="true">이어서 읽기 →</span>
    </div>
  );
}

function RowState({ course }: { course: CurriculumSummary }) {
  const { read, total, required, state } = readingOf(course);
  return (
    <div className="curriculum-row-state">
      {state === 'reading' && <><span className="curriculum-state-label">학습 중</span><ReadProgress course={course} read={read} /></>}
      {state === 'done' && (
        <>
          <span className="curriculum-state-label is-done"><CheckIcon /> 완료</span>
          <span className="curriculum-state-count">{required ? `필수 ${required.total}` : total}편 모두 읽음</span>
          {required && read < total && <span className="curriculum-state-count">전체 {read}/{total}편 읽음</span>}
        </>
      )}
      <span className="curriculum-cue">
        {{ new: '시작하기', reading: '이어서 읽기', done: '다시 보기', unknown: '열기' }[state]} <span aria-hidden="true">→</span>
      </span>
    </div>
  );
}

function RowAbout({ course }: { course: CurriculumSummary }) {
  return (
    <>
      {course.description && <p className="curriculum-row-description">{course.description}</p>}
      {!!course.module_titles?.length && (
        <ol className="curriculum-path" aria-label="주차 구성">
          {course.module_titles.map((title, index) => (
            <li key={index}>{index > 0 && <span aria-hidden="true"> → </span>}<b>{index + 1}</b> {title}</li>
          ))}
        </ol>
      )}
    </>
  );
}

/** A course of the reader's own: where it came from, how far it got, and what can be done with it. */
function OwnRow({ course, actions }: { course: CurriculumSummary; actions: CourseActionHandlers }) {
  const { references = [], has_share: shared, share_expired: expired } = course;
  const until = dateLabel(course.share_expires_at);
  return (
    <li>
      <div className="curriculum-row-text">
        <h3><Link to={courseHref(course.id)}>{course.name}</Link></h3>
        <p className="curriculum-source">
          {[
            courseSource(course),
            dateLabel(course.created_at),
            references.length > 1 ? `${references[0]} 등 ${references.length}개 강의 참고` : references[0] && `${references[0]} 참고`,
          ].filter(Boolean).join(' · ')}{' '}
          {shared && (
            <span className={`curriculum-pill ${expired ? 'is-expired' : ''}`}>{expired ? '공유 링크 만료' : `공유 중${until && ` · ${until}까지`}`}</span>
          )}
        </p>
        <CourseMeta course={course} />
        <RowAbout course={course} />
      </div>
      <RowState course={course} />
      <CourseMenu course={course} actions={actions} />
    </li>
  );
}

/** A preset to choose from: its field, its size, what it asks for, and why it would suit this reader. */
function PresetRow({ course, heading: Heading, first }: { course: CurriculumSummary; heading: 'h3' | 'h4'; first: CurriculumSummary[] }) {
  const { prerequisites = [], read_elsewhere: read = 0, shared_with_mine: common = 0 } = course;
  const source = courseSource(course);
  const why = [read > 0 && `이미 읽은 논문 ${read}편 포함`, common > 0 && `내 커리큘럼과 논문 ${common}편이 겹칩니다`].filter(Boolean);
  return (
    <li>
      <div className="curriculum-row-text">
        <Heading>{course.field && <><span className="curriculum-field">{course.field}</span>{' '}</>}<Link to={courseHref(course.id)}>{course.name}</Link></Heading>
        <div className="curriculum-byline">
          <CourseMeta course={course} />
          {source && <p className="curriculum-source">{source}</p>}
        </div>
        <RowAbout course={course} />
        {(first.length > 0 || prerequisites.length > 0) && (
          <div className="curriculum-needs">
            {first.map(before => {
              const code = before.name.split(':')[0];
              return (
                <Link key={before.id} to={courseHref(before.id)}>
                  {readingOf(before).state === 'done' ? <><CheckIcon /> {code} 완료</> : `먼저 · ${code}`}
                </Link>
              );
            })}
            {prerequisites.length > 0 && (
              <p><span>선수 지식: {prerequisites.slice(0, 3).join(', ')}</span>{prerequisites.length > 3 && <span> 외 {prerequisites.length - 3}개</span>}</p>
            )}
          </div>
        )}
        {why.length > 0 && <p className="curriculum-why">{why.join(' · ')}</p>}
      </div>
      <RowState course={course} />
    </li>
  );
}

const TRACKS = [
  { track: 'foundation', label: '기초', hint: '분야를 고르기 전에 읽는 강의' },
  { track: 'field', label: '분야별 강의', hint: '기초 다음에 고르는 대학 강의' },
  { track: 'topic', label: '주제 종합', hint: '여러 강의를 묶은 코스' },
  { track: undefined, label: '', hint: '' }, // the rest: an older server does not say
] as const;

/** Courses closest to what this reader already has come first; the rest keep their order. */
const closeness = ({ read_elsewhere = 0, shared_with_mine = 0 }: CurriculumSummary) => read_elsewhere + shared_with_mine;

export interface CourseBuild {
  topic: string;
  progress: CurriculumGenerateProgress;
  failed: boolean;
  onStop: () => void;
  onDismiss: () => void;
}

/** A course on its way: it goes on while the reader does something else on this page. */
function BuildRow({ build: { topic, progress, failed, onStop, onDismiss }, onOpen }: { build: CourseBuild; onOpen: () => void }) {
  const { text, percent } = buildState(progress);
  return (
    <div className="curriculum-build">
      <div>
        <span className={`curriculum-state-label ${failed ? 'is-failed' : ''}`}>{failed ? '만들지 못했습니다' : '만드는 중'}</span>
        <h3>{topic}</h3>
        <p role="status">{failed ? progress.message : text}</p>
        {!failed && (
          <>
            <progress max={100} value={percent} aria-label="만들기 진행률" />
            <p className="curriculum-build-note">커리큘럼 화면을 떠나면 중단됩니다.</p>
          </>
        )}
      </div>
      <div>
        <button type="button" onClick={onOpen}>{failed ? '다시 시도' : '진행 보기'}</button>
        <button type="button" onClick={() => {
          if (failed) onDismiss();
          else if (confirm('커리큘럼 만들기를 중단할까요?')) onStop();
        }}>{failed ? '닫기' : '만들기 중단'}</button>
      </div>
    </div>
  );
}

const EXAMPLES = ['그래프 신경망 기반 추천 시스템', '대규모 언어 모델의 추론 능력', '의료 영상 분할'];

interface CatalogueProps {
  presetCourses: CurriculumSummary[];
  myCourses: CurriculumSummary[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  /** The course where this reader last opened or marked a paper. */
  lastCourse?: CurriculumSummary;
  actions: CourseActionHandlers;
  /** Opens the form, with a topic already in it when one was picked. */
  onCreate: (topic?: string) => void;
  /** The course being made, or the one that just failed. */
  build?: CourseBuild;
}

export default function CourseCatalogue({ presetCourses, myCourses, loading, failed, onRetry, lastCourse, actions, onCreate, build }: CatalogueProps) {
  const [state, setState] = useState<CourseState>();
  const [find, setFind] = useState('');
  const findField = useRef<HTMLInputElement>(null);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const filtering = Boolean(state || words.length);
  const matching = (courses: CurriculumSummary[]) => courses.filter(course => (!state || readingOf(course).state === state)
    && words.every(word => `${course.name} ${course.field ?? ''} ${course.description}`.toLowerCase().includes(word)));
  const ready = !loading && !failed;
  const all = [...myCourses, ...presetCourses];
  // The newest first: a course just made or copied is at the top of the shelf.
  const mine = matching(myCourses).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  const presets = matching(presetCourses);
  const found = mine.length + presets.length;
  const empty = ready && !myCourses.length && !filtering && !build;
  const create = <button type="button" className="curriculum-create" onClick={() => onCreate()}>+ 커리큘럼 만들기</button>;

  let shelf: ReactNode = null;
  if (loading) shelf = (
    <>
      <p className="curriculum-sr-only" role="status">커리큘럼 불러오는 중…</p>
      <SkeletonRows count={5} />
    </>
  );
  else if (failed) shelf = (
    <div className="curriculum-message" role="alert">
      커리큘럼 목록을 불러오지 못했습니다. <button type="button" onClick={onRetry}>다시 시도</button>
    </div>
  );
  else if (empty) shelf = (
    <div className="curriculum-start">
      <h3>관심 주제로 첫 커리큘럼을 만들어 보세요</h3>
      <p>주제를 적으면 대학 강의를 참고해 읽을 논문을 고르고 주차별 순서로 묶습니다. 필수 논문과 선택 논문을 나누고, 어디까지 읽었는지 여기에 기록합니다.</p>
      <div role="group" aria-label="예시 주제로 시작">
        {EXAMPLES.map(topic => <button key={topic} type="button" onClick={() => onCreate(topic)}>{topic}</button>)}
      </div>
      {create}
      <p>추천 코스를 열어 내 커리큘럼으로 복사할 수도 있습니다.</p>
    </div>
  );
  else if (mine.length) shelf = <ul>{mine.map(course => <OwnRow key={course.id} course={course} actions={actions} />)}</ul>;
  else if (presets.length && !build) shelf = <p className="curriculum-message">조건에 맞는 내 커리큘럼이 없습니다.</p>;

  return (
    <div className="curriculum-catalogue">
      <p className="curriculum-lead">주제별로 읽을 논문을 순서대로 묶은 학습 경로입니다. 읽은 논문을 표시하며 진행할 수 있습니다.</p>
      {ready && (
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
            <input ref={findField} type="search" aria-label="코스에서 찾기" placeholder="코스 이름·분야·설명에서 찾기" value={find}
              onChange={event => setFind(event.target.value)} />
            <span className="curriculum-sr-only" role="status">{filtering && (found ? `코스 ${found}개` : '맞는 코스가 없습니다.')}</span>
          </div>
        </>
      )}
      <section aria-label="내 커리큘럼">
        <header>
          <h2>내 커리큘럼 {ready && <span>{mine.length}</span>}</h2>
          {!empty && create}
        </header>
        {(build || shelf) && (
          <div className="curriculum-shelf">
            {build && <BuildRow build={build} onOpen={() => onCreate()} />}
            {shelf}
          </div>
        )}
      </section>
      {ready && (presets.length > 0 || !filtering) && (
        <section aria-label="추천 코스">
          <h2>추천 코스 <span>{presets.length}</span></h2>
          {!presets.length && <p className="curriculum-message">추천 코스가 없습니다.</p>}
          {TRACKS.map(({ track, label, hint }) => {
            const courses = presets
              .filter(course => track ? course.track === track : !TRACKS.some(known => known.track && known.track === course.track))
              .sort((a, b) => closeness(b) - closeness(a));
            return courses.length > 0 && (
              <div key={label} className={label && 'curriculum-track'}>
                {label && <div><h3>{label}</h3><p>{hint}</p></div>}
                <ul>
                  {courses.map(course => (
                    <PresetRow key={course.id} course={course} heading={label ? 'h4' : 'h3'}
                      first={presetCourses.filter(before => course.after?.includes(before.id))} />
                  ))}
                </ul>
              </div>
            );
          })}
        </section>
      )}
      {ready && filtering && !found && (
        <p className="curriculum-message">맞는 코스가 없습니다.{' '}
          {/* This button goes away with the message: keep the keyboard on the page. */}
          <button type="button" onClick={() => { setState(undefined); setFind(''); findField.current?.focus(); }}>전체 보기</button>
        </p>
      )}
    </div>
  );
}
