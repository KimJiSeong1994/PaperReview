import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { getBookmarks } from '../../api/bookmarks';
import { fetchMyConversations } from '../../api/conversations';
import { fetchMyReviewSessions, type ReviewSessionSummary } from '../../api/me';
import type { ConversationSummary } from '../../types';
import type { Bookmark } from '../mypage/types';
import HomeSidebar from './HomeSidebar';
import { Icon, Row } from './HomeRow';
import { relativeLabel } from './homeTime';
import { pinnedThreads } from './pins';
import './HomeWorkspace.css';

const views = { history: '이전 대화', saved: '저장한 논문', reviews: '딥리뷰' };
const states: Record<string, string> = { processing: '진행 중', analyzing: '진행 중', completed: '완료', failed: '실패' };

export default function ResearchLibrary() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const current = params.get('library');
  const view = current === 'saved' || current === 'reviews' ? current : 'history';
  const [threads, setThreads] = useState<ConversationSummary[]>([]);
  const [saved, setSaved] = useState<Bookmark[]>([]);
  const [reviews, setReviews] = useState<ReviewSessionSummary[]>([]);
  const [failures, setFailures] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.allSettled([fetchMyConversations(100, signal), getBookmarks(), fetchMyReviewSessions(20, signal)])
      .then(([history, bookmarks, reports]) => {
        if (signal.aborted) return;
        const failed: string[] = [];
        if (history.status === 'fulfilled') setThreads(history.value);
        else failed.push('history');
        if (bookmarks.status === 'fulfilled') setSaved(bookmarks.value?.bookmarks ?? []);
        else failed.push('saved');
        if (reports.status === 'fulfilled') setReviews(reports.value.sessions);
        else failed.push('reviews');
        setFailures(failed);
        setLoading(false);
      });
    return () => controller.abort();
  }, [attempt]);

  const pins = pinnedThreads();
  const ordered = [...threads].sort((a,b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)));
  const counts = { history: threads.length, saved: saved.length, reviews: reviews.length };
  return (
    <div className="home-shell">
      <HomeSidebar onNew={() => navigate('/')} onAsk={researchDraft => navigate('/', { state: { researchDraft } })}
        conversationList={threads.slice(0, 20)} reviewSessions={reviews.slice(0, 5)} />
      <main id="main" className="ws-library">
        <div className="ws-library-inner">
          <div className="ws-library-head"><h1>내 연구</h1><Link to="/"><Icon name="search" />논문 찾기</Link></div>
          <p>저장한 대화와 논문, 딥리뷰를 다시 열어보세요.</p>
          <nav aria-label="연구 자료 분류" className="ws-views">
            {Object.entries(views).map(([name, title]) => (
              <Link key={name} to={`/mypage?library=${name}`} aria-current={name === view ? 'page' : undefined}>
                {title} {!loading && !failures.includes(name) && <span>{counts[name as keyof typeof views]}</span>}
              </Link>
            ))}
          </nav>
          {loading ? <p role="status">불러오는 중…</p> : failures.includes(view) ? (
            <div role="alert">목록을 불러오지 못했습니다. <button type="button" onClick={() => {
              setLoading(true); setAttempt(value => value + 1);
            }}>다시 시도</button></div>
          ) : counts[view] === 0 ? <p>아직 {views[view]} 항목이 없습니다.</p> : (
            <ul className="home-list">
              {view === 'history' && ordered.map(item => (
                <Row key={item.id} to={`/c/${encodeURIComponent(item.id)}`} label={item.title}
                  lead={<Icon name={pins.includes(item.id) ? 'bookmark' : 'chat'} />}
                  meta={`${pins.includes(item.id) ? '고정 · ' : ''}${relativeLabel(item.updated_at)} · 메시지 ${item.turn_count}개`} />
              ))}
              {view === 'saved' && saved.map(item => (
                <Row key={item.id} to={`/mypage?bookmark=${encodeURIComponent(item.id)}`} label={item.title}
                  lead={<Icon name="bookmark" />} meta={`${item.topic || '북마크'} · ${item.num_papers}편 · ${relativeLabel(item.created_at)}`} />
              ))}
              {view === 'reviews' && reviews.map(item => (
                <Row key={item.session_id} to={`/mypage?review=${encodeURIComponent(item.session_id)}`}
                  label={item.title || `딥리뷰 ${item.num_papers}편`} lead={<Icon name="review" />}
                  meta={`${states[item.status] ?? '상태 확인'} · ${relativeLabel(item.created_at)}`} />
              ))}
            </ul>
          )}
          <div className="ws-library-foot">
            <span>{view === 'reviews' ? '최근 딥리뷰 20개까지 표시합니다.' : view === 'history' ? '최근 대화 100개까지 표시합니다.' : '저장한 논문과 리포트를 포함합니다.'}</span>
            <Link to="/mypage">북마크와 메모 관리 →</Link>
          </div>
        </div>
      </main>
    </div>
  );
}
