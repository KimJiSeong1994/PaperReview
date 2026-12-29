import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdminMembersWorkspace from '../components/AdminMembersWorkspace';
import { deleteUser, getAdminUsers, updateUserRole } from '../api/client';

vi.mock('../api/client', async () => ({
  ...await vi.importActual<typeof import('../api/client')>('../api/client'),
  getAdminUsers: vi.fn(), updateUserRole: vi.fn(), deleteUser: vi.fn(),
  fetchAdminSoulStats: vi.fn(() => new Promise(() => {})),
}));

const ALICE = {
  username: 'alice', role: 'admin', created_at: '2025-01-01T00:00:00Z', bookmark_count: 1,
  conversation_count: 3, last_conversation_at: '2026-11-02T09:00:00Z', memory_count: 5,
  profile_updated_at: '2026-11-01T09:00:00Z',
};
const BOB = { ...ALICE, account_version: 'bob-v1', username: 'bob', role: 'user', bookmark_count: 4, conversation_count: 7 };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'username' ? 'alice' : null });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); };
  vi.mocked(getAdminUsers).mockResolvedValue({ users: [ALICE, BOB] });
  vi.mocked(updateUserRole).mockResolvedValue({ success: true });
  vi.mocked(deleteUser).mockResolvedValue({ success: true, partial_failures: [] });
});

afterEach(() => vi.unstubAllGlobals());

describe('AdminMembersWorkspace', () => {
  it('distinguishes an initial load failure from an empty account list and retries', async () => {
    vi.mocked(getAdminUsers).mockRejectedValueOnce({ response: { status: 503, data: { detail: 'authority unavailable' } } });
    render(<AdminMembersWorkspace days={7} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('회원 목록을 불러오지 못했습니다');
    expect(screen.queryByText('회원 데이터가 없습니다.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('button', { name: /^bob,/ })).toBeInTheDocument();
    expect(getAdminUsers).toHaveBeenCalledTimes(2);
  });

  it('keeps a labelled stale snapshot and offers manual refresh', async () => {
    render(<AdminMembersWorkspace days={7} />);
    await screen.findByRole('button', { name: /^bob,/ });
    vi.mocked(getAdminUsers).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: '회원 새로고침' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('확인한 목록을 표시합니다');
    fireEvent.click(screen.getByRole('button', { name: /^bob,/ }));
    expect(screen.getByRole('button', { name: 'bob 권한 승격' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'bob 계정 삭제' })).toBeDisabled();
  });

  it('requires explicit confirmation and reports role success or failure', async () => {
    render(<AdminMembersWorkspace days={7} />);
    fireEvent.click(await screen.findByRole('button', { name: /^bob,/ }));
    const trigger = await screen.findByRole('button', { name: 'bob 권한 승격' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: '회원 권한 변경' });
    expect(dialog).toHaveTextContent('관리자로 승격');
    fireEvent.click(within(dialog).getByRole('button', { name: '권한 변경' }));
    expect(await screen.findByText('권한 변경 완료')).toBeInTheDocument();
    expect(updateUserRole).toHaveBeenCalledWith('bob', 'admin', 'bob-v1');

    vi.mocked(updateUserRole).mockRejectedValueOnce({ response: { status: 503, data: { detail: '권한 저장소 오류' } } });
    fireEvent.click(screen.getByRole('button', { name: 'bob 권한 해제' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '권한 변경' }));
    expect(await screen.findByText('권한 변경 실패')).toBeInTheDocument();
    expect(screen.getByText('권한 저장소 오류')).toBeInTheDocument();
  });

  it('preserves structured deletion stages from a 503 and retries only on click', async () => {
    vi.mocked(deleteUser)
      .mockRejectedValueOnce({ response: { status: 503, data: {
        message: 'Partial deletion', partial_failures: ['review_sessions_disk', 'analytics'], retryable: true,
      } } })
      .mockResolvedValueOnce({ success: true, partial_failures: [] });
    render(<AdminMembersWorkspace days={7} />);
    fireEvent.click(await screen.findByRole('button', { name: /^bob,/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'bob 계정 삭제' }));
    const dialog = screen.getByRole('dialog', { name: '계정 삭제' });
    expect(dialog).toHaveTextContent('대화 7개, 메모리 5개, 저장 자료 4개');
    fireEvent.click(within(dialog).getByRole('button', { name: '계정 삭제' }));
    expect(await screen.findByText('계정 정리 미완료')).toBeInTheDocument();
    expect(screen.getByText(/저장된 리뷰, 방문 분석/)).toBeInTheDocument();
    expect(deleteUser).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '다시 확인하고 시도' }));
    expect(deleteUser).toHaveBeenCalledTimes(1);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '계정 삭제' }));
    await waitFor(() => expect(deleteUser).toHaveBeenCalledTimes(2));
  });

  it('shows unresolved cleanup on a new visit and retries the exact confirmed account', async () => {
    vi.mocked(getAdminUsers).mockResolvedValueOnce({ users: [ALICE],
      pending_cleanup: [{ username: 'bob', account_version: 'v-old' }] });
    render(<AdminMembersWorkspace days={7} />);
    fireEvent.click(await screen.findByRole('button', { name: '자료 정리 재시도' }));
    expect(deleteUser).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '정리 재시도' }));
    await waitFor(() => expect(deleteUser).toHaveBeenCalledWith('bob', 'v-old'));
    await waitFor(() => expect(screen.queryByText('정리 대기 1건')).toBeNull());
  });

  it('uses a native modal and restores focus after cancellation', async () => {
    render(<AdminMembersWorkspace days={7} />);
    fireEvent.click(await screen.findByRole('button', { name: /^bob,/ }));
    const trigger = await screen.findByRole('button', { name: 'bob 계정 삭제' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toHaveAttribute('open');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });
});
