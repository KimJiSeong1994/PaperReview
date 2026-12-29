import { useId, useMemo, useState } from 'react';
import { fetchAdminSoulStats } from '../api/client';
import type { AdminWindowDays, AdminUser } from '../api/client';
import AdminIcon from './AdminIcon';
import { fmt, kstDay, MEMORY_KIND_LABELS, useBlock } from './adminShared';
import { BlockBody } from './AdminUi';
import './AdminMembers.css';

const roleLabel = (role: string) => role === 'admin' ? '관리자' : '일반 회원';
const day = (iso?: string | null) => kstDay(iso ?? null)?.replaceAll('-', '.') ?? '—';

function MemorySummary({ days }: { days: AdminWindowDays }) {
  const souls = useBlock(fetchAdminSoulStats, days);
  return (
    <BlockBody block={souls} label="메모리 집계">
      {stats => <>
        <span>메모리 보유 <strong>{fmt(stats.accounts.with_memories)}명</strong></span>
        <span>연구 프로필 <strong>{fmt(stats.profiles.total)}개</strong></span>
        <details className="roster-memory">
          <summary>메모리 상세</summary>
          <div>
            <span>갱신 후 24시간이 지난 프로필 <b>{fmt(stats.profiles.stale_over_24h)}개</b></span>
            {stats.memories.by_kind.map(k =>
              <span key={k.kind}>{MEMORY_KIND_LABELS[k.kind] ?? k.kind} <b>{fmt(k.count)}</b></span>)}
          </div>
        </details>
      </>}
    </BlockBody>
  );
}

interface AdminMembersReportProps {
  /** The memory summary uses the admin's selected observation window. */
  days?: AdminWindowDays;
  users: AdminUser[];
  snapshot?: number;
  loading: boolean;
  currentUsername: string;
  onToggleRole: (username: string, currentRole: string) => void;
  onDeleteUser: (username: string) => void;
  busyUsername?: string | null;
  mutationsDisabled?: boolean;
}

const SORTS = {
  username: '계정명 순',
  joined: '가입 최근순',
  conversation: '최근 대화',
} as const;
type SortKey = keyof typeof SORTS;

const SCOPES = {
  all: '전체',
  admin: '관리자만',
  recent: '최근 30일 대화',
  inactive: '90일 이상 대화 없음',
  never: '대화 기록 없음',
} as const;
type ScopeKey = keyof typeof SCOPES;

export default function AdminMembersReport({
  days = 7,
  users,
  snapshot,
  loading,
  currentUsername,
  onToggleRole,
  onDeleteUser,
  busyUsername = null,
  mutationsDisabled = false,
}: AdminMembersReportProps) {
  const [openMember, setOpenMember] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortKey>('username');
  const [scope, setScope] = useState<ScopeKey>('all');
  const [mountedAt] = useState(() => Date.now());
  const now = snapshot ?? mountedAt;
  const panelIdBase = useId();

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const rows = users.filter((user) => {
      const last = Date.parse(user.last_conversation_at ?? '');
      const since = Date.parse(user.last_conversation_at || user.created_at);
      const inScope = scope === 'all'
        || (scope === 'admin' && user.role === 'admin')
        || (scope === 'recent' && last <= now && last >= now - 30 * 86_400_000)
        || (scope === 'inactive' && since <= now - 90 * 86_400_000)
        || (scope === 'never' && !user.last_conversation_at);
      return (!needle || user.username.toLowerCase().includes(needle)) && inScope;
    });
    const rank = (user: AdminUser) => Date.parse(
      (sort === 'conversation' ? user.last_conversation_at : user.created_at) ?? '',
    ) || 0;
    return [...rows].sort((a, b) =>
      (sort === 'username' ? 0 : rank(b) - rank(a)) || a.username.localeCompare(b.username),
    );
  }, [users, search, sort, scope, now]);

  const filtered = search.trim() !== '' || scope !== 'all';

  const resetFilters = () => {
    setSearch('');
    setScope('all');
  };

  if (loading) {
    return <div className="admin-loading">회원 정보를 불러오는 중...</div>;
  }
  if (users.length === 0) {
    return <div className="admin-empty">회원 데이터가 없습니다.</div>;
  }

  return (
    <section className="roster" aria-label="회원 목록">
      <div className="roster-summary" role="group" aria-label="회원 집계">
        <span>등록 회원 <strong>{fmt(users.length)}명</strong></span>
        <MemorySummary key={snapshot} days={days} />
      </div>
      <div className="roster-directory">
        <div className="roster-toolbar">
          <label className="roster-search">
            <AdminIcon name="search" />
            <input type="search" value={search} onChange={e => setSearch(e.target.value)}
              placeholder="계정 검색" aria-label="계정 검색" />
          </label>
          <select value={scope} onChange={e => setScope(e.target.value as ScopeKey)} aria-label="목록 범위">
            {Object.entries(SCOPES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <select value={sort} onChange={e => setSort(e.target.value as SortKey)} aria-label="정렬 기준">
            {Object.entries(SORTS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
        <div className="roster-filtered" role="status">
          {filtered && <>{fmt(users.length)}명 중 {fmt(visible.length)}명
            <button type="button" onClick={resetFilters}>검색·필터 초기화</button></>}
        </div>
        <div className="roster-grid roster-head" aria-hidden="true">
          <span>계정</span><span>역할</span><span>가입일</span><span>마지막 대화</span>
          <span>대화</span><span>메모리</span><span>저장 자료</span><span />
        </div>
        {visible.length === 0 ? <p className="roster-empty">조건에 맞는 회원이 없습니다.</p> :
          <ul>
            {visible.map((account, idx) => {
              const isOpen = openMember === account.username;
              const isSelf = account.username === currentUsername;
              const isBusy = busyUsername === account.username;
              const panelId = `${panelIdBase}-member-${idx}`;
              const rowLabel = [
                account.username,
                `권한 ${roleLabel(account.role)}`,
                account.conversation_count > 0 ? `대화 ${fmt(account.conversation_count)}` : null,
                account.memory_count > 0 ? `메모리 ${fmt(account.memory_count)}` : null,
              ].filter(Boolean).join(', ');
              return (
                <li key={account.username}>
                  <button type="button" className="roster-grid roster-row" aria-expanded={isOpen}
                    aria-controls={isOpen ? panelId : undefined} aria-label={rowLabel}
                    onClick={() => setOpenMember(isOpen ? null : account.username)}>
                    <span className="roster-identity">
                      <span className="roster-avatar" data-tone={account.username.charCodeAt(0) % 5} aria-hidden="true">
                        {account.username.charAt(0).toUpperCase()}
                      </span>
                      <span className="roster-primary">
                        <span className="roster-name">
                          <strong title={account.username}>{account.username}</strong>
                          {isSelf && <small>나</small>}
                        </span>
                        <span className="roster-mobile-summary">
                          {account.last_conversation_at ? `최근 대화 ${day(account.last_conversation_at)}` : '대화 기록 없음'}
                        </span>
                      </span>
                    </span>
                    <span className="roster-role" data-admin={account.role === 'admin'}>{roleLabel(account.role)}</span>
                    <span className="roster-joined">{day(account.created_at)}</span>
                    <span className="roster-last">{day(account.last_conversation_at)}</span>
                    <span className="roster-value">{fmt(account.conversation_count)}</span>
                    <span className="roster-value">{fmt(account.memory_count)}</span>
                    <span className="roster-value">{fmt(account.bookmark_count)}</span>
                    <svg className="roster-chevron" aria-hidden="true" viewBox="0 0 16 16" width="17" height="17">
                      <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                    </svg>
                  </button>
                  {isOpen && <section className="roster-expanded" id={panelId} aria-label={account.username + ' 회원 상세'}>
                    <div className="roster-info">
                      <strong>{account.username}</strong>
                      <p>대화 {fmt(account.conversation_count)}개 · 메모리 {fmt(account.memory_count)}개 · 저장 자료 {fmt(account.bookmark_count)}개
                        {account.project_count != null && <> · 연구 프로젝트 {fmt(account.project_count)}개</>}</p>
                      <p>가입 {day(account.created_at)} · 최근 대화 {day(account.last_conversation_at)} · 연구 프로필 갱신 {day(account.profile_updated_at)}</p>
                      {isSelf && <p>내 계정의 권한 변경과 삭제는 제한됩니다.</p>}
                    </div>
                    <div className="roster-actions">
                      <button type="button" aria-label={`${account.username} ${account.role === 'admin' ? '권한 해제' : '권한 승격'}`}
                        onClick={() => onToggleRole(account.username, account.role)}
                        disabled={isSelf || isBusy || mutationsDisabled}>
                        {isBusy ? '처리 중…' : account.role === 'admin' ? '관리자 권한 해제' : '관리자로 승격'}
                      </button>
                      <button type="button" className="roster-delete" aria-label={account.username + ' 계정 삭제'}
                        onClick={() => onDeleteUser(account.username)}
                        disabled={isSelf || isBusy || mutationsDisabled}>계정 삭제</button>
                    </div>
                  </section>}
                </li>
              );
            })}
          </ul>}
      </div>
    </section>
  );
}
