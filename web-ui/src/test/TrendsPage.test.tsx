import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/base';
import TrendsPage from '../components/TrendsPage';
import TrendsBlock from '../components/home/TrendsBlock';

// jsdom's default localStorage is broken in this setup (see AdminPage.members.test);
// use the same in-memory shim the analytics tests rely on.
const storage = new Map<string, string>();
const storageShim = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, String(value)); },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => storage.clear(),
  key: (index: number) => [...storage.keys()][index] ?? null,
  get length() { return storage.size; },
};
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storageShim });
Object.defineProperty(window, 'localStorage', { configurable: true, writable: true, value: storageShim });

const auth = vi.hoisted(() => ({ isAuthenticated: false, setShowLoginModal: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../components/home/HomeSidebar', () => ({ default: () => null }));
vi.mock('../api/base', () => ({ api: { get: vi.fn() } }));

const paper = (id: string, field: string, summary_ko: string | null = null) => ({
  arxiv_id: id, title: `Paper ${id}`, authors: ['Kim', 'Lee'], abstract: `Abstract ${id}`, published_date: '2026-12-31', field, summary_ko,
});
const trends = (over = {}) => ({
  generated_at: new Date().toISOString(), fields: [{ code: 'cs.AI', label: 'AI' }, { code: 'cs.RO', label: '로봇' }],
  items: [paper('1', 'cs.AI', '첫 논문 설명이다.'), paper('2', 'cs.RO'), paper('3', 'cs.AI'), paper('4', 'cs.RO', '넷째 논문 설명이다.')],
  ...over,
});
const answer = (data: unknown) => vi.mocked(api.get).mockResolvedValue({ data });
const Where = () => { const at = useLocation(); return <output>{at.pathname + at.search}|{at.state?.researchDraft}</output>; };
const open = (entry = '/trends') => render(<MemoryRouter initialEntries={[entry]}><TrendsPage /><Where /></MemoryRouter>);

beforeEach(() => { localStorage.clear(); vi.mocked(api.get).mockReset(); auth.setShowLoginModal.mockReset(); });

it('filters by field in the address and hands a question over without sending it', async () => {
  answer(trends());
  open('/trends?field=cs.RO');
  expect(await screen.findAllByRole('listitem')).toHaveLength(2);
  expect(screen.getByRole('button', { name: '로봇' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('Abstract 2', { selector: '.trends-abstract' })).toHaveAttribute('lang', 'en');
  fireEvent.click(screen.getByRole('button', { name: '전체' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(4);
  expect(screen.getByText('첫 논문 설명이다.')).toBeVisible();
  expect(screen.queryByText(/가져오지 못했어요/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '질문 작성 · Paper 1' }));
  expect(screen.getByText(/^\/\|「Paper 1」\(arXiv:1\)/)).toBeVisible();
});

it('asks a guest to sign in before saving', async () => {
  answer(trends());
  open();
  fireEvent.click(await screen.findByRole('button', { name: '로그인 후 논문 저장 · Paper 1' }));
  expect(auth.setShowLoginModal).toHaveBeenCalledWith(true);
});

it('tells failure, an empty list and an old list apart', async () => {
  vi.mocked(api.get).mockRejectedValueOnce(new Error('offline'));
  answer(trends({ generated_at: '2026-12-01T00:00:00Z' }));
  const page = open();
  fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
  expect(await screen.findByText(/12월 1일에 모은 목록이에요/)).toBeVisible();
  page.unmount();
  answer({ generated_at: null, fields: [], items: [] });
  open();
  expect(await screen.findByText('아직 모은 논문이 없어요.')).toBeVisible();
});

it('shows the three the server chose for the home', async () => {
  answer(trends({ items: [paper('1', 'cs.AI')] }));
  const first = render(<MemoryRouter><TrendsBlock /></MemoryRouter>);
  const block = within(await screen.findByRole('region', { name: /연구 동향/ }));
  expect(block.getAllByRole('listitem')).toHaveLength(1);
  expect(api.get).toHaveBeenCalledWith('/api/trends', expect.objectContaining({ params: { home: true } }));
  expect(block.getByRole('link', { name: '연구 동향 전체 보기' })).toHaveAttribute('href', '/trends');
  first.unmount();
  answer(trends({ items: [paper('4', 'cs.RO', '사람이 고친 설명이다.')] }));
  render(<MemoryRouter><TrendsBlock /></MemoryRouter>);
  expect(await screen.findByText('사람이 고친 설명이다.')).toBeVisible();
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

it.each([
  ['without a list', { generated_at: null, fields: [], items: [] }],
  ['when the list is old', trends({ generated_at: '2026-12-01T00:00:00Z' })],
])('takes no room on the home %s', async (_, data) => {
  answer(data);
  const { container } = render(<MemoryRouter><TrendsBlock /></MemoryRouter>);
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
});

it('marks papers added since the last visit, and keeps the marks on reload', async () => {
  answer(trends({ generated_at: '2027-01-01T00:00:00Z' }));
  open().unmount();
  await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
  const first = open();
  await screen.findAllByRole('listitem');
  expect(screen.queryByText('새 논문')).toBeNull();
  first.unmount();
  answer({ generated_at: null, fields: [], items: [] });
  const empty = open();
  await screen.findByText('아직 모은 논문이 없어요.');
  empty.unmount();
  answer(trends({ generated_at: '2027-01-02T00:00:00Z', items: [paper('5', 'cs.AI'), paper('1', 'cs.AI')] }));
  for (let visit = 0; visit < 2; visit += 1) {
    const page = open();
    expect(await screen.findAllByText('새 논문')).toHaveLength(1);
    expect(screen.getByText('2편 · 새 논문 1편')).toBeVisible();
    page.unmount();
  }
});

it('finds within the list, opens the abstract and shows long lists in parts', async () => {
  answer(trends({ items: Array.from({ length: 35 }, (_, i) => paper(`p${i}`, 'cs.AI', i ? null : '첫 논문 설명이다.')) }));
  open();
  expect(await screen.findAllByRole('listitem')).toHaveLength(30);
  expect(screen.getAllByText('초록 보기')[0].closest('details')).toHaveTextContent('Abstract p0');
  fireEvent.click(screen.getByRole('button', { name: /더 보기 · 5편 남음/ }));
  expect(screen.getAllByRole('listitem')).toHaveLength(35);
  const box = screen.getByRole('searchbox', { name: '목록에서 찾기' });
  fireEvent.change(box, { target: { value: 'ABSTRACT p34' } });
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  fireEvent.change(box, { target: { value: 'quantum' } });
  fireEvent.click(screen.getByRole('button', { name: '집현전에서 찾아보기' }));
  expect(screen.getByText('/|quantum')).toBeVisible();
});
