import type { ResearchSource } from '../../types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import './HomeWorkspace.css';
import './ResearchHome.css';
import { useAuth } from '../../contexts/AuthContext';
import { RecommendationList } from './RecommendationList';
import HomeComposer from './HomeComposer';
import { Icon, Row, type IconName } from './HomeRow';
import HomeSidebar from './HomeSidebar';
import MascotFace from './MascotFace';
import GuestHome from './GuestHome';
import TrendsBlock from './TrendsBlock';
import { relativeLabel } from './homeTime';
import { readRecentSearches } from './recentSearches';
import { readShelf, writeShelf, type ShelvedDraft } from './shelvedDraft';
import { projectScope } from './useProjects';
import { useHomeData } from './useHomeData';
import { blogOrigin, type BlogOrigin } from '../../analytics/events';

interface HomeWorkspaceProps {
  attemptedQuery: string;
  busy?: boolean;
  onSearch: (query: string, reference?: ResearchSource, origin?: BlogOrigin) => void;
  guidanceMessage: string | null;
  guidanceSticky: boolean;
  onQueryChange: () => void;
}

const REVIEW_STATUS_LABEL: Record<string, string> = {
  analyzing: '진행 중',
  processing: '진행 중',
  completed: '완료',
  failed: '실패',
};

// Backend diagnostic codes for a thinner recommendation run, in the reader's words.
const DEGRADED_REASON_LABEL: Record<string, string> = {
  delivery_stale: '오늘 추천이 아직 갱신되지 않아 이전 목록을 보여드려요.',
  delivery_expired: '추천이 오래돼 새로 받아와야 해요.',
  no_eligible_candidates: '아직 추천할 만한 새 논문이 모이지 않았어요.',
  source_error: '일부 출처가 응답하지 않아 추천이 줄었어요.',
  limited_coverage: '오늘은 후보 범위가 좁아 추천이 적어요.',
  ranker_error: '추천 점수 계산에 문제가 있어 일부만 보여드려요.',
};
const describeDegradedReason = (code: string): string => (
  DEGRADED_REASON_LABEL[code] ?? '추천 일부를 불러오지 못했어요.'
);
const storedUsername = (): string | null => {
  try {
    return localStorage.getItem('username');
  } catch { return null; }
};


// Starter rows put an editable question in the composer instead of submitting it.
const STARTER_QUESTIONS: { text: string; meta: string; icon: IconName }[] = [
  { text: 'GraphRAG가 기존 RAG보다 나은 경우는 언제야?', meta: '비교 질문도 평소 말투 그대로 물어보면 돼요', icon: 'compare' },
  { text: '최근 장기 대화 기억 논문을 찾아서 핵심 내용 설명해줘', meta: '기간·조건도 문장으로 적으면 돼요', icon: 'search' },
];

/**
 * The home as a research workspace: history sidebar, one question over a
 * composer with today's picks beside it, then task and continue rows.
 */
function HomeWorkspace({
  attemptedQuery,
  busy,
  onSearch,
  guidanceMessage,
  guidanceSticky,
  onQueryChange,
}: HomeWorkspaceProps) {
  const { isAuthenticated, setShowLoginModal } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // Do not reuse the signed-out key when an authenticated identity is not yet available.
  const username = storedUsername();
  const draftOwner = isAuthenticated ? (username ? 'member:' + username : null) : 'guest';
  const data = useHomeData(isAuthenticated, draftOwner);
  const recentSearches = useMemo(() => {
    return draftOwner ? readRecentSearches() : [];
  }, [draftOwner]);
  const [activeDraft, setActiveDraft] = useState<{ query: string; source?: ResearchSource }>({ query: '' });
  const [resetKey, setResetKey] = useState(0);
  const [shelf, setShelf] = useState(() => readShelf(draftOwner));
  const locationDraft = (location.state as { researchDraft?: string } | null)?.researchDraft;
  // The history entry is cleared on mount. Keep attribution only in memory, for this owner
  // and only when the submitted text still contains the full imported question.
  const [blogDraft, setBlogDraft] = useState(() => {
    const from = location.state?.blogOrigin;
    const origin = from && blogOrigin(from.blog_slug, from.reading_mode);
    return origin && locationDraft ? { origin, text: locationDraft.trim() } : undefined;
  });
  const [handoff, setHandoff] = useState<ResearchSource | undefined>(() =>
    isAuthenticated && locationDraft ? location.state?.researchRef : undefined);
  const [draftSuggestion, setDraftSuggestion] = useState(() => {
    if (!locationDraft) return '';
    try {
      return sessionStorage.getItem(`jh.composerDraft:home:${draftOwner}`) ? locationDraft : '';
    } catch { return ''; }
  });
  // What the composer starts with: the last submitted query, or a starter row's question,
  // whichever changed last.
  const [draft, setDraft] = useState(() => {
    return draftSuggestion ? attemptedQuery : locationDraft || attemptedQuery;
  });
  const [seenAttempt, setSeenAttempt] = useState(attemptedQuery);
  const [seenOwner, setSeenOwner] = useState(draftOwner);
  if (seenOwner !== draftOwner) {
    setSeenOwner(draftOwner);
    setBlogDraft(undefined);
    setHandoff(undefined);
    setDraft('');
    setDraftSuggestion('');
    setShelf(readShelf(draftOwner));
    setResetKey(value => value + 1);
  }
  if (seenAttempt !== attemptedQuery) {
    setSeenAttempt(attemptedQuery);
    setDraft(attemptedQuery);
  }
  const now = useMemo(() => new Date(), []);

  useEffect(() => {
    if (!locationDraft) return;
    navigate(location.pathname, { replace: true, state: projectScope(location.state) ?? null });
  }, [location.pathname, location.state, locationDraft, navigate]);

  const latestThread = data.conversations[0];
  const threadDraft = (() => {
    if (!latestThread || !username) return '';
    try { return sessionStorage.getItem(`jh.composerDraft:reply:${username}:/c/${latestThread.id}`)?.trim(); }
    catch { return ''; }
  })();
  const lastSearch = latestThread ? null : recentSearches[0] ?? null;
  const latestReview = data.reviewSessions[0] ?? null;
  const eyebrow = latestThread ? '집현전 · 지난 연구 이어서' : lastSearch ? '집현전 · 지난 검색 이어서' : '집현전 · 다시 오셨군요';
  const recommendationItems = data.recommendations?.items?.slice(0, data.expanded ? 12 : 3) ?? [];
  const hasHistory = !!(latestThread || lastSearch || latestReview || data.bookmarks.length);
  const degradedCode = data.recommendations?.degraded_reasons?.[0] ?? null;
  const degradedReason = degradedCode ? describeDegradedReason(degradedCode) : null;
  const todayLabel = now.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });
  const latestRunLabel = data.recommendations?.latest_run_at
    ? `${relativeLabel(data.recommendations.latest_run_at, now)} 갱신`
    : null;

  const keepOnShelf = (drafts: ShelvedDraft[]) => setShelf(writeShelf(draftOwner, drafts));
  // Every replacement of the composer's content goes through here: it remounts the composer (and
  // focuses it), and sets aside whatever the new content would otherwise erase.
  const prefill = (text: string, source?: ResearchSource, question = '', kept = shelf) => {
    const key = `jh.composerDraft:home:${draftOwner}`;
    const { query, source: used } = activeDraft;
    if (!text.includes(query.trim()) || (used && (used.kind !== source?.kind || used.id !== source.id))) {
      let held = '';
      try { held = sessionStorage.getItem(key + ':question') ?? ''; } catch { /* Not a related-paper search. */ }
      keepOnShelf([{ query, source: used, question: held }, ...kept]);
    } else if (kept !== shelf) keepOnShelf(kept);
    setHandoff(source);
    try {
      sessionStorage.removeItem(key + ':source');
      if (question) sessionStorage.setItem(key + ':question', question);
      else sessionStorage.removeItem(key + ':question');
      if (text) sessionStorage.setItem(key, text);
      else sessionStorage.removeItem(key);
    } catch { /* The next mounted composer still receives the in-memory value. */ }
    setDraft(text);
    setResetKey(key => key + 1);
  };
  const startNewSearch = () => {
    // A question brought here but not yet taken up is kept too.
    prefill('', undefined, '', draftSuggestion ? [{ query: draftSuggestion, source: handoff }, ...shelf] : shelf);
    setDraftSuggestion('');
  };
  // Taking the shelved question back swaps it with whatever has been written since.
  const takeFromShelf = ([top, ...rest]: ShelvedDraft[]) => prefill(top.query, top.source, top.question, rest);
  const offerDraft = (text: string) => {
    const existing = composerRef.current?.value.trim();
    if (existing === text) { composerRef.current?.focus(); return; }
    if (existing || activeDraft.source) { setHandoff(undefined); setDraftSuggestion(text); }
    else prefill(text);
  };

  const composer = (
    <HomeComposer
      key={`${draftOwner}:${attemptedQuery}#${resetKey}`}
      inputRef={composerRef}
      busy={busy}
      onDraft={setActiveDraft}
      initialQuery={draft}
      initialReference={draftSuggestion ? undefined : handoff}
      draftKey={draftOwner ? `home:${draftOwner}` : undefined}
      onSearch={(query, reference) => {
        if (!reference && blogDraft && query.includes(blogDraft.text)) {
          onSearch(query, undefined, blogDraft.origin);
        } else if (reference) onSearch(query, reference);
        else onSearch(query);
      }}
      guidanceMessage={guidanceMessage}
      guidanceSticky={guidanceSticky}
      onQueryChange={onQueryChange}
      autoFocus={resetKey > 0}
      guest={!isAuthenticated}
      onSignIn={() => setShowLoginModal(true)}
      placeholder={!isAuthenticated && data.samples[0] ? `예) ${data.samples[0].question}` : undefined}
    />
  );
  const combinedDraft = [activeDraft.query, draftSuggestion].filter(Boolean).join(' ');
  const differentSources = handoff && activeDraft.source &&
    (handoff.kind !== activeDraft.source.kind || handoff.id !== activeDraft.source.id);
  const canCombine = !differentSources && !activeDraft.source?.search && Array.from(combinedDraft.trim()).length <= 2000;
  const suggestion = draftSuggestion ? (
    <aside className="research-draft-suggestion" aria-label="가져온 질문">
      <span><strong>가져온 질문</strong>{draftSuggestion}</span>
      {canCombine && <button type="button" disabled={busy} onClick={() => {
        prefill(combinedDraft, handoff ?? activeDraft.source);
        setDraftSuggestion('');
      }}>현재 초안에 추가</button>}
      {!canCombine && <small>{differentSources ? '두 초안의 근거가 달라요.' : activeDraft.source?.search
        ? '외부 검색어와 합치지 않아요.' : '합치면 질문 한도 2,000자를 넘어요.'}</small>}
      <button type="button" disabled={busy} onClick={() => {
        prefill(draftSuggestion, handoff);
        setDraftSuggestion('');
      }}>가져온 질문으로 교체</button>
      <button type="button" aria-label="가져온 질문 닫기" onClick={() => setDraftSuggestion('')}>×</button>
    </aside>
  ) : null;

  // One offer at a time: while a question is being brought in, `handoff` belongs to that one.
  const shelved = shelf.length > 0 && !draftSuggestion ? (
    <aside className="research-draft-suggestion" aria-label="보관한 초안">
      <span><strong>보관한 초안{shelf.length > 1 && ` ${shelf.length}개`}</strong>{shelf[0].query || shelf[0].source?.title}</span>
      <button type="button" disabled={busy} onClick={() => takeFromShelf(shelf)}>이어서 작성</button>
      <button type="button" aria-label="보관한 초안 삭제" onClick={() => keepOnShelf(shelf.slice(1))}>×</button>
    </aside>
  ) : null;
  const beside = <>{suggestion}{shelved}</>;

  const header = (
    <header className="ws-home-top">
      <strong>새 질문</strong>
      <Link to="/ko/introduce/"><Icon name="info" />소개</Link>
      {!isAuthenticated && <button type="button" aria-label="로그인 창 열기" onClick={() => setShowLoginModal(true)}>로그인</button>}
    </header>
  );

  if (!isAuthenticated) return (
    <div className="home-shell research-home-shell">
      <HomeSidebar onNew={startNewSearch} onAsk={offerDraft} reviewSessions={[]} />
      {header}
      <GuestHome composer={composer} samples={data.samples} draftSuggestion={beside} />
    </div>
  );

  return (
    <div className="home-shell research-home-shell">
      <HomeSidebar key={draftOwner} onNew={startNewSearch} onAsk={offerDraft} reviewSessions={data.reviewSessions}
        conversationList={data.conversations}
        historyStatus={data.historyLoading ? 'loading'
          : data.failedSections.some(section => section !== '저장 자료') ? 'error' : 'ready'}
        onRetryHistory={data.reloadHistory} />

      {header}
      <main id="main" className="home-main" aria-labelledby="home-title">
        <div className="home-main-inner">
          <div className="home-head">
            <div className="home-hero-top">
              <MascotFace size={28} className="home-mascot" />
              <p className="home-eyebrow">{eyebrow}</p>
            </div>
            <h1 id="home-title" className="home-title">오늘은 <span className="home-title-accent">어떤 논문</span>부터 볼까요?</h1>
            <p className="home-lead">주제나 논문 제목을 적으면 여러 소스에서 찾아 중복을 걷어내고, 근거까지 읽어 드려요.</p>
          </div>

          <div className="research-member-composer">
            {composer}
            {beside}
          </div>

          <section className="home-continue" aria-labelledby="home-continue" aria-busy={data.historyLoading}>
            <h2 id="home-continue" className="home-label">이어서 하기</h2>
            {data.historyLoading && <p className="home-empty">연구 기록을 불러오는 중…</p>}
            {!data.historyLoading && data.failedSections.length > 0 && (
              <div className="home-degraded" role="status">
                <span>{data.failedSections.join(' · ')} 기록을 불러오지 못했어요.</span>
                <button type="button" onClick={data.reloadHistory}>기록 다시 불러오기</button>
              </div>
            )}
            {hasHistory ? (
              <ul className="home-list">
                {latestThread && (
                  <Row lead={<Icon name="clock" />} label={latestThread.title || '제목 없는 대화'}
                    meta={threadDraft ? `작성 중 · ${threadDraft}` : `대화 이어서 보기 · ${relativeLabel(latestThread.updated_at, now)}`}
                    to={`/c/${encodeURIComponent(latestThread.id)}`} />
                )}
                {lastSearch && (
                  <Row
                    lead={<Icon name="clock" />}
                    label={<>{relativeLabel(lastSearch.at, now)} 검색 <em>{lastSearch.query}</em></>}
                    meta="같은 질문으로 새 검색을 준비합니다"
                    onClick={() => offerDraft(lastSearch.query)}
                  />
                )}
                {latestReview && (
                  <Row
                    lead={<Icon name="clock" />}
                    label={`${latestReview.title ? `${latestReview.title} ` : ''}딥리뷰 상태 보기`}
                    meta={[
                      REVIEW_STATUS_LABEL[latestReview.status] ?? latestReview.status,
                      relativeLabel(latestReview.created_at, now),
                      `${latestReview.num_papers}편`,
                    ].filter(Boolean).join(' · ')}
                    to={`/mypage?review=${encodeURIComponent(latestReview.session_id)}`}
                  />
                )}
                {data.bookmarks.length > 0 && (
                  <Row
                    lead={<Icon name="bookmark" />}
                    label="저장한 논문 열기"
                    meta={`저장 자료 ${data.bookmarks.length}건`}
                    to="/mypage?library=saved"
                  />
                )}
              </ul>
            ) : !data.historyLoading && !data.failedSections.length && (
              <p className="home-empty">아직 기록이 없어요. 첫 검색이 여기에 쌓입니다.</p>
            )}
          </section>

          {/* Examples are for a first visit; afterwards the reader's own work takes their place. */}
          {!hasHistory && !data.historyLoading && !data.failedSections.length && <section className="home-tasks" aria-labelledby="home-tasks">
            <h2 id="home-tasks" className="home-label">집현전에 이런 걸 맡겨 보세요</h2>
            <ul className="home-list">
              {STARTER_QUESTIONS.map(question => (
                <Row
                  key={question.text}
                  lead={<Icon name={question.icon} />}
                  label={question.text}
                  meta={question.meta}
                  onClick={() => offerDraft(question.text)}
                />
              ))}
              <Row
                lead={<Icon name="course" />}
                label="주제 입문 커리큘럼 짜기"
                meta="읽을 순서와 주차별 핵심 논문을 정합니다"
                to="/curriculum"
              />
            </ul>
          </section>}

          <p className="home-disclaimer">AI 리뷰도 틀릴 수 있어요. 중요한 주장은 원문 근거를 한 번 더 확인해 주세요.</p>
          <aside className="home-aside" aria-label="오늘의 추천" aria-busy={!data.recommendations && !data.recommendationsFailed}>
            <section>
              <h3 className="home-label">오늘의 추천 논문 · {todayLabel}</h3>
              {!data.recommendations && !data.recommendationsFailed && <p className="home-empty">추천을 불러오는 중…</p>}
              <RecommendationList key={data.recommendations?.run_id} items={recommendationItems}
                run={data.recommendations?.run_id} reload={data.reloadRecommendations} ask={offerDraft} />
              {(data.recommendations?.total_count ?? 0) > 3 && (
                <button type="button" className="home-expand-picks" aria-expanded={data.expanded}
                  onClick={() => data.expand(!data.expanded)}>{data.expanded ? '추천 접기' : '추천 전체 보기'}</button>
              )}
              {data.recommendations && recommendationItems.length === 0 && !degradedReason && !data.recommendationsFailed && (
                <p className="home-empty">아직 추천할 논문이 없어요. 관심 있는 논문을 저장하면 다음 추천에 참고해요.</p>
              )}
              {((data.recommendations?.total_count ?? 0) > recommendationItems.length || latestRunLabel) && (
                <p className="home-empty home-aside-note">
                  {[
                    (data.recommendations?.total_count ?? 0) > recommendationItems.length
                      && `오늘 추천 ${data.recommendations?.total_count}편 중 ${recommendationItems.length}편`,
                    latestRunLabel,
                  ].filter(Boolean).join(' · ')}
                </p>
              )}
              {(data.recommendationsFailed || degradedReason) && (
                <div className="home-degraded">
                  <span>{data.recommendationsFailed ? '추천을 불러오지 못했어요.' : degradedReason}</span>
                  <button type="button" onClick={data.reloadRecommendations}>다시 불러오기</button>
                </div>
              )}
            </section>

            <TrendsBlock />

            {data.posts.length > 0 && (
              <section>
                <h3 className="home-label">공개 리뷰 최신</h3>
                <ul className="home-list">
                  {data.posts.map(post => (
                    <Row key={post.slug} lead={<Icon name="doc" />} label={post.title} meta="논문 리뷰" to={`/blog/${post.slug}`} arrow={false} />
                  ))}
                </ul>
                <Link className="home-more" to="/blog">블로그 전체 보기 →</Link>
              </section>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}

export default HomeWorkspace;
