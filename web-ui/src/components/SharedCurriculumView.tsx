import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { fetchCurricula, getSharedCurriculum, type SharedCurriculumData } from '../api/client';
import { useOptionalAuth } from '../contexts/AuthContext';
import { CATEGORY_LABEL, DIFFICULTY_LABEL } from './curriculum/labels';
import SEOHead from './SEOHead';
import './CurriculumPage.css';

type SharedError = 'not_found' | 'expired' | 'unknown';
type Access = 'checking' | 'owned' | 'readonly' | 'unknown';
const errorCopy = {
  not_found: ['공유 강의를 찾을 수 없습니다', '링크가 정확한지 확인하거나 공유한 분께 새 링크를 요청하세요.'],
  expired: ['공유 기간이 끝났습니다', '공유한 분께 새 링크를 요청하세요.'],
  unknown: ['강의를 불러오지 못했습니다', '인터넷 연결을 확인한 뒤 다시 시도해 주세요.'],
};

export default function SharedCurriculumView() {
  const { token } = useParams<{ token: string }>();
  // A different token must never paint the previous private course, even for one frame.
  return <SharedCourse key={token} token={token} />;
}

function SharedCourse({ token }: { token?: string }) {
  const auth = useOptionalAuth();
  const signedIn = auth?.isAuthenticated ?? !!localStorage.getItem('access_token');
  const [data, setData] = useState<SharedCurriculumData | null>(null);
  const [error, setError] = useState<SharedError | null>(token ? null : 'not_found');
  const [access, setAccess] = useState<Access>('checking');
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    getSharedCurriculum(token).then(result => {
      if (cancelled) return;
      setData(result);
      setExpanded(result.course.modules[0]?.id ?? null);
    }).catch(err => {
      if (cancelled) return;
      const status = err?.response?.status;
      setError(status === 410 ? 'expired' : status === 404 ? 'not_found' : 'unknown');
    });
    return () => { cancelled = true; };
  }, [token, attempt]);

  // The shared response deliberately omits ownership. Only the authenticated
  // course index can establish that this exact course belongs in the workspace.
  useEffect(() => {
    if (!signedIn || !data?.summary.id) return;
    let cancelled = false;
    fetchCurricula().then(({ curricula }) => {
      if (!cancelled) setAccess(curricula.some(item => item.id === data.summary.id) ? 'owned' : 'readonly');
    }).catch(() => { if (!cancelled) setAccess('unknown'); });
    return () => { cancelled = true; };
  }, [signedIn, data]);

  const seo = (
    <SEOHead
      title={data?.summary.name ? data.summary.name + ' | 공유 커리큘럼' : '공유 커리큘럼 | 집현전'}
      description="링크로 공유된 논문 학습 커리큘럼입니다."
      canonical={token ? 'https://jiphyeonjeon.kr/share/curriculum/' + encodeURIComponent(token) : undefined}
      robots="noindex,nofollow"
    />
  );

  if (!data || error) {
    return (
      <main id="main" tabIndex={-1} className="shared-cur">
        {seo}
        {error ? (
          <div className="shared-cur-message" role="alert">
            <h1>{errorCopy[error][0]}</h1>
            <p>{errorCopy[error][1]}</p>
            {error === 'unknown' && (
              <button className="curriculum-detail-action-btn primary" onClick={() => {
                setError(null);
                setAttempt(value => value + 1);
              }}>다시 불러오기</button>
            )}
            <Link to="/" className="curriculum-back-btn">집현전 홈으로</Link>
          </div>
        ) : <div className="shared-cur-message" role="status">공유 강의를 불러오는 중…</div>}
      </main>
    );
  }

  const { course, summary } = data;
  const paperCount = course.modules.reduce((sum, mod) =>
    sum + mod.topics.reduce((total, topic) => total + topic.papers.length, 0), 0);
  const location = new URLSearchParams({ course: summary.id });
  if (expanded) location.set('module', expanded);

  return (
    <main id="main" tabIndex={-1} className="shared-cur">
      {seo}
      <header className="shared-cur-header">
        <Link className="shared-cur-brand" to="/">
          <img src="/Jiphyeonjeon_llama.webp" alt="" width="34" height="34" />
          집현전
        </Link>
        <span>공유 커리큘럼 · 읽기 전용</span>
      </header>
      <div className="shared-cur-body">
        <section className="shared-cur-hero">
          <div className="curriculum-eyebrow">
            {[DIFFICULTY_LABEL[summary.difficulty] ?? summary.difficulty, summary.university, summary.instructor].filter(Boolean).join(' · ')}
          </div>
          <h1>{summary.name}</h1>
          {summary.description && <p>{summary.description}</p>}
          <div className="shared-cur-stats">총 {course.modules.length}주차 · 논문 {paperCount}편</div>
          {!!summary.prerequisites?.length && <p>선수 지식 · {summary.prerequisites.join(', ')}</p>}
          {signedIn && access === 'owned' ? (
            <Link className="curriculum-detail-action-btn primary" to={'/curriculum?' + location.toString()}>내 커리큘럼에서 열기 →</Link>
          ) : (
            <p className="shared-cur-access" role="status">
              {signedIn && access === 'checking' ? '내 커리큘럼에 있는 강의인지 확인 중입니다…'
                : signedIn && access === 'unknown' ? '내 강의 목록을 확인하지 못했습니다. 이 페이지에서는 읽기만 가능합니다.'
                  : '공유된 강의는 이 페이지에서 읽을 수 있습니다. 학습 진도는 저장되지 않습니다.'}
            </p>
          )}
        </section>
        <section className="shared-cur-syllabus" aria-labelledby="shared-syllabus-title">
          <h2 id="shared-syllabus-title">주차별 학습 자료</h2>
          {!course.modules.length && <p className="curriculum-empty">아직 등록된 주차가 없습니다.</p>}
          {course.modules.map((mod, index) => {
            const open = expanded === mod.id;
            const count = mod.topics.reduce((sum, topic) => sum + topic.papers.length, 0);
            return (
              <article key={mod.id} className="shared-cur-module">
                <h3>
                  <button className="shared-cur-module-header" aria-expanded={open} aria-controls={'lesson-' + index}
                    onClick={() => setExpanded(open ? null : mod.id)}>
                    <span className="curriculum-eyebrow">{mod.week}주차</span>
                    <span>{mod.title}</span>
                    <small>{count}편</small>
                    <span aria-hidden="true">{open ? '−' : '+'}</span>
                  </button>
                </h3>
                <div className="shared-cur-module-body" hidden={!open} id={'lesson-' + index}>
                  {mod.description && <p>{mod.description}</p>}
                  {!count && <p>이 주차에는 등록된 논문이 없습니다.</p>}
                  {mod.topics.map(topic => (
                    <section key={topic.id}>
                      <h4>{topic.title}</h4>
                      {topic.papers.map(paper => {
                        const href = paper.arxiv_id ? 'https://arxiv.org/abs/' + paper.arxiv_id
                          : paper.doi ? 'https://doi.org/' + paper.doi : null;
                        return (
                          <div key={paper.id} className="shared-cur-paper">
                            <h5>{paper.title}</h5>
                            <div className="shared-cur-paper-meta">
                              {[CATEGORY_LABEL[paper.category] ?? paper.category, paper.authors?.slice(0, 3).join(', '), paper.year, paper.venue].filter(Boolean).join(' · ')}
                            </div>
                            {paper.context && <p>{paper.context}</p>}
                            {href && <a href={href} target="_blank" rel="noopener noreferrer" aria-label={paper.title + ' 원문 정보 열기 (새 탭)'}>원문 정보 열기 ↗</a>}
                          </div>
                        );
                      })}
                    </section>
                  ))}
                </div>
              </article>
            );
          })}
          {!!course.reference_courses?.length && (
            <section className="shared-cur-refs">
              <h2>참고 강의</h2>
              {course.reference_courses.map((ref, index) => (
                <div key={index}>
                  {[ref.university, ref.course_code, ref.course_name].filter(Boolean).join(' · ')}
                  {ref.url && /^https?:\/\//i.test(ref.url) &&
                    <a href={ref.url} target="_blank" rel="noopener noreferrer" aria-label={ref.course_name + ' 강의 열기 (새 탭)'}>강의 열기 ↗</a>}
                </div>
              ))}
            </section>
          )}
        </section>
      </div>
    </main>
  );
}
