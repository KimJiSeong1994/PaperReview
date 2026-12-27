import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ResearchLibrary from '../components/home/ResearchLibrary';
import { exportSources } from '../components/conversation/exportSources';
import { paperOverview } from '../components/conversation/paperOverview';
import SavePaperButton, { SavePaperProvider } from '../components/conversation/SavePaperButton';
import { getBookmarks, getBookmarkDetail, saveBookmarkFromPaper } from '../api/bookmarks';
import type { Paper } from '../types';

const auth = vi.hoisted(() => ({ isAuthenticated: true, setShowLoginModal: vi.fn(), userRole: 'user', logout: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../api/bookmarks', () => ({
  getBookmarks: vi.fn(), getBookmarkDetail: vi.fn(), saveBookmarkFromPaper: vi.fn(),
}));
vi.mock('../api/conversations', () => ({ fetchMyConversations: vi.fn().mockResolvedValue([
  { id: 'thread-42', title: '내 연구 기록', updated_at: '2026-10-15', turn_count: 6 },
]) }));
vi.mock('../api/curriculum', () => ({ fetchCurricula: vi.fn().mockResolvedValue({ curricula: [] }) }));
vi.mock('../api/me', () => ({ fetchMyReviewSessions: vi.fn().mockResolvedValue({ sessions: [
  { session_id: 'rev-a', title: '첫 리뷰', status: 'completed', num_papers: 3, created_at: '2026-10-12' },
  { session_id: 'rev-b', title: '둘째 리뷰', status: 'completed', num_papers: 2, created_at: '2026-10-13' },
] }) }));
const papers: Paper[] = ['Alpha', 'Beta', 'Gamma'].map((title, index) =>
  ({ doc_id: 'r' + index, title, authors: ['Ji Kim'], year: 2026, doi: '10.120/example' + index }));

beforeEach(() => {
  vi.clearAllMocks();
  auth.isAuthenticated = true;
  vi.mocked(getBookmarks).mockResolvedValue({ bookmarks: [{ id: 'bk1', title: 'Alpha', num_papers: 1, session_id: '', created_at: '', topic: '논문' }] });
});
describe('research workspace', () => {
  it('opens the saved thread, each named review and the selected bookmark by identity', async () => {
    render(<MemoryRouter initialEntries={['/mypage?library=history']}><ResearchLibrary /></MemoryRouter>);
    const page = within(screen.getByRole('main'));
    expect(await page.findByRole('link', { name: /내 연구 기록/ })).toHaveAttribute('href', '/c/thread-42');
    const tabs = within(page.getByRole('navigation', { name: '연구 자료 분류' }));
    fireEvent.click(tabs.getByRole('link', { name: /딥리뷰/ }));
    expect(page.getByRole('link', { name: /첫 리뷰/ })).toHaveAttribute('href', '/mypage?review=rev-a');
    expect(page.getByRole('link', { name: /둘째 리뷰/ })).toHaveAttribute('href', '/mypage?review=rev-b');
    fireEvent.click(tabs.getByRole('link', { name: /저장한 논문/ }));
    expect(page.getByRole('link', { name: /Alpha/ })).toHaveAttribute('href', '/mypage?bookmark=bk1');
  });

  it('reuses an existing matched paper and prevents double submission', async () => {
    vi.mocked(getBookmarkDetail).mockResolvedValue({ papers: [papers[0]] });
    vi.mocked(saveBookmarkFromPaper).mockResolvedValue({ id: 'bk2' });
    render(<MemoryRouter><SavePaperProvider onLogin={vi.fn()}>
      <SavePaperButton paper={papers[0]} /><SavePaperButton paper={papers[1]} />
    </SavePaperProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /논문 저장 · Alpha/ }));
    expect(await screen.findByRole('link', { name: /저장한 논문 열기 · Alpha/ })).toHaveAttribute('href', '/mypage?bookmark=bk1');
    expect(saveBookmarkFromPaper).not.toHaveBeenCalled();
    const save = screen.getByRole('button', { name: /논문 저장 · Beta/ });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(saveBookmarkFromPaper).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('link', { name: /저장한 논문 열기 · Beta/ })).toHaveAttribute('href', '/mypage?bookmark=bk2');
  });

  it('gates guest saves before requesting private data', () => {
    auth.isAuthenticated = false;
    const close = vi.fn();
    render(<MemoryRouter><SavePaperProvider onLogin={close}><SavePaperButton paper={papers[0]} /></SavePaperProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /로그인 후 논문 저장/ }));
    expect(close).toHaveBeenCalledOnce();
    expect(auth.setShowLoginModal).toHaveBeenCalledWith(true);
    expect(getBookmarks).not.toHaveBeenCalled();
    expect(saveBookmarkFromPaper).not.toHaveBeenCalled();
  });

  it('exports cited metadata in citation order without drafts, uncited results or active markup', () => {
    const listed = [...papers, { doc_id: 'd4', title: '<em>Data</em>', authors: [], url: 'data:text/plain,omit' }];
    const file = exportSources({ papers: listed, cited: [4, 2], partial: true });
    const doc = new DOMParser().parseFromString(file, 'text/html');
    expect([...doc.querySelectorAll('strong')].map(el => el.textContent)).toEqual(['4번 · <em>Data</em>', '2번 · Beta']);
    expect(doc.querySelectorAll('em,script,iframe')).toHaveLength(0);
    expect(doc.querySelectorAll('a')).toHaveLength(1);
    expect(doc.body.textContent).not.toContain('Alpha');
    expect(doc.body.textContent).toContain('일부 결과');
  });

  it('preserves full descriptions and only extracts rows for the original ranked titles', () => {
    const text = papers.map((p,i) => `**${p.title} [${i+1}]**\n첫 문장입니다. 원래의 추가 설명입니다.`).join('\n\n');
    const result = paperOverview(text, papers);
    expect(result?.rows.map(row => row.rank)).toEqual([1,2,3]);
    expect(result?.rows[0].excerpt).toBe('첫 문장입니다.');
    expect(result?.original).toBe(text);
    expect(paperOverview(text.replace('Beta', 'Other'), papers)).toBeNull();
    expect(paperOverview(text, papers.slice(1))).toBeNull();
  });
});
