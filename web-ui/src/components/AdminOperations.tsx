import { Link } from 'react-router-dom';
import {
  fetchAdminConversationStats, fetchAdminGrowthStats, fetchAdminLlmUsage, fetchAdminDiagnostics,
  type AdminWindowDays,
} from '../api/client';
import { AdminChart, BlockError } from './AdminUi';
import { COLORS, fmt, kstTime, pct, ratio, useBlock } from './adminShared';

const diagnostics = (_days: AdminWindowDays, signal: AbortSignal) => fetchAdminDiagnostics(signal);
const answers = '/admin?tab=conversations#answer-quality';
const reviews = '/admin?tab=conversations#review-quality';
function Stat({ label, value, hint, to }: { label: string; value: string; hint: string; to: string }) {
  return <Link className="ops-stat" to={to}>
    <span>{label}<span aria-hidden="true">↗</span></span>
    <strong>{value}</strong>
    <small>{hint}</small>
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
  const notices: { title: string; detail: string; href: string }[] = [];
  if (storage.data?.account_ready === false) notices.push({
    title: '회원 저장소 준비 미완료', detail: '계정 서비스 상태 확인', href: '/admin?tab=system#diagnostics',
  });
  if (unreadable) notices.push({
    title: '데이터 조회 오류', detail: '테이블 ' + fmt(unreadable) + '개 확인 필요', href: '/admin?tab=system#diagnostics',
  });
  if (jobs && (jobs.failed || jobs.interrupted)) notices.push({
    title: '딥리뷰 실패·중단', detail: '실패 ' + fmt(jobs.failed) + '건 · 중단 ' + fmt(jobs.interrupted) + '건', href: reviews,
  });
  if (counts && counts.failed + counts.interrupted > 0) notices.push({
    title: '대화 응답 실패·중단', detail: fmt(counts.failed + counts.interrupted) + '건 · 문제 응답률 ' + pct(stats?.error_rate ?? null),
    href: '/admin?tab=conversations',
  });
  if (follow?.unresolved) notices.push({
    title: '근거 연결 확인 필요', detail: '지정한 자료와 대조되지 않은 요청 ' + fmt(follow.unresolved) + '건', href: answers,
  });
  if (jobs?.unknown) notices.push({ title: '결과 미확인 리뷰', detail: fmt(jobs.unknown) + '건 · 완료 여부 확인 필요', href: reviews });
  if (llm.data && (!llm.data.available || llm.data.ledger.malformed_lines)) notices.push({
    title: '모델 사용량 확인 필요', detail: llm.data.available ? '일부 기록 제외' : '원장 조회 불가', href: '/admin?tab=system',
  });

  return <section className="ops-summary" aria-label="연구 운영 요약">
    <div className="ops-meta">
      <span>최근 {days}일 · 오늘 집계 중 · 한국 시간</span>
      {storage.data?.checked_at && <Link to="/admin?tab=system#diagnostics">
        시스템 확인 {kstTime(storage.data.checked_at)} ↗
      </Link>}
    </div>
    <div className="ops-stats">
      <Stat label="활성 연구자" value={active ? fmt(active.active_users) + '명' : '—'} to="/admin?tab=growth"
        hint={active ? '첫 이용 ' + fmt(active.new_users) + '명 · 관리자 제외' : '일반 계정의 실제 메시지 기준'} />
      <Stat label="대화 응답 완료율" value={counts ? pct(ratio(counts.done, finished)) : '—'} to="/admin?tab=conversations"
        hint={counts ? fmt(finished) + '건 중 ' + fmt(counts.done) + '건 · 관리자 포함' : '취소·진행 제외'} />
      <Stat label="딥리뷰 완료율" value={jobs ? pct(ratio(jobs.completed, settled)) : '—'} to={reviews}
        hint={jobs ? '대화에서 종료 ' + fmt(settled) + '건 중 ' + fmt(jobs.completed) + '건' : '진행·상태 미확인 제외'} />
      <Stat label="모델 사용 토큰" value={usage ? fmt(usage.prompt_tokens + usage.completion_tokens) : '—'} to="/admin?tab=system"
        hint={usage ? '기록된 호출 ' + fmt(usage.calls) + '회 · 입력과 출력 합계' : '사용량 원장 기준'} />
    </div>
    {missing && <div className="ops-load-errors">
      <BlockError block={growth} label="연구자 집계" /><BlockError block={chat} label="대화 집계" />
      <BlockError block={llm} label="사용량" /><BlockError block={storage} label="저장소 진단" />
    </div>}
    <div className="ops-story">
      <section className="overview-panel ops-notices" aria-label="확인할 항목">
        <div className="overview-panel-head"><h2>확인할 항목</h2><span>{loading ? '확인 중' : fmt(notices.length) + '가지'}</span></div>
        {notices.map(item => <Link to={item.href} key={item.title}>
          <div><b>{item.title}</b><small>{item.detail}</small></div><span aria-hidden="true">→</span>
        </Link>)}
        {!notices.length && <p className="overview-empty" role="status">{loading ? '기록을 확인하고 있습니다.' : missing
          ? '일부 집계를 불러오지 못했습니다.' : '조회한 기록에서 확인이 필요한 항목이 없습니다.'}</p>}
      </section>
      <section className="overview-panel ops-trend">
        <div className="overview-panel-head"><h2>연구 활동</h2><Link to="/admin?tab=growth#research">연구 전환 보기 →</Link></div>
        {stats && stats.totals.user_turns > 0 ? <>
          <div className="ops-trend-total">사용자 메시지 <strong>{fmt(stats.totals.user_turns)}건</strong> · 관리자 포함</div>
          <AdminChart label="날짜별 연구 메시지 건수" height={158} showlegend={false} data={[{
            type: 'bar', name: '메시지', x: stats.daily.map(day => day.date), y: stats.daily.map(day => day.user_turns),
            marker: { color: stats.daily.map((_, i) => i === stats.daily.length - 1 ? COLORS.barSoft : COLORS.bar) },
            hovertemplate: '%{x}<br>메시지 %{y:,}건<extra></extra>',
          }]} />
        </> : <p className="overview-empty">{chat.loading ? '불러오는 중…' : chat.error ? '활동 기록 조회 불가' : '이 기간에 기록된 메시지가 없습니다.'}</p>}
      </section>
    </div>
    <div className="ops-evidence">
      <Link to={answers}>선택 자료 일치 <b>{follow ? pct(follow.exact_match_ratio) : '—'}</b>
        {follow && <small> 요청 {fmt(follow.requests)}건</small>}</Link>
      <Link to={reviews}>주장 완전 확인 <b>{stats ? pct(stats.reviews.verification.verified_ratio) : '—'}</b>
        {stats?.reviews.verification.verifiable_claims != null && <small> 검증 가능 {fmt(stats.reviews.verification.verifiable_claims)}개</small>}</Link>
    </div>
    <p className="admin-note">대화 완료율은 취소·진행 중을 제외합니다. 딥리뷰는 대화에서 시작해 완료·실패·중단된 작업만 셉니다. 자료 일치는 답변에 연결된 자료 번호가 같은지 확인하며, 답변의 정확도는 별도 평가합니다.</p>
  </section>;
}
