import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import HomeSidebar from '../components/home/HomeSidebar';
import { fetchMyConversations } from '../api/conversations';
import { fetchMyReviewSessions } from '../api/me';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value); },
  removeItem: (key: string) => { store.delete(key); },
});
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, userRole: 'user', setShowLoginModal: vi.fn(), logout: vi.fn() }),
}));
vi.mock('../api/conversations', () => ({ fetchMyConversations: vi.fn() }));
vi.mock('../api/me', () => ({ fetchMyReviewSessions: vi.fn() }));

const day = (n: number) => new Date(Date.UTC(2026, 11, 31 - n)).toISOString();
const threads = Array.from({ length: 20 }, (_, n) => ({
  id: `t${n}`, title: `연구 ${n}`, updated_at: day(n), turn_count: 1, last_intent: null,
}));
const review = { session_id: 'r1', status: 'processing', progress: null, num_papers: 2, created_at: day(15), title: '오래 걸리는 리뷰' };

function open(entry: string | { pathname: string; search?: string; state?: unknown } = '/', props = {}) {
  return render(<MemoryRouter initialEntries={[entry]}><HomeSidebar onNew={vi.fn()} onAsk={vi.fn()} {...props} /></MemoryRouter>);
}
const rows = () => within(screen.getByRole('region', { name: '최근 기록' })).queryAllByRole('listitem').map(row => row.textContent);

beforeEach(() => {
  store.clear();
  store.set('username', 'jiseong');
  vi.mocked(fetchMyConversations).mockReset().mockResolvedValue(threads as never);
  vi.mocked(fetchMyReviewSessions).mockReset().mockResolvedValue({ sessions: [review], total: 1 });
});

it('lists three places, the latest four records, and a review still running', async () => {
  open();
  await waitFor(() => expect(rows()).toHaveLength(4));
  expect(screen.queryByText('오래 걸리는 리뷰')).toBeNull();
  expect(await screen.findByRole('link', { name: /내 연구.*리뷰 1건 진행 중/ })).toBeVisible();
  const places = [...document.querySelectorAll('.ws-links a')].map(link => link.getAttribute('href'));
  expect(places).toEqual(['/mypage?library=lab', '/mypage?library=history', '/curriculum']);
  expect(screen.queryByRole('link', { name: '블로그' })).toBeNull();
});

it.each([['t19', '연구 19'], ['older-than-the-list', '예전 대화']])('always shows the open conversation (%s)', async (id, title) => {
  open('/c/' + id, { activeConversationId: id, activeConversationTitle: title });
  await screen.findByText('연구 0');
  expect(rows()).toHaveLength(4);
  const current = within(screen.getByRole('region', { name: '최근 기록' })).getByRole('link', { current: 'page' });
  expect(current).toHaveTextContent(title);
  expect(current).toHaveAttribute('href', '/c/' + id);
});

it('tells a failed history from an empty one and retries', async () => {
  vi.mocked(fetchMyConversations).mockRejectedValueOnce(new Error('offline'));
  vi.mocked(fetchMyReviewSessions).mockResolvedValue({ sessions: [], total: 0 });
  open();
  expect(screen.getByText('기록을 불러오는 중…')).toBeVisible();
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect(screen.queryByText(/아직 기록이 없어요/)).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByText('연구 0')).toBeVisible();
  await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
});

it('puts 내 기억 directly above the agent connection in the account menu', () => {
  open('/mypage/memory');
  fireEvent.click(screen.getByRole('button', { name: /계정 메뉴/ }));
  const link = screen.getByRole('link', { name: '내 기억' });
  expect(link).toHaveAttribute('href', '/mypage/memory');
  expect(link).toHaveAttribute('aria-current', 'page');
  expect(link.nextElementSibling).toHaveTextContent('에이전트 연결');
});

it('stays folded on the next page', () => {
  const first = open();
  fireEvent.click(screen.getByRole('button', { name: '사이드바 접기' }));
  first.unmount();
  open('/curriculum');
  expect(screen.getByRole('button', { name: '사이드바 열기' })).toHaveAttribute('aria-expanded', 'false');
});
