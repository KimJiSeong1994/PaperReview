import { Link } from 'react-router-dom';
import {
  fetchAdminConversationStats, fetchAdminGrowthStats, fetchAdminLlmUsage, fetchAdminDiagnostics,
  type AdminWindowDays,
} from '../api/client';
import AdminIcon from './AdminIcon';
import AdminActivityTrend from './AdminActivityTrend';
import { BlockError } from './AdminUi';
import { fmt, kstTime, pct, ratio, useBlock } from './adminShared';

const diagnostics = (_days: AdminWindowDays, signal: AbortSignal) => fetchAdminDiagnostics(signal);
const answers = '/admin?tab=conversations#answer-quality';
const reviews = '/admin?tab=conversations#review-quality';
type StatKind = 'members' | 'conversations' | 'review' | 'tokens';

function Stat({ kind, label, value, hint, to }: { kind: StatKind; label: string; value: string; hint: string; to: string }) {
  return <Link className="ops-stat" data-kind={kind} to={to}>
    <span className="ops-stat-label"><AdminIcon name={kind} size={18} />{label}<AdminIcon name="external" size={15} /></span>
    <strong>{value}</strong>
    <small>{hint}</small>
  </Link>;
}

function Evidence({ to, label, rate, detail }: { to: string; label: string; rate: number | null; detail?: string }) {
  return <Link to={to}>
    <svg width="47" height="47" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="20" fill="none" stroke="#edf0f5" strokeWidth="4" />
      {rate != null && rate > 0 && <circle cx="24" cy="24" r="20" fill="none" stroke="currentColor" strokeWidth="4"
        strokeLinecap="round" pathLength="100" strokeDasharray={rate * 100 + ' 100'} transform="rotate(-90 24 24)" />}
    </svg>
    <div><b>{label}</b><small>{detail || '표본 없음'}</small></div>
    <strong>{pct(rate)}</strong><AdminIcon name="more" size={16} />
  </Link>;
}

export default function AdminOperations({ days }: { days: AdminWindowDays }) {
  const growth = useBlock(fetchAdminGrowthStats, days);
  const chat = useBlock(fetchAdminConversationStats, days);
  const llm = useBlock(fetchAdminLlmUsage, days);
  const storage = useBlock(diagnostics, days);
  const stats = chat.data;
  const active = growth.data?.totals;
  const usage = llm.data?.available ? llm.data.totals : null;
  const counts = stats?.outcomes;
  const jobs = stats?.reviews.outcomes;
  const finished = counts ? counts.done + counts.failed + counts.interrupted : 0;
  const settled = jobs ? jobs.completed + jobs.failed + (jobs.interrupted ?? 0) : 0;
  const loading = growth.loading || chat.loading || llm.loading || storage.loading;
  const missing = growth.error || chat.error || llm.error || storage.error;
  const unreadable = Object.values(storage.data?.counts ?? {}).filter(n => n === -2).length;
  const follow = stats?.source_continuity;
  const notices: { icon: 'system' | 'conversations' | 'review' | 'tokens' | 'source'; title: string; detail: string; href: string }[] = [];
  if (storage.data?.account_ready === false) notices.push({
    icon: 'system', title: '회원 저장소 준비 미완료', detail: '계정 서비스 상태 확인', href: '/admin?tab=system#diagnostics',
  });
  if (unreadable) notices.push({
    icon: 'system', title: '데이터 조회 오류', detail: '테이블 ' + fmt(unreadable) + '개 확인 필요', href: '/admin?tab=system#diagnostics',
  });
  if (jobs && (jobs.failed || jobs.interrupted)) notices.push({
    icon: 'review', title: '딥리뷰 실패·중단', detail: '실패 ' + fmt(jobs.failed) + '건 · 중단 ' + fmt(jobs.interrupted) + '건', href: reviews,
  });
  if (counts && counts.failed + counts.interrupted > 0) notices.push({
    icon: 'conversations', title: '대화 응답 실패·중단', detail: fmt(counts.failed + counts.interrupted) + '건 · 문제 응답률 ' + pct(stats?.error_rate ?? null),
    href: '/admin?tab=conversations',
  });
  if (follow?.unresolved) notices.push({
    icon: 'source', title: '근거 연결 확인 필요', detail: '미완료 또는 불일치 ' + fmt(follow.unresolved) + '건', href: answers,
  });
  if (jobs?.unknown) notices.push({ icon: 'review', title: '결과 미확인 리뷰', detail: fmt(jobs.unknown) + '건 · 완료 여부 확인 필요', href: reviews });
  if (llm.data && (!llm.data.available || llm.data.ledger.malformed_lines)) notices.push({
    icon: 'tokens', title: '모델 사용량 확인 필요', detail: llm.data.available ? '일부 기록 제외' : '원장 조회 불가', href: '/admin?tab=system',
  });

  const verification = stats?.reviews.verification;
  return <section className="ops-summary" aria-label="연구 운영 요약">
    <div className="ops-stats">
      <Stat kind="members" label="활성 연구자" value={active ? fmt(active.active_users) + '명' : '—'} to="/admin?tab=growth"
        hint={active ? '첫 이용 ' + fmt(active.new_users) + '명 · 관리자 제외' : '일반 계정의 실제 메시지 기준'} />
      <Stat kind="conversations" label="대화 응답 완료율" value={counts ? pct(ratio(counts.done, finished)) : '—'} to="/admin?tab=conversations"
        hint={counts ? fmt(finished) + '건 중 ' + fmt(counts.done) + '건 완료' : '취소·진행 제외'} />
      <Stat kind="review" label="딥리뷰 완료율" value={jobs ? pct(ratio(jobs.completed, settled)) : '—'} to={reviews}
        hint={jobs ? '종료 ' + fmt(settled) + '건 중 ' + fmt(jobs.completed) + '건 완료' : '진행·상태 미확인 제외'} />
      <Stat kind="tokens" label="모델 사용 토큰" value={usage ? fmt(usage.prompt_tokens + usage.completion_tokens) : '—'} to="/admin?tab=system"
        hint={usage ? '호출 ' + fmt(usage.calls) + '회 · 입출력 합계' : '사용량 원장 기준'} />
    </div>
    {missing && <div className="ops-load-errors">
      <BlockError block={growth} label="연구자 집계" /><BlockError block={chat} label="대화 집계" />
      <BlockError block={llm} label="사용량" /><BlockError block={storage} label="저장소 진단" />
    </div>}
    <div className="ops-story">
      <section className="overview-panel ops-trend" aria-label="연구 활동 추이">
        {stats && stats.totals.user_turns > 0 ? <AdminActivityTrend stats={stats} /> : <>
          <h2>연구 활동</h2>
          <p className="overview-empty">{chat.loading ? '불러오는 중…' : chat.error ? '활동 기록 조회 불가' : '이 기간에 기록된 메시지가 없습니다.'}</p>
        </>}
        <div className="ops-trend-foot">
          <span>오늘 수치는 집계 중입니다.</span>
          <Link to="/admin?tab=growth#research">연구 전환 보기 <AdminIcon name="arrow" size={15} /></Link>
        </div>
      </section>
      <section className="overview-panel ops-notices" aria-label="확인할 항목">
        <div className="overview-panel-head"><h2>확인할 항목</h2>
          {loading ? <span>확인 중</span> : <span className="ops-notice-count">{fmt(notices.length)}</span>}
        </div>
        <div className="ops-notice-list">
          {notices.map(item => <Link to={item.href} key={item.title}>
            <span className="ops-issue-icon" data-kind={item.icon}><AdminIcon name={item.icon} size={18} /></span>
            <div><b>{item.title}</b><small>{item.detail}</small></div>
            <AdminIcon name="more" size={17} />
          </Link>)}
          {!notices.length && <p className="overview-empty" role="status">
            {!loading && !missing && <AdminIcon name="check" size={23} />}
            {loading ? '기록을 확인하고 있습니다.' : missing ? '일부 집계를 불러오지 못했습니다.' : '조회한 기록에서 확인이 필요한 항목이 없습니다.'}
          </p>}
        </div>
        <Link className="ops-last" to="/admin?tab=system#diagnostics">
          <span>시스템 진단</span>
          <small>{storage.data?.checked_at ? kstTime(storage.data.checked_at) + ' 확인' : '상태 확인'}</small>
          <AdminIcon name="arrow" size={15} />
        </Link>
      </section>
    </div>
    <div className="ops-evidence">
      <Evidence to={answers} label="선택 자료 일치" rate={follow?.exact_match_ratio ?? null}
        detail={follow && ('요청 ' + fmt(follow.requests) + '건 중 ' + fmt(follow.exact_matches) + '건')} />
      <Evidence to={reviews} label="주장 완전 확인" rate={verification?.verified_ratio ?? null}
        detail={verification?.verifiable_claims != null ? '검증 가능 ' + fmt(verification.verifiable_claims) + '개 중 ' + fmt(verification.verified) + '개' : undefined} />
    </div>
    <details className="ops-definitions">
      <summary><AdminIcon name="info" size={15} />집계 기준과 해석</summary>
      <p>대화 완료율은 관리자를 포함하며 취소·진행 중 응답을 제외합니다. 딥리뷰는 대화에서 시작한 완료·실패·중단 작업만 셉니다.
      자료 일치율은 질문과 답변 근거의 고유 번호를 대조합니다. 완전 확인률은 검증 가능한 주장 중 확인된 비율입니다.
      답변의 의미 정확도는 <Link to="/admin?tab=system#evaluations">모델 평가</Link>에서 별도로 확인하세요.</p>
    </details>
  </section>;
}
