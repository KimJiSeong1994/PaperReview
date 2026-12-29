import { useCallback, useEffect, useRef, useState } from 'react';
import {
  deleteUser,
  getAdminUsers,
  updateUserRole,
  type AdminUser,
  type PendingCleanup,
  type AdminWindowDays,
} from '../api/client';
import AdminMembersReport from './AdminMembersReport';
import AdminIcon from './AdminIcon';
import './AdminMembers.css';

type ConfirmAction =
  | { kind: 'role'; user: AdminUser; nextRole: 'admin' | 'user' }
  | { kind: 'delete'; user: AdminUser }
  | { kind: 'cleanup'; user: PendingCleanup };

type ActionRecord = {
  id: number;
  kind: 'success' | 'warning' | 'error';
  title: string;
  detail: string;
  retry?: () => void;
};

const DELETION_STAGE_LABELS: Record<string, string> = {
  conversations: '대화', souls: '메모리·연구 프로필', bookmarks: '북마크',
  events_db: '리뷰 이벤트', rubric_db: '루브릭 프로필', profile_emb: '임베딩',
  papers_anonymize: '논문 익명화', blog_anonymize: '블로그 익명화',
  curriculum_anonymize: '커리큘럼 익명화', review_sessions_memory: '진행 중 리뷰',
  review_sessions_disk: '저장된 리뷰', mcp_analytics: 'MCP 사용 기록',
  recommendations: '추천 기록', account_authority: '계정 권한', audit_log: '감사 로그',
  analytics: '방문 분석', cleanup_busy: '다른 삭제 작업 진행 중', last_admin: '마지막 관리자 보호',
  cleanup_pending: '이전 삭제 작업 정리 대기', cannot_delete_self_as_admin: '현재 관리자 보호',
};

const time = (date: Date | null) => date?.toLocaleString('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
}) ?? null;

function failurePayload(error: unknown) {
  const response = (error as { response?: { status?: number; data?: unknown } })?.response;
  const body = response?.data && typeof response.data === 'object'
    ? response.data as { detail?: string; message?: string; partial_failures?: unknown; retryable?: boolean }
    : {};
  const partials = Array.isArray(body.partial_failures)
    ? body.partial_failures.filter((item): item is string => typeof item === 'string') : [];
  return {
    status: response?.status,
    detail: body.detail || body.message || (error instanceof Error ? error.message : '요청을 완료하지 못했습니다.'),
    partials,
    retryable: body.retryable === true,
  };
}

export default function AdminMembersWorkspace({ days }: { days: AdminWindowDays }) {
  const [pending, setPending] = useState<PendingCleanup[]>([]);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [confirmedAt, setConfirmedAt] = useState<Date | null>(null);
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
  const [busyUsername, setBusyUsername] = useState<string | null>(null);
  const [history, setHistory] = useState<ActionRecord[]>([]);
  const requestId = useRef(0);
  const recordId = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const currentUsername = (() => {
    try { return localStorage.getItem('username') || ''; } catch { return ''; }
  })();

  const addRecord = useCallback((record: Omit<ActionRecord, 'id'>) => {
    const entry = { ...record, id: ++recordId.current };
    setHistory(current => [entry, ...current].slice(0, 5));
  }, []);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setRefreshing(true);
    try {
      const data = await getAdminUsers();
      if (id !== requestId.current) return;
      if (!Array.isArray(data.users)) throw new Error('회원 목록 형식을 확인할 수 없습니다.');
      setUsers(data.users);
      setPending(data.pending_cleanup ?? []);
      setConfirmedAt(new Date());
      setError('');
    } catch (cause) {
      if (id !== requestId.current) return;
      setError(failurePayload(cause).detail);
    } finally {
      if (id === requestId.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void load(); });
    return () => { cancelled = true; requestId.current += 1; };
  }, [load]);

  useEffect(() => {
    if (!confirm) return;
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, [confirm]);

  const closeDialog = useCallback(() => {
    dialog.current?.close();
    setConfirm(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }, []);

  const ask = (action: ConfirmAction) => {
    trigger.current = document.activeElement as HTMLElement | null;
    setConfirm(action);
  };

  const executeRole = async (action: Extract<ConfirmAction, { kind: 'role' }>) => {
    closeDialog();
    setBusyUsername(action.user.username);
    try {
      await updateUserRole(action.user.username, action.nextRole, action.user.account_version);
      setUsers(current => current?.map(user => user.username === action.user.username
        ? { ...user, role: action.nextRole } : user) ?? null);
      addRecord({ kind: 'success', title: '권한 변경 완료',
        detail: `${action.user.username} · ${action.nextRole === 'admin' ? '관리자' : '일반 회원'}` });
    } catch (cause) {
      const failure = failurePayload(cause);
      addRecord({ kind: 'error', title: '권한 변경 실패', detail: failure.detail,
        retry: failure.status === 409 || failure.status === 404 ? undefined : () => ask(action) });
      if (failure.status === 409 || failure.status === 404) await load();
    } finally { setBusyUsername(null); }
  };

  const executeDelete = async (action: Exclude<ConfirmAction, {kind: 'role'}>) => {
    const user = action.user;
    closeDialog();
    setBusyUsername(user.username);
    try {
      const result = await deleteUser(user.username, user.account_version);
      const partials: string[] = Array.isArray(result?.partial_failures) ? result.partial_failures : [];
      if (!result?.success || partials.length) {
        const named = partials.map(key => DELETION_STAGE_LABELS[key] ?? key).join(', ') || '알 수 없는 단계';
        addRecord({ kind: 'warning', title: '계정 정리 미완료',
          detail: `${user.username} · ${named}. 계정 이름은 정리가 끝날 때까지 예약됩니다.`,
          retry: result?.retryable ? () => ask(action) : undefined });
      } else {
        addRecord({ kind: 'success', title: '계정 삭제 완료', detail: `${user.username}의 계정 자료를 정리했습니다.` });
      }
    } catch (cause) {
      const failure = failurePayload(cause);
      const named = failure.partials.map(key => DELETION_STAGE_LABELS[key] ?? key).join(', ');
      addRecord({ kind: failure.partials.length ? 'warning' : 'error',
        title: failure.partials.length ? '계정 정리 미완료' : '계정 삭제 실패',
        detail: `${user.username} · ${named || failure.detail}${failure.status ? ` (HTTP ${failure.status})` : ''}`,
        retry: failure.retryable ? () => ask(action) : undefined });
    } finally {
      setBusyUsername(null);
      await load();
    }
  };

  const confirmAction = confirm;
  const owned = confirmAction?.user;
  const roleChange = confirmAction?.kind === 'role';
  const cleanup = confirmAction?.kind === 'cleanup';
  const deleteSummary = owned && 'conversation_count' in owned
    ? `대화 ${owned.conversation_count}개, 메모리 ${owned.memory_count}개, 저장 자료 ${owned.bookmark_count}개, 프로젝트 ${owned.project_count ?? 0}개`
    : '';

  return <article className="visits-report admin-tabview admin-members-workspace" aria-labelledby="admin-members-title">
    <header className="admin-tab-head roster-heading" aria-busy={refreshing}>
      <h1 id="admin-members-title">회원</h1>
      <span className="admin-tab-range">{confirmedAt ? `마지막 확인 ${time(confirmedAt)} · 한국 시간` : '회원 목록 확인 전'}</span>
      <div className="admin-tools">
        <button type="button" className="ops-refresh" aria-label="회원 새로고침"
          title={refreshing ? '확인 중…' : '회원 새로고침'} onClick={() => void load()}
          disabled={refreshing || busyUsername !== null}>
          <AdminIcon name="refresh" size={17} />
        </button>
      </div>
    </header>
    {error && <div className="admin-members-load-error" role="alert">
      <div><strong>{users ? '새 회원 목록을 불러오지 못했습니다.' : '회원 목록을 불러오지 못했습니다.'}</strong>
        <p>{error}{users && confirmedAt ? ` · ${time(confirmedAt)} KST에 확인한 목록을 표시합니다.` : ''}</p></div>
      <button type="button" onClick={() => void load()}>다시 시도</button>
    </div>}
    {pending.length > 0 && <section className="admin-member-history" aria-label="정리 대기 계정">
      <h2>정리 대기 {pending.length}건</h2>
      <p>계정 사용은 중지됐습니다. 진행 중이던 작업이 끝난 뒤 남은 자료 정리를 다시 시도하세요.</p>
      <ul>{pending.map(user => <li className="is-warning" key={user.account_version}>
        <strong>{user.username}</strong>
        <button type="button" disabled={Boolean(error || busyUsername || refreshing)}
          onClick={() => ask({ kind: 'cleanup', user })}>자료 정리 재시도</button>
      </li>)}</ul>
    </section>}
    {history.length > 0 && <section className="admin-member-history" aria-live="polite" aria-labelledby="member-history-title">
      <h2 id="member-history-title">최근 관리 작업</h2>
      <p>이 화면을 연 동안의 결과만 표시합니다.</p>
      <ul>{history.map(item => <li key={item.id} className={`is-${item.kind}`}>
        <div><strong>{item.title}</strong><span>{item.detail}</span></div>
        {item.retry && <button type="button" disabled={Boolean(error || busyUsername || refreshing)} onClick={item.retry}>다시 확인하고 시도</button>}
      </li>)}</ul>
    </section>}

    {users === null && refreshing ? <div className="admin-loading">회원 정보를 불러오는 중...</div>
      : users === null ? null : <AdminMembersReport days={days} users={users} loading={false} snapshot={confirmedAt?.getTime()}
        currentUsername={currentUsername} busyUsername={busyUsername} mutationsDisabled={Boolean(error || busyUsername || refreshing)}
        onToggleRole={(username, role) => {
          const user = users.find(item => item.username === username);
          if (user) ask({ kind: 'role', user, nextRole: role === 'admin' ? 'user' : 'admin' });
        }}
        onDeleteUser={username => {
          const user = users.find(item => item.username === username);
          if (user) ask({ kind: 'delete', user });
        }} />}

    {confirmAction && <dialog ref={dialog} className="admin-member-dialog"
      aria-labelledby="admin-member-confirm-title"
      onCancel={event => { event.preventDefault(); closeDialog(); }}
      onClose={() => { if (confirm) setConfirm(null); requestAnimationFrame(() => trigger.current?.focus()); }}>
      <h2 id="admin-member-confirm-title">{roleChange ? '회원 권한 변경' : cleanup ? '자료 정리 재시도' : '계정 삭제'}</h2>
      {roleChange ? <p><strong>{owned?.username}</strong>의 권한을
        {' '}{confirmAction.nextRole === 'admin' ? '관리자로 승격' : '일반 회원으로 변경'}합니다.</p>
        : cleanup ? <p><strong>{owned?.username}</strong> 계정에 남은 자료를 정리합니다. 이 작업은 되돌릴 수 없습니다.</p>
        : <><p><strong>{owned?.username}</strong> 계정과 연결된 자료를 삭제합니다. 이 작업은 되돌릴 수 없습니다.</p>
          <p className="admin-member-dialog-summary">{deleteSummary}</p>
          <p>삭제가 일부 단계에서 멈추면 계정 이름을 예약하고 이 화면에 실패 단계를 표시합니다.</p></>}
      <div>
        <button type="button" autoFocus onClick={closeDialog}>취소</button>
        <button type="button" className={roleChange ? 'is-primary' : 'is-danger'}
          onClick={() => roleChange ? void executeRole(confirmAction) : void executeDelete(confirmAction)}>
          {roleChange ? '권한 변경' : cleanup ? '정리 재시도' : '계정 삭제'}
        </button>
      </div>
    </dialog>}
  </article>;
}
