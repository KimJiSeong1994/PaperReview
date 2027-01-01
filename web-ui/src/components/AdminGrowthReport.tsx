import { fetchAdminGrowthStats, type AdminGrowthStats, type AdminWindowDays } from '../api/client';
import { COLORS, fmt, kstDay, pct, useBlock } from './adminShared';
import { AdminChart, AdminSection, AdminTable, BlockBody, KpiTile } from './AdminUi';

function GrowthMetrics({ stats, compact }: { stats: AdminGrowthStats; compact: boolean }) {
  const { totals, activation, retention, measurement } = stats;
  const hasPending = retention.some(row => row.eligible === 0);
  return (
    <>
      <p className="growth-range">
        <span>{kstDay(stats.window.start)} — {kstDay(stats.window.end)} · 한국 시간</span>
        <span>일반 계정의 메시지 기준 · 관리자 제외</span>
      </p>
      <div className="admin-kpis admin-kpis--6" role="group" aria-label="사용자 성장 핵심 지표">
        <KpiTile label="활성 사용자" value={fmt(totals.active_users)} hint="메시지를 보낸 계정" />
        <KpiTile label="첫 이용 사용자" value={fmt(totals.new_users)} hint="기간 내 첫 메시지" />
        <KpiTile label="기존 이용 사용자" value={fmt(totals.returning_users)} hint="이전에도 메시지 작성" />
        <KpiTile label="여러 날 재사용" value={fmt(totals.repeat_users)} hint="서로 다른 2일 이상" />
        <KpiTile label="신규 가입" value={fmt(activation.signups)} hint="기간 내 가입한 계정" />
        <KpiTile label="24시간 첫 이용률" value={pct(activation.rate)} hint={`관찰 완료 ${fmt(activation.eligible)}명 기준`} />
      </div>
      {!compact && stats.active_evidence_projects != null && <p className="growth-footnote" role="note">
        선택 기간에 근거를 저장·수정하거나 판단을 추가한 프로젝트 <strong>{fmt(stats.active_evidence_projects)}개</strong> · 현재 일반 계정의 남아 있는 프로젝트 기준
      </p>}
      {!compact && <>
        <div className="growth-account-pair">
          <AdminSection title="일별 사용자" aside="첫 이용과 기존 이용">
            <AdminChart label="일별 첫 이용·기존 이용 사용자 추이" barmode="stack" data={[
              { type: 'bar', name: '첫 이용', x: stats.daily.map(row => row.date), y: stats.daily.map(row => row.new_users),
                marker: { color: COLORS.bar }, hovertemplate: '%{x|%m.%d} · 첫 이용 %{y:,}명<extra></extra>' },
              { type: 'bar', name: '기존 이용', x: stats.daily.map(row => row.date), y: stats.daily.map(row => row.returning_users),
                marker: { color: COLORS.barSoft }, hovertemplate: '%{x|%m.%d} · 기존 이용 %{y:,}명<extra></extra>' },
            ]} />
            <details className="growth-explainer">
              <summary>일별 상세 · {stats.daily.length}일</summary>
              <p>같은 계정도 이용한 날짜마다 집계되므로 일별 합과 기간 전체의 사용자 수는 다를 수 있습니다.</p>
              <AdminTable label="일별 사용자 이용" headings={['KST 날짜', '활성 사용자', '첫 이용', '기존 이용', '메시지']}>
                {[...stats.daily].reverse().map(row => <tr key={row.date}>
                  <th scope="row">{row.date}</th><td>{fmt(row.active_users)}</td><td>{fmt(row.new_users)}</td>
                  <td>{fmt(row.returning_users)}</td><td>{fmt(row.user_messages)}</td>
                </tr>)}
              </AdminTable>
            </details>
          </AdminSection>
          <AdminSection title="가입 후 첫 메시지" aside="가입 후 24시간">
            <div className="growth-activation">
              <strong>{pct(activation.rate)}</strong>
              <span>{activation.eligible ? `관찰 완료 ${fmt(activation.eligible)}명 중 ${fmt(activation.activated)}명` : '관찰이 끝난 계정이 없습니다.'}</span>
            </div>
            {activation.rate != null && <div className="growth-track" aria-hidden="true">
              <span style={{ width: `${activation.rate * 100}%` }} />
            </div>}
            <dl className="growth-breakdown" aria-label="가입에서 첫 메시지까지">
              <div><dt>가입</dt><dd>{fmt(activation.signups)}명</dd></div>
              <div><dt>관찰 완료</dt><dd>{fmt(activation.eligible)}명</dd></div>
              <div><dt>24시간 내 첫 메시지</dt><dd>{fmt(activation.activated)}명</dd></div>
              <div><dt>관찰 대기</dt><dd>{fmt(activation.pending)}명</dd></div>
            </dl>
            <p className="growth-footnote">대기 중 {fmt(activation.pending_activated)}명은 이미 메시지를 보냈습니다. 24시간이 지나야 비율에 포함합니다.</p>
          </AdminSection>
        </div>
        <AdminSection title="첫 이용 후 재방문" aside="다시 메시지를 보낸 계정">
          <AdminTable label="첫 이용 코호트 재방문율" headings={['재사용 시점', '관찰 완료', '재사용', '재방문율', '관찰 대기']}>
            {retention.map(row => <tr key={row.day}>
              <th scope="row">D{row.day}</th><td>{fmt(row.eligible)}</td><td>{fmt(row.returned)}</td>
              <td className={row.eligible ? 'growth-rate' : 'growth-unmeasured'}>{row.eligible === 0 ? '관찰 전' : pct(row.rate)}</td><td>{fmt(row.pending)}</td>
            </tr>)}
          </AdminTable>
          {hasPending && <p className="growth-footnote" role="note">
            {stats.window.days === 7
              ? 'D7은 28일 이상, D30은 90일을 선택하면 관찰할 수 있습니다.'
              : stats.window.days === 28
                ? 'D30을 확인하려면 90일을 선택하세요.'
                : '관찰 완료 계정이 없는 구간은 비율을 계산하지 않습니다.'}
          </p>}
        </AdminSection>
      </>}
      {measurement.unknown_signup_dates > 0 && <p className="growth-footnote" role="note">가입 시각을 확인할 수 없는 {fmt(measurement.unknown_signup_dates)}개 계정은 가입·활성화 집계에서 제외했습니다.</p>}
      <details className="growth-explainer growth-criteria">
        <summary>사용자 성장 집계 기준</summary>
        <p>첫 이용은 현재 보관된 첫 메시지를 기준으로 합니다. 빈 대화와 삭제된 계정·대화 이력은 제외하므로 실제 첫 이용일과 다를 수 있습니다.</p>
        <p>가입 후 24시간 관찰이 끝난 계정만 첫 이용률에 포함합니다. 대기 계정은 성공·실패 비율에서 모두 제외합니다.</p>
        <p>선택 기간에 처음 이용한 계정이 정확히 1일·7일·30일 뒤 다시 메시지를 보냈는지 확인합니다. 해당 날짜가 한국 시간으로 끝나야 관찰이 완료됩니다.</p>
        <p>방문 통계는 분석에 동의한 브라우저 표본이므로 계정 수와 나누어 전환율을 계산하지 않습니다.</p>
        <p>{measurement.first_activity_date ? `보관된 첫 기록일 · ${measurement.first_activity_date}` : '아직 이용 기록이 없습니다.'}</p>
      </details>
    </>
  );
}

export default function AdminGrowthReport({ days, compact = false }: { days: AdminWindowDays; compact?: boolean }) {
  const growth = useBlock(fetchAdminGrowthStats, days);
  return <section className="admin-growth-metrics" aria-label="사용자 이용·성장" aria-busy={growth.loading}>
    <BlockBody block={growth} label="사용자 성장 지표">{stats => <GrowthMetrics stats={stats} compact={compact} />}</BlockBody>
  </section>;
}
